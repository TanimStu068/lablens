import { randomUUID } from 'node:crypto';
import type { RecordedSession } from './recorder.js';
import { recordShellSession, type ShellRecorderOptions } from './shell-recorder.js';
import { uploadSession, type UploadResult } from './upload.js';
import { rememberLabId } from './config.js';

/**
 * The `lablens record` command.
 *
 * It does three things, in this order:
 *
 *   1. **Records.** A shell is started and every command and its output are
 *      captured.
 *   2. **Redacts and uploads.** The session is sent to the server with the
 *      credentials replaced by placeholders.
 *   3. **Reports.** What happened, and where the session went.
 *
 * The upload is allowed to fail. A student whose server is down should still
 * get their session recorded, so the redacted session is queued on disk and
 * sent later.
 */

/** The options the command takes. */
export interface RecordCommandOptions {
  /** The server to publish to. */
  readonly serverUrl: string;
  /** The bearer token for the server. */
  readonly token?: string;
  /** The student identity this recording belongs to. */
  readonly studentId?: string;
  /** The lab the session is recorded against. */
  readonly labId?: string;
  /**
   * The lab to record against when the server cannot be reached to ask.
   *
   * This is the lab the last recording used. Without it a recording made
   * while the server was down could never be recovered.
   */
  readonly fallbackLabId?: string;
  /** The title of the session. */
  readonly title?: string;
  /** Whether the session may be sent to an AI provider. */
  readonly aiAllowed: boolean;
  /** Print the options and record nothing. */
  readonly dryRun?: boolean;
  /** How the shell is started. */
  readonly shell?: ShellRecorderOptions;
  /** The fetch used to reach the server. */
  readonly fetchImpl?: typeof fetch;
}

/** What the command produced. */
export interface RecordCommandResult {
  /** The session that was recorded. */
  readonly session: RecordedSession;
  /** The id the session was published under. */
  readonly sessionId: string;
  /** The result of the upload, or `null` when the session was queued. */
  readonly upload: UploadResult | null;
  /** Whether the session is waiting on disk to be sent. */
  readonly queued: boolean;
}

/**
 * Records a session and publishes it.
 *
 * @throws When the upload fails for a reason that is not "the server is
 *         unreachable" — a rejected token or a refused batch is a real error
 *         that the student needs to hear about.
 */
export async function runRecord(options: RecordCommandOptions): Promise<RecordCommandResult> {
  const sessionId = randomUUID();

  if (options.dryRun === true) {
    return {
      session: { title: options.title ?? 'Untitled lab session', commands: [] },
      sessionId,
      upload: null,
      queued: false,
    };
  }

  const recording = await recordShellSession({
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(options.shell ?? {}),
  });

  const upload = await uploadSession({
    session: recording.session,
    sessionId,
    serverUrl: options.serverUrl,
    aiAllowed: options.aiAllowed,
    ...(options.token === undefined ? {} : { token: options.token }),
    ...(options.studentId === undefined ? {} : { studentId: options.studentId }),
    ...(options.labId === undefined ? {} : { labId: options.labId }),
    ...(options.fallbackLabId === undefined ? {} : { fallbackLabId: options.fallbackLabId }),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });

  // The lab is remembered once the server has accepted the session, so the
  // next offline recording still knows which lab it belongs to.
  if (!upload.queued && upload.labId !== undefined) {
    await rememberLabId(upload.labId, undefined, options.serverUrl);
  }

  return {
    session: recording.session,
    sessionId,
    upload,
    queued: upload.queued,
  };
}
