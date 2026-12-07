/**
 * The CLI's error messages.
 *
 * Every failure a user can cause gets a message that says what went wrong and
 * what to do next. A stack trace is not an explanation, and "invalid URL" is
 * not help.
 */

/** An error with a message meant for the person running the command. */
export class UserFacingError extends Error {
  /** What to suggest, beyond the message itself. */
  readonly hint: string | undefined;

  /**
   * @param message What went wrong.
   * @param hint What to do about it.
   */
  constructor(message: string, hint?: string) {
    super(message);
    this.name = 'UserFacingError';
    this.hint = hint;
  }
}

/**
 * Renders an error for the terminal.
 *
 * The hint goes on its own line, indented, so the message stays readable when
 * it is copied out of a terminal into a bug report.
 */
export function renderError(error: unknown): string {
  if (error instanceof UserFacingError) {
    return error.hint === undefined ? error.message : `${error.message}\n\n  → ${error.hint}`;
  }

  if (error instanceof Error) {
    // A zod failure carries the field that was wrong, which is more useful
    // than the generic "invalid input" it would otherwise produce.
    const issues = zodIssues(error);
    if (issues !== null) {
      return `That value is not valid:\n\n${issues}`;
    }

    return error.message;
  }

  return String(error);
}

/** One field that failed validation. */
interface ValidationIssue {
  /** The path to the field that failed. */
  readonly path: readonly (string | number)[];
  /** What was wrong with it. */
  readonly message: string;
}

/**
 * Extracts readable issues from a zod error.
 *
 * Returns `null` when the error is not a validation failure, so the caller
 * can fall back to the ordinary message.
 */
function zodIssues(error: Error): string | null {
  const candidate = error as unknown as { issues?: unknown };

  if (!Array.isArray(candidate.issues) || candidate.issues.length === 0) return null;

  const issues = candidate.issues as readonly ValidationIssue[];

  return issues
    .map((issue) => {
      const where = issue.path.length === 0 ? 'value' : issue.path.join('.');
      return `  • ${where}: ${issue.message}`;
    })
    .join('\n');
}

/** The message shown when the server cannot be reached. */
export function serverUnreachable(serverUrl: string, cause: unknown): UserFacingError {
  const detail = cause instanceof Error ? cause.message : String(cause);

  return new UserFacingError(
    `Could not reach the LabLens server at ${serverUrl}.`,
    `Start it with \`pnpm dev\`, or point LabLens somewhere else with \`lablens init\`. (${detail})`,
  );
}

/** The message shown when the server rejects the token. */
export function tokenRejected(serverUrl: string, status: number): UserFacingError {
  return new UserFacingError(
    `The server at ${serverUrl} rejected the token (HTTP ${status}).`,
    'Run `lablens init` and paste the token the server was started with, or set LABLENS_TOKEN.',
  );
}

/** The message shown when a command needs a token and there is none. */
export function tokenMissing(): UserFacingError {
  return new UserFacingError(
    'This command needs a server token, and none is set.',
    'Run `lablens init`, pass --token, or set LABLENS_TOKEN.',
  );
}

/** The message shown when a session id does not exist. */
export function sessionNotFound(sessionId: string, serverUrl: string): UserFacingError {
  return new UserFacingError(
    `The server has no session called "${sessionId}".`,
    `Check the id with \`lablens doctor\`, or list sessions at ${serverUrl}/api/sessions.`,
  );
}
