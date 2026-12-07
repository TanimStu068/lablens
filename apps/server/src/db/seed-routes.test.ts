import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { buildServer, type LabLensServer } from '../app.js';
import { LabRepository } from '../db/repository.js';
import type { ServerConfig } from '../config.js';
import type { SeedResponse } from '../db/seed-routes.js';
import { makeTestConfig } from '../testing/test-config.js';

/**
 * The demo seed route.
 *
 * The seed route writes to the database, so it is instructor-only. The tests
 * here check that a student cannot reach it, that an instructor can, and
 * that seeding twice leaves the same state — because the command is meant to
 * be safe to run against a database that already has data.
 */

const STUDENT_TOKEN = 'student-token-for-tests';
const INSTRUCTOR_TOKEN = 'instructor-token-for-tests';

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
});

afterEach(async () => {
  await server.app.close();
  server.repository.close();
});

describe('POST /api/seed/demo', () => {
  it('refuses a student', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/seed/demo',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(403);
  });

  it('refuses a request with no token', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/seed/demo',
    });

    expect(response.statusCode).toBe(401);
  });

  it('seeds the demo classroom for an instructor', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/seed/demo',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<SeedResponse>();

    expect(body.labIds).toContain('deploy-container-behind-nginx');
    expect(body.demoSessionId).not.toBe('');
    expect(body.demoStudentId).not.toBe('');
    expect(body.classroomSessionIds.length).toBeGreaterThan(0);
    expect(body.databasePath).toBe(':memory:');
  });

  it('leaves the sessions in the database', async () => {
    await server.app.inject({
      method: 'POST',
      url: '/api/seed/demo',
      headers: instructorAuth,
    });

    const sessions = server.repository.listAllSessions();
    expect(sessions.length).toBeGreaterThan(1);

    const demo = sessions.find((session) => session.studentId === 'ada');
    expect(demo).toBeDefined();
  });

  it('is idempotent', async () => {
    const first = await server.app.inject({
      method: 'POST',
      url: '/api/seed/demo',
      headers: instructorAuth,
    });
    const afterFirst = server.repository.listAllSessions().length;

    const second = await server.app.inject({
      method: 'POST',
      url: '/api/seed/demo',
      headers: instructorAuth,
    });
    const afterSecond = server.repository.listAllSessions().length;

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(afterSecond).toBe(afterFirst);

    const firstBody = first.json<SeedResponse>();
    const secondBody = second.json<SeedResponse>();
    expect(secondBody.classroomSessionIds).toEqual(firstBody.classroomSessionIds);
  });
});
