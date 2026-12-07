import { describe, expect, it } from 'vitest';
import { cliCommandSchema, createHello, parseArgs } from './index.js';

describe('parseArgs', () => {
  it('defaults to the hello command when no arguments are given', () => {
    expect(parseArgs([])).toEqual({ command: 'hello' });
  });

  it('parses an explicit hello command', () => {
    expect(parseArgs(['hello'])).toEqual({ command: 'hello' });
  });

  it('applies record defaults', () => {
    // The server url is not defaulted here: `lablens init` may have saved
    // one, and the command resolves it at run time. Defaulting it here
    // would make the saved value unreachable.
    expect(parseArgs(['record'])).toEqual({
      command: 'record',
      options: {
        title: 'Untitled lab session',
        serverUrl: undefined,
        dryRun: false,
        noAi: false,
        assumeConsent: false,
      },
    });
  });

  it('parses string flags', () => {
    const parsed = parseArgs([
      'record',
      '--title',
      'Docker basics',
      '--server-url',
      'http://localhost:9000',
    ]);
    expect(parsed).toEqual({
      command: 'record',
      options: {
        title: 'Docker basics',
        serverUrl: 'http://localhost:9000',
        dryRun: false,
        noAi: false,
        assumeConsent: false,
      },
    });
  });

  it('parses the boolean dry-run flag', () => {
    const parsed = parseArgs(['record', '--dry-run']);
    expect(parsed.command === 'record' && parsed.options.dryRun).toBe(true);
  });

  it('parses the no-ai flag', () => {
    const parsed = parseArgs(['record', '--no-ai']);
    expect(parsed.command === 'record' && parsed.options.noAi).toBe(true);
  });

  it('parses the assume-consent flag', () => {
    const parsed = parseArgs(['record', '--assume-consent']);
    expect(parsed.command === 'record' && parsed.options.assumeConsent).toBe(true);
  });

  it('rejects an unknown command', () => {
    expect(() => parseArgs(['frobnicate'])).toThrow(/Unknown command/);
  });

  it('rejects a flag missing its value', () => {
    expect(() => parseArgs(['record', '--title'])).toThrow(/requires a value/);
  });

  it('rejects a positional argument', () => {
    expect(() => parseArgs(['record', 'oops'])).toThrow(/must start with/);
  });

  it('rejects an invalid server url through the zod schema', () => {
    expect(() => parseArgs(['record', '--server-url', 'nope'])).toThrow();
  });
});

describe('cliCommandSchema', () => {
  it('accepts a parsed record command', () => {
    expect(cliCommandSchema.safeParse(parseArgs(['record'])).success).toBe(true);
  });

  it('rejects an unknown command shape', () => {
    expect(cliCommandSchema.safeParse({ command: 'nope' }).success).toBe(false);
  });
});

describe('createHello', () => {
  it('describes the CLI package', () => {
    expect(createHello('0.1.0')).toEqual({
      package: '@lablens/cli',
      message: 'Hello from @lablens/cli',
      version: '0.1.0',
    });
  });
});

describe('parseArgs — lablens init', () => {
  it('parses the server url and token', () => {
    const parsed = parseArgs(['init', '--server-url', 'http://lab.example.com', '--token', 'abc']);

    if (parsed.command !== 'init') throw new Error('expected an init command');
    expect(parsed.options.serverUrl).toBe('http://lab.example.com');
    expect(parsed.options.token).toBe('abc');
  });

  it('parses the boolean flags', () => {
    const parsed = parseArgs(['init', '--yes', '--dry-run']);

    if (parsed.command !== 'init') throw new Error('expected an init command');
    expect(parsed.options.yes).toBe(true);
    expect(parsed.options.dryRun).toBe(true);
  });

  it('rejects an unknown flag', () => {
    expect(() => parseArgs(['init', '--nonsense', 'value'])).toThrow(/Unknown flag/);
  });
});

describe('parseArgs — lablens doctor', () => {
  it('parses the server url and token', () => {
    const parsed = parseArgs([
      'doctor',
      '--server-url',
      'http://lab.example.com',
      '--token',
      'abc',
    ]);

    if (parsed.command !== 'doctor') throw new Error('expected a doctor command');
    expect(parsed.options.serverUrl).toBe('http://lab.example.com');
    expect(parsed.options.token).toBe('abc');
  });

  it('parses the json flag', () => {
    const parsed = parseArgs(['doctor', '--json']);

    if (parsed.command !== 'doctor') throw new Error('expected a doctor command');
    expect(parsed.options.json).toBe(true);
  });

  it('rejects an unknown flag', () => {
    expect(() => parseArgs(['doctor', '--nonsense', 'value'])).toThrow(/Unknown flag/);
  });
});

describe('parseArgs — the command list', () => {
  it('lists every command in the error message', () => {
    expect(() => parseArgs(['nonsense'])).toThrow(/hello, record, report, seed, init, doctor/);
  });

  it('accepts every documented command', () => {
    // `report` is the exception: it needs a session id, so it is given one.
    for (const command of ['hello', 'record', 'seed', 'init', 'doctor']) {
      expect(() => parseArgs([command])).not.toThrow();
    }

    expect(() => parseArgs(['report', 'session-1'])).not.toThrow();
  });
});

describe('the saved server is reachable', () => {
  // A Zod `.default()` on a URL field would make `options.serverUrl` always
  // defined, which would silently override the server saved by `lablens init`.
  // These tests guard against that: every command that takes a server URL
  // must leave it undefined when no flag was given.

  it('leaves the record server url undefined when no flag is given', () => {
    const parsed = parseArgs(['record']);

    if (parsed.command !== 'record') throw new Error('expected a record command');
    expect(parsed.options.serverUrl).toBeUndefined();
  });

  it('leaves the seed server url undefined when no flag is given', () => {
    const parsed = parseArgs(['seed']);

    if (parsed.command !== 'seed') throw new Error('expected a seed command');
    expect(parsed.options.serverUrl).toBeUndefined();
  });

  it('leaves the report server url undefined when no flag is given', () => {
    const parsed = parseArgs(['report', 'session-1']);

    if (parsed.command !== 'report') throw new Error('expected a report command');
    expect(parsed.options.serverUrl).toBeUndefined();
  });

  it('still accepts an explicit server url', () => {
    const parsed = parseArgs(['seed', '--server-url', 'http://lab.example.com']);

    if (parsed.command !== 'seed') throw new Error('expected a seed command');
    expect(parsed.options.serverUrl).toBe('http://lab.example.com');
  });
});

describe('the report session id', () => {
  // The README documents `lablens report --session <id>`, so both that form and
  // the positional form have to work.

  it('accepts the session id positionally', () => {
    const parsed = parseArgs(['report', 'session-1']);

    if (parsed.command !== 'report') throw new Error('expected a report command');
    expect(parsed.options.session).toBe('session-1');
  });

  it('accepts the session id as a --session flag', () => {
    const parsed = parseArgs(['report', '--session', 'session-1']);

    if (parsed.command !== 'report') throw new Error('expected a report command');
    expect(parsed.options.session).toBe('session-1');
  });

  it('accepts the same session id given both ways', () => {
    const parsed = parseArgs(['report', 'session-1', '--session', 'session-1']);

    if (parsed.command !== 'report') throw new Error('expected a report command');
    expect(parsed.options.session).toBe('session-1');
  });

  it('rejects two different session ids', () => {
    expect(() => parseArgs(['report', 'session-1', '--session', 'session-2'])).toThrow(
      /given twice/,
    );
  });

  it('explains how to name a session when none is given', () => {
    expect(() => parseArgs(['report'])).toThrow(/lablens report <session>/);
  });
});

describe('the student identity', () => {
  it('is taken from --student-id', () => {
    const parsed = parseArgs(['record', '--student-id', 'ada']);

    expect(parsed.command).toBe('record');
    if (parsed.command !== 'record') return;

    expect(parsed.options.studentId).toBe('ada');
  });

  it('is taken from --student-id on a report', () => {
    const parsed = parseArgs(['report', 'session-1', '--student-id', 'ada']);

    expect(parsed.command).toBe('report');
    if (parsed.command !== 'report') return;

    expect(parsed.options.studentId).toBe('ada');
  });

  it('is left unset when no flag is given', () => {
    const parsed = parseArgs(['record']);

    expect(parsed.command).toBe('record');
    if (parsed.command !== 'record') return;

    expect(parsed.options.studentId).toBeUndefined();
  });

  it('rejects an empty identity', () => {
    expect(() => parseArgs(['record', '--student-id', ''])).toThrow();
  });
});
