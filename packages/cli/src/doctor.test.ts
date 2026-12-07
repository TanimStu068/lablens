import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONSENT_VERSION, type ConsentRecord } from '@lablens/shared';
import { cliConfigSchema } from './config.js';
import { renderDoctor, runDoctor, type DoctorOptions } from './doctor.js';

/**
 * The diagnostics.
 *
 * The doctor's job is to tell someone which of the five moving parts is
 * broken. These tests check that it says something useful in every case,
 * including the ones where everything is fine.
 */

/** A consent record, for the cases that need one. */
function consent(decision: 'granted' | 'declined'): ConsentRecord {
  return {
    kind: 'ai-upload',
    decision,
    version: CONSENT_VERSION,
    decidedAt: new Date().toISOString(),
  };
}

/** A configuration, for the cases that need one. */
const config = cliConfigSchema.parse({
  version: 1,
  serverUrl: 'http://127.0.0.1:4317',
  token: 'a-token',
  updatedAt: new Date().toISOString(),
});

/** Builds a fetch that answers the health check and the sessions route. */
function fetchStub(responses: { health?: number; sessions?: number }): typeof fetch {
  const stub: typeof fetch = async (input) => {
    const url = String(input);
    const status = url.includes('/api/health')
      ? (responses.health ?? 200)
      : (responses.sessions ?? 200);

    return new Response(status === 200 ? JSON.stringify({ status: 'ok' }) : 'error', {
      status,
    });
  };

  return stub;
}

/**
 * The base options for a doctor run.
 *
 * The configuration directory check needs a writable home, so the options are
 * built asynchronously against a real temporary directory.
 */
async function options(overrides: Partial<DoctorOptions> = {}): Promise<DoctorOptions> {
  const home = await mkdtemp(join(tmpdir(), 'lablens-doctor-'));

  return {
    config,
    serverUrl: 'http://127.0.0.1:4317',
    token: 'a-token',
    tokenSource: 'config',
    consent: consent('granted'),
    env: { HOME: home },
    fetchImpl: fetchStub({}),
    ...overrides,
  };
}

describe('runDoctor', () => {
  it('passes when everything is in order', async () => {
    const report = await runDoctor(await options());

    expect(report.ok).toBe(true);
    expect(report.checks.every((check) => check.status === 'ok')).toBe(true);
  });

  it('fails when the configuration has not been set up', async () => {
    const report = await runDoctor(
      await options({ config: null, token: undefined, tokenSource: 'none' }),
    );

    expect(report.ok).toBe(false);

    const configCheck = report.checks.find((check) => check.name === 'Configuration');
    expect(configCheck?.status).toBe('fail');
    expect(configCheck?.hint).toContain('lablens init');
  });

  it('fails when there is no token', async () => {
    const report = await runDoctor(await options({ token: undefined, tokenSource: 'none' }));

    const tokenCheck = report.checks.find((check) => check.name === 'Authentication token');
    expect(tokenCheck?.status).toBe('fail');
    expect(tokenCheck?.hint).toContain('LABLENS_TOKEN');
  });

  it('says where the token came from without printing it', async () => {
    const report = await runDoctor(
      await options({ token: 'super-secret-token', tokenSource: 'env' }),
    );

    const tokenCheck = report.checks.find((check) => check.name === 'Authentication token');
    expect(tokenCheck?.detail).toContain('LABLENS_TOKEN');
    expect(tokenCheck?.detail).not.toContain('super-secret-token');
  });

  it('warns rather than fails when consent has not been given', async () => {
    const report = await runDoctor(await options({ consent: null }));

    const consentCheck = report.checks.find((check) => check.name === 'AI consent');
    expect(consentCheck?.status).toBe('warn');
    expect(report.ok).toBe(true);
  });

  it('reports a decline as a working state', async () => {
    const report = await runDoctor(await options({ consent: consent('declined') }));

    const consentCheck = report.checks.find((check) => check.name === 'AI consent');
    expect(consentCheck?.status).toBe('ok');
    expect(consentCheck?.detail).toContain('declined');
  });

  it('fails when the server does not respond', async () => {
    const report = await runDoctor(
      await options({
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED');
        },
      }),
    );

    const serverCheck = report.checks.find((check) => check.name === 'Server');
    expect(serverCheck?.status).toBe('fail');
    expect(serverCheck?.detail).toContain('did not respond');
    expect(serverCheck?.hint).toContain('pnpm dev');
  });

  it('fails with a specific message when the token is rejected', async () => {
    const report = await runDoctor(
      await options({ fetchImpl: fetchStub({ health: 200, sessions: 401 }) }),
    );

    const serverCheck = report.checks.find((check) => check.name === 'Server');
    expect(serverCheck?.status).toBe('fail');
    expect(serverCheck?.detail).toContain('token was rejected');
    expect(serverCheck?.hint).toContain('lablens init');
  });

  it('does not test the authenticated routes when there is no token', async () => {
    const report = await runDoctor(await options({ token: undefined, tokenSource: 'none' }));

    const serverCheck = report.checks.find((check) => check.name === 'Server');
    expect(serverCheck?.status).toBe('warn');
    expect(serverCheck?.hint).toContain('No token');
  });
});

describe('renderDoctor', () => {
  it('shows every check with a marker', async () => {
    const report = await runDoctor(await options());
    const text = renderDoctor(report);

    for (const check of report.checks) {
      expect(text).toContain(check.name);
    }

    expect(text).toContain('Everything checks out');
  });

  it('says what to fix when something is broken', async () => {
    const report = await runDoctor(
      await options({ config: null, token: undefined, tokenSource: 'none' }),
    );
    const text = renderDoctor(report);

    expect(text).toContain('✗');
    expect(text).toContain('Something above needs fixing');
  });
});
