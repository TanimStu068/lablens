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
 * Integration tests for the mentor wiring.
 *
 * These drive the real HTTP routes and a real WebSocket connection, because
 * what is under test is the *plumbing*: that a failed command produces an
 * annotation, that the annotation is persisted, and that it reaches the
 * dashboard over the live channel.
 *
 * The model is a mock, so nothing here contacts the provider.
 */

const STUDENT_TOKEN = 'student-token';
const INSTRUCTOR_TOKEN = 'instructor-token';

const testConfig: ServerConfig = makeTestConfig({
  studentToken: STUDENT_TOKEN,
  instructorToken: INSTRUCTOR_TOKEN,
  port: 0,
});

const studentAuth = { authorization: `Bearer ${STUDENT_TOKEN}` };
const instructorAuth = { authorization: `Bearer ${INSTRUCTOR_TOKEN}` };

const aiConfig = aiConfigSchema.parse({
  apiKey: 'test-key',
  routing: {
    classify_event: 'puku-2.7',
    generate_hint: 'puku-2.8',
    root_cause: 'opus-4.8',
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
      'provider/puku-2.7': {
        content:
          '{"isMistake":true,"category":"permission_denied","severity":"medium","confidence":0.9,"message":"The command was refused."}',
      },
      'provider/opus-4.8': {
        content:
          '{"rootCause":"The socket is owned by another process.","category":"port_in_use","evidence":[],"suggestedFix":[],"confidence":0.7}',
      },
      'provider/puku-2.8': {
        content:
          '{"level":"nudge","message":"Which process owns that port?","suggestedCommand":""}',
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

/** Builds a failing output event. */
function failureEvent(seq: number, text: string) {
  return {
    id: `event-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: '2025-01-01T00:00:01.000Z',
    type: 'output',
    payload: { kind: 'output', text, stream: 'stderr' },
  };
}

/** Builds a successful output event. */
function successEvent(seq: number, text: string) {
  return {
    id: `event-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: '2025-01-01T00:00:01.000Z',
    type: 'output',
    payload: { kind: 'output', text, stream: 'stdout' },
  };
}

describe('mentor on POST /api/sessions/:id/events', () => {
  it('creates an annotation when a command fails', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: {
        events: [
          failureEvent(
            1,
            'nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)',
          ),
        ],
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<{ accepted: number; annotationIds: string[] }>();
    expect(body.accepted).toBe(1);
    expect(body.annotationIds).toHaveLength(1);

    const annotations = server.repository.listAnnotations('session-1');
    expect(annotations).toHaveLength(1);
    expect(annotations[0]?.kind).toBe('hint');
    expect(annotations[0]?.hintLevel).toBe(0);
  });

  it('does not create an annotation for a successful command', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [successEvent(1, 'nginx started successfully')] },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ annotationIds: string[] }>().annotationIds).toHaveLength(0);
    expect(server.repository.listAnnotations('session-1')).toHaveLength(0);
  });

  it('does not call the model when nothing fails', async () => {
    await createSession();

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [successEvent(1, 'all good')] },
    });

    expect(mock.calls).toHaveLength(0);
  });

  it('skips the classifier when a rule already knows the cause', async () => {
    await createSession();

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: {
        events: [
          failureEvent(
            1,
            'nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)',
          ),
        ],
      },
    });

    const models = mock.calls.map((call) => call.model);
    // The rule recognised the failure, so the classifier was skipped and the
    // expensive model was never needed.
    expect(models).not.toContain('provider/puku-2.7');
    expect(models).not.toContain('provider/opus-4.8');
    expect(models).toContain('provider/puku-2.8');
  });

  it('uses the cheap classifier when the rules are not decisive', async () => {
    await createSession();

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: {
        events: [failureEvent(1, 'the build broke in a way nobody has seen')],
      },
    });

    const models = mock.calls.map((call) => call.model);
    expect(models).toContain('provider/puku-2.7');
    expect(models).toContain('provider/puku-2.8');
  });

  it('accepts the events even when the mentor fails', async () => {
    await createSession();

    // A mock with no valid responses makes every model call fail validation.
    const brokenMock = new MockPukuClient({ defaultResponse: { content: 'not json' } });
    const repository = new LabRepository(':memory:');
    repository.upsertLab(nginxContainerLab);
    const brokenServer = await buildServer({
      config: testConfig,
      repository,
      ai: buildAi(brokenMock),
    });

    try {
      // The broken server has its own database, so it needs its own session.
      await brokenServer.app.inject({
        method: 'POST',
        url: '/api/sessions',
        headers: studentAuth,
        payload: {
          id: 'session-1',
          studentId: 'student-1',
          labId: nginxContainerLab.id,
          startedAt: '2025-01-01T00:00:00.000Z',
          endedAt: null,
          os: 'linux',
          shell: 'bash',
        },
      });

      const response = await brokenServer.app.inject({
        method: 'POST',
        url: '/api/sessions/session-1/events',
        headers: studentAuth,
        payload: {
          events: [
            failureEvent(
              1,
              'nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)',
            ),
          ],
        },
      });

      // The student's work is never lost because the tutor was unavailable.
      expect(response.statusCode).toBe(200);
      expect(response.json<{ accepted: number }>().accepted).toBe(1);
      expect(repository.listAnnotations('session-1')).toHaveLength(0);
    } finally {
      await brokenServer.app.close();
      repository.close();
    }
  });

  it('escalates the hint level once the same error repeats three times', async () => {
    await createSession();

    const failure = {
      events: [
        failureEvent(1, 'nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)'),
      ],
    };

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await server.app.inject({
        method: 'POST',
        url: '/api/sessions/session-1/events',
        headers: studentAuth,
        payload: {
          events: [
            {
              ...failure.events[0],
              id: `event-${attempt}`,
              seq: attempt,
            },
          ],
        },
      });
    }

    const annotations = server.repository.listAnnotations('session-1');
    expect(annotations).toHaveLength(3);
    // The first two are nudges; the third repeat earns the next level.
    expect(annotations[0]?.hintLevel).toBe(0);
    expect(annotations[1]?.hintLevel).toBe(0);
    expect(annotations[2]?.hintLevel).toBe(1);
  });
});

describe('mentor WebSocket broadcast', () => {
  it('pushes the annotation to session subscribers', async () => {
    await createSession();

    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const address = server.app.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Expected a TCP address');
    }
    const baseUrl = `ws://127.0.0.1:${address.port}/api/ws`;

    const socket = await new Promise<WebSocket>((resolve, reject) => {
      const client = new WebSocket(`${baseUrl}?token=${STUDENT_TOKEN}`);
      sockets.push(client);
      client.on('open', () => resolve(client));
      client.on('error', reject);
    });

    socket.send(JSON.stringify({ type: 'session.subscribe', sessionId: 'session-1' }));

    // Wait for the subscription acknowledgement before triggering the event.
    await waitForMessage(socket, (message) => isType(message, 'session.updated'));

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: {
        events: [
          failureEvent(
            1,
            'nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)',
          ),
        ],
      },
    });

    const message = await waitForMessage(socket, (message) =>
      isType(message, 'annotation.recorded'),
    );

    const parsed = z
      .object({
        type: z.literal('annotation.recorded'),
        sessionId: z.string(),
        annotation: z.object({ id: z.string(), kind: z.string(), hintLevel: z.number() }),
      })
      .parse(message);

    expect(parsed.sessionId).toBe('session-1');
    expect(parsed.annotation.kind).toBe('hint');
    expect(parsed.annotation.hintLevel).toBe(0);
  });
});

describe('POST /api/sessions/:id/mentor', () => {
  it('returns a hint and persists an annotation', async () => {
    await createSession();

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: {
        events: [
          failureEvent(
            1,
            'nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)',
          ),
        ],
      },
    });

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/mentor',
      headers: studentAuth,
      payload: { explicitRequest: false },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<{
      sessionId: string;
      hint: { level: string; message: string };
      hintLevel: number;
      level: string;
      annotationId: string | null;
    }>();

    expect(body.sessionId).toBe('session-1');
    expect(body.hint.level).toBe('nudge');
    expect(body.level).toBe('nudge');
    expect(body.annotationId).not.toBeNull();
  });

  it('rejects a request for an unknown session', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/nope/mentor',
      headers: studentAuth,
      payload: {},
    });

    expect(response.statusCode).toBe(404);
  });

  it('requires authentication', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/mentor',
      payload: {},
    });

    expect(response.statusCode).toBe(401);
  });

  it('lets an instructor ask for help too', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/mentor',
      headers: instructorAuth,
      payload: {},
    });

    // The session has no events yet, so there is nothing to mentor.
    expect(response.statusCode).toBe(400);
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
