import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  flushQueue,
  listQueuedUploads,
  queueUpload,
  removeQueuedUpload,
  sendQueuedUpload,
  type QueuedUpload,
} from './offline.js';
import { uploadSession } from './upload.js';

/**
 * Tests for the offline queue.
 *
 * The queue is what stops a student's work being lost when the server is
 * unreachable. These tests check that it is durable, that it holds nothing
 * unredacted, and that a failed flush keeps the work for the next attempt.
 */

let workspace: string;
let originalHome: string | undefined;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'lablens-offline-'));
  // The queue lives under the home directory, so the home directory is
  // pointed at a temporary one for the duration of the test.
  originalHome = process.env['HOME'];
  process.env['HOME'] = workspace;
});

afterEach(async () => {
  if (originalHome === undefined) {
    delete process.env['HOME'];
  } else {
    process.env['HOME'] = originalHome;
  }
  await rm(workspace, { recursive: true, force: true });
});

function makeUpload(overrides: Partial<QueuedUpload> = {}): QueuedUpload {
  return {
    id: 'session-1-2024-05-01T10:00:00.000Z',
    sessionId: 'session-1',
    serverUrl: 'http://127.0.0.1:4317',
    aiAllowed: false,
    events: [
      {
        id: 'evt-1',
        sessionId: 'session-1',
        seq: 1,
        type: 'command',
        command: 'echo hello',
      },
    ],
    queuedAt: '2024-05-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('the offline queue', () => {
  it('starts empty', async () => {
    expect(await listQueuedUploads()).toEqual([]);
  });

  it('holds an upload that was queued', async () => {
    await queueUpload(makeUpload());

    const queued = await listQueuedUploads();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.sessionId).toBe('session-1');
  });

  it('survives the queue directory being read again', async () => {
    await queueUpload(makeUpload());

    // A second read finds the same entry: the queue is on disk, not in
    // memory.
    expect(await listQueuedUploads()).toHaveLength(1);
    expect(await listQueuedUploads()).toHaveLength(1);
  });

  it('orders the queue oldest first', async () => {
    await queueUpload(makeUpload({ id: 'b', queuedAt: '2024-05-02T10:00:00.000Z' }));
    await queueUpload(makeUpload({ id: 'a', queuedAt: '2024-05-01T10:00:00.000Z' }));

    const queued = await listQueuedUploads();
    expect(queued.map((upload) => upload.id)).toEqual(['a', 'b']);
  });

  it('removes an upload once it has been sent', async () => {
    await queueUpload(makeUpload());
    await removeQueuedUpload('session-1-2024-05-01T10:00:00.000Z');

    expect(await listQueuedUploads()).toEqual([]);
  });

  it('ignores a corrupt entry rather than blocking the queue', async () => {
    await queueUpload(makeUpload({ id: 'good' }));

    const directory = join(workspace, '.config', 'lablens', 'queue');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'broken.json'), '{not json', 'utf8');

    const queued = await listQueuedUploads();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.id).toBe('good');
  });

  it('does not let an id escape the queue directory', async () => {
    await queueUpload(makeUpload({ id: '../../escape' }));

    // The id is sanitised into a single file name, so the entry lands inside
    // the queue directory rather than beside it.
    const queued = await listQueuedUploads();
    expect(queued).toHaveLength(1);
  });
});

describe('sending a queued upload', () => {
  it('sends the events to the session', async () => {
    const seen: { url: string; body: unknown; headers: Headers }[] = [];

    const ok = await sendQueuedUpload(makeUpload(), {
      token: 'token',
      fetchImpl: async (url: string | URL | Request, init?: RequestInit) => {
        const request = init ?? {};
        seen.push({
          url: String(url),
          body: JSON.parse(String(request.body)),
          headers: new Headers(request.headers),
        });
        return new Response('{}', { status: 200 });
      },
    });

    expect(ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('http://127.0.0.1:4317/api/sessions/session-1/events');
    expect(seen[0]?.headers.get('authorization')).toBe('Bearer token');
  });

  it('reports failure when the server is unreachable', async () => {
    const ok = await sendQueuedUpload(makeUpload(), {
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    expect(ok).toBe(false);
  });

  it('reports failure when the server refuses the upload', async () => {
    const ok = await sendQueuedUpload(makeUpload(), {
      fetchImpl: async () => new Response('{}', { status: 401 }),
    });

    expect(ok).toBe(false);
  });

  it('sends the student identity so the server can claim the session', async () => {
    const seen: Headers[] = [];

    await sendQueuedUpload(makeUpload({ studentId: 'ada' }), {
      fetchImpl: async (_url: string | URL | Request, init?: RequestInit) => {
        const request = init ?? {};
        seen.push(new Headers(request.headers));
        return new Response('{}', { status: 200 });
      },
    });

    expect(seen[0]?.get('x-lablens-student-id')).toBe('ada');
  });
});

describe('flushing the queue', () => {
  it('sends everything and empties the queue', async () => {
    await queueUpload(makeUpload({ id: 'a' }));
    await queueUpload(makeUpload({ id: 'b' }));

    const result = await flushQueue({
      token: 'token',
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });

    expect(result.sent).toBe(2);
    expect(result.remaining).toBe(0);
    expect(await listQueuedUploads()).toEqual([]);
  });

  it('keeps the queue when the server is unreachable', async () => {
    await queueUpload(makeUpload({ id: 'a' }));

    const result = await flushQueue({
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    expect(result.sent).toBe(0);
    expect(result.remaining).toBe(1);
    expect(await listQueuedUploads()).toHaveLength(1);
  });

  it('stops at the first failure so the order is kept', async () => {
    await queueUpload(makeUpload({ id: 'a' }));
    await queueUpload(makeUpload({ id: 'b' }));

    let calls = 0;
    const result = await flushQueue({
      fetchImpl: async () => {
        calls += 1;
        return new Response('{}', { status: 500 });
      },
    });

    expect(calls).toBe(1);
    expect(result.sent).toBe(0);
    expect(result.remaining).toBe(2);
  });

  it('only flushes the uploads meant for one server', async () => {
    await queueUpload(makeUpload({ id: 'a', serverUrl: 'http://127.0.0.1:4317' }));
    await queueUpload(makeUpload({ id: 'b', serverUrl: 'http://127.0.0.1:9999' }));

    const result = await flushQueue({
      serverUrl: 'http://127.0.0.1:4317',
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });

    expect(result.sent).toBe(1);
    expect(result.remaining).toBe(1);
  });
});

describe('an upload when the server is unreachable', () => {
  it('is queued instead of being lost', async () => {
    const result = await uploadSession({
      session: {
        title: 'A lab',
        commands: [{ command: 'echo hi', output: 'hi', at: '2024-05-01T10:00:00.000Z' }],
      },
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: false,
      queuedAt: '2024-05-01T10:00:00.000Z',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    expect(result.queued).toBe(true);
    expect(result.eventCount).toBe(2);

    const queued = await listQueuedUploads();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.sessionId).toBe('session-1');
  });

  it('queues the redacted events, not the raw ones', async () => {
    await uploadSession({
      session: {
        title: 'A lab',
        commands: [
          {
            command: 'export AWS_KEY=AKIAIOSFODNN7EXAMPLE',
            output: 'ok',
            at: '2024-05-01T10:00:00.000Z',
          },
        ],
      },
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: false,
      queuedAt: '2024-05-01T10:00:00.000Z',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    const queued = await listQueuedUploads();
    const serialised = JSON.stringify(queued);

    expect(serialised).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(serialised).toContain('REDACTED');
  });

  it('still sends the upload when the server is reachable', async () => {
    const result = await uploadSession({
      session: {
        title: 'A lab',
        commands: [{ command: 'echo hi', output: 'hi', at: '2024-05-01T10:00:00.000Z' }],
      },
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: false,
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });

    expect(result.queued).toBe(false);
    expect(await listQueuedUploads()).toEqual([]);
  });

  it('throws rather than queueing when queueing is turned off', async () => {
    await expect(
      uploadSession({
        session: {
          title: 'A lab',
          commands: [{ command: 'echo hi', at: '2024-05-01T10:00:00.000Z' }],
        },
        sessionId: 'session-1',
        serverUrl: 'http://127.0.0.1:4317',
        aiAllowed: false,
        queueWhenOffline: false,
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED');
        },
      }),
    ).rejects.toThrow(/could not reach/i);
  });
});

describe('a queued upload can be recovered', () => {
  /**
   * The server refuses events for a session it has never seen, so a queue
   * entry that carried only events could never be sent. These tests check
   * that the session travels with the events and is created on the flush.
   */
  const sessionRecord = {
    id: 'session-1',
    labId: 'lab-1',
    startedAt: '2024-05-01T10:00:00.000Z',
    endedAt: null,
    os: 'linux',
    shell: 'bash',
  };

  it('keeps the session record with the events', async () => {
    await queueUpload(makeUpload({ session: sessionRecord }));

    const queued = await listQueuedUploads();
    expect(queued[0]?.session).toEqual(sessionRecord);
  });

  it('creates the session before it sends the events', async () => {
    const calls: { url: string; body: string }[] = [];

    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? '') });
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    const sent = await sendQueuedUpload(makeUpload({ session: sessionRecord }), { fetchImpl });

    expect(sent).toBe(true);
    expect(calls[0]?.url).toBe('http://127.0.0.1:4317/api/sessions');
    expect(calls[1]?.url).toContain('/api/sessions/session-1/events');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({ id: 'session-1', labId: 'lab-1' });
  });

  it('carries on when the session is already there', async () => {
    const calls: string[] = [];

    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      calls.push(String(url));
      if (String(url).endsWith('/api/sessions')) {
        return new Response('{}', { status: 409, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    const sent = await sendQueuedUpload(makeUpload({ session: sessionRecord }), { fetchImpl });

    expect(sent).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('keeps the entry queued when the session cannot be created', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } }),
    ) as unknown as typeof fetch;

    await queueUpload(makeUpload({ session: sessionRecord }));

    const result = await flushQueue({ fetchImpl });

    expect(result.sent).toBe(0);
    expect(result.remaining).toBe(1);
  });

  it('sends the session and the events on one flush', async () => {
    const calls: string[] = [];

    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    await queueUpload(makeUpload({ session: sessionRecord }));

    const result = await flushQueue({ fetchImpl });

    expect(result.sent).toBe(1);
    expect(result.remaining).toBe(0);
    expect(calls.some((url) => url.endsWith('/api/sessions'))).toBe(true);
    expect(calls.some((url) => url.includes('/events'))).toBe(true);
  });

  it('queues the session record when the server cannot be reached', async () => {
    await uploadSession({
      session: {
        title: 'A lab',
        commands: [{ command: 'echo hi', output: 'hi', at: '2024-05-01T10:00:00.000Z' }],
      },
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      labId: 'lab-1',
      aiAllowed: false,
      queuedAt: '2024-05-01T10:00:00.000Z',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    const queued = await listQueuedUploads();
    expect(queued[0]?.session).toMatchObject({ id: 'session-1', labId: 'lab-1' });
  });

  it('falls back to the remembered lab when the server cannot be reached', async () => {
    await uploadSession({
      session: {
        title: 'A lab',
        commands: [{ command: 'echo hi', output: 'hi', at: '2024-05-01T10:00:00.000Z' }],
      },
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      fallbackLabId: 'lab-from-last-time',
      aiAllowed: false,
      queuedAt: '2024-05-01T10:00:00.000Z',
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    const queued = await listQueuedUploads();
    expect(queued[0]?.session).toMatchObject({ labId: 'lab-from-last-time' });
  });
});
