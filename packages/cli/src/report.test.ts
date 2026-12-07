import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchReport, writeReport } from './report.js';
import { parseArgs } from './index.js';

/**
 * The `lablens report` command.
 *
 * The command is thin — it asks the server for the report and writes the
 * bytes it gets back — so these tests check the two things that can go
 * wrong: asking for the wrong thing, and writing it in the wrong place.
 */

describe('parseArgs — the report command', () => {
  it('parses a session id', () => {
    const parsed = parseArgs(['report', 'session-1']);

    expect(parsed.command).toBe('report');
    if (parsed.command !== 'report') return;
    expect(parsed.options.session).toBe('session-1');
  });

  it('defaults to both formats and the local server', () => {
    const parsed = parseArgs(['report', 'session-1']);

    if (parsed.command !== 'report') throw new Error('expected a report command');
    expect(parsed.options.format).toBe('both');
    // Not defaulted: `lablens init` saves a server, and a default here
    // would override it.
    expect(parsed.options.serverUrl).toBeUndefined();
    expect(parsed.options.stdout).toBe(false);
  });

  it('parses the server url', () => {
    const parsed = parseArgs(['report', 'session-1', '--server-url', 'http://example.test:8080']);

    if (parsed.command !== 'report') throw new Error('expected a report command');
    expect(parsed.options.serverUrl).toBe('http://example.test:8080');
  });

  it('parses the format', () => {
    const parsed = parseArgs(['report', 'session-1', '--format', 'pdf']);

    if (parsed.command !== 'report') throw new Error('expected a report command');
    expect(parsed.options.format).toBe('pdf');
  });

  it('parses the output directory', () => {
    const parsed = parseArgs(['report', 'session-1', '--output', '/tmp/reports']);

    if (parsed.command !== 'report') throw new Error('expected a report command');
    expect(parsed.options.output).toBe('/tmp/reports');
  });

  it('parses the boolean flags', () => {
    const parsed = parseArgs(['report', 'session-1', '--stdout', '--regenerate']);

    if (parsed.command !== 'report') throw new Error('expected a report command');
    expect(parsed.options.stdout).toBe(true);
    expect(parsed.options.regenerate).toBe(true);
  });

  it('fails without a session id', () => {
    expect(() => parseArgs(['report'])).toThrow(/needs a session id/);
  });

  it('fails on an unknown flag', () => {
    expect(() => parseArgs(['report', 'session-1', '--nope', 'x'])).toThrow(/Unknown flag/);
  });

  it('fails on a flag with no value', () => {
    expect(() => parseArgs(['report', 'session-1', '--format'])).toThrow(/requires a value/);
  });

  it('fails on a second positional argument', () => {
    expect(() => parseArgs(['report', 'session-1', 'session-2'])).toThrow(/Only one session id/);
  });
});

describe('fetchReport — asking the server', () => {
  it('requests the report in the requested format', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      return new Response('# Report\n', {
        status: 200,
        headers: { 'content-type': 'text/markdown' },
      });
    }) as unknown as typeof fetch;

    const result = await fetchReport({
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      format: 'markdown',
      fetchImpl,
    });

    expect(result.format).toBe('markdown');
    expect(result.body.length).toBeGreaterThan(0);
    expect(seen[0]).toContain('/api/sessions/session-1/report/document');
    expect(seen[0]).toContain('format=markdown');
  });

  it('asks for a regeneration when told to', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    await fetchReport({
      sessionId: 'session-1',
      serverUrl: 'http://127.0.0.1:4317',
      format: 'json',
      regenerate: true,
      fetchImpl,
    });

    expect(seen[0]).toContain('regenerate=true');
  });

  it('escapes the session id in the url', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    await fetchReport({
      sessionId: 'session/1',
      serverUrl: 'http://127.0.0.1:4317',
      format: 'json',
      fetchImpl,
    });

    expect(seen[0]).toContain('session%2F1');
  });

  it('names the missing session when the server does not know it', async () => {
    const fetchImpl = (async () =>
      new Response('Report not found', { status: 404 })) as unknown as typeof fetch;

    await expect(
      fetchReport({
        sessionId: 'session-1',
        serverUrl: 'http://127.0.0.1:4317',
        format: 'markdown',
        fetchImpl,
      }),
    ).rejects.toThrow(/no session called "session-1"/);
  });

  it('throws when the server cannot produce a report', async () => {
    const fetchImpl = (async () =>
      new Response('Internal error', { status: 500 })) as unknown as typeof fetch;

    await expect(
      fetchReport({
        sessionId: 'session-1',
        serverUrl: 'http://127.0.0.1:4317',
        format: 'markdown',
        fetchImpl,
      }),
    ).rejects.toThrow(/could not produce a report/);
  });

  it('says how to fix a rejected token', async () => {
    const fetchImpl = (async () =>
      new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch;

    await expect(
      fetchReport({
        sessionId: 'session-1',
        serverUrl: 'http://127.0.0.1:4317',
        format: 'markdown',
        fetchImpl,
      }),
    ).rejects.toThrow(/rejected the token/);
  });

  it('says where the server is when it cannot be reached', async () => {
    const fetchImpl = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;

    await expect(
      fetchReport({
        sessionId: 'session-1',
        serverUrl: 'http://127.0.0.1:4317',
        format: 'markdown',
        fetchImpl,
      }),
    ).rejects.toThrow(/Could not reach the LabLens server at http:\/\/127.0.0.1:4317/);
  });
});

describe('writeReport — putting the report on disk', () => {
  it('writes to the working directory by default', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-report-test-'));

    try {
      const result = await writeReport({
        sessionId: 'session-1',
        body: new TextEncoder().encode('# Report\n'),
        format: 'markdown',
        cwd: directory,
      });

      expect(result.path).toBe(join(directory, 'lablens-session-1.md'));
      const contents = await readFile(result.path ?? '', 'utf8');
      expect(contents).toBe('# Report\n');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('writes into an output directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-report-test-'));

    try {
      const result = await writeReport({
        sessionId: 'session-1',
        body: new TextEncoder().encode('# Report\n'),
        format: 'markdown',
        output: join(directory, 'reports'),
        cwd: directory,
      });

      expect(result.path).toBe(join(directory, 'reports', 'lablens-session-1.md'));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('uses a path that names a file as it stands', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-report-test-'));

    try {
      const result = await writeReport({
        sessionId: 'session-1',
        body: new TextEncoder().encode('# Report\n'),
        format: 'markdown',
        output: join(directory, 'my-report.md'),
        cwd: directory,
      });

      expect(result.path).toBe(join(directory, 'my-report.md'));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('uses the pdf extension for a pdf', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-report-test-'));

    try {
      const result = await writeReport({
        sessionId: 'session-1',
        body: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        format: 'pdf',
        cwd: directory,
      });

      expect(result.path).toBe(join(directory, 'lablens-session-1.pdf'));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
