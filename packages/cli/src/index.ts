import { z } from 'zod';

/**
 * Command-line surface of the `lablens` recorder.
 *
 * Arguments arrive as raw strings from the shell, so every value is parsed
 * with a zod schema before it reaches application logic.
 */

export const cliOptionsSchema = z.object({
  /** Title given to the recorded session. */
  title: z.string().min(1).max(200).default('Untitled lab session'),
  /**
   * The lab the session is recorded against.
   *
   * The server keeps a session against a lab. When it is not given, the
   * server's first lab is used.
   */
  labId: z.string().min(1).max(200).optional(),
  /**
   * Server the recorder should publish to.
   *
   * Optional, because `lablens init` saves one. When it is not given, the
   * saved server is used, and the built-in default is the last resort.
   */
  serverUrl: z.string().url().optional(),
  /**
   * The bearer token for the server.
   *
   * The server authenticates every session endpoint, so a token is needed
   * to upload or to fetch a report. It comes from `--token` or the
   * `LABLENS_TOKEN` environment variable.
   */
  token: z.string().min(1).max(4096).optional(),
  /**
   * The identity the recording belongs to.
   *
   * The server uses it to decide who may read the session, so it must match
   * the identity the server knows the student by. It comes from
   * `--student-id`, the `LABLENS_STUDENT_ID` environment variable, or the
   * saved configuration.
   */
  studentId: z.string().min(1).max(128).optional(),
  /** Print the parsed options and exit without recording anything. */
  dryRun: z.boolean().default(false),
  /**
   * Record the session but never send any of it to an AI provider.
   *
   * The session is still uploaded, so the dashboard can show it; nothing
   * from it reaches a model. This is the flag to reach for when the
   * student does not want their work analysed.
   */
  noAi: z.boolean().default(false),
  /**
   * Skip the first-run consent prompt.
   *
   * Set when the consent has already been given, or when the recorder is
   * running unattended. Without it, the recorder asks before it sends
   * anything to an AI provider.
   */
  assumeConsent: z.boolean().default(false),
});

/**
 * Maps the kebab-case flag names accepted on the command line to the
 * camelCase keys used by `cliOptionsSchema`.
 */
const FLAG_TO_OPTION_KEY: Record<string, string> = {
  title: 'title',
  lab: 'labId',
  'server-url': 'serverUrl',
  token: 'token',
  'student-id': 'studentId',
};

/** The flags that take no value. */
const BOOLEAN_FLAGS: Record<string, string> = {
  'dry-run': 'dryRun',
  'no-ai': 'noAi',
  'assume-consent': 'assumeConsent',
};
export type CliOptions = z.infer<typeof cliOptionsSchema>;

/** Parsed representation of the `lablens record` subcommand. */
export const recordCommandSchema = z.object({
  command: z.literal('record'),
  options: cliOptionsSchema,
});
export type RecordCommand = z.infer<typeof recordCommandSchema>;

/** Parsed representation of `lablens hello`. */
export const helloCommandSchema = z.object({
  command: z.literal('hello'),
});
export type HelloCommand = z.infer<typeof helloCommandSchema>;

/** Options for `lablens report`. */
export const reportOptionsSchema = z.object({
  /** The session to report on. */
  session: z.string().min(1).max(200),
  /**
   * Server the report is fetched from.
   *
   * Optional, because `lablens init` saves one. Defaulting it here would
   * make the saved server unreachable.
   */
  serverUrl: z.string().url().optional(),
  /** The bearer token for the server. */
  token: z.string().min(1).max(4096).optional(),
  /** The student identity to send, so the server can check access. */
  studentId: z.string().min(1).max(128).optional(),
  /** Where the report is written. Defaults to the working directory. */
  output: z.string().min(1).max(1024).optional(),
  /** The format to write: markdown, pdf, or both. */
  format: z.enum(['markdown', 'pdf', 'both']).default('both'),
  /** Print the report to stdout instead of writing a file. */
  stdout: z.boolean().default(false),
  /** Regenerate the report on the server instead of using the stored one. */
  regenerate: z.boolean().default(false),
});
export type ReportOptions = z.infer<typeof reportOptionsSchema>;

/** Parsed representation of `lablens report <session>`. */
export const reportCommandSchema = z.object({
  command: z.literal('report'),
  options: reportOptionsSchema,
});
export type ReportCommand = z.infer<typeof reportCommandSchema>;

/** Options for `lablens seed`. */
export const seedOptionsSchema = z.object({
  /**
   * Server the seed request is sent to.
   *
   * Optional, because `lablens init` saves one. Defaulting it here would
   * make the saved server unreachable.
   */
  serverUrl: z.string().url().optional(),
  /** The bearer token for the server. */
  token: z.string().optional(),
  /** Print what would be seeded without sending the request. */
  dryRun: z.boolean().default(false),
});
export type SeedOptions = z.infer<typeof seedOptionsSchema>;

/** Parsed representation of `lablens seed`. */
export const seedCommandSchema = z.object({
  command: z.literal('seed'),
  options: seedOptionsSchema,
});
export type SeedCommand = z.infer<typeof seedCommandSchema>;

/** Options for `lablens init`. */
export const initOptionsSchema = z.object({
  /** Server the recorder should talk to. */
  serverUrl: z.string().url().optional(),
  /** The bearer token for the server. */
  token: z.string().min(1).optional(),
  /** Do not ask any questions; use the defaults. */
  yes: z.boolean().default(false),
  /** Print what would be written without writing it. */
  dryRun: z.boolean().default(false),
});
export type InitOptions = z.infer<typeof initOptionsSchema>;

/** Parsed representation of `lablens init`. */
export const initCommandSchema = z.object({
  command: z.literal('init'),
  options: initOptionsSchema,
});
export type InitCommand = z.infer<typeof initCommandSchema>;

/** Options for `lablens doctor`. */
export const doctorOptionsSchema = z.object({
  /** Server to check. */
  serverUrl: z.string().url().optional(),
  /** The bearer token to check. */
  token: z.string().min(1).optional(),
  /** Print the report as JSON instead of plain text. */
  json: z.boolean().default(false),
});
export type DoctorOptions = z.infer<typeof doctorOptionsSchema>;

/** Parsed representation of `lablens doctor`. */
export const doctorCommandSchema = z.object({
  command: z.literal('doctor'),
  options: doctorOptionsSchema,
});
export type DoctorCommand = z.infer<typeof doctorCommandSchema>;

/** Every command the CLI understands. */
export const cliCommandSchema = z.discriminatedUnion('command', [
  helloCommandSchema,
  recordCommandSchema,
  reportCommandSchema,
  seedCommandSchema,
  initCommandSchema,
  doctorCommandSchema,
]);
export type CliCommand = z.infer<typeof cliCommandSchema>;

/**
 * Turns raw `process.argv` slices into a validated command.
 *
 * @param argv Arguments after the node executable and script path.
 */
export function parseArgs(argv: readonly string[]): CliCommand {
  const [subcommand, ...rest] = argv;

  if (subcommand === undefined || subcommand === 'hello') {
    return { command: 'hello' };
  }

  if (subcommand === 'record') {
    return { command: 'record', options: cliOptionsSchema.parse(parseRecordFlags(rest)) };
  }

  if (subcommand === 'report') {
    return { command: 'report', options: reportOptionsSchema.parse(parseReportFlags(rest)) };
  }

  if (subcommand === 'seed') {
    return { command: 'seed', options: seedOptionsSchema.parse(parseSeedFlags(rest)) };
  }

  if (subcommand === 'init') {
    return { command: 'init', options: initOptionsSchema.parse(parseInitFlags(rest)) };
  }

  if (subcommand === 'doctor') {
    return { command: 'doctor', options: doctorOptionsSchema.parse(parseDoctorFlags(rest)) };
  }

  throw new Error(
    `Unknown command "${subcommand}". Expected one of: hello, record, report, seed, init, doctor.`,
  );
}

/** The flags `lablens init` accepts, mapped to their option keys. */
const INIT_FLAG_TO_OPTION_KEY: Record<string, string> = {
  'server-url': 'serverUrl',
  token: 'token',
};

/** The flags `lablens init` accepts that take no value. */
const INIT_BOOLEAN_FLAGS: Record<string, string> = {
  yes: 'yes',
  'dry-run': 'dryRun',
};

/**
 * Parses the flags for `lablens init`.
 *
 * The command has no positional arguments: there is one setup, and it is
 * this one.
 */
function parseInitFlags(args: readonly string[]): Record<string, unknown> {
  return parseValueFlags(args, INIT_FLAG_TO_OPTION_KEY, INIT_BOOLEAN_FLAGS, [
    '--server-url',
    '--token',
    '--yes',
    '--dry-run',
  ]);
}

/** The flags `lablens doctor` accepts, mapped to their option keys. */
const DOCTOR_FLAG_TO_OPTION_KEY: Record<string, string> = {
  'server-url': 'serverUrl',
  token: 'token',
};

/** The flags `lablens doctor` accepts that take no value. */
const DOCTOR_BOOLEAN_FLAGS: Record<string, string> = {
  json: 'json',
};

/**
 * Parses the flags for `lablens doctor`.
 *
 * The command has no positional arguments: it checks the setup that is
 * configured, not a particular session.
 */
function parseDoctorFlags(args: readonly string[]): Record<string, unknown> {
  return parseValueFlags(args, DOCTOR_FLAG_TO_OPTION_KEY, DOCTOR_BOOLEAN_FLAGS, [
    '--server-url',
    '--token',
    '--json',
  ]);
}

/**
 * Parses flags that take a value, plus flags that do not.
 *
 * The two flag shapes are the same everywhere in this CLI, so they are
 * parsed in one place rather than five.
 */
function parseValueFlags(
  args: readonly string[],
  valueFlags: Record<string, string>,
  booleanFlags: Record<string, string>,
  known: readonly string[],
): Record<string, unknown> {
  const flags: Record<string, unknown> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;

    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument "${arg}". Flags must start with "--".`);
    }

    const name = arg.slice(2);

    if (booleanFlags[name] !== undefined) {
      flags[booleanFlags[name]] = true;
      continue;
    }

    const next = args[index + 1];
    const nextIsValue = next !== undefined && !next.startsWith('--');
    if (!nextIsValue) {
      throw new Error(`Flag "--${name}" requires a value.`);
    }

    const key = valueFlags[name];
    if (key === undefined) {
      throw new Error(`Unknown flag "--${name}". Expected one of: ${known.join(', ')}.`);
    }

    flags[key] = next;
    index += 1;
  }

  return flags;
}

/** The flags `lablens seed` accepts, mapped to their option keys. */
const SEED_FLAG_TO_OPTION_KEY: Record<string, string> = {
  'server-url': 'serverUrl',
  token: 'token',
};

/**
 * Parses the flags for `lablens seed`.
 *
 * The command has no positional arguments: it seeds the whole demo
 * classroom, and there is only one of that.
 */
function parseSeedFlags(args: readonly string[]): Record<string, unknown> {
  const flags: Record<string, unknown> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;

    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument "${arg}". Flags must start with "--".`);
    }

    const name = arg.slice(2);
    const next = args[index + 1];
    const nextIsValue = next !== undefined && !next.startsWith('--');
    if (name === 'dry-run') {
      flags.dryRun = true;
      continue;
    }

    if (!nextIsValue) {
      throw new Error(`Flag "--${name}" requires a value.`);
    }
    const key = SEED_FLAG_TO_OPTION_KEY[name];
    if (key === undefined) {
      throw new Error(
        `Unknown flag "--${name}". Expected one of: --server-url, --token, --dry-run.`,
      );
    }
    flags[key] = next;
    index += 1;
  }

  return flags;
}

/**
 * Parses the flags for `lablens report`.
 *
 * The first positional argument is the session id; everything else is a
 * flag. A session id is required, so the parser fails with a clear message
 * rather than asking the server for a session that was never named.
 */
function parseReportFlags(args: readonly string[]): Record<string, unknown> {
  const flags: Record<string, unknown> = {};
  let session: string | undefined;
  let sessionFlag: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (!arg.startsWith('--')) {
      if (session === undefined) {
        session = arg;
        continue;
      }
      throw new Error(`Unexpected argument "${arg}". Only one session id is accepted.`);
    }
    const name = arg.slice(2);
    const next = args[index + 1];
    const nextIsValue = next !== undefined && !next.startsWith('--');
    const booleanFlag = REPORT_BOOLEAN_FLAGS[name];
    if (booleanFlag !== undefined) {
      flags[booleanFlag] = true;
      continue;
    }
    if (!nextIsValue) {
      throw new Error(`Flag "--${name}" requires a value.`);
    }
    const key = REPORT_FLAG_TO_OPTION_KEY[name];
    if (key === undefined) {
      throw new Error(
        `Unknown flag "--${name}". Expected one of: --session, --server-url, --token, --student-id, --output, --format, --stdout, --regenerate.`,
      );
    }
    if (key === 'session') {
      sessionFlag = next;
      index += 1;
      continue;
    }
    flags[key] = next;
    index += 1;
  }
  if (session !== undefined && sessionFlag !== undefined && session !== sessionFlag) {
    throw new Error(
      `The session id was given twice: "${session}" and "--session ${sessionFlag}". Use one of them.`,
    );
  }
  session = session ?? sessionFlag;
  if (session === undefined) {
    throw new Error(
      'The report command needs a session id: lablens report <session> or lablens report --session <session>.',
    );
  }
  flags.session = session;
  return flags;
}

/** The flag names `lablens report` accepts, mapped to their option keys. */
const REPORT_FLAG_TO_OPTION_KEY: Record<string, string> = {
  'student-id': 'studentId',
  session: 'session',
  'server-url': 'serverUrl',
  token: 'token',
  output: 'output',
  format: 'format',
};

/** The flags `lablens report` accepts that take no value. */
const REPORT_BOOLEAN_FLAGS: Record<string, string> = {
  stdout: 'stdout',
  regenerate: 'regenerate',
};

function parseRecordFlags(args: readonly string[]): Record<string, unknown> {
  const flags: Record<string, unknown> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;

    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument "${arg}". Flags must start with "--".`);
    }

    const name = arg.slice(2);
    const next = args[index + 1];
    const nextIsValue = next !== undefined && !next.startsWith('--');

    const booleanFlag = BOOLEAN_FLAGS[name];
    if (booleanFlag !== undefined) {
      flags[booleanFlag] = true;
      continue;
    }

    if (!nextIsValue) {
      throw new Error(`Flag "--${name}" requires a value.`);
    }

    const key = FLAG_TO_OPTION_KEY[name];
    if (key === undefined) {
      throw new Error(
        `Unknown flag "--${name}". Expected one of: --title, --lab, --server-url, --token, --student-id, --dry-run, --no-ai.`,
      );
    }

    flags[key] = next;
    index += 1;
  }

  return flags;
}

/** Builds the CLI hello-world payload. */
export function createHello(version: string): {
  package: '@lablens/cli';
  message: string;
  version: string;
} {
  return {
    package: '@lablens/cli',
    message: 'Hello from @lablens/cli',
    version,
  };
}
