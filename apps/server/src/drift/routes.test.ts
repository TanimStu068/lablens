import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { aiConfigSchema, InMemoryUsageStore, MockPukuClient } from '@lablens/ai';
import { buildServer, type LabLensServer } from '../app.js';
import { LabRepository } from '../db/repository.js';
import type { ServerConfig } from '../config.js';
import { nginxContainerLab } from '../db/seed-labs.js';
import { createAiService, type AiService } from '../ai/service.js';
import { makeTestConfig } from '../testing/test-config.js';

/**
 * Integration tests for the drift analysis.
 *
 * What is under test here is the *plumbing*: that the endpoint loads the
 * session and its events, that the analysis comes back with the shape the
 * dashboard expects, that the findings are persisted as annotations, and
 * that the annotations reach the dashboard over the live channel.
 *
 * The mechanical analysis is exercised directly in `analyze.test.ts`. Here
 * the model is a mock, so nothing contacts the provider.
 */

const STUDENT_TOKEN = 'student-token-for-drift-tests';
const INSTRUCTOR_TOKEN = 'instructor-token-for-drift-tests';

const testConfig: ServerConfig = makeTestConfig({
  studentToken: STUDENT_TOKEN,
  instructorToken: INSTRUCTOR_TOKEN,
  port: 0,
});

const studentAuth = { authorization: `Bearer ${STUDENT_TOKEN}` };
const instructorAuth = { authorization: `Bearer ${INSTRUCTOR_TOKEN}` };

const aiConfig = aiConfigSchema.parse({
  apiKey: 'test-key-for-drift',
  routing: {
    classify_event: 'puku-2.7',
    generate_hint: 'puku-2.8',
    root_cause: 'opus-4.8',
    drift_analysis: 'puku-2.8',
  },
});

/** Builds an AI service whose model codes mirror the labels. */
function buildAi(mock: MockPukuClient): AiService {
  const client = {
    chat: (request: Parameters<MockPukuClient['chat']>[0]) => mock.chat(request),
    modelCode: (label: string) => `provider/${label}`,
    timeoutFor: () => 60_000,
    pricing: { get: () => null },
    config: aiConfig,
  };

  return createAiService({
    config: aiConfig,
    usageStore: new InMemoryUsageStore(),
    client: client as never,
  });
}

let server: LabLensServer;
let mock: MockPukuClient;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  mock = new MockPukuClient({
    responses: {
      'provider/puku-2.8': {
        content:
          '{"message":"You wrote the nginx config before building the image.","nextStep":"Build the image first, then write the config."}',
      },
    },
  });

  const repository = new LabRepository(':memory:');
  repository.upsertLab(nginxContainerLab);

  server = await buildServer({
    config: testConfig,
    repository,
    ai: buildAi(mock),
  });
});

afterEach(async () => {
  for (const socket of sockets) {
    socket.terminate();
  }
  sockets.length = 0;
  await server.app.close();
  server.repository.close();
});

/** Creates a session on the seeded lab. */
async function createSession(id = 'session-1'): Promise<void> {
  const response = await server.app.inject({
    method: 'POST',
    url: '/api/sessions',
    headers: studentAuth,
    payload: {
      id,
      studentId: 'student-1',
      labId: nginxContainerLab.id,
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: null,
      os: 'linux',
      shell: 'bash',
    },
  });
  if (response.statusCode !== 201) {
    throw new Error(`Failed to create session: ${response.body}`);
  }
}

/** Records a sequence of commands as command events. */
async function recordCommands(commands: readonly string[]): Promise<void> {
  const events = commands.map((command, index) => ({
    id: `event-${index + 1}`,
    sessionId: 'session-1',
    seq: index + 1,
    timestamp: '2025-01-01T00:00:01.000Z',
    type: 'command',
    payload: { kind: 'command', command },
  }));

  const response = await server.app.inject({
    method: 'POST',
    url: '/api/sessions/session-1/events',
    headers: studentAuth,
    payload: { events },
  });

  if (response.statusCode !== 200) {
    throw new Error(`Failed to record events: ${response.body}`);
  }
}

/** The shape of the drift response body. */
interface DriftResponse {
  sessionId: string;
  analysis: {
    labId: string;
    steps: { stepId: string; status: string; score: number }[];
    firstDivergence: { stepId: string | null; explanation: string } | null;
    progressPercent: number;
    explanation: string;
    unsafeActions: {
      ruleId: string;
      severity: string;
      command: string;
      message: string;
      recommendation: string;
    }[];
    safetySeverity: string | null;
    alignmentScore: number;
    studentCommands: string[];
    detours: string[];
  };
  annotationIds: string[];
  modelUsed: boolean;
}

/**
 * The commands that follow the reference solution exactly.
 *
 * The whole solution is used, not a subset: a partial run is drift, and the
 * tests that want "no drift" need a session that genuinely has none.
 */
const REFERENCE_COMMANDS = [
  'cat > Dockerfile <<EOF\nFROM node:20-alpine\nEOF',
  'printf "node_modules\n.git\n" > .dockerignore',
  'docker build -t lablens/app:1.0 .',
  'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
  'docker ps',
  'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver { proxy_pass http://127.0.0.1:3000; }\nEOF',
  'nginx -t',
  'nginx -s reload',
  'curl -I http://localhost/',
  'docker restart lablens-app',
  'curl -I http://localhost/',
];

describe('POST /api/sessions/:id/drift', () => {
  it('analyses a session that follows the reference solution', async () => {
    await createSession();
    await recordCommands(REFERENCE_COMMANDS);

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<DriftResponse>();

    expect(body.sessionId).toBe('session-1');
    expect(body.analysis.labId).toBe(nginxContainerLab.id);
    expect(body.analysis.steps.length).toBeGreaterThan(0);
    expect(body.analysis.progressPercent).toBeGreaterThan(0);
    expect(body.analysis.studentCommands).toHaveLength(REFERENCE_COMMANDS.length);
  });

  it('reports the step statuses for a session that skipped the Dockerfile', async () => {
    await createSession();
    // Both of step 1's reference commands are skipped, so the step was
    // skipped outright rather than half-done.
    await recordCommands(REFERENCE_COMMANDS.slice(2));

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<DriftResponse>();

    const dockerfileStep = body.analysis.steps.find(
      (step) => step.stepId === 'step-1-author-dockerfile',
    );
    expect(dockerfileStep?.status).toBe('skipped');
    expect(body.analysis.progressPercent).toBeLessThan(100);
    expect(body.analysis.firstDivergence).not.toBeNull();
  });

  it('reports an unsafe action with its severity', async () => {
    await createSession();
    await recordCommands(['rm -rf /home/user/projects', 'chmod 777 /etc/app.conf']);

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<DriftResponse>();

    expect(body.analysis.unsafeActions.length).toBeGreaterThanOrEqual(1);
    expect(body.analysis.safetySeverity).toBe('critical');
  });

  /**
   * The response serializer is the contract.
   *
   * A Fastify response schema drops any property it does not declare. The
   * dashboard's client validates the response against its own schema, so a
   * field the serializer strips is a field the dashboard cannot show — the
   * drift view fails to render at all. This asserts that every field of an
   * unsafe action survives the trip.
   */
  it('keeps every field of an unsafe action in the response', async () => {
    await createSession();
    await recordCommands(['rm -rf /home/user/projects']);

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<DriftResponse>();

    const action = body.analysis.unsafeActions[0];
    expect(action).toBeDefined();
    expect(action?.ruleId.length).toBeGreaterThan(0);
    expect(action?.command.length).toBeGreaterThan(0);
    expect(action?.message.length).toBeGreaterThan(0);
    // The recommendation is what the student is told to do instead; a
    // dropped recommendation leaves the finding without a remedy.
    expect(action?.recommendation.length).toBeGreaterThan(0);
    expect(action?.severity.length).toBeGreaterThan(0);
  });

  it('persists the findings as annotations', async () => {
    await createSession();
    await recordCommands(['rm -rf /home/user/projects']);

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<DriftResponse>();

    const annotations = server.repository.listAnnotations('session-1');
    expect(annotations.length).toBeGreaterThan(0);
    expect(annotations.length).toBe(body.annotationIds.length);

    // The unsafe action is recorded as a mistake, not as a hint.
    expect(annotations.some((annotation) => annotation.kind === 'mistake')).toBe(true);
  });

  it('records no annotations for a session with no drift', async () => {
    await createSession();
    await recordCommands(REFERENCE_COMMANDS);

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: studentAuth,
    });

    const annotations = server.repository.listAnnotations('session-1');
    expect(annotations).toHaveLength(0);
  });

  it('uses the model for the explanation and says so', async () => {
    await createSession();
    await recordCommands(REFERENCE_COMMANDS.slice(2));

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<DriftResponse>();

    expect(body.modelUsed).toBe(true);
    expect(body.analysis.explanation).toContain('You wrote the nginx config');
    expect(mock.calls.map((call) => call.model)).toContain('provider/puku-2.8');
  });

  it('accepts an empty JSON body', async () => {
    await createSession();
    await recordCommands(REFERENCE_COMMANDS);

    // A caller that sends `content-type: application/json` with nothing in it
    // should get the analysis, not a complaint about an empty body.
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: { ...studentAuth, 'content-type': 'application/json' },
      payload: '',
    });

    expect(response.statusCode).toBe(200);
  });

  it('rejects a request for an unknown session', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/nope/drift',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(404);
  });

  it('requires authentication', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
    });

    expect(response.statusCode).toBe(401);
  });

  it('lets an instructor run the analysis too', async () => {
    await createSession();
    await recordCommands(REFERENCE_COMMANDS);

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(200);
  });

  it('analyses an empty session without failing', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<DriftResponse>();
    expect(body.analysis.progressPercent).toBe(0);
    expect(body.analysis.firstDivergence).toBeNull();
  });
});

describe('drift WebSocket broadcast', () => {
  it('pushes the annotations to session subscribers', async () => {
    await createSession();
    await recordCommands(['rm -rf /home/user/projects']);

    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const address = server.app.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Expected a TCP address');
    }
    const baseUrl = `ws://127.0.0.1:${address.port}/api/ws`;

    const socket = await new Promise<WebSocket>((resolve, reject) => {
      const client = new WebSocket(`${baseUrl}?token=${encodeURIComponent(STUDENT_TOKEN)}`);
      sockets.push(client);
      client.on('open', () => resolve(client));
      client.on('error', reject);
    });

    socket.send(JSON.stringify({ type: 'session.subscribe', sessionId: 'session-1' }));

    // Wait for the subscription acknowledgement before asking for the analysis.
    await waitForMessage(socket, (message) => isType(message, 'session.updated'));

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/drift',
      headers: studentAuth,
    });

    const message = await waitForMessage(socket, (message) =>
      isType(message, 'annotation.recorded'),
    );

    const parsed = z
      .object({
        type: z.literal('annotation.recorded'),
        sessionId: z.string(),
        annotation: z.object({ id: z.string(), kind: z.string(), severity: z.string() }),
      })
      .parse(message);

    expect(parsed.sessionId).toBe('session-1');
    expect(parsed.annotation.kind).toBe('mistake');
    expect(parsed.annotation.severity).toBe('critical');
  });
});

/** Whether a WebSocket frame carries the given event type. */
function isType(message: unknown, type: string): boolean {
  return (
    typeof message === 'object' && message !== null && (message as { type?: string }).type === type
  );
}

/** Reads frames until `predicate` matches one, or the timeout expires. */
function waitForMessage(
  socket: WebSocket,
  predicate: (message: unknown) => boolean,
  timeoutMs = 3000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error('Timed out waiting for a matching WebSocket message'));
    }, timeoutMs);

    function onMessage(data: Buffer): void {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!predicate(parsed)) return;

      clearTimeout(timer);
      socket.off('message', onMessage);
      resolve(parsed);
    }

    socket.on('message', onMessage);
  });
}
