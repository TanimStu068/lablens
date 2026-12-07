import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { buildServer, type LabLensServer } from './app.js';
import { LabRepository } from './db/repository.js';
import { makeTestConfig } from './testing/test-config.js';
import { nginxContainerLab } from './db/seed-labs.js';
import { sessionSchema, type Session } from '@lablens/shared';

/**
 * Integration tests for object-level authorization.
 *
 * The question these answer is simple: can one student read another
 * student's transcript? Before the ownership check, the answer was yes for
 * every student-accessible route, because the role was the only thing
 * checked.
 */

const STUDENT_TOKEN = 'student-token-for-tests';
const INSTRUCTOR_TOKEN = 'instructor-token-for-tests';

const testConfig = makeTestConfig({
  studentToken: STUDENT_TOKEN,
  instructorToken: INSTRUCTOR_TOKEN,
  port: 4317,
});

const studentAuth = { authorization: `Bearer ${STUDENT_TOKEN}` };
const instructorAuth = { authorization: `Bearer ${INSTRUCTOR_TOKEN}` };

let server: LabLensServer;

function makeSession(overrides: Partial<Session> = {}): Session {
  return sessionSchema.parse({
    id: 'session-1',
    studentId: 'ada',
    labId: nginxContainerLab.id,
    startedAt: '2024-05-01T10:00:00.000Z',
    endedAt: null,
    os: 'linux',
    shell: 'bash',
    ...overrides,
  });
}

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

describe('a student reading a session', () => {
  it('is refused a session that belongs to another student', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-ada', studentId: 'ada' }));

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-ada',
      headers: { ...studentAuth, 'x-lablens-student-id': 'bob' },
    });

    expect(response.statusCode).toBe(403);
  });

  it('is allowed a session that belongs to them', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-ada', studentId: 'ada' }));

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-ada',
      headers: { ...studentAuth, 'x-lablens-student-id': 'ada' },
    });

    expect(response.statusCode).toBe(200);
  });

  it('is refused another student’s events', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-ada', studentId: 'ada' }));

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-ada/events',
      headers: { ...studentAuth, 'x-lablens-student-id': 'bob' },
    });

    expect(response.statusCode).toBe(403);
  });

  it('is refused another student’s annotations', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-ada', studentId: 'ada' }));

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-ada/annotations',
      headers: { ...studentAuth, 'x-lablens-student-id': 'bob' },
    });

    expect(response.statusCode).toBe(403);
  });

  it('is refused another student’s mentor hints', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-ada', studentId: 'ada' }));

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-ada/mentor',
      headers: { ...studentAuth, 'x-lablens-student-id': 'bob' },
      payload: { question: 'why?' },
    });

    expect(response.statusCode).toBe(403);
  });

  it('is refused another student’s drift analysis', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-ada', studentId: 'ada' }));

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-ada/drift',
      headers: { ...studentAuth, 'x-lablens-student-id': 'bob' },
    });

    expect(response.statusCode, response.body).toBe(403);
  });
});

describe('the instructor', () => {
  it('may read any student’s session', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-ada', studentId: 'ada' }));

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-ada',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(200);
  });

  it('may read any student’s events', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-ada', studentId: 'ada' }));

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-ada/events',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(200);
  });
});

describe('the claim on a session', () => {
  it('is taken by the first identity that writes events to it', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-1', studentId: 'ada' }));

    const first = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: { ...studentAuth, 'x-lablens-student-id': 'ada' },
      payload: {
        events: [
          {
            id: 'evt-1',
            sessionId: 'session-1',
            seq: 1,
            timestamp: '2024-05-01T10:00:00.000Z',
            type: 'command',
            payload: { kind: 'command', command: 'ls' },
          },
        ],
      },
    });

    expect(first.statusCode).toBe(200);
    expect(server.repository.getSessionOwner('session-1')).toBe('ada');
  });

  it('refuses a second identity that tries to take the session over', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-1', studentId: 'ada' }));
    server.repository.setSessionOwner('session-1', 'ada');

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: { ...studentAuth, 'x-lablens-student-id': 'bob' },
      payload: {
        events: [
          {
            id: 'evt-2',
            sessionId: 'session-1',
            seq: 2,
            timestamp: '2024-05-01T10:00:01.000Z',
            type: 'command',
            payload: { kind: 'command', command: 'rm -rf /' },
          },
        ],
      },
    });

    expect(response.statusCode).toBe(403);
    expect(server.repository.getSessionOwner('session-1')).toBe('ada');
  });
});

describe('a student with no identity', () => {
  it('may read a session nobody has claimed', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-1', studentId: 'ada' }));

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
  });

  it('is refused a session that another student has claimed', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-1', studentId: 'ada' }));
    server.repository.setSessionOwner('session-1', 'ada');

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(403);
  });
});

describe('a malformed identity', () => {
  it('is treated as no identity, not as a way in', async () => {
    server.repository.upsertSession(makeSession({ id: 'session-1', studentId: 'ada' }));
    server.repository.setSessionOwner('session-1', 'ada');

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1',
      headers: { ...studentAuth, 'x-lablens-student-id': '../root' },
    });

    expect(response.statusCode).toBe(403);
  });
});
