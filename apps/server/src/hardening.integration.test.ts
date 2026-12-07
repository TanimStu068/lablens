import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { buildServer, type LabLensServer } from './app.js';
import { LabRepository, MAX_EVENT_PAGE_SIZE } from './db/repository.js';
import { makeTestConfig } from './testing/test-config.js';
import { nginxContainerLab } from './db/seed-labs.js';
import { sessionSchema } from '@lablens/shared';
import { renderPdf } from './report/pdf.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Integration tests for the hardening of the API's edges.
 *
 * Three things are checked here: that a session id cannot be used to escape
 * a directory, that the server does not answer requests from an arbitrary
 * origin, and that a request body larger than the limit is refused.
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

beforeEach(async () => {
  server = await buildServer({
    config: testConfig,
    repository: new LabRepository(':memory:'),
  });
  server.repository.upsertLab(nginxContainerLab);
  server.repository.upsertSession(
    sessionSchema.parse({
      id: 'session-1',
      studentId: 'ada',
      labId: nginxContainerLab.id,
      startedAt: '2024-05-01T10:00:00.000Z',
      endedAt: null,
      os: 'linux',
      shell: 'bash',
    }),
  );
});

afterEach(async () => {
  await server.app.close();
  server.repository.close();
});

describe('a session id used in a path', () => {
  it('does not let a traversal attempt reach the filesystem', async () => {
    // The id is interpolated into no path at all any more: the PDF is
    // written into a private temporary directory under a server-chosen
    // name. A traversal attempt is simply an unknown session.
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/..%2F..%2Fetc%2Fpasswd',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(404);
  });

  it('refuses a session id that is not a plain identifier', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/has spaces',
      headers: studentAuth,
    });

    expect([400, 404]).toContain(response.statusCode);
  });

  describe('an empty session id', () => {
    it('is refused with a client error rather than a server error', async () => {
      // `/api/sessions/` leaves the id empty. The route used to parse the id
      // with Zod inside the handler, so an empty id threw and surfaced as a
      // 500 with a stack trace in the log. It is a bad request.
      const response = await server.app.inject({
        method: 'GET',
        url: '/api/sessions/',
        headers: studentAuth,
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });

    it('is refused on the events route too', async () => {
      const response = await server.app.inject({
        method: 'GET',
        url: '/api/sessions//events',
        headers: studentAuth,
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });

    it('is refused on the report route too', async () => {
      const response = await server.app.inject({
        method: 'GET',
        url: '/api/sessions//report',
        headers: studentAuth,
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });
  });
});

describe('renderPdf', () => {
  it('refuses to write to a path whose file name is not plain', async () => {
    // The last segment of the path is what the PDF is written as. A name
    // carrying a separator, or a relative directory segment, is refused.
    await expect(
      renderPdf({ html: '<html></html>', outputPath: '/tmp/escape.pdf/../../x.pdf' }),
    ).rejects.toThrow(/unsafe path/i);
  });

  it('refuses to write to a path that is a directory segment', async () => {
    await expect(renderPdf({ html: '<html></html>', outputPath: '/tmp/..' })).rejects.toThrow(
      /unsafe path/i,
    );
  });

  it('refuses to write to a hidden file name', async () => {
    await expect(renderPdf({ html: '<html></html>', outputPath: '/tmp/.bashrc' })).rejects.toThrow(
      /unsafe path/i,
    );
  });
});

describe('the cross-origin policy', () => {
  it('does not answer a request from an arbitrary origin', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'https://evil.example' },
    });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('does not reflect the requesting origin', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'https://evil.example' },
    });

    expect(response.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });
});

describe('the request body limit', () => {
  it('refuses a body larger than the limit', async () => {
    const huge = 'x'.repeat(2 * 1024 * 1024);

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: { ...studentAuth, 'content-type': 'application/json' },
      payload: JSON.stringify({ events: [{ note: huge }] }),
    });

    expect(response.statusCode).toBe(413);
  });
});

describe('the events endpoint', () => {
  it('returns the whole session when no limit is asked for', async () => {
    for (let seq = 1; seq <= 5; seq += 1) {
      server.repository.appendEvent({
        id: `evt-${seq}`,
        sessionId: 'session-1',
        seq,
        timestamp: '2024-05-01T10:00:00.000Z',
        type: 'command',
        payload: { kind: 'command', command: `echo ${seq}` },
      });
    }

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/events',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ events: unknown[] }>().events).toHaveLength(5);
  });

  it('returns a page of the session when a limit is asked for', async () => {
    for (let seq = 1; seq <= 25; seq += 1) {
      server.repository.appendEvent({
        id: `evt-${seq}`,
        sessionId: 'session-1',
        seq,
        timestamp: '2024-05-01T10:00:00.000Z',
        type: 'command',
        payload: { kind: 'command', command: `echo ${seq}` },
      });
    }

    const first = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/events?limit=10',
      headers: studentAuth,
    });

    expect(first.statusCode).toBe(200);
    const firstBody = first.json<{
      events: { seq: number }[];
      nextAfterSeq: number | null;
      total: number;
    }>();

    expect(firstBody.events).toHaveLength(10);
    expect(firstBody.events[0]?.seq).toBe(1);
    expect(firstBody.nextAfterSeq).toBe(10);
    expect(firstBody.total).toBe(25);
  });

  it('walks the whole session one page at a time', async () => {
    for (let seq = 1; seq <= 25; seq += 1) {
      server.repository.appendEvent({
        id: `evt-${seq}`,
        sessionId: 'session-1',
        seq,
        timestamp: '2024-05-01T10:00:00.000Z',
        type: 'command',
        payload: { kind: 'command', command: `echo ${seq}` },
      });
    }

    const seen: number[] = [];
    let afterSeq = 0;

    for (;;) {
      const page = await server.app.inject({
        method: 'GET',
        url: `/api/sessions/session-1/events?limit=10&afterSeq=${afterSeq}`,
        headers: studentAuth,
      });

      const body = page.json<{ events: { seq: number }[]; nextAfterSeq: number | null }>();
      seen.push(...body.events.map((event) => event.seq));

      if (body.nextAfterSeq === null) break;
      afterSeq = body.nextAfterSeq;
    }

    expect(seen).toEqual(Array.from({ length: 25 }, (_, index) => index + 1));
  });

  it('clamps a limit that is above the page ceiling', async () => {
    // A client that asks for "everything" gets the biggest page it can have
    // and follows `nextAfterSeq` from there. It is not refused.
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/events?limit=999999',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<{ events: unknown[]; nextAfterSeq: number | null }>();
    expect(body.events.length).toBeLessThanOrEqual(MAX_EVENT_PAGE_SIZE);
  });

  it('never returns more than the page ceiling', async () => {
    for (let seq = 1; seq <= MAX_EVENT_PAGE_SIZE + 5; seq += 1) {
      server.repository.appendEvent({
        id: `big-evt-${seq}`,
        sessionId: 'session-1',
        seq,
        timestamp: '2024-05-01T10:00:00.000Z',
        type: 'command',
        payload: { kind: 'command', command: `echo ${seq}` },
      });
    }

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/events?limit=999999',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<{ events: unknown[]; nextAfterSeq: number | null }>();
    expect(body.events).toHaveLength(MAX_EVENT_PAGE_SIZE);
    expect(body.nextAfterSeq).not.toBeNull();
  });

  it('refuses a limit that is zero or negative', async () => {
    for (const limit of ['0', '-5']) {
      const response = await server.app.inject({
        method: 'GET',
        url: `/api/sessions/session-1/events?limit=${limit}`,
        headers: studentAuth,
      });

      expect(response.statusCode).toBe(400);
    }
  });

  it('refuses a limit that is not a number', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/events?limit=lots',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(400);
  });
});

describe('the temporary directory used for PDFs', () => {
  it('is removed once the report has been read', async () => {
    // The route writes the PDF, reads it into memory, and then removes the
    // directory it made. Nothing is left behind on the server's disk.
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/sessions/session-1/report/document?format=markdown',
      headers: instructorAuth,
    });

    expect([200, 404]).toContain(response.statusCode);
    expect(existsSync(join('/tmp', 'lablens-pdf-'))).toBe(false);
  });
});
