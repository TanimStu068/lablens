import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONSENT_VERSION, Redactor } from '@lablens/shared';
import {
  aiPermission,
  buildConsentRecord,
  parseConsentAnswer,
  readConsent,
  redactSession,
  writeConsent,
  type RecordedSession,
} from './recorder.js';

/**
 * The recorder's privacy behaviour.
 *
 * The three things that matter are: nothing leaves the machine intact, the
 * student is asked before anything is sent to a model, and `--no-ai`
 * overrides everything.
 */

const session: RecordedSession = {
  title: 'Docker basics',
  commands: [
    {
      command: 'export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE',
      output: 'exported',
      at: '2024-03-17T14:28:03.000Z',
    },
    {
      command: 'docker ps -a',
      output: 'CONTAINER ID   IMAGE   STATUS',
      at: '2024-03-17T14:28:10.000Z',
    },
  ],
};

describe('redactSession', () => {
  it('replaces a credential in a command', () => {
    const redacted = redactSession(session);

    expect(redacted.commands[0]?.command).toBe(
      'export AWS_ACCESS_KEY_ID=[REDACTED:aws-access-key-1]',
    );
  });

  it('leaves an ordinary command alone', () => {
    const redacted = redactSession(session);

    expect(redacted.commands[1]?.command).toBe('docker ps -a');
    expect(redacted.commands[1]?.output).toBe('CONTAINER ID   IMAGE   STATUS');
  });

  it('counts the distinct credentials it found', () => {
    expect(redactSession(session).secretCount).toBe(1);
  });

  it('redacts a credential in the output as well as the command', () => {
    const redacted = redactSession({
      title: 't',
      commands: [
        {
          command: 'cat .env',
          output: 'SECRET_TOKEN=9f3c2b1a7e5d4c6b8a0f2e4d6c8b0a2f',
          at: '2024-03-17T14:28:03.000Z',
        },
      ],
    });

    expect(redacted.commands[0]?.output).not.toContain('9f3c2b1a7e5d4c6b8a0f2e4d6c8b0a2f');
  });

  it('gives the same credential the same placeholder in two commands', () => {
    const redacted = redactSession({
      title: 't',
      commands: [
        { command: 'use AKIAIOSFODNN7EXAMPLE', at: '2024-03-17T14:28:03.000Z' },
        { command: 'and AKIAIOSFODNN7EXAMPLE again', at: '2024-03-17T14:28:10.000Z' },
      ],
    });

    expect(redacted.commands[0]?.command).toContain('[REDACTED:aws-access-key-1]');
    expect(redacted.commands[1]?.command).toContain('[REDACTED:aws-access-key-1]');
  });

  it('keeps the placeholder stable across calls when the redactor is reused', () => {
    const redactor = new Redactor();

    const first = redactSession(session, redactor);
    const second = redactSession(
      {
        title: 'again',
        commands: [{ command: 'AKIAIOSFODNN7EXAMPLE', at: '2024-03-17T14:28:03.000Z' }],
      },
      redactor,
    );

    expect(first.commands[0]?.command).toContain('[REDACTED:aws-access-key-1]');
    expect(second.commands[0]?.command).toContain('[REDACTED:aws-access-key-1]');
  });

  it('redacts the title too', () => {
    const redacted = redactSession({ title: 'key AKIAIOSFODNN7EXAMPLE', commands: [] });

    expect(redacted.title).toBe('key [REDACTED:aws-access-key-1]');
  });
});

describe('aiPermission', () => {
  const granted = buildConsentRecord('granted', new Date('2024-03-17T14:28:03.000Z'));
  const declined = buildConsentRecord('declined', new Date('2024-03-17T14:28:03.000Z'));

  it('allows AI when the student has consented', () => {
    expect(aiPermission({ noAi: false, consent: granted })).toEqual({
      allowed: true,
      reason: null,
    });
  });

  it('blocks AI when there is no consent', () => {
    expect(aiPermission({ noAi: false, consent: null }).reason).toBe('no-consent');
  });

  it('blocks AI when the student declined', () => {
    expect(aiPermission({ noAi: false, consent: declined }).reason).toBe('declined');
  });

  it('blocks AI when the consent is from an older version of the terms', () => {
    const stale = { ...granted, version: '0' };

    expect(aiPermission({ noAi: false, consent: stale }).reason).toBe('no-consent');
  });

  it('lets the no-ai flag override a granted consent', () => {
    expect(aiPermission({ noAi: true, consent: granted })).toEqual({
      allowed: false,
      reason: 'no-ai-flag',
    });
  });

  it('honours a stored decline rather than re-asking', () => {
    // A prompt that can turn a "no" into a "yes" is not consent.
    expect(aiPermission({ noAi: false, consent: declined }).allowed).toBe(false);
  });
});

describe('parseConsentAnswer', () => {
  it('accepts yes', () => {
    expect(parseConsentAnswer('y')).toBe('granted');
    expect(parseConsentAnswer('Y')).toBe('granted');
    expect(parseConsentAnswer('yes')).toBe('granted');
  });

  it('accepts no', () => {
    expect(parseConsentAnswer('n')).toBe('declined');
    expect(parseConsentAnswer('no')).toBe('declined');
  });

  it('treats an empty answer as no', () => {
    expect(parseConsentAnswer('')).toBe('declined');
    expect(parseConsentAnswer('   ')).toBe('declined');
  });

  it('rejects an answer it does not understand', () => {
    expect(parseConsentAnswer('maybe')).toBeNull();
  });
});

describe('consent storage', () => {
  it('round-trips a record through a file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-consent-'));
    const path = join(directory, 'consent.json');

    const record = buildConsentRecord('granted', new Date('2024-03-17T14:28:03.000Z'));
    await writeConsent(record, path);

    expect(await readConsent(path)).toEqual(record);
  });

  it('reads a missing file as no consent', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-consent-'));

    expect(await readConsent(join(directory, 'nothing-here.json'))).toBeNull();
  });

  it('reads a corrupt file as no consent', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-consent-'));
    const path = join(directory, 'consent.json');

    await writeFile(path, 'not json at all');

    expect(await readConsent(path)).toBeNull();
  });

  it('reads a record at the wrong version as no consent', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-consent-'));
    const path = join(directory, 'consent.json');

    await writeFile(
      path,
      JSON.stringify({
        kind: 'ai-upload',
        decision: 'granted',
        version: '0',
        decidedAt: '2024-03-17T14:28:03.000Z',
      }),
    );

    expect(await readConsent(path)).toBeNull();
  });

  it('writes a record at the current version', () => {
    expect(buildConsentRecord('granted').version).toBe(CONSENT_VERSION);
  });
});
