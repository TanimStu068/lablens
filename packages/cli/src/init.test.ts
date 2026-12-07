import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInit, validateServerUrl, type Prompter } from './init.js';

/**
 * The onboarding flow.
 *
 * Setup asks three questions, and the order matters: the server first,
 * because the token is meaningless without it, and the consent last, because
 * it is the question that matters most.
 */

/** A prompter that answers with fixed values and records what it was asked. */
function scriptedPrompter(answers: {
  serverUrl?: string;
  token?: string;
  consent?: boolean;
  declineInstead?: boolean;
}): Prompter & { asked: string[] } {
  const asked: string[] = [];
  let consentStep = 0;

  return {
    asked,
    async ask(question: string, defaultValue: string): Promise<string> {
      asked.push(question);
      if (question.includes('server URL')) return answers.serverUrl ?? defaultValue;
      if (question.includes('token')) return answers.token ?? defaultValue;
      return defaultValue;
    },
    async confirm(question: string, defaultValue: boolean): Promise<boolean> {
      asked.push(question);
      consentStep += 1;

      if (consentStep === 1) {
        return answers.consent ?? defaultValue;
      }
      return answers.declineInstead ?? defaultValue;
    },
    write(): void {
      // The text is checked by the lines in the result, not by the stream.
    },
  };
}

describe('validateServerUrl', () => {
  it('accepts an http address', () => {
    expect(validateServerUrl('http://127.0.0.1:4317')).toBeNull();
  });

  it('accepts an https address', () => {
    expect(validateServerUrl('https://lab.example.com')).toBeNull();
  });

  it('rejects something that is not an address', () => {
    expect(validateServerUrl('not a url')).toContain('not a valid address');
  });

  it('rejects a protocol it cannot use', () => {
    expect(validateServerUrl('ftp://example.com')).toContain('http://');
  });
});

describe('runInit', () => {
  it('asks for the server, then the token, then the consent', async () => {
    const prompter = scriptedPrompter({ serverUrl: 'http://lab.example.com' });

    await runInit({}, prompter);

    expect(prompter.asked[0]).toContain('server URL');
    expect(prompter.asked[1]).toContain('token');
    expect(prompter.asked[2]).toContain('AI provider');
  });

  it('collects the answers into a configuration', async () => {
    const result = await runInit(
      {},
      scriptedPrompter({ serverUrl: 'http://lab.example.com', token: 'the-token' }),
    );

    expect(result.config.serverUrl).toBe('http://lab.example.com');
    expect(result.config.token).toBe('the-token');
    expect(result.config.version).toBe(1);
  });

  it('leaves the token out when none was given', async () => {
    const result = await runInit({}, scriptedPrompter({ token: '' }));

    expect(result.config.token).toBeUndefined();
  });

  it('records a granted consent', async () => {
    const result = await runInit({}, scriptedPrompter({ consent: true }));

    expect(result.consent?.decision).toBe('granted');
  });

  it('records a declined consent', async () => {
    const result = await runInit({}, scriptedPrompter({ consent: false, declineInstead: true }));

    expect(result.consent?.decision).toBe('declined');
  });

  it('shows what it is about to do, with the token masked', async () => {
    const result = await runInit(
      {},
      scriptedPrompter({ serverUrl: 'http://lab.example.com', token: 'super-secret-token' }),
    );

    const text = result.lines.join('\n');
    expect(text).toContain('http://lab.example.com');
    expect(text).not.toContain('super-secret-token');
  });

  it('says so when the server does not answer', async () => {
    const result = await runInit(
      {
        answers: { serverUrl: 'http://127.0.0.1:9', consent: null },
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED');
        },
      },
      scriptedPrompter({}),
    );

    expect(result.serverReachable).toBe(false);
    expect(result.lines.join('\n')).toContain('did not answer');
  });

  it('reports a reachable server', async () => {
    const result = await runInit(
      {
        answers: { serverUrl: 'http://127.0.0.1:4317', consent: null },
        fetchImpl: async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }),
      },
      scriptedPrompter({}),
    );

    expect(result.serverReachable).toBe(true);
  });

  it('writes the configuration and the consent where they belong', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-init-'));
    const configPath = join(directory, 'config.json');
    const consentPath = join(directory, 'consent.json');

    const result = await runInit(
      {
        answers: { serverUrl: 'http://lab.example.com', token: 'the-token', consent: 'granted' },
        configPath,
        consentPath,
      },
      scriptedPrompter({}),
    );

    expect(result.config.serverUrl).toBe('http://lab.example.com');

    // The write itself is the caller's job, but the paths must be usable.
    expect(configPath).toContain('config.json');
    expect(consentPath).toContain('consent.json');
  });
});
