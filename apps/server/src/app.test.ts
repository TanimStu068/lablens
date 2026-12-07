import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { buildServer, type LabLensServer } from './app.js';
import { LabRepository } from './db/repository.js';
import type { ServerConfig } from './config.js';
import { nginxContainerLab } from './db/seed-labs.js';
import { makeTestConfig } from './testing/test-config.js';

/**
 * Integration tests for the REST API.
 *
 * Every test runs against an in-memory SQLite database, so the suite is fast
 * and leaves nothing on disk.
 */

const STUDENT_TOKEN = 'test-student-token';
const INSTRUCTOR_TOKEN = 'test-instructor-token';

const testConfig: ServerConfig = makeTestConfig({
  studentToken: STUDENT_TOKEN,
  instructorToken: INSTRUCTOR_TOKEN,
  port: 4317,
});

const studentAuth = { authorization: `Bearer ${STUDENT_TOKEN}` };
const instructorAuth = { authorization: `Bearer ${INSTRUCTOR_TOKEN}` };

let server: LabLensServer;

beforeEach(async () => {
  server = await buildServer({
    config: testConfig,
    repository: new LabRepository(':memory:'),
  });
  // Sessions reference a lab, and the lab foreign key is enforced.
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

function makeEvent(seq: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `event-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: '2025-01-01T00:00:01.000Z',
    type: 'command',
    payload: { kind: 'command', command: `echo ${seq}` },
    ...overrides,
  };
}

async function createSession(overrides: Record<string, unknown> = {}) {
  return server.app.inject({
    method: 'POST',
    url: '/api/sessions',
    headers: studentAuth,
    payload: makeSession(overrides),
  });
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

describe('authentication', () => {
  it('rejects a request with no Authorization header', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/api/labs' });
    expect(response.statusCode).toBe(401);
  });

  it('rejects a malformed Authorization header', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/labs',
      headers: { authorization: 'Basic abc123' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rejects an unknown token', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/labs',
      headers: { authorization: 'Bearer wrong-token' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('never echoes the token back in the error body', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/labs',
      headers: { authorization: 'Bearer super-secret-value' },
    });
    expect(response.body).not.toContain('super-secret-value');
  });

  it('accepts the student token', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/labs',
      headers: studentAuth,
    });
    expect(response.statusCode).toBe(200);
  });

  it('accepts the instructor token', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/labs',
      headers: instructorAuth,
    });
    expect(response.statusCode).toBe(200);
  });

  it('leaves the health check open', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Role authorisation
// ---------------------------------------------------------------------------

describe('role authorisation', () => {
  it('lets a student create a session', async () => {
    const response = await createSession();
    expect(response.statusCode).toBe(201);
  });

  it('forbids a student from creating a lab', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/labs',
      headers: studentAuth,
      payload: nginxContainerLab,
    });
    expect(response.statusCode).toBe(403);
  });

  it('lets an instructor create a lab', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/labs',
      headers: instructorAuth,
      payload: nginxContainerLab,
    });
    expect(response.statusCode).toBe(201);
  });
});

// ---------------------------------------------------------------------------
// POST /sessions
// ---------------------------------------------------------------------------

describe('POST /sessions', () => {
  it('creates a session and returns it', async () => {
    const response = await createSession();

    expect(response.statusCode).toBe(201);
    const body = z
      .object({ id: z.string(), studentId: z.string(), labId: z.string() })
      .parse(response.json());
    expect(body.id).toBe('session-1');
    expect(body.studentId).toBe('student-1');
  });

  it('rejects a session with a missing field', async () => {
    const { labId: _labId, ...incomplete } = makeSession();
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: studentAuth,
      payload: incomplete,
    });
    expect(response.statusCode).toBe(400);
  });

  it('rejects a session with an invalid os', async () => {
    const response = await createSession({ os: 'plan9' });
    expect(response.statusCode).toBe(400);
  });

  it('rejects a session with a non-ISO timestamp', async () => {
    const response = await createSession({ startedAt: 'yesterday' });
    expect(response.statusCode).toBe(400);
  });

  it('rejects a session referencing an unknown lab', async () => {
    const response = await createSession({ labId: 'no-such-lab' });
    expect(response.statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// GET /sessions
// ---------------------------------------------------------------------------

describe('GET /sessions', () => {
  it('returns an empty list when no filter is given', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ sessions: [] });
  });

  it('filters by student id', async () => {
    await createSession();
    await createSession({ id: 'session-2', startedAt: '2025-02-01T00:00:00.000Z' });

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions?studentId=student-1',
      headers: studentAuth,
    });

    const body = z.object({ sessions: z.array(z.unknown()) }).parse(response.json());
    expect(body.sessions).toHaveLength(2);
  });

  it('filters by lab id', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'GET',
      url: `/api/sessions?labId=${nginxContainerLab.id}`,
      headers: studentAuth,
    });

    const body = z.object({ sessions: z.array(z.unknown()) }).parse(response.json());
    expect(body.sessions).toHaveLength(1);
  });

  it('returns nothing for a student id with no sessions', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions?studentId=nobody',
      headers: studentAuth,
    });

    expect(response.json()).toEqual({ sessions: [] });
  });
});

// ---------------------------------------------------------------------------
// GET /sessions/:id
// ---------------------------------------------------------------------------

describe('GET /sessions/:id', () => {
  it('returns the session', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: 'session-1' });
  });

  it('returns 404 for an unknown session', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/missing',
      headers: studentAuth,
    });
    expect(response.statusCode).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// POST /sessions/:id/events
// ---------------------------------------------------------------------------

describe('POST /sessions/:id/events', () => {
  beforeEach(async () => {
    await createSession();
  });

  it('accepts a batch of events', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [makeEvent(1), makeEvent(2), makeEvent(3)] },
    });

    expect(response.statusCode).toBe(200);
    const body = z
      .object({ accepted: z.number(), duplicates: z.number(), eventIds: z.array(z.string()) })
      .parse(response.json());
    expect(body.accepted).toBe(3);
    expect(body.duplicates).toBe(0);
    expect(body.eventIds).toHaveLength(3);
  });

  it('is idempotent — re-posting the same batch inserts nothing new', async () => {
    const payload = { events: [makeEvent(1), makeEvent(2)] };

    const first = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload,
    });
    const second = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload,
    });

    const firstBody = z
      .object({ accepted: z.number(), duplicates: z.number(), eventIds: z.array(z.string()) })
      .parse(first.json());
    const secondBody = z
      .object({ accepted: z.number(), duplicates: z.number(), eventIds: z.array(z.string()) })
      .parse(second.json());

    expect(firstBody.accepted).toBe(2);
    expect(secondBody.accepted).toBe(0);
    expect(secondBody.duplicates).toBe(2);
  });

  it('accepts a partially overlapping batch', async () => {
    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [makeEvent(1), makeEvent(2)] },
    });

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [makeEvent(2), makeEvent(3)] },
    });

    const body = z.object({ accepted: z.number(), duplicates: z.number() }).parse(response.json());
    expect(body.accepted).toBe(1);
    expect(body.duplicates).toBe(1);
  });

  it('stores the events so they can be read back in order', async () => {
    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [makeEvent(2), makeEvent(1)] },
    });

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
    });

    const body = z
      .object({ events: z.array(z.object({ seq: z.number() })) })
      .parse(response.json());
    expect(body.events.map((event) => event.seq)).toEqual([1, 2]);
  });

  it('rejects an event belonging to a different session', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [makeEvent(1, { sessionId: 'session-2' })] },
    });
    expect(response.statusCode).toBe(400);
  });

  it('rejects an empty batch', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [] },
    });
    expect(response.statusCode).toBe(400);
  });

  it('rejects a malformed event', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [{ id: 'x', seq: 0 }] },
    });
    expect(response.statusCode).toBe(400);
  });

  it('applies nothing when one event in the batch is invalid', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: { events: [makeEvent(1), { id: 'bad', sessionId: 'session-1', seq: 2 }] },
    });

    expect(response.statusCode).toBe(400);

    const list = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
    });
    const listBody = z.object({ events: z.array(z.unknown()) }).parse(list.json());
    expect(listBody.events).toHaveLength(0);
  });

  it('returns 404 for an unknown session', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/missing/events',
      headers: studentAuth,
      payload: { events: [makeEvent(1)] },
    });
    expect(response.statusCode).toBe(404);
  });

  it('accepts annotations alongside events', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: {
        events: [makeEvent(1)],
        annotations: [
          {
            id: 'annotation-1',
            sessionId: 'session-1',
            eventSeq: 1,
            kind: 'hint',
            severity: 'low',
            message: 'Consider adding a tag.',
            hintLevel: 1,
          },
        ],
      },
    });

    expect(response.statusCode).toBe(200);
    const body = z.object({ annotationIds: z.array(z.string()) }).parse(response.json());
    expect(body.annotationIds).toEqual(['annotation-1']);
  });

  it('rejects an annotation belonging to a different session', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
      payload: {
        events: [makeEvent(1)],
        annotations: [
          {
            id: 'annotation-1',
            sessionId: 'session-2',
            eventSeq: 1,
            kind: 'hint',
            severity: 'low',
            message: 'x',
            hintLevel: 1,
          },
        ],
      },
    });
    expect(response.statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// GET /sessions/:id/events
// ---------------------------------------------------------------------------

describe('GET /sessions/:id/events', () => {
  it('returns an empty list for a session with no events', async () => {
    await createSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ events: [] });
  });

  it('returns 404 for an unknown session', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/missing/events',
      headers: studentAuth,
    });
    expect(response.statusCode).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Labs
// ---------------------------------------------------------------------------

describe('labs', () => {
  it('lists labs', async () => {
    await server.app.inject({
      method: 'POST',
      url: '/api/labs',
      headers: instructorAuth,
      payload: nginxContainerLab,
    });

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/labs',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = z.object({ labs: z.array(z.unknown()) }).parse(response.json());
    expect(body.labs).toHaveLength(1);
  });

  it('creates a lab', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/labs',
      headers: instructorAuth,
      payload: nginxContainerLab,
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ id: nginxContainerLab.id });
  });

  it('rejects a lab with no steps', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/labs',
      headers: instructorAuth,
      payload: { id: 'x', title: 't', description: 'd', steps: 'not-an-array' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('gets a single lab', async () => {
    await server.app.inject({
      method: 'POST',
      url: '/api/labs',
      headers: instructorAuth,
      payload: nginxContainerLab,
    });

    const response = await server.app.inject({
      method: 'GET',
      url: `/api/labs/${nginxContainerLab.id}`,
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = z.object({ steps: z.array(z.unknown()) }).parse(response.json());
    expect(body.steps).toHaveLength(6);
  });

  it('returns 404 for an unknown lab', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/labs/nope',
      headers: studentAuth,
    });
    expect(response.statusCode).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

describe('rate limiting', () => {
  it('returns 429 once the limit is exceeded', async () => {
    const limited = await buildServer({
      config: { ...testConfig, rateLimitMax: 3, rateLimitWindowMs: 60_000 },
      repository: new LabRepository(':memory:'),
    });

    const statuses: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      const response = await limited.app.inject({
        method: 'GET',
        url: '/api/labs',
        headers: studentAuth,
      });
      statuses.push(response.statusCode);
    }

    expect(statuses).toContain(429);
    await limited.app.close();
    limited.repository.close();
  });

  it('does not rate-limit the health check', async () => {
    const limited = await buildServer({
      config: { ...testConfig, rateLimitMax: 1, rateLimitWindowMs: 60_000 },
      repository: new LabRepository(':memory:'),
    });

    for (let index = 0; index < 5; index += 1) {
      const response = await limited.app.inject({ method: 'GET', url: '/api/health' });
      expect(response.statusCode).toBe(200);
    }

    await limited.app.close();
    limited.repository.close();
  });
});

// ---------------------------------------------------------------------------
// OpenAPI
// ---------------------------------------------------------------------------

describe('OpenAPI documentation', () => {
  it('exposes a valid OpenAPI document', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/api/json' });
    expect(response.statusCode).toBe(200);

    const spec = z
      .object({
        openapi: z.string(),
        info: z.object({ title: z.string(), version: z.string() }),
        paths: z.record(z.string(), z.unknown()),
      })
      .parse(response.json());

    expect(spec.openapi).toMatch(/^3\./);
    expect(spec.info.title).toBe('LabLens API');
  });

  it('documents every required endpoint', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/api/json' });
    const spec = z.object({ paths: z.record(z.string(), z.unknown()) }).parse(response.json());

    for (const path of [
      '/api/sessions',
      '/api/sessions/{id}',
      '/api/sessions/{id}/events',
      '/api/labs',
    ]) {
      expect(Object.keys(spec.paths)).toContain(path);
    }
  });

  it('serves the Swagger UI', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/docs/' });
    expect(response.statusCode).toBe(200);
  });
});
