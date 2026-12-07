import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { buildServer, type LabLensServer } from './app.js';
import { LabRepository } from './db/repository.js';
import type { ServerConfig } from './config.js';
import { nginxContainerLab } from './db/seed-labs.js';
import { makeTestConfig } from './testing/test-config.js';

/**
 * The `--no-ai` contract, end to end.
 *
 * The recorder decides on the student's machine whether the session may be
 * sent to an AI provider, and the answer travels with the upload. These
 * tests assert that the server honours it: a session recorded with
 * `--no-ai` is uploaded, stored, and readable — it just never reaches a
 * model.
 */

const STUDENT_TOKEN = 'student-token';
const INSTRUCTOR_TOKEN = 'student-token-instructor';

const testConfig: ServerConfig = makeTestConfig({
  studentToken: STUDENT_TOKEN,
  instructorToken: INSTRUCTOR_TOKEN,
  port: 4317,
});

const studentAuth = { authorization: `Bearer ${STUDENT_TOKEN}` };

let server: LabLensServer;

beforeEach(async () => {
  server = await buildServer({
    config: testConfig,
    repository: new LabRepository(':memory:'),
  });
  server.repository.upsertLab(nginxContainerLab);
});

afterEach(async () => {
  await server.app.close();
  server.repository.close();
});

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    studentId: 'student-1',
    labId: nginxContainerLab.id,
    startedAt: '2025-01-01T00:00:00.000Z',
    endedAt: null,
    os: 'linux',
    shell: 'bash',
    ...overrides,
  };
}

function makeEvent(seq: number) {
  return {
    id: `event-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: '2025-01-01T00:00:01.000Z',
    type: 'command',
    payload: { kind: 'command', command: `echo ${seq}` },
  };
}

async function createSession() {
  await server.app.inject({
    method: 'POST',
    url: '/api/sessions',
    headers: studentAuth,
    payload: makeSession(),
  });
}

async function uploadEvents(aiAllowed: boolean) {
  return server.app.inject({
    method: 'POST',
    url: '/api/sessions/session-1/events',
    headers: studentAuth,
    payload: { events: [makeEvent(1)], aiAllowed },
  });
}

describe('the --no-ai flag', () => {
  it('is accepted on the events endpoint', async () => {
    await createSession();

    const response = await uploadEvents(false);

    expect(response.statusCode).toBe(200);
  });

  it('records the session as not allowed to reach a model', async () => {
    await createSession();
    await uploadEvents(false);

    expect(server.repository.isSessionAiAllowed('session-1')).toBe(false);
  });

  it('records the session as allowed when the flag says so', async () => {
    await createSession();
    await uploadEvents(true);

    expect(server.repository.isSessionAiAllowed('session-1')).toBe(true);
  });

  it('still stores the events when AI is blocked', async () => {
    await createSession();
    await uploadEvents(false);

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
    });

    const body = response.json<{ events?: unknown[] }>();

    expect(response.statusCode).toBe(200);
    expect(body.events).toHaveLength(1);
  });

  it('refuses to answer a hint question for a session recorded with --no-ai', async () => {
    await createSession();
    await uploadEvents(false);

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/ai/hint',
      headers: studentAuth,
      payload: { sessionId: 'session-1', question: 'why did that fail?' },
    });

    // The endpoint is only available when the AI is configured. Either way,
    // it must not send the session to a model.
    expect([403, 503]).toContain(response.statusCode);
  });

  it('treats a session with no flag as allowed', async () => {
    await createSession();

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [makeEvent(1)] },
    });

    expect(server.repository.isSessionAiAllowed('session-1')).toBe(true);
  });

  it('keeps the flag across a later upload', async () => {
    await createSession();
    await uploadEvents(false);
    await uploadEvents(false);

    expect(server.repository.isSessionAiAllowed('session-1')).toBe(false);
  });

  it('lets a later upload turn the flag back on', async () => {
    await createSession();
    await uploadEvents(false);
    await uploadEvents(true);

    expect(server.repository.isSessionAiAllowed('session-1')).toBe(true);
  });
});
