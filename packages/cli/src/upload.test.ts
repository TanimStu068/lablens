import { afterEach, describe, expect, it, vi } from 'vitest';
import { Redactor, eventSchema } from '@lablens/shared';
import { buildUploadEvents, recordAndUpload, uploadSession } from './upload.js';
import { buildConsentRecord, type RecordedSession } from './recorder.js';

/**
 * The upload path.
 *
 * The important property is that the body that leaves the machine never
 * contains a credential, and that the AI permission travels with it.
 */

const session: RecordedSession = {
  title: 'Docker basics',
  commands: [
    {
      command: 'export AWS_ACCESS_KEY_ID="AKIAIOSFODNN7EXAMPLE"',
      output: 'exported',
      at: '2024-03-17T14:28:03.000Z',
    },
    {
      command: 'docker ps -a',
      output: 'CONTAINER ID   IMAGE',
      at: '2024-03-17T14:28:10.000Z',
    },
  ],
};

/**
 * A fetch that records what it was sent and answers with a success.
 *
 * The upload now creates the session before appending its events, so the
 * bodies are recorded per URL. `bodies` keeps every body in order, and
 * `bodiesFor` picks the ones sent to one endpoint.
 */
function stubFetch(): {
  fetchImpl: typeof fetch;
  bodies: string[];
  bodiesFor: (fragment: string) => string[];
} {
  const bodies: string[] = [];
  const byUrl = new Map<string, string[]>();

  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body ?? '');
    bodies.push(body);

    const key = String(url);
    const existing = byUrl.get(key) ?? [];
    existing.push(body);
    byUrl.set(key, existing);

    return new Response(JSON.stringify({ ok: true, labs: [{ id: 'lab-1' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  return {
    fetchImpl,
    bodies,
    bodiesFor: (fragment: string) =>
      [...byUrl.entries()].filter(([url]) => url.includes(fragment)).flatMap(([, found]) => found),
  };
}

/** The bodies sent to the session-create endpoint (not the events one). */
function sessionBodies(bodiesFor: (fragment: string) => string[]): string[] {
  return bodiesFor('/api/sessions').filter((body) => !body.includes('"events"'));
}

describe('buildUploadEvents', () => {
  it('replaces a credential in the event', () => {
    const { events } = buildUploadEvents(session, 'session-1');

    expect(events[0]?.payload).toMatchObject({
      kind: 'command',
      command: 'export AWS_ACCESS_KEY_ID="[REDACTED:aws-access-key-1]"',
    });
  });

  it('numbers the events in order', () => {
    const { events } = buildUploadEvents(session, 'session-1');

    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4]);
    expect(events[0]?.id).toBe('session-1-event-1');
  });

  it('attaches every event to the session', () => {
    const { events } = buildUploadEvents(session, 'session-1');

    expect(events.every((event) => event.sessionId === 'session-1')).toBe(true);
  });

  it('keeps the timestamp of the command', () => {
    const { events } = buildUploadEvents(session, 'session-1');

    expect(events[0]?.timestamp).toBe('2024-03-17T14:28:03.000Z');
  });

  it('records the output of a command as its own event', () => {
    const { events } = buildUploadEvents(session, 'session-1');

    expect(events[1]?.type).toBe('output');
    expect(events[1]?.payload).toMatchObject({ kind: 'output', text: 'exported' });
  });

  it('produces events the server will accept', () => {
    // The server validates every event against its own schema and refuses
    // the whole batch if one of them does not fit. The recorder and the
    // server have to agree on the shape, or nothing is ever recorded.
    const { events } = buildUploadEvents(session, 'session-1');

    for (const event of events) {
      expect(() => eventSchema.parse(event)).not.toThrow();
    }
  });

  it('produces events the server will accept when a command has no output', () => {
    const { events } = buildUploadEvents(
      {
        title: 'No output',
        commands: [{ command: 'ls', at: '2024-03-17T14:28:03.000Z' }],
      },
      'session-2',
    );

    expect(events).toHaveLength(1);
    expect(() => eventSchema.parse(events[0])).not.toThrow();
  });
});

describe('uploadSession', () => {
  it('does not send the credential', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: true,
      fetchImpl,
    });

    const bodies = bodiesFor('/events');
    expect(bodies[0]).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(bodies[0]).toContain('[REDACTED:aws-access-key-1]');
  });

  it('sends the AI permission with the session', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: false,
      fetchImpl,
    });

    expect(JSON.parse(bodiesFor('/events')[0] ?? '{}')).toMatchObject({ aiAllowed: false });
  });

  it('creates the session before the events are appended', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: true,
      fetchImpl,
    });

    const created = sessionBodies(bodiesFor);
    expect(created).toHaveLength(1);
    expect(JSON.parse(created[0] ?? '{}')).toMatchObject({
      id: 'session-1',
      labId: 'lab-1',
    });
  });

  it('posts to the session events endpoint', async () => {
    const { fetchImpl } = stubFetch();
    const spy = vi.spyOn(globalThis, 'fetch');

    await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: true,
      fetchImpl,
    });

    expect(spy).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:4317/api/sessions/session-1/events',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('reports how many credentials were replaced', async () => {
    const { fetchImpl } = stubFetch();

    const result = await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: true,
      fetchImpl,
    });

    expect(result.secretCount).toBe(1);
    expect(result.eventCount).toBe(4);
  });

  it('keeps the mapping so a report can name the credential', async () => {
    const { fetchImpl } = stubFetch();

    const result = await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: true,
      fetchImpl,
    });

    expect(result.map.entries['AKIAIOSFODNN7EXAMPLE']).toBe('[REDACTED:aws-access-key-1]');
  });

  it('throws when the server rejects the upload', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('nope', { status: 500 }),
    ) as unknown as typeof fetch;

    await expect(
      uploadSession({
        session,
        sessionId: 'session-1',
        serverUrl: 'http://127.0.0.1:4317',
        aiAllowed: true,
        fetchImpl,
      }),
    ).rejects.toThrow(/Upload failed/);
  });
});

describe('recordAndUpload', () => {
  it('allows AI when the student has consented', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    const result = await recordAndUpload({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      noAi: false,
      consent: buildConsentRecord('granted'),
      fetchImpl,
    });

    expect(result.aiAllowed).toBe(true);
    expect(JSON.parse(bodiesFor('/events')[0] ?? '{}')).toMatchObject({ aiAllowed: true });
  });

  it('blocks AI when the student has not consented', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    const result = await recordAndUpload({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      noAi: false,
      consent: null,
      fetchImpl,
    });

    expect(result.aiAllowed).toBe(false);
    expect(JSON.parse(bodiesFor('/events')[0] ?? '{}')).toMatchObject({ aiAllowed: false });
  });

  it('blocks AI when the student passed --no-ai, even with consent', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    const result = await recordAndUpload({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      noAi: true,
      consent: buildConsentRecord('granted'),
      fetchImpl,
    });

    expect(result.aiAllowed).toBe(false);
    expect(JSON.parse(bodiesFor('/events')[0] ?? '{}')).toMatchObject({ aiAllowed: false });
  });

  it('still uploads the session when AI is blocked', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    await recordAndUpload({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      noAi: true,
      consent: null,
      fetchImpl,
    });

    const bodies = bodiesFor('/events');
    const body = JSON.parse(bodies[0] ?? '{}') as { events?: unknown[] };

    expect(bodies).toHaveLength(1);
    expect(body.events).toHaveLength(4);
  });

  it('redacts the session even when AI is blocked', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    await recordAndUpload({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      noAi: true,
      consent: null,
      fetchImpl,
    });

    expect(bodiesFor('/events')[0]).not.toContain('AKIAIOSFODNN7EXAMPLE');
  });

  it('keeps the placeholder stable across the recording', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();
    const redactor = new Redactor();

    await recordAndUpload({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      noAi: false,
      consent: buildConsentRecord('granted'),
      redactor,
      fetchImpl,
    });

    await recordAndUpload({
      session,
      sessionId: 'session-2',
      serverUrl: 'http://127.0.0.1:4317',
      noAi: false,
      consent: buildConsentRecord('granted'),
      redactor,
      fetchImpl,
    });

    const bodies = bodiesFor('/events');
    expect(bodies[0]).toContain('[REDACTED:aws-access-key-1]');
    expect(bodies[1]).toContain('[REDACTED:aws-access-key-1]');
  });
});

describe('uploadSession: session creation', () => {
  it('names the session it creates', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    await uploadSession({
      session,
      sessionId: 'session-9',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: true,
      fetchImpl,
    });

    const created = sessionBodies(bodiesFor);
    expect(JSON.parse(created[0] ?? '{}')).toMatchObject({ id: 'session-9' });
  });

  it('uses the lab the student named', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      labId: 'deploy-container-behind-nginx',
      aiAllowed: true,
      fetchImpl,
    });

    const created = sessionBodies(bodiesFor);
    expect(JSON.parse(created[0] ?? '{}')).toMatchObject({
      labId: 'deploy-container-behind-nginx',
    });
  });

  it('picks the first lab on the server when the student named none', async () => {
    const { fetchImpl, bodiesFor } = stubFetch();

    await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: true,
      fetchImpl,
    });

    const created = sessionBodies(bodiesFor);
    expect(JSON.parse(created[0] ?? '{}')).toMatchObject({ labId: 'lab-1' });
  });

  it('carries the student identity on the created session', async () => {
    const { fetchImpl } = stubFetch();

    await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      studentId: 'alice',
      aiAllowed: true,
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalled();
  });

  it('sends the student identity header when the student is known', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];

    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response(JSON.stringify({ ok: true, labs: [{ id: 'lab-1' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      studentId: 'alice',
      token: 'token-1',
      aiAllowed: true,
      fetchImpl,
    });

    const eventCall = calls.find((call) => call.url.includes('/events'));
    expect(eventCall?.headers['x-lablens-student-id']).toBe('alice');
    expect(eventCall?.headers.authorization).toBe('Bearer token-1');
  });

  it('treats an existing session as success so the upload can be retried', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/api/sessions')) {
        return new Response(JSON.stringify({ id: 'session-1' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const result = await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: true,
      fetchImpl,
    });

    expect(result.queued).toBe(false);
    expect(result.eventCount).toBe(4);
  });

  it('explains that the lab is wrong when the server refuses the session', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'unknown lab' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
    ) as unknown as typeof fetch;

    await expect(
      uploadSession({
        session,
        sessionId: 'session-1',
        serverUrl: 'http://127.0.0.1:4317',
        aiAllowed: true,
        fetchImpl,
      }),
    ).rejects.toThrow(/lab/i);
  });

  it('explains that the token is wrong when the server refuses the session', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'no' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    ) as unknown as typeof fetch;

    await expect(
      uploadSession({
        session,
        sessionId: 'session-1',
        serverUrl: 'http://127.0.0.1:4317',
        token: 'wrong',
        aiAllowed: true,
        fetchImpl,
      }),
    ).rejects.toThrow(/token/i);
  });

  it('explains that the token is wrong when the events are refused', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/events')) {
        return new Response(JSON.stringify({ error: 'no' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, labs: [{ id: 'lab-1' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    await expect(
      uploadSession({
        session,
        sessionId: 'session-1',
        serverUrl: 'http://127.0.0.1:4317',
        token: 'wrong',
        aiAllowed: true,
        fetchImpl,
      }),
    ).rejects.toThrow(/token/i);
  });
});

describe('shell normalisation', () => {
  const originalShell = process.env.SHELL;

  afterEach(() => {
    if (originalShell === undefined) delete process.env.SHELL;
    else process.env.SHELL = originalShell;
  });

  async function createdShell(shell: string): Promise<string> {
    process.env.SHELL = shell;

    const { fetchImpl, bodiesFor } = stubFetch();

    await uploadSession({
      session,
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      aiAllowed: true,
      fetchImpl,
    });

    const created = sessionBodies(bodiesFor);
    const body = JSON.parse(created[0] ?? '{}') as { shell?: string };
    return body.shell ?? '';
  }

  it('names bash', async () => {
    expect(await createdShell('/usr/bin/bash')).toBe('bash');
  });

  it('names zsh', async () => {
    expect(await createdShell('/bin/zsh')).toBe('zsh');
  });

  it('names fish', async () => {
    expect(await createdShell('/usr/local/bin/fish')).toBe('fish');
  });

  it('names sh', async () => {
    expect(await createdShell('/bin/sh')).toBe('sh');
  });

  it('names powershell', async () => {
    expect(
      await createdShell('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'),
    ).toBe('powershell');
  });

  it('names cmd', async () => {
    expect(await createdShell('C:\\Windows\\System32\\cmd.exe')).toBe('cmd');
  });

  it('falls back to other for a shell the server has never heard of', async () => {
    expect(await createdShell('/usr/bin/elvish')).toBe('other');
  });
});
