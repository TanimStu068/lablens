import { access, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CONSENT_VERSION, isConsentCurrent, type ConsentRecord } from '@lablens/shared';
import { maskToken, tokenFingerprint, type CliConfig } from './config.js';
import { listQueuedUploads } from './offline.js';

/**
 * The `lablens doctor` command.
 *
 * When something does not work, the question is always the same: which of
 * the five moving parts is broken? The doctor answers that by checking each
 * one and saying what it found, including when the answer is "that part is
 * fine".
 *
 * The output is deliberately plain text with a status marker per line, so it
 * reads the same in a terminal, in CI, and in a bug report.
 */

/** How a single check turned out. */
export type CheckStatus = 'ok' | 'warn' | 'fail';

/** The result of one check. */
export interface CheckResult {
  /** What was checked. */
  readonly name: string;
  /** How it turned out. */
  readonly status: CheckStatus;
  /** What was found. */
  readonly detail: string;
  /** What to do about it, when there is something to do. */
  readonly hint?: string;
}

/** The result of a whole diagnostic run. */
export interface DoctorReport {
  /** Every check, in the order they ran. */
  readonly checks: readonly CheckResult[];
  /** Whether every check passed. */
  readonly ok: boolean;
}

/** The inputs to {@link runDoctor}. */
export interface DoctorOptions {
  /** The stored configuration, when there is one. */
  readonly config: CliConfig | null;
  /** The server the CLI would talk to. */
  readonly serverUrl: string;
  /** The token the CLI would use. */
  readonly token: string | undefined;
  /** Where the token came from. */
  readonly tokenSource: 'flag' | 'env' | 'config' | 'none';
  /** The stored consent record. */
  readonly consent: ConsentRecord | null;
  /** The environment. */
  readonly env: NodeJS.ProcessEnv;
  /** The fetch implementation. Injectable for tests. */
  readonly fetchImpl?: typeof fetch;
}

/** How long a diagnostic request waits before giving up. */
const PROBE_TIMEOUT_MS = 5_000;

/**
 * Runs every diagnostic check.
 *
 * The checks are ordered by how quickly they fail: a missing configuration
 * file is found without touching the network, so it comes first.
 */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const checks: CheckResult[] = [];

  checks.push(checkNodeVersion());
  checks.push(checkConfigFile(options.config));
  checks.push(checkToken(options.token, options.tokenSource));
  checks.push(checkConsent(options.consent));
  checks.push(await checkWritableDirectory(options.env));
  checks.push(await checkOfflineQueue(options.serverUrl));

  const probe = await probeServer(options);
  checks.push(probe.check);

  return {
    checks,
    ok: checks.every((check) => check.status !== 'fail'),
  };
}

/** Checks that the Node.js version is one this tool supports. */
function checkNodeVersion(): CheckResult {
  const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);

  if (Number.isNaN(major)) {
    return { name: 'Node.js version', status: 'warn', detail: 'could not be determined' };
  }

  if (major < 20) {
    return {
      name: 'Node.js version',
      status: 'fail',
      detail: `v${process.versions.node}`,
      hint: 'LabLens needs Node.js 20 or newer. Install a current LTS release.',
    };
  }

  return { name: 'Node.js version', status: 'ok', detail: `v${process.versions.node}` };
}

/** Checks that the configuration file exists and is readable. */
function checkConfigFile(config: CliConfig | null): CheckResult {
  if (config === null) {
    return {
      name: 'Configuration',
      status: 'fail',
      detail: 'not set up',
      hint: 'Run `lablens init` to choose a server and store a token.',
    };
  }

  return {
    name: 'Configuration',
    status: 'ok',
    detail: `${config.serverUrl} (saved ${config.updatedAt})`,
  };
}

/** Checks that a token is available and reports where it came from. */
function checkToken(token: string | undefined, source: DoctorOptions['tokenSource']): CheckResult {
  if (token === undefined || token.length === 0) {
    return {
      name: 'Authentication token',
      status: 'fail',
      detail: 'not set',
      hint: 'Run `lablens init`, or pass --token, or set LABLENS_TOKEN.',
    };
  }

  const sourceName =
    source === 'config'
      ? 'saved config'
      : source === 'env'
        ? 'LABLENS_TOKEN'
        : source === 'flag'
          ? 'command line'
          : 'unknown source';

  return {
    name: 'Authentication token',
    status: 'ok',
    detail: `${maskToken(token)} from ${sourceName} (${tokenFingerprint(token)})`,
  };
}

/** Checks the consent record and says what it actually permits. */
function checkConsent(consent: ConsentRecord | null): CheckResult {
  if (consent === null) {
    return {
      name: 'AI consent',
      status: 'warn',
      detail: 'not given yet',
      hint: 'The first `lablens record` will ask. Until then nothing is sent to an AI provider.',
    };
  }

  if (!isConsentCurrent(consent)) {
    return {
      name: 'AI consent',
      status: 'warn',
      detail: `recorded for version ${consent.version}, but the current terms are version ${CONSENT_VERSION}`,
      hint: 'The terms changed, so you will be asked again. Delete the consent file to reset it.',
    };
  }

  if (consent.decision === 'declined') {
    return {
      name: 'AI consent',
      status: 'ok',
      detail: 'declined — sessions are recorded but nothing is sent to an AI provider',
      hint: 'Delete the consent file if you change your mind.',
    };
  }

  return {
    name: 'AI consent',
    status: 'ok',
    detail: `granted on ${consent.decidedAt} — sessions may be sent to an AI provider`,
    hint: 'Pass --no-ai to keep a single session local.',
  };
}

/** Checks that the configuration directory can actually be written to. */
async function checkWritableDirectory(env: NodeJS.ProcessEnv): Promise<CheckResult> {
  const home = env['HOME'] ?? env['USERPROFILE'] ?? homedir();
  const target = join(home, '.config', 'lablens');

  try {
    await mkdirp(target);
    await access(target, constants.W_OK);
    return { name: 'Configuration directory', status: 'ok', detail: target };
  } catch (error) {
    return {
      name: 'Configuration directory',
      status: 'fail',
      detail: `${target} is not writable`,
      hint: `LabLens cannot save settings here. ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Creates a directory, ignoring the case where it already exists. */
async function mkdirp(target: string): Promise<void> {
  await mkdir(target, { recursive: true });
}

/** The outcome of probing the server. */
interface ProbeResult {
  readonly check: CheckResult;
}

/** Probes the server: is it up, and does the token work? */
async function probeServer(options: DoctorOptions): Promise<ProbeResult> {
  const doFetch = options.fetchImpl ?? fetch;
  const base = options.serverUrl.replace(/\/+$/, '');

  // The health check needs no token, so it separates "the server is not
  // running" from "the token is wrong".
  let health: Response;
  try {
    health = await doFetch(`${base}/api/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
  } catch (error) {
    return {
      check: {
        name: 'Server',
        status: 'fail',
        detail: `${options.serverUrl} did not respond`,
        hint:
          `Start it with \`pnpm dev\`, or check that the address is right. ` +
          `${error instanceof Error ? error.message : String(error)}`,
      },
    };
  }

  if (!health.ok) {
    return {
      check: {
        name: 'Server',
        status: 'fail',
        detail: `${options.serverUrl} returned HTTP ${health.status}`,
        hint: 'The server is running but something in front of it is unhappy. Check its logs.',
      },
    };
  }

  // Now the token. The health check passing does not mean the token works.
  if (options.token === undefined || options.token.length === 0) {
    return {
      check: {
        name: 'Server',
        status: 'warn',
        detail: `${options.serverUrl} is healthy`,
        hint: 'No token, so authenticated routes were not tested.',
      },
    };
  }

  let authenticated: Response;
  try {
    authenticated = await doFetch(`${base}/api/sessions`, {
      headers: { authorization: `Bearer ${options.token}` },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      check: {
        name: 'Server',
        status: 'warn',
        detail: `${options.serverUrl} is healthy, but the authenticated request failed`,
        hint: error instanceof Error ? error.message : String(error),
      },
    };
  }

  if (authenticated.status === 401 || authenticated.status === 403) {
    return {
      check: {
        name: 'Server',
        status: 'fail',
        detail: `${options.serverUrl} is healthy, but the token was rejected (HTTP ${authenticated.status})`,
        hint: 'The token does not match the server. Re-run `lablens init` and paste the token the server was started with.',
      },
    };
  }

  if (!authenticated.ok) {
    return {
      check: {
        name: 'Server',
        status: 'warn',
        detail: `${options.serverUrl} is healthy, but /api/sessions returned HTTP ${authenticated.status}`,
        hint: 'The token was accepted. The server may have no sessions yet, which is fine.',
      },
    };
  }

  return {
    check: {
      name: 'Server',
      status: 'ok',
      detail: `${options.serverUrl} is healthy and the token works`,
    },
  };
}

/** The marker shown next to each check. */
export function statusMarker(status: CheckStatus): string {
  if (status === 'ok') return '✓';
  if (status === 'warn') return '!';
  return '✗';
}

/** Renders a diagnostic report as plain text. */
export function renderDoctor(report: DoctorReport): string {
  const lines: string[] = ['LabLens diagnostics', ''];

  for (const check of report.checks) {
    lines.push(`${statusMarker(check.status)} ${check.name}: ${check.detail}`);
    if (check.hint !== undefined) {
      lines.push(`    → ${check.hint}`);
    }
  }

  lines.push('');
  lines.push(
    report.ok
      ? 'Everything checks out. Run `lablens record` to capture a lab session.'
      : 'Something above needs fixing. Start with the ✗ lines.',
  );

  return lines.join('\n');
}

/**
 * Checks whether uploads are waiting to be sent.
 *
 * A queued upload means the server was unreachable at some point. The
 * check reports it as a warning rather than a failure: the work is safe,
 * it just has not been sent yet.
 */
async function checkOfflineQueue(serverUrl: string): Promise<CheckResult> {
  const queued = await listQueuedUploads();
  const forServer = queued.filter((upload) => upload.serverUrl === serverUrl);

  if (forServer.length === 0) {
    return {
      name: 'Offline queue',
      status: 'ok',
      detail: 'No uploads are waiting to be sent.',
    };
  }

  return {
    name: 'Offline queue',
    status: 'warn',
    detail: `${forServer.length} upload(s) are waiting to be sent to ${serverUrl}.`,
    hint: 'They are sent automatically by the next command that reaches the server.',
  };
}
