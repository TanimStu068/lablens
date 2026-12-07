import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { eventSchema, sessionSchema, type Event, type Session } from '@lablens/shared';
import { aiConfigSchema, InMemoryUsageStore, MockPukuClient } from '@lablens/ai';
import { buildServer, type LabLensServer } from '../app.js';
import { LabRepository } from '../db/repository.js';
import type { ServerConfig } from '../config.js';
import { nginxContainerLab } from '../db/seed-labs.js';
import { createAiService, type AiService } from '../ai/service.js';
import { makeTestConfig } from '../testing/test-config.js';

/**
 * The instructor analytics.
 *
 * The analytics are the numbers an instructor acts on, so the tests here are
 * about the numbers being right and about the routes being gated: a student
 * must not be able to read the class.
 */

const STUDENT_TOKEN = 'student-token';
const INSTRUCTOR_TOKEN = 'instructor-token';

const testConfig: ServerConfig = makeTestConfig({
  studentToken: STUDENT_TOKEN,
  instructorToken: INSTRUCTOR_TOKEN,
  port: 4317,
});

const studentAuth = { authorization: `Bearer ${STUDENT_TOKEN}` };
const instructorAuth = { authorization: `Bearer ${INSTRUCTOR_TOKEN}` };

/** The AI configuration the mock model answers under. */
const aiConfig = aiConfigSchema.parse({
  apiKey: '[REDACTED]',
  routing: {
    classify_event: 'puku-2.7',
    generate_hint: 'puku-2.8',
    root_cause: 'opus-4.8',
    drift_analysis: 'puku-2.8',
    mistake_clustering: 'puku-2.8',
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

beforeEach(async () => {
  mock = new MockPukuClient({
    responses: {
      'provider/puku-2.8': {
        // The mock cannot know the mechanical cluster id, so it answers with
        // a suggestion for every cluster it is asked about. The service maps
        // the suggestions back onto the clusters by id.
        content: JSON.stringify({
          clusters: [
            {
              clusterId: '*',
              title: 'Forgets the detached flag',
              description: 'The container is started in the foreground.',
              suggestion: 'Name the -d flag in the step instructions.',
            },
          ],
        }),
      },
    },
  });

  server = await buildServer({
    config: testConfig,
    repository: new LabRepository(':memory:'),
    ai: buildAi(mock),
  });
  server.repository.upsertLab(nginxContainerLab);
});

afterEach(async () => {
  await server.app.close();
  server.repository.close();
});

const START = Date.parse('2025-01-01T00:00:00.000Z');

/** Builds a timestamp offset from the start. */
function at(offsetMs: number): string {
  return new Date(START + offsetMs).toISOString();
}

/** Builds a session. */
function makeSession(overrides: Partial<Session> = {}): Session {
  return sessionSchema.parse({
    id: 'session-1',
    studentId: 'ada',
    labId: nginxContainerLab.id,
    startedAt: at(0),
    endedAt: at(120_000),
    os: 'linux',
    shell: 'bash',
    ...overrides,
  });
}

/** Builds a command event. */
function command(seq: number, offsetMs: number, text: string, sessionId = 'session-1'): Event {
  return eventSchema.parse({
    id: `evt-${sessionId}-${seq}`,
    sessionId,
    seq,
    timestamp: at(offsetMs),
    type: 'command',
    payload: { kind: 'command', command: text },
  });
}

/** Builds an output event. */
function output(seq: number, offsetMs: number, text: string, sessionId = 'session-1'): Event {
  return eventSchema.parse({
    id: `evt-${sessionId}-${seq}`,
    sessionId,
    seq,
    timestamp: at(offsetMs),
    type: 'output',
    payload: { kind: 'output', text, stream: 'stderr' },
  });
}

/** Builds an exit event. */
function exit(seq: number, offsetMs: number, exitCode: number, sessionId = 'session-1'): Event {
  return eventSchema.parse({
    id: `evt-${sessionId}-${seq}`,
    sessionId,
    seq,
    timestamp: at(offsetMs),
    type: 'exit',
    payload: { kind: 'exit', exitCode, signal: null },
  });
}

/** Adds a session with a failing build. */
function addFailingSession(overrides: Partial<Session> = {}): void {
  const session = makeSession(overrides);
  server.repository.upsertSession(session);
  server.repository.appendEventsBatch(session.id, [
    command(1, 0, 'cat > Dockerfile <<EOF\nFROM node:20-alpine\nEOF', session.id),
    exit(2, 5_000, 0, session.id),
    command(3, 10_000, 'docker build -t lablens/app:1.0 .', session.id),
    output(4, 20_000, 'ERROR: failed to solve: process "npm ci" did not complete', session.id),
    exit(5, 21_000, 1, session.id),
  ]);
}

describe('GET /api/instructor/overview', () => {
  it('lists the sessions with a needs-help score', async () => {
    addFailingSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/overview',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<{
      summary: { sessionCount: number; studentCount: number; needsHelpCount: number };
      sessions: { needsHelp: { score: number; level: string } }[];
    }>();

    expect(body.summary.sessionCount).toBe(1);
    expect(body.summary.studentCount).toBe(1);
    expect(body.sessions[0]?.needsHelp.score).toBeGreaterThan(0);
  });

  it('puts the students who are in trouble first', async () => {
    addFailingSession({ id: 'session-1', studentId: 'ada' });
    addFailingSession({ id: 'session-2', studentId: 'bob' });

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/overview',
      headers: instructorAuth,
    });

    const body = response.json<{ sessions: { needsHelp: { score: number } }[] }>();
    const scores = body.sessions.map((session) => session.needsHelp.score);

    expect(scores).toEqual([...scores].sort((left, right) => right - left));
  });

  it('refuses a student', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/overview',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(403);
  });

  it('requires authentication', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/overview',
    });

    expect(response.statusCode).toBe(401);
  });

  it('filters by lab', async () => {
    addFailingSession();
    server.repository.upsertLab({
      ...nginxContainerLab,
      id: 'another-lab',
      title: 'Another lab',
    });
    server.repository.upsertSession(makeSession({ id: 'session-other', labId: 'another-lab' }));

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/overview?labId=another-lab',
      headers: instructorAuth,
    });

    const body = response.json<{ sessions: { session: { id: string } }[] }>();
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0]?.session.id).toBe('session-other');
  });

  it('filters by date range', async () => {
    addFailingSession();

    const inside = await server.app.inject({
      method: 'GET',
      url: `/api/instructor/overview?from=${encodeURIComponent(at(-1000))}&to=${encodeURIComponent(at(1000))}`,
      headers: instructorAuth,
    });
    expect(inside.json<{ summary: { sessionCount: number } }>().summary.sessionCount).toBe(1);

    const outside = await server.app.inject({
      method: 'GET',
      url: `/api/instructor/overview?from=${encodeURIComponent(at(10_000))}`,
      headers: instructorAuth,
    });
    expect(outside.json<{ summary: { sessionCount: number } }>().summary.sessionCount).toBe(0);
  });
});

describe('GET /api/instructor/labs/:id/analytics', () => {
  it('builds a funnel for the lab steps', async () => {
    addFailingSession();

    const response = await server.app.inject({
      method: 'GET',
      url: `/api/instructor/labs/${nginxContainerLab.id}/analytics`,
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<{
      funnel: { stepId: string; started: number; completed: number; dropOffRate: number }[];
      errorPatterns: { occurrences: number }[];
      hintUsage: { level: number; count: number }[];
      summary: { sessionCount: number };
    }>();

    expect(body.funnel).toHaveLength(nginxContainerLab.steps.length);
    expect(body.summary.sessionCount).toBe(1);
    // The failing build is an error pattern.
    expect(body.errorPatterns.length).toBeGreaterThan(0);
    // The hint levels are always reported, even at zero.
    expect(body.hintUsage).toHaveLength(4);
  });

  it('reports the drop-off rate of a step', async () => {
    addFailingSession();

    const response = await server.app.inject({
      method: 'GET',
      url: `/api/instructor/labs/${nginxContainerLab.id}/analytics`,
      headers: instructorAuth,
    });

    const body = response.json<{
      funnel: { stepId: string; started: number; completed: number; dropOffRate: number }[];
    }>();

    for (const entry of body.funnel) {
      expect(entry.dropOffRate).toBeGreaterThanOrEqual(0);
      expect(entry.dropOffRate).toBeLessThanOrEqual(1);
    }
  });

  it('returns 404 for a lab that does not exist', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/labs/nope/analytics',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(404);
  });

  it('refuses a student', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: `/api/instructor/labs/${nginxContainerLab.id}/analytics`,
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(403);
  });
});

describe('GET /api/instructor/students/:studentId', () => {
  it('summarises the student', async () => {
    addFailingSession();

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/students/ada',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<{
      studentId: string;
      sessions: unknown[];
      summary: { sessionCount: number; totalErrorCount: number };
    }>();

    expect(body.studentId).toBe('ada');
    expect(body.summary.sessionCount).toBe(1);
    expect(body.summary.totalErrorCount).toBe(1);
  });

  it('returns 404 for a student with no sessions', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/students/nobody',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(404);
  });

  it('refuses a student', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/students/ada',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(403);
  });
});

describe('GET /api/instructor/labs/:id/mistakes', () => {
  it('clusters the mistakes and writes the suggestions a model gives', async () => {
    addFailingSession();

    const response = await server.app.inject({
      method: 'GET',
      url: `/api/instructor/labs/${nginxContainerLab.id}/mistakes`,
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(200);

    const body = response.json<{
      clusters: {
        clusterId: string;
        occurrences: number;
        description: string;
        suggestion: string;
        suggestionWrittenByAi: boolean;
      }[];
      clusterCount: number;
      modelUsed: boolean;
      modelReason: string | null;
    }>();

    expect(body.clusterCount).toBeGreaterThan(0);
    expect(body.clusters[0]?.occurrences).toBe(1);
    expect(body.clusters[0]?.description).toContain('docker build');

    // The clusters are computed mechanically; only the suggestions come from
    // the model.
    expect(body.modelUsed).toBe(true);
    expect(body.modelReason).toBeNull();

    const written = body.clusters.filter((cluster) => cluster.suggestionWrittenByAi);
    expect(written.length).toBeGreaterThan(0);
    expect(written[0]?.suggestion).toContain('the -d flag');
  });

  it('still reports the clusters when no model is configured', async () => {
    // A server with no AI service at all: the clusters must still be there,
    // and the report must say the suggestions are missing rather than
    // pretending they are complete.
    const plain = await buildServer({
      config: testConfig,
      repository: new LabRepository(':memory:'),
    });
    plain.repository.upsertLab(nginxContainerLab);

    try {
      plain.repository.upsertSession(makeSession());
      plain.repository.appendEventsBatch('session-1', [
        command(1, 0, 'docker build -t lablens/app:1.0 .'),
        output(2, 1_000, 'error: cannot find package'),
        exit(3, 2_000, 1),
      ]);

      const response = await plain.app.inject({
        method: 'GET',
        url: `/api/instructor/labs/${nginxContainerLab.id}/mistakes`,
        headers: instructorAuth,
      });

      expect(response.statusCode).toBe(200);

      const body = response.json<{
        clusters: { clusterId: string; suggestion: string }[];
        clusterCount: number;
        modelUsed: boolean;
        modelReason: string | null;
      }>();

      expect(body.clusterCount).toBeGreaterThan(0);
      expect(body.modelUsed).toBe(false);
      expect(body.modelReason).toContain('not configured');
    } finally {
      await plain.app.close();
      plain.repository.close();
    }
  });

  it('refuses a student', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: `/api/instructor/labs/${nginxContainerLab.id}/mistakes`,
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(403);
  });
});

describe('POST /api/sessions/:id/help-request', () => {
  it('records a request from a student', async () => {
    addFailingSession();

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/help-request',
      headers: studentAuth,
      payload: { note: 'I cannot get the image to build.' },
    });

    expect(response.statusCode).toBe(201);

    const body = response.json<{
      sessionId: string;
      studentId: string;
      note: string;
      acknowledgedAt: string | null;
    }>();

    expect(body.sessionId).toBe('session-1');
    expect(body.studentId).toBe('ada');
    expect(body.note).toBe('I cannot get the image to build.');
    expect(body.acknowledgedAt).toBeNull();
  });

  it('raises the needs-help score of the session', async () => {
    addFailingSession();

    const before = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/overview',
      headers: instructorAuth,
    });
    const beforeScore =
      before.json<{ sessions: { needsHelp: { score: number } }[] }>().sessions[0]?.needsHelp
        .score ?? 0;

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/help-request',
      headers: studentAuth,
      payload: {},
    });

    const after = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/overview',
      headers: instructorAuth,
    });
    const afterScore =
      after.json<{ sessions: { needsHelp: { score: number } }[] }>().sessions[0]?.needsHelp.score ??
      0;

    expect(afterScore).toBeGreaterThan(beforeScore);
  });

  it('returns 404 for a session that does not exist', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/nope/help-request',
      headers: studentAuth,
      payload: {},
    });

    expect(response.statusCode).toBe(404);
  });

  it('does not create a second request for the same session', async () => {
    server.repository.upsertSession(makeSession());

    const first = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/help-request',
      headers: studentAuth,
      payload: { note: 'still stuck on the build' },
    });

    const second = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/help-request',
      headers: studentAuth,
      payload: { note: 'still stuck on the build' },
    });

    expect(first.statusCode).toBe(201);
    // The second ask returns the request that is already open.
    expect(second.statusCode).toBe(200);
    expect(second.json<{ id: string }>().id).toBe(first.json<{ id: string }>().id);

    const queue = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/help-requests',
      headers: instructorAuth,
    });

    expect(queue.json<{ requests: unknown[] }>().requests).toHaveLength(1);
  });

  it('creates a new request once the previous one is acknowledged', async () => {
    server.repository.upsertSession(makeSession());

    const first = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/help-request',
      headers: studentAuth,
      payload: {},
    });

    const id = first.json<{ id: string }>().id;

    await server.app.inject({
      method: 'POST',
      url: `/api/instructor/help-requests/${id}/acknowledge`,
      headers: instructorAuth,
    });

    const second = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/help-request',
      headers: studentAuth,
      payload: {},
    });

    expect(second.statusCode).toBe(201);
    expect(second.json<{ id: string }>().id).not.toBe(id);
  });
});

describe('the help requests', () => {
  it('lists them for the instructor and acknowledges one', async () => {
    addFailingSession();

    const created = await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/help-request',
      headers: studentAuth,
      payload: { note: 'stuck' },
    });
    const id = created.json<{ id: string }>().id;

    const list = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/help-requests',
      headers: instructorAuth,
    });

    expect(list.statusCode).toBe(200);
    expect(list.json<{ requests: unknown[] }>().requests).toHaveLength(1);

    const acknowledged = await server.app.inject({
      method: 'POST',
      url: `/api/instructor/help-requests/${id}/acknowledge`,
      headers: instructorAuth,
    });

    expect(acknowledged.statusCode).toBe(200);
    expect(acknowledged.json<{ acknowledgedAt: string | null }>().acknowledgedAt).not.toBeNull();
  });

  it('does not let a student read the list', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/instructor/help-requests',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(403);
  });

  it('returns 404 when acknowledging a request that does not exist', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/instructor/help-requests/nope/acknowledge',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(404);
  });
});
