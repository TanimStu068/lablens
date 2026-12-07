/**
 * Errors raised by the Puku AI client.
 *
 * The distinction between error kinds matters to the router: a rate-limit or
 * server error is worth retrying (and worth failing over to another model),
 * while a 400 means the request itself was wrong and retrying it unchanged
 * would just fail again.
 */

/** The broad classification of a failure. */
export type PukuErrorKind =
  /** The request was rejected as malformed (HTTP 400/422). */
  | 'invalid_request'
  /** The credential was missing or rejected (HTTP 401/403). */
  | 'unauthorized'
  /** The model or route does not exist (HTTP 404). */
  | 'not_found'
  /** The provider is rate limiting (HTTP 429). */
  | 'rate_limited'
  /** The provider failed (HTTP 5xx). */
  | 'server_error'
  /** The request exceeded its timeout. */
  | 'timeout'
  /** The call was cancelled by the caller. */
  | 'cancelled'
  /** The network failed before a response was received. */
  | 'network'
  /** The response could not be parsed. */
  | 'invalid_response';

/** Base class for every error the client raises. */
export class PukuError extends Error {
  /** The failure classification. */
  readonly kind: PukuErrorKind;
  /** HTTP status, when the failure came from a response. */
  readonly status?: number;
  /** How many attempts had been made when the error was raised. */
  readonly attempts: number;

  constructor(
    kind: PukuErrorKind,
    message: string,
    options: { status?: number; attempts?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'PukuError';
    this.kind = kind;
    if (options.status !== undefined) this.status = options.status;
    this.attempts = options.attempts ?? 1;
  }

  /**
   * Whether retrying the same request could plausibly succeed.
   *
   * Rate limits and server errors clear with time; malformed requests and
   * bad credentials do not.
   */
  get retryable(): boolean {
    return (
      this.kind === 'rate_limited' ||
      this.kind === 'server_error' ||
      this.kind === 'timeout' ||
      this.kind === 'network'
    );
  }
}

/** The call was cancelled by the caller. */
export class PukuCancelledError extends PukuError {
  constructor(message = 'Puku AI request was cancelled') {
    super('cancelled', message);
    this.name = 'PukuCancelledError';
  }
}

/** The call exceeded its timeout. */
export class PukuTimeoutError extends PukuError {
  readonly timeoutMs: number;

  constructor(timeoutMs: number, attempts = 1) {
    super('timeout', `Puku AI request timed out after ${timeoutMs}ms`, { attempts });
    this.name = 'PukuTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/** The provider responded, but the body did not match the expected shape. */
export class PukuInvalidResponseError extends PukuError {
  constructor(message: string, cause?: unknown) {
    super('invalid_response', message, { cause });
    this.name = 'PukuInvalidResponseError';
  }
}

/**
 * Maps an HTTP status to a failure kind.
 *
 * Exported so the mock client and tests can classify responses the same way
 * the real client does.
 */
export function kindForStatus(status: number): PukuErrorKind {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 422) return 'invalid_request';
  if (status >= 500) return 'server_error';
  return 'invalid_response';
}

/** Builds the error for a non-2xx response. */
export function errorForResponse(status: number, body: string, attempts: number): PukuError {
  const kind = kindForStatus(status);
  const detail = body.trim().slice(0, 500);
  const suffix = detail === '' ? '' : `: ${detail}`;
  return new PukuError(kind, `Puku AI request failed with HTTP ${status}${suffix}`, {
    status,
    attempts,
  });
}
