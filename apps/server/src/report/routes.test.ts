import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { reportDocumentSchema } from '@lablens/shared';
import { buildServer, type LabLensServer } from '../app.js';
import { LabRepository } from '../db/repository.js';
import type { ServerConfig } from '../config.js';
import { nginxContainerLab } from '../db/seed-labs.js';
import { makeTestConfig } from '../testing/test-config.js';

/**
 * The report endpoints.
 *
 * These tests cover the API contract: that a report can be generated, that
 * it can be downloaded in each format, and that a session which refused AI
 * is never sent to a model.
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

/** Creates a session with one command in it. */
async function createSession() {
  const session = await server.app.inject({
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

  expect(session.statusCode).toBe(201);

  await server.app.inject({
    method: 'POST',
    url: '/api/sessions/session-1/events',
    headers: studentAuth,
    payload: {
      events: [
        {
          id: 'event-1',
          sessionId: 'session-1',
          seq: 1,
          timestamp: '2025-01-01T00:00:01.000Z',
          type: 'command',
          payload: { kind: 'command', command: 'docker --version' },
        },
        {
          id: 'event-2',
          sessionId: 'session-1',
          seq: 2,
          timestamp: '2025-01-01T00:00:02.000Z',
          type: 'output',
          payload: { kind: 'output', text: 'Docker version 24.0.0', stream: 'stdout' },
        },
      ],
    },
  });
}

describe('POST /api/sessions/:id/report/generate', () => {
  it('generates a report and returns the Markdown', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/report/generate',
      headers: studentAuth,
      payload: { aiAllowed: false },
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<{
      markdown: string;
      document: { steps: unknown[] };
      verificationPassed: boolean;
    }>();
    expect(body.markdown).toContain('# ');
    expect(body.markdown).toContain('## Steps');
    expect(body.document.steps.length).toBeGreaterThan(0);
    expect(body.verificationPassed).toBe(true);
  });

  it('returns 404 for a session that does not exist', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/nope/report/generate',
      headers: studentAuth,
      payload: {},
    });

    expect(response.statusCode).toBe(404);
  });

  it('requires authentication', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/report/generate',
      payload: {},
    });

    expect(response.statusCode).toBe(401);
  });
});

describe('GET /api/sessions/:id/report/document', () => {
  it('returns the report as Markdown by default', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/report/document',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/markdown');
    expect(response.body).toContain('## Steps');
  });

  it('returns the report as HTML when asked', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/report/document?format=html',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).toContain('<!DOCTYPE html>');
  });

  it('returns the structured document as JSON when asked', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/report/document?format=json',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<{ steps: unknown[]; title: string }>();
    expect(body.title.length).toBeGreaterThan(0);
    expect(body.steps.length).toBeGreaterThan(0);
  });

  it('generates the report on demand when there is not one yet', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/report/document',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    expect(server.repository.getReportDocument('session-1')).not.toBeNull();
  });

  it('returns 404 for a session that does not exist', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/nope/report/document',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(404);
  });

  /**
   * The response serializer is the contract.
   *
   * A Fastify response schema drops any property it does not declare, so a
   * document that is correct in the database can still arrive at the client
   * missing fields. The shared schema requires `session` and `lab`, and the
   * dashboard validates the response against it — so a stripped field is a
   * broken API, not a cosmetic difference. These assertions keep the
   * serializer honest.
   */
  it('keeps the session and the lab in the JSON document', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/report/document?format=json',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<{ session?: unknown; lab?: unknown }>();
    expect(body.session).toMatchObject({ id: 'session-1', studentId: 'student-1' });
    expect(body.lab).toMatchObject({ id: nginxContainerLab.id, title: nginxContainerLab.title });
  });

  it('returns a document that satisfies the shared schema', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/report/document?format=json',
      headers: studentAuth,
    });

    // The dashboard's client validates the response with this exact schema.
    const parsed = reportDocumentSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
  });
});

describe('the report and the session’s AI permission', () => {
  it('never asks a model for a session recorded with --no-ai', async () => {
    await createSession();
    server.repository.setSessionAiAllowed('session-1', false);

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/report/generate',
      headers: studentAuth,
      payload: { aiAllowed: true },
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<{
      document: { learned: { text: string; writtenByAi: boolean } };
    }>();
    expect(body.document.learned.writtenByAi).toBe(false);
    expect(body.document.learned.text).toBe('');
  });

  it('says why there is no reflection', async () => {
    await createSession();
    server.repository.setSessionAiAllowed('session-1', false);

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/report/document?format=json',
      headers: studentAuth,
    });

    const body = response.json<{ learned: { reason: string } }>();
    expect(body.learned.reason.length).toBeGreaterThan(0);
  });
});
