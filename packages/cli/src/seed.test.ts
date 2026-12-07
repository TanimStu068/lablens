import { describe, expect, it } from 'vitest';
import { parseArgs } from './index.js';
import { seedDemo } from './seed.js';

/**
 * Tests for the seed command.
 *
 * The seed command is what makes a fresh install show a live dashboard, so
 * it has to parse its flags correctly and it has to fail loudly when the
 * server will not take the request.
 */

describe('the seed command flags', () => {
  it('leaves the server unset so the saved one is used', () => {
    const parsed = parseArgs(['seed']);

    expect(parsed.command).toBe('seed');
    if (parsed.command !== 'seed') return;
    // Not defaulted: `lablens init` saves a server, and a default here
    // would override it.
    expect(parsed.options.serverUrl).toBeUndefined();
    expect(parsed.options.dryRun).toBe(false);
  });

  it('parses the server URL', () => {
    const parsed = parseArgs(['seed', '--server-url', 'http://localhost:9000']);

    if (parsed.command !== 'seed') throw new Error('expected a seed command');
    expect(parsed.options.serverUrl).toBe('http://localhost:9000');
  });

  it('parses the dry-run flag', () => {
    const parsed = parseArgs(['seed', '--dry-run']);

    if (parsed.command !== 'seed') throw new Error('expected a seed command');
    expect(parsed.options.dryRun).toBe(true);
  });

  it('parses the token', () => {
    const parsed = parseArgs(['seed', '--token', 'instructor-secret']);

    if (parsed.command !== 'seed') throw new Error('expected a seed command');
    expect(parsed.options.token).toBe('instructor-secret');
  });

  it('carries the parsed token through to the request', async () => {
    const parsed = parseArgs([
      'seed',
      '--server-url',
      'http://localhost:9000',
      '--token',
      'abc123',
    ]);
    if (parsed.command !== 'seed') throw new Error('expected a seed command');

    let seenInit: RequestInit | undefined;

    const token = parsed.options.token;
    if (token === undefined) throw new Error('expected the token to be parsed');

    const serverUrl = parsed.options.serverUrl;
    if (serverUrl === undefined) throw new Error('expected the server url to be parsed');

    await seedDemo({
      serverUrl,
      token,
      fetchImpl: async (_url, init) => {
        seenInit = init;
        return new Response(
          JSON.stringify({
            labIds: [],
            demoSessionId: '',
            demoStudentId: '',
            classroomSessionIds: [],
            databasePath: '',
          }),
          { status: 200 },
        );
      },
    });

    const headers = seenInit?.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer abc123');
  });

  it('rejects a flag it does not know', () => {
    expect(() => parseArgs(['seed', '--nonsense', 'value'])).toThrow(/Unknown flag/);
  });

  it('rejects a flag with no value', () => {
    expect(() => parseArgs(['seed', '--server-url'])).toThrow(/requires a value/);
  });
});

describe('seedDemo', () => {
  it('posts to the seed route with the token', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;

    const result = await seedDemo({
      serverUrl: 'http://127.0.0.1:4317',
      token: 'instructor-token',
      fetchImpl: async (url, init) => {
        seenUrl = String(url);
        seenInit = init;
        return new Response(
          JSON.stringify({
            labIds: ['deploy-container-behind-nginx'],
            demoSessionId: 'session-demo',
            demoStudentId: 'ada',
            classroomSessionIds: ['session-a', 'session-b'],
            databasePath: './data/lablens.sqlite',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });

    expect(seenUrl).toBe('http://127.0.0.1:4317/api/seed/demo');
    expect(seenInit?.method).toBe('POST');

    const headers = seenInit?.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer instructor-token');

    expect(result.demoSessionId).toBe('session-demo');
    expect(result.demoStudentId).toBe('ada');
    expect(result.classroomSessionIds).toHaveLength(2);
    expect(result.labIds).toEqual(['deploy-container-behind-nginx']);
  });

  it('strips a trailing slash from the server URL', async () => {
    let seenUrl = '';

    await seedDemo({
      serverUrl: 'http://127.0.0.1:4317/',
      fetchImpl: async (url) => {
        seenUrl = String(url);
        return new Response(
          JSON.stringify({
            labIds: [],
            demoSessionId: '',
            demoStudentId: '',
            classroomSessionIds: [],
            databasePath: '',
          }),
          { status: 200 },
        );
      },
    });

    expect(seenUrl).toBe('http://127.0.0.1:4317/api/seed/demo');
  });

  it('sends no authorization header when there is no token', async () => {
    let seenInit: RequestInit | undefined;

    await seedDemo({
      serverUrl: 'http://127.0.0.1:4317',
      fetchImpl: async (_url, init) => {
        seenInit = init;
        return new Response(
          JSON.stringify({
            labIds: [],
            demoSessionId: '',
            demoStudentId: '',
            classroomSessionIds: [],
            databasePath: '',
          }),
          { status: 200 },
        );
      },
    });

    const headers = seenInit?.headers as Record<string, string>;
    expect(headers['authorization']).toBeUndefined();
  });

  it('throws when the server refuses the request', async () => {
    await expect(
      seedDemo({
        serverUrl: 'http://127.0.0.1:4317',
        fetchImpl: async () => new Response('nope', { status: 403, statusText: 'Forbidden' }),
      }),
    ).rejects.toThrow(/403/);
  });
});
