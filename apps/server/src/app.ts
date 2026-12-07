import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { z } from 'zod';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  annotationSchema,
  clientEventSchema,
  eventSchema,
  labSchema,
  serverEventSchema,
  sessionSchema,
  type ReportDocumentRecord,
} from '@lablens/shared';
import { LabRepository, MAX_EVENT_PAGE_SIZE } from './db/repository.js';
import { loadServerConfig, type ServerConfig } from './config.js';
import { createAuthHook, requireRole } from './auth.js';
import { checkSessionAccess, claimSession, requestStudentId } from './authz.js';
import { BroadcastHub } from './ws/hub.js';
import { aiHintSchema, buildHintPrompt, createAiService, type AiService } from './ai/service.js';
import { MentorService, mentorHintRequestSchema } from './mentor/service.js';
import { runMentor } from './mentor/wiring.js';
import { levelNameFor } from './mentor/hint-ladder.js';
import { DriftService } from './drift/service.js';
import { persistDriftAnalysis } from './drift/wiring.js';
import { ReportService } from './report/service.js';
import { AnalyticsService } from './analytics/service.js';
import { registerInstructorRoutes } from './analytics/routes.js';
import { registerSeedRoutes } from './db/seed-routes.js';
import {
  aiHintResponseSchema,
  aiUsageResponseSchema,
  annotationSchemaJson,
  appendEventsBodySchema,
  appendEventsResponseSchema,
  createLabBodySchema,
  createSessionBodySchema,
  driftAnalysisResponseSchema,
  errorSchema,
  eventPageResponseSchema,
  generateReportBodySchema,
  generateReportResponseSchema,
  labListResponseSchema,
  labSchemaJson,
  mentorHintResponseSchema,
  reportDocumentJson,
  sessionListResponseSchema,
  sessionSchemaJson,
} from './openapi/schemas.js';

/** Hello-world payload proving the server package is wired up end to end. */
export const helloSchema = z.object({
  package: z.literal('@lablens/server'),
  message: z.string().min(1),
  version: z.string().min(1),
});
export type Hello = z.infer<typeof helloSchema>;

/** Builds the server hello-world payload. */
export function createServerHello(version: string): Hello {
  return helloSchema.parse({
    package: '@lablens/server',
    message: 'Hello from @lablens/server',
    version,
  });
}

export interface BuildServerOptions {
  config?: ServerConfig;
  repository?: LabRepository;
  /** Disable the Swagger UI route. Useful in tests. */
  docs?: boolean;
  /** Inject an AI service. Defaults to one built from the environment. */
  ai?: AiService;
  /** Inject a mentor service. Defaults to one built from the AI service. */
  mentor?: MentorService;
  /** Inject a drift service. Defaults to one built from the AI service. */
  drift?: DriftService;
  /** Inject a report service. Defaults to one built from the repository and AI service. */
  report?: ReportService;
  /** Inject an analytics service. Defaults to one built from the repository and AI service. */
  analytics?: AnalyticsService;
}

export interface LabLensServer {
  app: FastifyInstance;
  repository: LabRepository;
  hub: BroadcastHub;
  /** The AI service; disabled when no Puku AI key is configured. */
  ai: AiService;
  /** The mentor service; disabled when no Puku AI key is configured. */
  mentor: MentorService;
  /** The drift service; disabled when no Puku AI key is configured. */
  drift: DriftService;
  /** The report service; generates the Markdown, HTML and PDF reports. */
  report: ReportService;
  /** The analytics service; computes the instructor's class-wide views. */
  analytics: AnalyticsService;
}

const DEFAULT_VERSION = '0.1.0';

/**
 * Creates the Fastify application: REST routes, WebSocket channel, token
 * auth, rate limiting, request logging and OpenAPI docs.
 */
export async function buildServer(options: BuildServerOptions = {}): Promise<LabLensServer> {
  const config = options.config ?? loadServerConfig();
  const repository = options.repository ?? new LabRepository(config.databasePath);
  const hub = new BroadcastHub();
  const ai = options.ai ?? createAiService({ usageStore: repository.usageStore() });
  const mentor = options.mentor ?? new MentorService({ ai });
  const drift = options.drift ?? new DriftService(ai);
  const report = options.report ?? new ReportService(repository, ai);
  const analytics = options.analytics ?? new AnalyticsService(repository, ai);

  const app = Fastify({
    logger: {
      level: config.logLevel,
      // Never let a token reach the logs.
      redact: ['req.headers.authorization'],
    },
    // A request body larger than this is refused before it is buffered.
    bodyLimit: config.bodyLimitBytes,
  });

  // Cross-origin access is opt-in and explicit. `origin: true` would reflect
  // whatever origin asked, which lets any site a student visits make
  // authenticated calls to a LabLens server on their machine.
  await app.register(cors, {
    origin: config.corsOrigins.length > 0 ? [...config.corsOrigins] : false,
    credentials: false,
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'LabLens API',
        description:
          'AI mentor and reproducibility engine for hands-on technical labs. ' +
          'Authenticate with `Authorization: Bearer <token>` using the student or instructor token.',
        version: DEFAULT_VERSION,
      },
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer' },
        },
      },
      security: [{ bearerAuth: [] }],
      tags: [
        { name: 'health', description: 'Liveness checks' },
        { name: 'labs', description: 'Authored lab exercises' },
        { name: 'sessions', description: 'Student attempts at a lab' },
      ],
    },
  });

  if (options.docs !== false) {
    await app.register(swaggerUi, { routePrefix: config.docsRoutePrefix });
  }

  await app.register(rateLimit, {
    max: config.rateLimitMax,
    timeWindow: config.rateLimitWindowMs,
    // The health check is used by process supervisors and must never be
    // rate-limited.
    allowList: (request) => request.url === '/api/health',
  });

  await app.register(websocket);

  // -- Authentication --------------------------------------------------------

  app.decorateRequest('authRole', null);

  app.addHook(
    'onRequest',
    createAuthHook({
      studentToken: config.studentToken,
      instructorToken: config.instructorToken,
      publicPathPrefixes: [config.docsRoutePrefix],
    }),
  );

  // -- Health ----------------------------------------------------------------

  app.get(
    '/api/health',
    {
      config: {
        rateLimit: false,
        auth: false,
        openapi: { tags: ['health'], summary: 'Liveness check' },
      },
    },
    () => ({ status: 'ok' }),
  );

  app.get(
    '/api/hello',
    { config: { openapi: { tags: ['health'], summary: 'Hello-world payload' } } },
    () => createServerHello(DEFAULT_VERSION),
  );

  // The generated OpenAPI document. Public so the docs UI can load it.
  app.get(
    '/api/json',
    { config: { auth: false, openapi: { tags: ['health'], summary: 'OpenAPI document' } } },
    () => app.swagger(),
  );

  // -- Labs ------------------------------------------------------------------

  app.get(
    '/api/labs',
    {
      schema: {
        response: { 200: labListResponseSchema },
        tags: ['labs'],
        summary: 'List labs',
      },
    },
    () => ({ labs: repository.listLabs() }),
  );

  app.get<{ Params: { id: string } }>(
    '/api/labs/:id',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        response: { 200: labSchemaJson, 404: errorSchema },
        tags: ['labs'],
        summary: 'Get one lab',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const lab = repository.getLab(params.id);
      if (lab === null) {
        return reply.code(404).send({ error: 'Lab not found' });
      }
      return lab;
    },
  );

  app.post<{ Body: unknown }>(
    '/api/labs',
    {
      schema: {
        body: createLabBodySchema,
        response: { 201: labSchemaJson, 400: errorSchema, 403: errorSchema },
        tags: ['labs'],
        summary: 'Create or replace a lab',
      },
      preHandler: requireRole('instructor'),
    },
    async (request, reply) => {
      const lab = labSchema.parse(request.body);
      repository.upsertLab(lab);
      hub.broadcastToLab(lab.id, serverEventSchema.parse({ type: 'lab.updated', lab }));
      return reply.code(201).send(lab);
    },
  );

  // -- Sessions --------------------------------------------------------------

  app.post<{ Body: unknown }>(
    '/api/sessions',
    {
      schema: {
        body: createSessionBodySchema,
        response: { 201: sessionSchemaJson, 400: errorSchema, 403: errorSchema },
        tags: ['sessions'],
        summary: 'Start a session',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const session = sessionSchema.parse(request.body);

      // The lab foreign key is enforced by SQLite, so check first and return a
      // clear 400 rather than letting a constraint error surface as a 500.
      if (repository.getLab(session.labId) === null) {
        return reply.code(400).send({ error: `Lab "${session.labId}" does not exist` });
      }

      const created = repository.upsertSession(session);
      hub.broadcastToSession(
        created.id,
        serverEventSchema.parse({ type: 'session.updated', session: created }),
      );
      return reply.code(201).send(created);
    },
  );

  app.get(
    '/api/sessions',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            studentId: { type: 'string' },
            labId: { type: 'string' },
          },
        },
        response: { 200: sessionListResponseSchema },
        tags: ['sessions'],
        summary: 'List sessions',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    (request) => {
      const query = z
        .object({ studentId: z.string().min(1).optional(), labId: z.string().min(1).optional() })
        .parse(request.query);

      if (query.studentId !== undefined) {
        return { sessions: repository.listSessionsByStudent(query.studentId) };
      }
      if (query.labId !== undefined) {
        return { sessions: repository.listSessionsByLab(query.labId) };
      }
      return { sessions: [] };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/sessions/:id',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        response: { 200: sessionSchemaJson, 404: errorSchema },
        tags: ['sessions'],
        summary: 'Get one session',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const denied = checkSessionAccess(request, reply, repository, params.id);
      if (denied !== null) return denied;
      const session = repository.getSession(params.id);
      if (session === null) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      return session;
    },
  );

  app.get<{ Params: { id: string }; Querystring: { limit?: string; afterSeq?: string } }>(
    '/api/sessions/:id/events',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        querystring: {
          type: 'object',
          properties: {
            limit: {
              type: 'string',
              description: `Maximum events to return. Values above ${MAX_EVENT_PAGE_SIZE} are clamped to it.`,
            },
            afterSeq: { type: 'string', description: 'Return events with seq greater than this' },
          },
        },
        response: { 200: eventPageResponseSchema, 400: errorSchema, 404: errorSchema },
        tags: ['sessions'],
        summary: 'List a session’s events in sequence order',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const denied = checkSessionAccess(request, reply, repository, params.id);
      if (denied !== null) return denied;

      // Without a limit the whole session is returned, which is what the
      // dashboard wants for a normal session. A caller that knows it is
      // dealing with a long session asks for a page instead.
      const query = z
        .object({
          // A limit above the page ceiling is clamped rather than refused: a
          // client that asks for "everything" should get the biggest page it
          // can have and follow `nextAfterSeq` from there, not an error.
          limit: z.coerce.number().int().min(1).optional(),
          afterSeq: z.coerce.number().int().min(0).optional(),
        })
        .safeParse(request.query ?? {});

      if (!query.success) {
        return reply.code(400).send({ error: 'Invalid pagination parameters' });
      }

      if (query.data.limit === undefined) {
        return { events: repository.listEvents(params.id) };
      }

      const limit = Math.min(query.data.limit, MAX_EVENT_PAGE_SIZE);
      const page = repository.listEventsPage(params.id, limit, query.data.afterSeq ?? 0);
      return page;
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/sessions/:id/annotations',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        response: {
          200: {
            type: 'object',
            properties: {
              annotations: { type: 'array', items: annotationSchemaJson },
            },
            required: ['annotations'],
          },
          404: errorSchema,
        },
        tags: ['sessions'],
        summary: 'List a session’s annotations',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const denied = checkSessionAccess(request, reply, repository, params.id);
      if (denied !== null) return denied;
      return { annotations: repository.listAnnotations(params.id) };
    },
  );

  app.post<{ Params: { id: string }; Body: unknown }>(
    '/api/sessions/:id/events',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        body: appendEventsBodySchema,
        response: { 200: appendEventsResponseSchema, 400: errorSchema, 404: errorSchema },
        tags: ['sessions'],
        summary: 'Append a batch of events (idempotent by seq)',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const session = repository.getSession(params.id);
      if (session === null) {
        return reply.code(404).send({ error: 'Session not found' });
      }

      // The identity that writes events to a session owns it. The claim is
      // written once, so a second student cannot take the session over.
      const studentId = requestStudentId(request);
      if (studentId !== null) {
        if (!claimSession(repository, params.id, studentId)) {
          return reply.code(403).send({ error: 'This session belongs to another student' });
        }
      } else {
        const denied = checkSessionAccess(request, reply, repository, params.id);
        if (denied !== null) return denied;
      }

      const body = z
        .object({
          events: z.array(z.unknown()).min(1).max(500),
          annotations: z.array(z.unknown()).max(500).optional(),
          // Whether the session may be sent to an AI provider. The recorder
          // decides this — the student consented, or they passed `--no-ai`
          // — and the answer travels with the upload.
          aiAllowed: z.boolean().optional(),
        })
        .parse(request.body);

      // Validate every event before writing anything, so a bad batch is
      // rejected as a whole rather than half-applied.
      const events = body.events.map((event) => eventSchema.parse(event));
      const annotations = (body.annotations ?? []).map((annotation) =>
        annotationSchema.parse(annotation),
      );

      for (const event of events) {
        if (event.sessionId !== params.id) {
          return reply
            .code(400)
            .send({ error: `Event "${event.id}" does not belong to session "${params.id}"` });
        }
      }
      for (const annotation of annotations) {
        if (annotation.sessionId !== params.id) {
          return reply.code(400).send({
            error: `Annotation "${annotation.id}" does not belong to session "${params.id}"`,
          });
        }
      }

      // The recorder's decision about AI analysis is recorded before
      // anything is analysed, so a session recorded with `--no-ai` is never
      // sent to a model.
      if (body.aiAllowed !== undefined) {
        repository.setSessionAiAllowed(params.id, body.aiAllowed);
      }

      const aiAllowed = repository.isSessionAiAllowed(params.id);

      const inserted = repository.appendEventsBatch(params.id, events);

      const annotationIds: string[] = [];
      for (const annotation of annotations) {
        repository.appendAnnotation(annotation);
        annotationIds.push(annotation.id);
        hub.broadcastToSession(
          params.id,
          serverEventSchema.parse({
            type: 'annotation.recorded',
            sessionId: params.id,
            annotation,
          }),
        );
      }

      for (const event of inserted) {
        hub.broadcastToSession(
          params.id,
          serverEventSchema.parse({ type: 'event.recorded', sessionId: params.id, event }),
        );
      }

      // -- The mentor -------------------------------------------------------
      // The mentor runs after the events are recorded, so its context includes
      // what the student just did. It is a best-effort side effect: a mentor
      // failure must never fail the student's upload, so errors are swallowed
      // and the events are still accepted.
      const mentorAnnotationIds = await runMentor({
        sessionId: params.id,
        lab: repository.getLab(session.labId),
        repository,
        mentor,
        hub,
        inserted,
        aiAllowed,
      });

      return {
        accepted: inserted.length,
        duplicates: events.length - inserted.length,
        eventIds: inserted.map((event) => event.id),
        annotationIds: [...annotationIds, ...mentorAnnotationIds],
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/sessions/:id/report',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        response: { 200: { type: 'object', additionalProperties: true }, 404: errorSchema },
        tags: ['sessions'],
        summary: 'Get a session’s report',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const denied = checkSessionAccess(request, reply, repository, params.id);
      if (denied !== null) return denied;
      const report = repository.getReport(params.id);
      if (report === null) {
        return reply.code(404).send({ error: 'Report not found' });
      }
      return report;
    },
  );

  // -- Report documents ------------------------------------------------------

  /**
   * Generates a session's report.
   *
   * The report is assembled server-side from the session, the lab, the
   * events, the annotations and the drift analysis. The AI is asked for one
   * thing — the reflection — and only when the session permits it.
   */
  app.post<{ Params: { id: string }; Body: unknown }>(
    '/api/sessions/:id/report/generate',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        body: generateReportBodySchema,
        response: {
          200: generateReportResponseSchema,
          404: errorSchema,
        },
        tags: ['sessions'],
        summary: 'Generate a session’s report',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const body = z
        .object({
          includePdf: z.boolean().optional(),
          aiAllowed: z.boolean().optional(),
        })
        .parse(request.body ?? {});

      const session = repository.getSession(params.id);
      if (session === null) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      const denied = checkSessionAccess(request, reply, repository, params.id);
      if (denied !== null) return denied;

      // A session's own permission is the default. The caller may only turn
      // AI *off*; it may not turn it on for a session that refused it.
      const aiAllowed =
        body.aiAllowed === undefined
          ? repository.isSessionAiAllowed(params.id)
          : body.aiAllowed && repository.isSessionAiAllowed(params.id);

      // The PDF is written inside a private temporary directory that the
      // server created, under a name the server chose. The session id never
      // becomes a path component, so it cannot escape the directory.
      const pdfDirectory =
        body.includePdf === true ? await mkdtemp(join(tmpdir(), 'lablens-pdf-')) : undefined;
      const pdfPath = pdfDirectory === undefined ? undefined : join(pdfDirectory, 'report.pdf');

      try {
        const generated = await report.generate({
          sessionId: params.id,
          aiAllowed,
          includePdf: body.includePdf === true,
          ...(pdfPath === undefined ? {} : { pdfPath }),
        });

        return {
          document: generated.document,
          markdown: generated.markdown,
          verificationPassed: generated.verificationPassed,
        };
      } finally {
        if (pdfDirectory !== undefined) {
          await rm(pdfDirectory, { recursive: true, force: true });
        }
      }
    },
  );

  /**
   * Downloads a session's report as Markdown.
   *
   * The report is generated on demand when it does not exist yet, so the
   * endpoint works for a session that was never explicitly reported on.
   */
  app.get<{ Params: { id: string }; Querystring: { format?: string; regenerate?: string } }>(
    '/api/sessions/:id/report/document',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        querystring: {
          type: 'object',
          properties: {
            format: { type: 'string', enum: ['markdown', 'html', 'pdf', 'json'] },
            regenerate: { type: 'string', enum: ['true', 'false'] },
          },
          additionalProperties: false,
        },
        response: {
          200: reportDocumentJson,
          404: errorSchema,
        },
        tags: ['sessions'],
        summary: 'Download a session’s report',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const query = z
        .object({
          format: z.enum(['markdown', 'html', 'pdf', 'json']).optional(),
          regenerate: z.enum(['true', 'false']).optional(),
        })
        .parse(request.query ?? {});

      const session = repository.getSession(params.id);
      if (session === null) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      const denied = checkSessionAccess(request, reply, repository, params.id);
      if (denied !== null) return denied;

      const format = query.format ?? 'markdown';

      let stored = repository.getReportDocument(params.id);

      // The report is generated when it does not exist, when the caller
      // asked for a fresh one, or when the format asked for is not the one
      // that was stored. The last case matters: a report fetched as
      // Markdown has no PDF in it, so asking for the PDF has to render one.
      const needsPdf = format === 'pdf' && (stored === null || stored.pdf === null);

      if (stored === null || query.regenerate === 'true' || needsPdf) {
        // The PDF is written into a private temporary directory the server
        // created, under a server-chosen file name. The session id never
        // becomes a path component.
        const pdfDirectory =
          format === 'pdf' ? await mkdtemp(join(tmpdir(), 'lablens-pdf-')) : undefined;

        try {
          const generated = await report.generate({
            sessionId: params.id,
            aiAllowed: repository.isSessionAiAllowed(params.id),
            includePdf: format === 'pdf',
            ...(pdfDirectory === undefined ? {} : { pdfPath: join(pdfDirectory, 'report.pdf') }),
          });
          stored =
            repository.getReportDocument(params.id) ??
            ({
              sessionId: params.id,
              document: generated.document,
              markdown: generated.markdown,
              pdf: generated.pdf ?? null,
              verificationPassed: generated.verificationPassed,
              generatedAt: generated.document.generatedAt,
            } satisfies ReportDocumentRecord);
        } finally {
          if (pdfDirectory !== undefined) {
            await rm(pdfDirectory, { recursive: true, force: true });
          }
        }
      }

      const reportDocument = stored;

      if (reportDocument === null) {
        return reply.code(404).send({ error: 'No report is available for this session.' });
      }

      if (format === 'json') {
        return reportDocument.document;
      }

      if (format === 'html') {
        const { renderHtml } = await import('@lablens/shared');
        const html = renderHtml({
          document: reportDocument.document,
          verificationNote:
            reportDocument.verificationPassed === true
              ? 'Verified against the session log.'
              : 'Some claims in this report could not be verified against the session log.',
        });
        return reply.header('content-type', 'text/html; charset=utf-8').send(html);
      }

      if (format === 'pdf') {
        if (reportDocument.pdf === null || reportDocument.pdf === undefined) {
          return reply.code(404).send({ error: 'No PDF is available for this session.' });
        }
        return reply
          .header('content-type', 'application/pdf')
          .header('content-disposition', `attachment; filename="lablens-${params.id}.pdf"`)
          .send(reportDocument.pdf);
      }

      return reply
        .header('content-type', 'text/markdown; charset=utf-8')
        .header('content-disposition', `attachment; filename="lablens-${params.id}.md"`)
        .send(reportDocument.markdown);
    },
  );

  // -- AI ---------------------------------------------------------------------

  app.get(
    '/api/ai/status',
    {
      // The status endpoint reports only whether the AI is configured and
      // which task types are routed — no credentials, no usage data.
      config: { auth: false },
      schema: {
        response: {
          200: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
              models: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        tags: ['ai'],
        summary: 'Whether the AI integration is configured',
      },
    },
    () => ({
      enabled: ai.enabled,
      models: ai.enabled ? Object.keys(ai.config.routing) : [],
    }),
  );

  app.post<{ Body: unknown }>(
    '/api/ai/hint',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            sessionId: { type: 'string' },
            question: { type: 'string' },
          },
          required: ['sessionId', 'question'],
        },
        response: { 200: aiHintResponseSchema, 400: errorSchema, 503: errorSchema },
        tags: ['ai'],
        summary: 'Ask the AI for a hint about a session',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      if (!ai.enabled) {
        return reply.code(503).send({ error: 'The Puku AI integration is not configured' });
      }

      const body = z
        .object({ sessionId: z.string().min(1), question: z.string().min(1).max(10_000) })
        .parse(request.body);

      const session = repository.getSession(body.sessionId);
      if (session === null) {
        return reply.code(404).send({ error: 'Session not found' });
      }

      // A session recorded with `--no-ai` never reaches a model, not even
      // when the student asks a question about it.
      if (!repository.isSessionAiAllowed(session.id)) {
        return reply.code(403).send({
          error: 'This session was recorded with --no-ai and cannot be sent to an AI provider.',
        });
      }

      const result = await ai.run({
        task: 'generate_hint',
        schema: aiHintSchema,
        system: ai.prompts.system({ task: 'generate_hint' }),
        user: buildHintPrompt(body.question, session.id),
      });

      return {
        sessionId: session.id,
        hint: result.data,
        model: result.modelLabel,
        usedFallback: result.usedFallback,
      };
    },
  );

  app.get(
    '/api/ai/usage',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            taskType: { type: 'string' },
            limit: { type: 'integer', minimum: 1, maximum: 500 },
          },
        },
        response: { 200: aiUsageResponseSchema },
        tags: ['ai'],
        summary: 'Token, latency, and cost records for AI calls',
      },
      preHandler: requireRole('instructor'),
    },
    (request) => {
      const query = z
        .object({
          taskType: z.string().min(1).optional(),
          limit: z.coerce.number().int().min(1).max(500).optional(),
        })
        .parse(request.query);

      const usageStore = repository.usageStore();
      return {
        records: usageStore.list({
          ...(query.taskType === undefined ? {} : { taskType: query.taskType }),
          ...(query.limit === undefined ? {} : { limit: query.limit }),
        }),
        summary: usageStore.summarize(
          query.taskType === undefined ? {} : { taskType: query.taskType },
        ),
      };
    },
  );

  // -- Mentor ----------------------------------------------------------------

  app.post<{ Params: { id: string }; Body: unknown }>(
    '/api/sessions/:id/mentor',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        body: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            explicitRequest: { type: 'boolean', default: false },
          },
        },
        response: {
          200: mentorHintResponseSchema,
          400: errorSchema,
          404: errorSchema,
          503: errorSchema,
        },
        tags: ['mentor'],
        summary: 'Ask the mentor for help on a session',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const session = repository.getSession(params.id);
      if (session === null) {
        return reply.code(404).send({ error: 'Session not found' });
      }

      // The authorization check comes before the AI check, so a student who
      // may not read this session is not told whether the AI is configured.
      const denied = checkSessionAccess(request, reply, repository, params.id);
      if (denied !== null) return denied;

      if (!mentor.enabled) {
        return reply.code(503).send({ error: 'The Puku AI integration is not configured' });
      }

      const body = mentorHintRequestSchema.parse(request.body ?? {});
      const lab = repository.getLab(session.labId);
      if (lab === null) {
        return reply.code(404).send({ error: 'Lab not found' });
      }

      const events = repository.listEvents(session.id);

      // The mentor answers a question about the session. When the student
      // has no question, the mentor looks at the most recent failure; when
      // they do, the question is appended as the thing they are stuck on.
      const failure = [...events].reverse().find((event) => event.type === 'output');
      if (failure === undefined) {
        return reply.code(400).send({ error: 'The session has no events to mentor yet' });
      }

      const run = await mentor.consider({
        sessionId: session.id,
        lab,
        events,
        event: failure,
        explicitRequest: body.explicitRequest,
      });
      if (run === null || run.result.hint === null) {
        return reply.code(400).send({ error: 'The mentor found nothing to help with' });
      }

      if (run.annotation !== null) {
        const stored = repository.appendAnnotation(run.annotation);
        hub.broadcastToSession(
          session.id,
          serverEventSchema.parse({
            type: 'annotation.recorded',
            sessionId: session.id,
            annotation: stored,
          }),
        );
      }

      return {
        sessionId: session.id,
        hint: run.result.hint,
        hintLevel: run.result.hintLevel,
        level: run.result.hint === null ? null : levelNameFor(run.result.hintLevel ?? 0),
        escalationReason: run.result.escalationReason,
        rootCause: run.result.rootCause,
        annotationId: run.annotation?.id ?? null,
      };
    },
  );

  // -- Drift ------------------------------------------------------------------

  // The drift endpoint takes no body, but a caller that sends
  // `content-type: application/json` with nothing in it would otherwise get
  // a 400 for an empty body. The parser below accepts any body on this
  // route and treats it as nothing, because the analysis needs none.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (_request, body: string, done) => {
      done(null, body === '' ? undefined : JSON.parse(body));
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/sessions/:id/drift',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        response: {
          200: driftAnalysisResponseSchema,
          404: errorSchema,
        },
        tags: ['drift'],
        summary: 'Compare a session against the lab’s reference solution',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const params = z.object({ id: z.string().min(1) }).parse(request.params);
      const session = repository.getSession(params.id);
      if (session === null) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      const denied = checkSessionAccess(request, reply, repository, params.id);
      if (denied !== null) return denied;

      const lab = repository.getLab(session.labId);
      if (lab === null) {
        return reply.code(404).send({ error: 'Lab not found' });
      }

      const events = repository.listEvents(session.id);

      // The mechanical analysis is the substance of the answer; the model
      // only rewords it. So the endpoint works with the AI switched off, and
      // the explanation simply stays mechanical.
      const result = await drift.analyze({
        sessionId: session.id,
        lab,
        events,
        aiAllowed: repository.isSessionAiAllowed(session.id),
      });

      const annotationIds = persistDriftAnalysis({
        sessionId: session.id,
        analysis: result.analysis,
        events,
        repository,
        hub,
      });

      return {
        sessionId: session.id,
        analysis: result.analysis,
        annotationIds,
        modelUsed: result.modelUsed,
      };
    },
  );

  // -- Instructor analytics ---------------------------------------------------

  registerInstructorRoutes(app, { analytics, repository });

  // -- Demo seed --------------------------------------------------------------

  registerSeedRoutes(app, { repository });

  // -- WebSocket -------------------------------------------------------------

  app.get('/api/ws', { websocket: true }, (socket) => {
    const { clientId, dispose } = hub.add(socket);
    socket.on('close', dispose);
    socket.on('error', dispose);

    socket.on('message', (raw: Buffer) => {
      let decoded: unknown;
      try {
        decoded = JSON.parse(raw.toString());
      } catch {
        socket.send(
          JSON.stringify(
            serverEventSchema.parse({ type: 'error', message: 'Malformed JSON payload' }),
          ),
        );
        return;
      }

      const parsed = clientEventSchema.safeParse(decoded);
      if (!parsed.success) {
        socket.send(
          JSON.stringify(
            serverEventSchema.parse({ type: 'error', message: 'Unsupported client event' }),
          ),
        );
        return;
      }

      switch (parsed.data.type) {
        case 'session.subscribe': {
          const session = repository.getSession(parsed.data.sessionId);
          if (session === null) {
            socket.send(
              JSON.stringify(
                serverEventSchema.parse({ type: 'error', message: 'Session not found' }),
              ),
            );
            return;
          }
          hub.subscribeSession(clientId, parsed.data.sessionId);
          socket.send(
            JSON.stringify(serverEventSchema.parse({ type: 'session.updated', session })),
          );
          return;
        }
        case 'session.unsubscribe': {
          hub.unsubscribeSession(clientId, parsed.data.sessionId);
          return;
        }
        case 'lab.subscribe': {
          const lab = repository.getLab(parsed.data.labId);
          if (lab === null) {
            socket.send(
              JSON.stringify(serverEventSchema.parse({ type: 'error', message: 'Lab not found' })),
            );
            return;
          }
          hub.subscribeLab(clientId, parsed.data.labId);
          socket.send(JSON.stringify(serverEventSchema.parse({ type: 'lab.updated', lab })));
          return;
        }
        case 'ping': {
          socket.send(JSON.stringify(serverEventSchema.parse({ type: 'error', message: 'pong' })));
          return;
        }
      }
    });
  });

  return { app, repository, hub, ai, mentor, drift, report, analytics };
}
