import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';

/**
 * The CLI's stored configuration.
 *
 * The recorder needs three things before it can do anything useful: which
 * server to talk to, which token to use, and whether the student has agreed
 * to AI analysis. Asking for them on every invocation would be tedious;
 * remembering them silently would hide what is being sent.
 *
 * So the configuration is stored, but it is stored *transparently*:
 *
 *   - `lablens init` is what writes it, and it shows every value first.
 *   - `lablens doctor` is what reads it back, and it shows it again.
 *   - The token is never printed in full. The diagnostics show a fingerprint.
 *   - The consent decision lives in its own file, next to this one, so that
 *     "delete the consent file" keeps working exactly as the terms promise.
 */

/** The stored configuration. */
export const cliConfigSchema = z.object({
  /** The version of the config format. */
  version: z.literal(1),
  /** The server the recorder talks to. */
  serverUrl: z.string().url(),
  /** The bearer token for that server. */
  token: z.string().min(1).optional(),
  /**
   * The identity this machine records as.
   *
   * The server uses it to decide which sessions this student may read. It is
   * sent as the `x-lablens-student-id` header, and it must match the student
   * id the session was created with.
   */
  studentId: z
    .string()
    .min(1)
    .max(128)
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
      'A student id may contain only letters, digits, dots, dashes and underscores',
    )
    .optional(),
  /**
   * The lab the last successful upload used.
   *
   * When the server cannot be reached there is no way to ask it which labs
   * it has, so this is the fallback: the session is queued against the lab
   * the student was working on last time.
   */
  lastLabId: z.string().min(1).max(200).optional(),
  /** When the configuration was written, as an ISO-8601 timestamp. */
  updatedAt: z.string().datetime(),
});
export type CliConfig = z.infer<typeof cliConfigSchema>;

/** The default server, used when nothing else is configured. */
export const DEFAULT_SERVER_URL = 'http://127.0.0.1:4317';

/**
 * Where the configuration lives.
 *
 * It sits beside the consent file so that both live or fall together in the
 * user's home directory rather than in whichever project happens to be open.
 */
export function configFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env['HOME'] ?? env['USERPROFILE'] ?? '.';
  return `${home}/.config/lablens/config.json`;
}

/**
 * Reads the stored configuration.
 *
 * A missing or unreadable file is not an error — it means the CLI has not
 * been set up yet, and every caller treats that the same way.
 */
export async function readConfig(path: string = configFilePath()): Promise<CliConfig | null> {
  try {
    const contents = await readFile(path, 'utf8');
    const parsed = cliConfigSchema.safeParse(JSON.parse(contents));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Writes the configuration. */
export async function writeConfig(
  config: CliConfig,
  path: string = configFilePath(),
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

/**
 * Resolves the settings a command should actually use.
 *
 * The precedence is deliberate: an explicit flag beats an environment
 * variable, which beats the stored configuration, which beats the default.
 * That way a stored token is a convenience rather than a trap — a one-off
 * command can override it without editing anything.
 */
export interface ResolvedSettings {
  /** The server to talk to. */
  readonly serverUrl: string;
  /** The token to use, when there is one. */
  readonly token: string | undefined;
  /** The student identity to send, when there is one. */
  readonly studentId: string | undefined;
  /** Where the server URL came from. */
  readonly serverUrlSource: 'flag' | 'env' | 'config' | 'default';
  /** Where the token came from. */
  readonly tokenSource: 'flag' | 'env' | 'config' | 'none';
  /** Where the student identity came from. */
  readonly studentIdSource: 'flag' | 'env' | 'config' | 'none';
}

/** The inputs to {@link resolveSettings}. */
export interface ResolveSettingsInput {
  /** The server URL given on the command line. */
  readonly flagServerUrl?: string | undefined;
  /** The token given on the command line. */
  readonly flagToken?: string | undefined;
  /** The student identity given on the command line. */
  readonly flagStudentId?: string | undefined;
  /** The stored configuration. */
  readonly config: CliConfig | null;
  /** The environment. */
  readonly env: NodeJS.ProcessEnv;
}

/** Works out which server and token a command should use. */
export function resolveSettings(input: ResolveSettingsInput): ResolvedSettings {
  const envServerUrl = input.env['LABLENS_SERVER_URL'];
  const envToken = input.env['LABLENS_TOKEN'];
  const envStudentId = input.env['LABLENS_STUDENT_ID'];

  let serverUrl = DEFAULT_SERVER_URL;
  let serverUrlSource: ResolvedSettings['serverUrlSource'] = 'default';

  if (input.config !== null) {
    serverUrl = input.config.serverUrl;
    serverUrlSource = 'config';
  }
  if (envServerUrl !== undefined && envServerUrl !== '') {
    serverUrl = envServerUrl;
    serverUrlSource = 'env';
  }
  if (input.flagServerUrl !== undefined && input.flagServerUrl !== '') {
    serverUrl = input.flagServerUrl;
    serverUrlSource = 'flag';
  }

  let token: string | undefined;
  let tokenSource: ResolvedSettings['tokenSource'] = 'none';

  if (input.config?.token !== undefined) {
    token = input.config.token;
    tokenSource = 'config';
  }
  if (envToken !== undefined && envToken !== '') {
    token = envToken;
    tokenSource = 'env';
  }
  if (input.flagToken !== undefined && input.flagToken !== '') {
    token = input.flagToken;
    tokenSource = 'flag';
  }

  // The student identity normally comes from the environment or the saved
  // configuration, because it is a property of the machine. A flag can
  // override it, for the case where one machine records for two students.
  let studentId: string | undefined;
  let studentIdSource: ResolvedSettings['studentIdSource'] = 'none';

  if (input.config?.studentId !== undefined) {
    studentId = input.config.studentId;
    studentIdSource = 'config';
  }
  if (envStudentId !== undefined && envStudentId !== '') {
    studentId = envStudentId;
    studentIdSource = 'env';
  }
  if (input.flagStudentId !== undefined && input.flagStudentId !== '') {
    studentId = input.flagStudentId;
    studentIdSource = 'flag';
  }

  return { serverUrl, token, studentId, serverUrlSource, tokenSource, studentIdSource };
}

/**
 * Remembers the lab a session was recorded against.
 *
 * The lab is remembered so that a recording made while the server is down
 * still knows which lab it belongs to. A failure to remember it is not an
 * error: the recording itself already succeeded, and the fallback is simply
 * unavailable.
 */
export async function rememberLabId(
  labId: string,
  path: string = configFilePath(),
  fallbackServerUrl?: string,
): Promise<void> {
  const config = await readConfig(path);

  // There may be no configuration yet — the student never ran `lablens init`
  // and just used flags. The remembered lab is still worth keeping, so a
  // minimal configuration is written to hold it.
  const base: CliConfig = config
    ? config
    : {
        version: 1,
        serverUrl: fallbackServerUrl ?? DEFAULT_SERVER_URL,
        updatedAt: new Date().toISOString(),
      };

  if (config !== null && config.lastLabId === labId) return;

  await writeConfig({ ...base, lastLabId: labId, updatedAt: new Date().toISOString() }, path);
}

/**
 * A short, non-reversible fingerprint of a token.
 *
 * It is enough to tell two tokens apart — "is the one I stored the one the
 * server expects?" — without printing the secret itself.
 */
export function tokenFingerprint(token: string | undefined): string {
  if (token === undefined || token.length === 0) return 'not set';

  let hash = 0x811c9dc5;
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return `…${token.slice(-4)} (${hash.toString(16).padStart(8, '0')})`;
}

/**
 * A masked rendering of a token, for display.
 *
 * Only the last few characters survive. A token shorter than eight characters
 * is hidden entirely, because a short token is more likely to be the whole
 * secret than a recognisable tail of one.
 */
export function maskToken(token: string | undefined): string {
  if (token === undefined || token.length === 0) return 'not set';
  if (token.length < 8) return '********';
  return `${'*'.repeat(Math.max(4, token.length - 4))}${token.slice(-4)}`;
}
