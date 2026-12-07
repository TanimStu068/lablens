import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { CONSENT_TEXT, type ConsentRecord } from '@lablens/shared';
import { DEFAULT_SERVER_URL, maskToken, type CliConfig } from './config.js';
import { buildConsentRecord, type ConsentAnswer } from './recorder.js';

/**
 * The `lablens init` command.
 *
 * Onboarding is three questions: which server, which token, and may I send
 * this to an AI. Each has a default, each can be skipped, and the answers are
 * shown back before anything is written.
 *
 * The order matters. The server is asked for first because the token is
 * meaningless without it, and the consent is asked for last because it is the
 * question that matters most — by then the student has seen exactly what
 * LabLens is and where it sends things.
 */

/** The answers the setup collected. */
export interface InitAnswers {
  /** The server to talk to. */
  readonly serverUrl: string;
  /** The token for that server, when one was given. */
  readonly token?: string | undefined;
  /** The consent decision, when one was made. */
  readonly consent: ConsentAnswer | null;
}

/** What `init` should do. */
export interface InitOptions {
  /** The answers, when they are supplied rather than asked for. */
  readonly answers?: InitAnswers | undefined;
  /** Where the configuration is written. */
  readonly configPath?: string | undefined;
  /** Where the consent record is written. */
  readonly consentPath?: string | undefined;
  /** Whether the questions can be asked. */
  readonly interactive?: boolean;
  /** The fetch implementation, for the server probe. */
  readonly fetchImpl?: typeof fetch;
}

/** The outcome of a setup run. */
export interface InitResult {
  /** The configuration that was written. */
  readonly config: CliConfig;
  /** The consent record that was written, when one was. */
  readonly consent: ConsentRecord | null;
  /** The lines shown to the student. */
  readonly lines: readonly string[];
  /** Whether the server answered when it was probed. */
  readonly serverReachable: boolean;
}

/**
 * Asks a question and returns the trimmed answer.
 *
 * An empty answer keeps the default, which is the right behaviour for a
 * setup flow: pressing Enter should never be a mistake.
 */
export interface Prompter {
  /** Asks for a value. */
  ask(question: string, defaultValue: string): Promise<string>;
  /** Asks a yes-or-no question. */
  confirm(question: string, defaultValue: boolean): Promise<boolean>;
  /** Writes a line of information. */
  write(text: string): void;
}

/** Builds a prompter that reads from the terminal. */
export function terminalPrompter(): Prompter {
  return {
    async ask(question: string, defaultValue: string): Promise<string> {
      const rl = createInterface({ input: stdin, output: stdout });
      try {
        const answer = (await rl.question(`${question} [${defaultValue}]: `)).trim();
        return answer.length === 0 ? defaultValue : answer;
      } finally {
        rl.close();
      }
    },
    async confirm(question: string, defaultValue: boolean): Promise<boolean> {
      const rl = createInterface({ input: stdin, output: stdout });
      try {
        const answer = (await rl.question(`${question} [${defaultValue ? 'Y/n' : 'y/N'}]: `))
          .trim()
          .toLowerCase();
        if (answer.length === 0) return defaultValue;
        return answer === 'y' || answer === 'yes';
      } finally {
        rl.close();
      }
    },
    write(text: string): void {
      stdout.write(text);
    },
  };
}

/**
 * Builds a prompter for a run that cannot ask anything.
 *
 * It takes the defaults and says so, rather than hanging on a question that
 * nobody is there to answer.
 */
export function silentPrompter(): Prompter {
  return {
    ask(_question: string, defaultValue: string): Promise<string> {
      return Promise.resolve(defaultValue);
    },
    confirm(_question: string, defaultValue: boolean): Promise<boolean> {
      return Promise.resolve(defaultValue);
    },
    write(text: string): void {
      stdout.write(text);
    },
  };
}

/** Validates a server URL, returning an error message when it is unusable. */
export function validateServerUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return `The address must start with http:// or https:// — got "${value}".`;
    }
    return null;
  } catch {
    return `"${value}" is not a valid address. It should look like ${DEFAULT_SERVER_URL}.`;
  }
}

/**
 * Runs the setup.
 *
 * When the answers are supplied they are used as-is, which is what makes the
 * command testable and scriptable.
 */
export async function runInit(
  options: InitOptions,
  prompter: Prompter = options.interactive === false ? silentPrompter() : terminalPrompter(),
): Promise<InitResult> {
  const lines: string[] = [];

  lines.push('Welcome to LabLens.');
  lines.push('');
  lines.push('This sets up three things: where LabLens sends your sessions, the');
  lines.push('token it authenticates with, and whether it may use an AI provider.');
  lines.push('');

  let serverUrl = DEFAULT_SERVER_URL;
  let token: string | undefined;
  let consentAnswer: ConsentAnswer | null = null;

  if (options.answers !== undefined) {
    serverUrl = options.answers.serverUrl;
    token = options.answers.token;
    consentAnswer = options.answers.consent;
  } else {
    const answer = await prompter.ask('Lab server URL', DEFAULT_SERVER_URL);
    const urlError = validateServerUrl(answer);
    if (urlError !== null) {
      throw new Error(urlError);
    }
    serverUrl = answer;

    const tokenAnswer = await prompter.ask('Server token (leave empty if the server has none)', '');
    token = tokenAnswer.length === 0 ? undefined : tokenAnswer;

    prompter.write('');
    prompter.write(CONSENT_TEXT);
    prompter.write('');
    prompter.write('');

    consentAnswer = await askConsent(prompter);
  }

  const config: CliConfig = {
    version: 1,
    serverUrl,
    ...(token === undefined ? {} : { token }),
    updatedAt: new Date().toISOString(),
  };

  const consent = consentAnswer === null ? null : buildConsentRecord(consentAnswer);

  const serverReachable = await probeServer(serverUrl, options.fetchImpl);

  lines.push('');
  lines.push('Here is what LabLens will do:');
  lines.push(`  Server       ${serverUrl}`);
  lines.push(`  Token        ${token === undefined ? 'none' : maskToken(token)}`);
  lines.push(
    `  AI analysis  ${
      consentAnswer === null
        ? 'not decided yet — you will be asked on the first recording'
        : consentAnswer === 'granted'
          ? 'allowed — sessions may be sent to an AI provider'
          : 'not allowed — sessions are recorded but never sent to an AI provider'
    }`,
  );
  lines.push(`  Server       ${serverReachable ? 'responded' : 'did not respond'}`);

  if (!serverReachable) {
    lines.push('');
    lines.push(`  The server at ${serverUrl} did not answer. That is fine for now —`);
    lines.push('  LabLens stores the address and tries again on the next command.');
    lines.push('  Run `lablens doctor` once the server is up.');
  }

  return { config, consent, lines, serverReachable };
}

/** Asks the consent question and turns the answer into a decision. */
async function askConsent(prompter: Prompter): Promise<ConsentAnswer | null> {
  const granted = await prompter.confirm(
    'May LabLens send your sessions to an AI provider?',
    false,
  );

  if (granted) return 'granted';

  const declined = await prompter.confirm('Record sessions locally without any AI analysis?', true);
  return declined ? 'declined' : null;
}

/** Checks whether the server answers, without failing the setup when it does not. */
async function probeServer(serverUrl: string, fetchImpl?: typeof fetch): Promise<boolean> {
  const doFetch = fetchImpl ?? fetch;

  try {
    const response = await doFetch(`${serverUrl.replace(/\/+$/, '')}/api/health`, {
      signal: AbortSignal.timeout(3_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
