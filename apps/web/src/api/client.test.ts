import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError, LabLensApi } from './client.js';

/**
 * The API client's tests.
 *
 * The client is the boundary between the dashboard and the server, so these
 * tests pin down three things: the token is attached, the response is
 * validated, and a failure becomes a typed error.
 */

/** Builds a fetch that answers with one JSON body. */
function jsonFetch(body: unknown, init: ResponseInit = {}): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), init));
}

/**
 * A fetch stub whose calls can be inspected.
 *
 * The stub is typed loosely on purpose: the tests need to reach into the
 * recorded calls, which `typeof fetch` does not allow.
 */
interface FetchStub {
  (...args: Parameters<typeof fetch>): ReturnType<typeof fetch>;
  mock: { calls: unknown[][] };
}

/** Builds a fetch stub that answers with one JSON body. */
function stubFetch(body: unknown, init: ResponseInit = {}): FetchStub {
  return vi.fn(async () => new Response(JSON.stringify(body), init));
}

/** Builds a client whose fetch is the given stub. */
function clientWith(fetchImpl: typeof fetch, token = 'test-token'): LabLensApi {
  return new LabLensApi({ baseUrl: 'http://api.test', token, fetchImpl });
}

/** A lab that satisfies the wire schema. */
const LAB_FIXTURE = {
  id: 'lab-1',
  title: 'Deploy a container behind nginx',
  description: 'Put the app behind a reverse proxy.',
  steps: [
    {
      id: 'step-1',
      title: 'Write the Dockerfile',
      instructions: 'Create a Dockerfile that builds the app.',
      expectedCommands: [],
      checks: [],
    },
  ],
  referenceSolution: { commands: [], files: [], notes: '' },
};

/** A session that satisfies the wire schema. */
const SESSION_FIXTURE = {
  id: 'session-1',
  studentId: 'ada',
  labId: 'lab-1',
  startedAt: '2024-03-15T10:00:00.000Z',
  endedAt: '2024-03-15T10:30:00.000Z',
  os: 'linux',
  shell: 'bash',
};

/** A needs-help verdict that satisfies the wire schema. */
const NEEDS_HELP_FIXTURE = {
  sessionId: 'session-1',
  studentId: 'ada',
  labId: 'lab-1',
  score: 62,
  level: 'stuck',
  stuckOnStepId: 'step-1',
  stuckOnStepTitle: 'Write the Dockerfile',
  errorCount: 5,
  distinctErrorCount: 2,
  durationMs: 1_800_000,
  timeOnStepMs: 600_000,
  maxHintLevel: 1,
  hintCount: 2,
  helpRequested: false,
  reasons: ['Repeated the same failing command twice'],
};

/** The body the class overview route returns. */
const CLASS_OVERVIEW_FIXTURE = {
  summary: {
    sessionCount: 1,
    studentCount: 1,
    activeSessionCount: 0,
    needsHelpCount: 1,
    averageNeedsHelpScore: 62,
    completedSessionCount: 1,
  },
  sessions: [
    {
      session: SESSION_FIXTURE,
      labTitle: LAB_FIXTURE.title,
      needsHelp: NEEDS_HELP_FIXTURE,
      eventCount: 12,
    },
  ],
  filters: {},
};

/** The body the per-lab analytics route returns. */
const LAB_ANALYTICS_FIXTURE = {
  lab: LAB_FIXTURE,
  funnel: [
    {
      stepId: 'step-1',
      stepTitle: 'Write the Dockerfile',
      stepIndex: 0,
      started: 4,
      completed: 2,
      inProgress: 1,
      dropOffRate: 0.25,
      averageDurationMs: 300_000,
      medianDurationMs: 240_000,
      maxDurationMs: 600_000,
    },
  ],
  errorPatterns: [],
  hintUsage: [{ level: 1, name: 'Direction', count: 3, studentCount: 2 }],
  summary: {
    sessionCount: 1,
    studentCount: 1,
    completedCount: 1,
    averageScore: 62,
    averageDurationMs: 1_800_000,
    failedCount: 0,
  },
  filters: {},
};

/** The body the student detail route returns. */
const STUDENT_DETAIL_FIXTURE = {
  studentId: 'ada',
  sessions: [
    {
      session: SESSION_FIXTURE,
      labTitle: LAB_FIXTURE.title,
      needsHelp: NEEDS_HELP_FIXTURE,
      eventCount: 12,
      errorCount: 5,
      durationMs: 1_800_000,
    },
  ],
  steps: [
    {
      stepId: 'step-1',
      stepTitle: 'Write the Dockerfile',
      completed: true,
      durationMs: 300_000,
      errorCount: 2,
      commands: ['docker build .'],
    },
  ],
  summary: {
    sessionCount: 1,
    labCount: 1,
    averageDurationMs: 1_800_000,
    totalErrorCount: 5,
    distinctMistakeCount: 2,
    averageNeedsHelpScore: 62,
    worstNeedsHelpScore: 62,
  },
};

/** The body the common-mistakes route returns. */
const COMMON_MISTAKES_FIXTURE = {
  lab: LAB_FIXTURE,
  clusters: [
    {
      clusterId: 'cluster-1',
      title: 'Forgets the expose directive',
      description: 'The container starts without the port published.',
      occurrences: 4,
      affectedStudents: 3,
      stepId: 'step-1',
      stepTitle: 'Write the Dockerfile',
      exampleCommands: ['docker run app'],
      exampleOutputs: [],
      suggestion: 'Name the port in the step instructions.',
      suggestionWrittenByAi: true,
    },
  ],
  sessionCount: 1,
  studentCount: 1,
  clusterCount: 1,
  modelUsed: true,
  modelReason: null,
  filters: {},
};

/** The body the help-request route returns. */
const HELP_REQUEST_FIXTURE = {
  id: 'hr-1',
  sessionId: 'session-1',
  studentId: 'ada',
  labId: 'lab-1',
  note: 'stuck on step 3',
  createdAt: '2024-03-15T10:00:00.000Z',
  acknowledgedAt: null,
};

describe('LabLensApi', () => {
  it('attaches the bearer token to every request', async () => {
    const fetchImpl = stubFetch({ labs: [] });
    const client = clientWith(fetchImpl);

    await client.listLabs();

    const headers = (fetchImpl.mock.calls[0]?.[1] as RequestInit).headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer test-token');
  });

  it('requests the documented path', async () => {
    const fetchImpl = stubFetch({ labs: [] });
    const client = clientWith(fetchImpl);

    await client.listLabs();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://api.test/api/labs');
  });

  it('passes the session filter as a query parameter', async () => {
    const fetchImpl = stubFetch({ sessions: [] });
    const client = clientWith(fetchImpl);

    await client.listSessions({ studentId: 'ada' });

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://api.test/api/sessions?studentId=ada');
  });

  it('omits the query string when there is no filter', async () => {
    const fetchImpl = stubFetch({ sessions: [] });
    const client = clientWith(fetchImpl);

    await client.listSessions();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://api.test/api/sessions');
  });

  it('returns the parsed body when the response is valid', async () => {
    const client = clientWith(
      jsonFetch({
        labs: [
          {
            id: 'lab-1',
            title: 'Lab',
            description: 'A lab to work through.',
            steps: [],
            referenceSolution: { commands: [], files: [], notes: '' },
          },
        ],
      }),
    );

    const result = await client.listLabs();

    expect(result.labs).toHaveLength(1);
    expect(result.labs[0]?.id).toBe('lab-1');
  });

  it('raises a typed error carrying the server message', async () => {
    const client = clientWith(jsonFetch({ error: 'Session not found' }, { status: 404 }));

    await expect(client.getSession('missing')).rejects.toThrowError('Session not found');
  });

  it('reports the status code on the error', async () => {
    const client = clientWith(jsonFetch({ error: 'nope' }, { status: 403 }));

    await expect(client.getSession('x')).rejects.toMatchObject({
      name: 'ApiRequestError',
      status: 403,
    });
  });

  it('rejects a response that does not match the schema', async () => {
    const client = clientWith(jsonFetch({ labs: 'not an array' }));

    await expect(client.listLabs()).rejects.toBeInstanceOf(ApiRequestError);
  });

  it('rejects a body that is not JSON', async () => {
    const client = clientWith(vi.fn(async () => new Response('<html>gateway error</html>')));

    await expect(client.listLabs()).rejects.toThrowError(
      'The server returned a response that is not JSON',
    );
  });

  it('builds the report download URL with the requested format', () => {
    const client = clientWith(jsonFetch({}));

    expect(client.reportDownloadUrl('session-1', 'pdf')).toBe(
      'http://api.test/api/sessions/session-1/report/document?format=pdf',
    );
  });

  it('posts the mentor question as a JSON body', async () => {
    const fetchImpl = stubFetch({
      sessionId: 's',
      hint: { level: 'nudge', message: 'have you checked?', suggestedCommand: '' },
      hintLevel: 0,
      level: 'nudge',
      escalationReason: 'first_occurrence',
      rootCause: null,
      annotationId: null,
    });
    const client = clientWith(fetchImpl);

    await client.askMentor('session-1', { question: 'why?', explicitRequest: true });

    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      question: 'why?',
      explicitRequest: true,
    });
  });

  it('trims a trailing slash from the base URL', async () => {
    const fetchImpl = stubFetch({ labs: [] });
    const client = new LabLensApi({
      baseUrl: 'http://api.test/',
      token: 't',
      fetchImpl,
    });

    await client.listLabs();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://api.test/api/labs');
  });

  // -- The instructor analytics ----------------------------------------------

  it('requests the class overview with the filters', async () => {
    const fetchImpl = stubFetch(CLASS_OVERVIEW_FIXTURE);
    const client = clientWith(fetchImpl);

    await client.getClassOverview({ labId: 'lab-1' });

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      'http://api.test/api/instructor/overview?labId=lab-1',
    );
  });

  it('requests the class overview without a query string when unfiltered', async () => {
    const fetchImpl = stubFetch(CLASS_OVERVIEW_FIXTURE);
    const client = clientWith(fetchImpl);

    await client.getClassOverview();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://api.test/api/instructor/overview?');
  });

  it('requests the lab analytics for one lab', async () => {
    const fetchImpl = stubFetch(LAB_ANALYTICS_FIXTURE);
    const client = clientWith(fetchImpl);

    await client.getLabAnalytics('lab-1', { studentId: 'ada' });

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      'http://api.test/api/instructor/labs/lab-1/analytics?studentId=ada',
    );
  });

  it('requests the student detail for one student', async () => {
    const fetchImpl = stubFetch(STUDENT_DETAIL_FIXTURE);
    const client = clientWith(fetchImpl);

    await client.getStudentDetail('ada');

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://api.test/api/instructor/students/ada?');
  });

  it('requests the common mistakes for one lab', async () => {
    const fetchImpl = stubFetch(COMMON_MISTAKES_FIXTURE);
    const client = clientWith(fetchImpl);

    await client.getCommonMistakes('lab-1');

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      'http://api.test/api/instructor/labs/lab-1/mistakes?',
    );
  });

  it('escapes a lab id in the path', async () => {
    const fetchImpl = stubFetch(LAB_ANALYTICS_FIXTURE);
    const client = clientWith(fetchImpl);

    await client.getLabAnalytics('lab/one');

    expect(fetchImpl.mock.calls[0]?.[0]).toContain('/api/instructor/labs/lab%2Fone/analytics');
  });

  it('posts a help request for a session', async () => {
    const fetchImpl = stubFetch(HELP_REQUEST_FIXTURE);
    const client = clientWith(fetchImpl);

    const result = await client.requestHelp('session-1', 'stuck on step 3');

    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ note: 'stuck on step 3' });
    expect(result.id).toBe('hr-1');
  });

  it('lists the help requests', async () => {
    const fetchImpl = stubFetch({ requests: [HELP_REQUEST_FIXTURE] });
    const client = clientWith(fetchImpl);

    const result = await client.listHelpRequests();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://api.test/api/instructor/help-requests');
    expect(result.requests).toHaveLength(1);
  });

  it('acknowledges a help request', async () => {
    const fetchImpl = stubFetch({
      ...HELP_REQUEST_FIXTURE,
      acknowledgedAt: '2024-03-15T10:05:00.000Z',
    });
    const client = clientWith(fetchImpl);

    const result = await client.acknowledgeHelpRequest('hr-1');

    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      'http://api.test/api/instructor/help-requests/hr-1/acknowledge',
    );
    expect(result.acknowledgedAt).toBe('2024-03-15T10:05:00.000Z');
  });
});
