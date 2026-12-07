import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { helpRequestSchema, type AnalyticsFilter, type HelpRequest } from '@lablens/shared';
import { requireRole } from '../auth.js';
import {
  analyticsFilterJson,
  classOverviewJson,
  commonMistakesJson,
  createHelpRequestBodySchema,
  errorSchema,
  helpRequestJson,
  helpRequestListJson,
  labAnalyticsJson,
  studentDetailJson,
} from '../openapi/schemas.js';
import type { AnalyticsService } from './service.js';

/**
 * The instructor routes.
 *
 * Every route here is instructor-only. The class overview, the per-lab
 * analytics, the student detail page and the common-mistakes report all read
 * across every student's sessions, so they are gated on the instructor role.
 *
 * The help-request routes are the exception in one direction: a *student*
 * may raise a request, and an instructor may read and acknowledge them.
 */
export interface InstructorRoutesOptions {
  /** The analytics service. */
  readonly analytics: AnalyticsService;
  /** The repository, for the sessions and the help requests. */
  readonly repository: {
    getSession(id: string): { id: string; studentId: string; labId: string } | null;
    listHelpRequests(sessionId: string): HelpRequest[];
    listAllHelpRequests(): HelpRequest[];
    appendHelpRequest(request: HelpRequest): HelpRequest;
    acknowledgeHelpRequest(id: string, acknowledgedAt: string): boolean;
  };
}

/** Registers the instructor routes on an application. */
export function registerInstructorRoutes(
  app: FastifyInstance,
  options: InstructorRoutesOptions,
): void {
  const { analytics, repository } = options;

  /** Parses the filter query string. */
  const parseFilters = (query: unknown): AnalyticsFilter => {
    const parsed = z
      .object({
        labId: z.string().min(1).optional(),
        studentId: z.string().min(1).optional(),
        from: z.string().datetime().optional(),
        to: z.string().datetime().optional(),
      })
      .parse(query ?? {});

    return parsed;
  };

  // -- The class overview ---------------------------------------------------

  app.get(
    '/api/instructor/overview',
    {
      schema: {
        querystring: { ...analyticsFilterJson },
        response: { 200: classOverviewJson, 404: errorSchema },
        tags: ['instructor'],
        summary: 'The class overview',
        description:
          'Every session the filters select, with a needs-help score for each, worst first.',
      },
      preHandler: requireRole('instructor'),
    },
    (request) => {
      const filters = parseFilters(request.query);
      return analytics.overview(filters);
    },
  );

  // -- The per-lab analytics ------------------------------------------------

  app.get<{ Params: { id: string } }>(
    '/api/instructor/labs/:id/analytics',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        querystring: { ...analyticsFilterJson },
        response: { 200: labAnalyticsJson, 404: errorSchema },
        tags: ['instructor'],
        summary: 'The analytics for one lab',
        description:
          'The step funnel, the time on each step, the error patterns and the hint level usage.',
      },
      preHandler: requireRole('instructor'),
    },
    (request, reply) => {
      const filters = parseFilters(request.query);
      const labAnalytics = analytics.labAnalytics(request.params.id, filters);

      if (labAnalytics === null) {
        return reply.code(404).send({ error: `Lab "${request.params.id}" was not found` });
      }
      return labAnalytics;
    },
  );

  // -- The student detail ---------------------------------------------------

  app.get<{ Params: { studentId: string } }>(
    '/api/instructor/students/:studentId',
    {
      schema: {
        params: {
          type: 'object',
          properties: { studentId: { type: 'string' } },
          required: ['studentId'],
        },
        querystring: { ...analyticsFilterJson },
        response: { 200: studentDetailJson, 404: errorSchema },
        tags: ['instructor'],
        summary: 'One student in detail',
      },
      preHandler: requireRole('instructor'),
    },
    (request, reply) => {
      const filters = parseFilters(request.query);
      const detail = analytics.studentDetail(request.params.studentId, filters);

      if (detail === null) {
        return reply
          .code(404)
          .send({ error: `No sessions were found for "${request.params.studentId}"` });
      }
      return detail;
    },
  );

  // -- The common-mistakes report -------------------------------------------

  app.get<{ Params: { id: string } }>(
    '/api/instructor/labs/:id/mistakes',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        querystring: { ...analyticsFilterJson },
        response: { 200: commonMistakesJson, 404: errorSchema },
        tags: ['instructor'],
        summary: 'The common mistakes in a lab',
        description:
          'The mistakes the class made, clustered, with a suggestion for improving the instructions.',
      },
      preHandler: requireRole('instructor'),
    },
    async (request, reply) => {
      const filters = parseFilters(request.query);
      const report = await analytics.commonMistakes(request.params.id, filters);

      if (report === null) {
        return reply.code(404).send({ error: `Lab "${request.params.id}" was not found` });
      }
      return report;
    },
  );

  // -- The help requests ----------------------------------------------------

  /**
   * A student raises their hand.
   *
   * The student may only raise a request for their own session, so the
   * student id is taken from the session rather than from the body.
   */
  app.post<{ Params: { id: string } }>(
    '/api/sessions/:id/help-request',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        body: { ...createHelpRequestBodySchema },
        response: { 201: helpRequestJson, 400: errorSchema, 404: errorSchema },
        tags: ['sessions'],
        summary: 'Ask an instructor for help',
        description:
          'Raises a hand for the session. The note is optional and is never sent to a model.',
      },
      preHandler: requireRole('student', 'instructor'),
    },
    async (request, reply) => {
      const body = z
        .object({ note: z.string().max(4000).optional().default('') })
        .parse(request.body ?? {});

      const session = repository.getSession(request.params.id);

      if (session === null) {
        return reply.code(404).send({ error: `Session "${request.params.id}" was not found` });
      }

      // A student who asks twice about the same session has one problem, not
      // two. The open request is returned again so the queue does not fill up
      // with duplicates of the same question.
      const existing = repository
        .listHelpRequests(session.id)
        .find((entry) => entry.acknowledgedAt === null);

      if (existing !== undefined) {
        return reply.code(200).send(existing);
      }

      const request_ = helpRequestSchema.parse({
        id: randomUUID(),
        sessionId: session.id,
        studentId: session.studentId,
        labId: session.labId,
        note: body.note,
        createdAt: new Date().toISOString(),
        acknowledgedAt: null,
      });

      repository.appendHelpRequest(request_);

      return reply.code(201).send(request_);
    },
  );

  /** The open help requests, for the instructor. */
  app.get(
    '/api/instructor/help-requests',
    {
      schema: {
        response: { 200: helpRequestListJson },
        tags: ['instructor'],
        summary: 'The open help requests',
      },
      preHandler: requireRole('instructor'),
    },
    () => {
      return { requests: repository.listAllHelpRequests() };
    },
  );

  /** An instructor acknowledges a request. */
  app.post<{ Params: { id: string } }>(
    '/api/instructor/help-requests/:id/acknowledge',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1 } },
          required: ['id'],
        },
        response: { 200: helpRequestJson, 404: errorSchema },
        tags: ['instructor'],
        summary: 'Acknowledge a help request',
      },
      preHandler: requireRole('instructor'),
    },
    async (request, reply) => {
      const acknowledgedAt = new Date().toISOString();
      const found = repository.acknowledgeHelpRequest(request.params.id, acknowledgedAt);

      if (!found) {
        return reply.code(404).send({ error: 'The help request was not found' });
      }

      const all = repository.listAllHelpRequests();
      const acknowledged = all.find((entry) => entry.id === request.params.id);

      if (acknowledged === undefined) {
        return reply.code(404).send({ error: 'The help request was not found' });
      }

      return { ...acknowledged, acknowledgedAt };
    },
  );
}
