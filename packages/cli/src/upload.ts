import { queueUpload, type QueuedSessionRecord } from './offline.js';
import { Redactor, type RedactionMap } from '@lablens/shared';
import { aiPermission, redactSession, type RecordedSession } from './recorder.js';

/**
 * The upload client.
 *
 * The recorder's job is to get a session to the server without letting
 * anything it should not leave the machine. Three things happen here:
 *
 *   1. The session is redacted.
 *   2. The session is uploaded — as a session, then as a batch of events.
 *   3. The question of whether the session may be analysed by an AI
 *      provider is settled, and the answer travels with the session so the
 *      server never has to guess.
 *
 * The upload carries the flag rather than the server asking the student
 * again, because the decision was made on the machine that holds the
 * consent.
 */

/**
 * An event, as the API expects it.
 *
 * The shape is the server's: a `timestamp`, a `type`, and a `payload` whose
 * `kind` matches the type. The server rejects anything else, so the recorder
 * has to produce exactly this.
 */
export interface UploadEvent {
  readonly id: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly timestamp: string;
  readonly type: 'command' | 'output';
  readonly payload:
    | { readonly kind: 'command'; readonly command: string; readonly cwd?: string }
    | { readonly kind: 'output'; readonly text: string; readonly stream: 'stdout' | 'stderr' };
}

/** The options for uploading a session. */
export interface UploadOptions {
  /** The session to upload. */
  readonly session: RecordedSession;
  /** The id of the session, as the server knows it. */
  readonly sessionId: string;
  /** The server to upload to. */
  readonly serverUrl: string;
  /**
   * The lab the session belongs to.
   *
   * The server keeps a session against a lab, so the lab has to be named.
   * When it is not given, the server's first lab is used.
   */
  readonly labId?: string;
  /**
   * The lab to use when the server cannot be reached to ask.
   *
   * Without it a recording made offline could not be recovered, because the
   * server refuses events for a session whose lab it has never heard of.
   */
  readonly fallbackLabId?: string;
  /** Whether the session may be sent to an AI provider. */
  readonly aiAllowed: boolean;
  /** The redactor to use. Reuse one across a recording. */
  readonly redactor?: Redactor;
  /**
   * The bearer token for the server.
   *
   * The server authenticates every session endpoint, so a token is needed
   * to upload. It comes from `--token` or the `LABLENS_TOKEN` environment
   * variable.
   */
  readonly token?: string;
  /**
   * The student identity this recording belongs to.
   *
   * Sent as the `x-lablens-student-id` header. The server uses it to decide
   * which sessions this student may read, and to claim a session the first
   * time events are written to it.
   */
  readonly studentId?: string;
  /**
   * Whether an unreachable server should queue the upload instead of failing.
   *
   * On by default: losing a student's work because the server was down is
   * worse than a delayed upload.
   */
  readonly queueWhenOffline?: boolean;
  /** The timestamp used for the queued upload. Injectable for tests. */
  readonly queuedAt?: string;
  /** The fetch implementation. Injectable for tests. */
  readonly fetchImpl?: typeof fetch;
  /** An abort signal for the request. */
  readonly signal?: AbortSignal;
}

/** What happened to an upload. */
export interface UploadResult {
  /** The session id the events were attached to. */
  readonly sessionId: string;
  /** How many distinct credentials were replaced. */
  readonly secretCount: number;
  /** The mapping from secret to placeholder. */
  readonly map: RedactionMap;
  /** Whether the session may be analysed by an AI provider. */
  readonly aiAllowed: boolean;
  /**
   * The lab the session was recorded against, when one is known.
   *
   * The caller remembers it, so that a later recording made while the server
   * is down still knows which lab it belongs to.
   */
  readonly labId?: string;
  /**
   * Whether the upload was queued instead of sent.
   *
   * A queued upload has not reached the server yet. It is written to the
   * student's own disk, redacted, and sent by the next command that can
   * reach the server.
   */
  readonly queued: boolean;
  /** How many events were uploaded. */
  readonly eventCount: number;
}

/**
 * Builds the events to upload.
 *
 * The redaction happens here, so the caller cannot accidentally upload the
 * raw session by sending the wrong object.
 */
export function buildUploadEvents(
  session: RecordedSession,
  sessionId: string,
  redactor: Redactor = new Redactor(),
): { events: UploadEvent[]; secretCount: number } {
  const redacted = redactSession(session, redactor);

  // Each command becomes two events: the command itself, and the output it
  // produced. The sequence numbers count both, so the server sees one
  // unbroken run.
  const events: UploadEvent[] = [];
  let seq = 0;

  for (const command of redacted.commands) {
    seq += 1;
    events.push({
      id: `${sessionId}-event-${seq}`,
      sessionId,
      seq,
      timestamp: command.at,
      type: 'command',
      payload: { kind: 'command', command: command.command },
    });

    const output = command.output ?? '';
    if (output.length === 0) continue;

    seq += 1;
    events.push({
      id: `${sessionId}-event-${seq}`,
      sessionId,
      seq,
      timestamp: command.at,
      type: 'output',
      payload: { kind: 'output', text: output, stream: 'stdout' },
    });
  }

  return { events, secretCount: redacted.secretCount };
}

/**
 * The name of the shell, as the server knows it.
 *
 * The server keeps a fixed list of shell names, so the path on this machine
 * is reduced to the name it ends in. A shell the server has never heard of is
 * reported as "other".
 *
 * Windows paths use a backslash and carry an extension, so both separators
 * are split on and the extension is dropped before the name is looked up.
 */
function shellName(): string {
  const shell = process.env.SHELL ?? '/bin/sh';
  const last = shell.split(/[\\/]/).pop() ?? 'other';
  const name = last.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();

  switch (name) {
    case 'bash':
      return 'bash';
    case 'zsh':
      return 'zsh';
    case 'fish':
      return 'fish';
    case 'sh':
      return 'sh';
    case 'pwsh':
    case 'powershell':
      return 'powershell';
    case 'cmd':
      return 'cmd';
    default:
      return 'other';
  }
}

/**
 * The reason the server gave, when it gave one.
 *
 * The server answers a rejected request with a short message. Dropping it
 * leaves the student staring at "HTTP 400" with nothing to act on, so the
 * explanation is carried into the error when there is one.
 */
async function serverExplanation(response: Response): Promise<string> {
  try {
    const body = (await response.clone().json()) as { error?: unknown; message?: unknown };

    for (const value of [body.error, body.message]) {
      if (typeof value === 'string' && value.trim().length > 0) {
        return ` The server said: ${value.trim()}.`;
      }
    }
  } catch {
    // The body was not JSON. The status line is all the student gets.
  }

  return '';
}

/**
 * Makes sure the session exists on the server.
 *
 * The server keeps a session against a lab, and refuses events for a session
 * it has never seen. So the session is created first, and its events are
 * appended after it.
 *
 * A session that is already there is left alone: the server treats a
 * repeated session as the same one, which is what makes the upload safe to
 * retry.
 */
async function ensureSession(
  options: UploadOptions,
  doFetch: typeof fetch,
): Promise<QueuedSessionRecord | null> {
  // The lab comes from the flag, then from the server, then from the lab the
  // last recording used. The last one matters when the server is down: the
  // queued session still has to belong to a lab the server knows.
  const labId =
    options.labId ?? (await firstLabId(options, doFetch)) ?? options.fallbackLabId ?? null;
  if (labId === null) return null;

  const studentId = options.studentId ?? 'student';

  const record = {
    id: options.sessionId,
    labId,
    startedAt: options.session.commands[0]?.at ?? new Date().toISOString(),
    endedAt: null,
    os: process.platform,
    shell: shellName(),
  };

  let response: Response;

  try {
    response = await doFetch(`${options.serverUrl}/api/sessions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(options.studentId === undefined ? {} : { 'x-lablens-student-id': options.studentId }),
        ...(options.token === undefined || options.token.length === 0
          ? {}
          : { authorization: `Bearer ${options.token}` }),
      },
      body: JSON.stringify({ ...record, studentId }),
    });
  } catch {
    // The server cannot be reached. The events request that follows decides
    // what happens: either it also fails and the session is queued, or the
    // server is back and the events land. The record is still returned, so
    // the queue knows what session the events belong to.
    return record;
  }

  // A session that already exists is not an error: the events are what the
  // recorder actually wanted to send.
  if (response.status === 201 || response.status === 200) return record;

  if (response.status === 400) {
    throw new Error(
      'The server refused the session. The lab it was recorded against may not exist.',
    );
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `The server refused the session (HTTP ${response.status}). Run \`lablens init\` to store the right token.`,
    );
  }

  // Any other refusal leaves the events to fail on their own, with the
  // server's own message attached.
  throw new Error(
    `The server refused the session (HTTP ${response.status} ${response.statusText}).`,
  );
}

/**
 * Finds the lab to record against.
 *
 * The recorder does not ask which lab the student is working on, so the
 * server's first lab is used. A server with no labs is a server the
 * student has not seeded yet, and the events are left to fail on their own.
 */
async function firstLabId(options: UploadOptions, doFetch: typeof fetch): Promise<string | null> {
  let response: Response;

  try {
    response = await doFetch(`${options.serverUrl}/api/labs`, {
      headers: {
        ...(options.token === undefined || options.token.length === 0
          ? {}
          : { authorization: `Bearer ${options.token}` }),
      },
    });
  } catch {
    // The server cannot be reached. There is no lab to pick, and the caller
    // treats that the same as a server with no labs.
    return null;
  }

  if (!response.ok) return null;

  const body = (await response.json()) as { labs?: { id?: string }[] };
  const first = body.labs?.[0];
  return first?.id ?? null;
}

/**
 * Uploads the events of a session.
 *
 * @throws When the server rejects the upload.
 */
export async function uploadSession(options: UploadOptions): Promise<UploadResult> {
  const redactor = options.redactor ?? new Redactor();
  const { events, secretCount } = buildUploadEvents(options.session, options.sessionId, redactor);

  const doFetch = options.fetchImpl ?? fetch;

  let response: Response;
  let sessionRecord: QueuedSessionRecord | null = null;

  try {
    // The session has to exist before the events can be appended to it, so it
    // is created first. A session that is already there is left alone: the
    // server treats a repeated session as the same one.
    //
    // This is inside the try because the server may be unreachable, and an
    // unreachable server must reach the offline queue rather than throw.
    sessionRecord = await ensureSession(options, doFetch);

    response = await doFetch(
      `${options.serverUrl}/api/sessions/${encodeURIComponent(options.sessionId)}/events`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(options.studentId === undefined ? {} : { 'x-lablens-student-id': options.studentId }),
          ...(options.token === undefined || options.token.length === 0
            ? {}
            : { authorization: `Bearer ${options.token}` }),
        },
        body: JSON.stringify({
          events,
          // The server reads this and never sends the session to a model when
          // it is false.
          aiAllowed: options.aiAllowed,
        }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    );
  } catch (error) {
    // The server could not be reached. The student's work is not lost: it is
    // queued on this machine, already redacted, and sent by the next command
    // that can reach the server.
    if (options.queueWhenOffline !== false) {
      await queueUpload({
        id: `${options.sessionId}-${options.queuedAt ?? new Date().toISOString()}`,
        sessionId: options.sessionId,
        serverUrl: options.serverUrl,
        ...(options.studentId === undefined ? {} : { studentId: options.studentId }),
        aiAllowed: options.aiAllowed,
        ...(sessionRecord === null ? {} : { session: sessionRecord }),
        events,
        queuedAt: options.queuedAt ?? new Date().toISOString(),
      });

      return {
        sessionId: options.sessionId,
        secretCount,
        map: redactor.map(),
        aiAllowed: options.aiAllowed,
        eventCount: events.length,
        queued: true,
        ...(sessionRecord === null ? {} : { labId: sessionRecord.labId }),
      };
    }

    throw new Error(
      `Could not reach the LabLens server at ${options.serverUrl}. ` +
        'Start it with `pnpm dev`, or point LabLens somewhere else with `lablens init`. ' +
        `(${error instanceof Error ? error.message : String(error)})`,
    );
  }

  if (!response.ok) {
    // The three failures a student actually hits each get a different
    // answer, because the fix is different in every case.
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `Upload failed: the server rejected the token (HTTP ${response.status}). ` +
          'Run `lablens init` to store the right token, or pass --token.' +
          (await serverExplanation(response)),
      );
    }

    if (response.status === 404) {
      throw new Error(
        'Upload failed: the server does not know this session (HTTP 404). ' +
          'The session may have been deleted, or the server may be a different one.' +
          (await serverExplanation(response)),
      );
    }

    if (response.status === 429) {
      throw new Error(
        'Upload failed: the server is rate-limiting this client (HTTP 429). ' +
          'Wait a moment and try again.' +
          (await serverExplanation(response)),
      );
    }

    throw new Error(
      `Upload failed: the server returned HTTP ${response.status} ${response.statusText}.` +
        (await serverExplanation(response)),
    );
  }

  return {
    sessionId: options.sessionId,
    secretCount,
    map: redactor.map(),
    aiAllowed: options.aiAllowed,
    eventCount: events.length,
    queued: false,
    ...(sessionRecord === null ? {} : { labId: sessionRecord.labId }),
  };
}

/**
 * Works out whether a session may be sent to an AI provider and uploads it.
 *
 * The permission depends only on the flags and the stored consent — never
 * on the content — so it is settled before anything is sent.
 */
export async function recordAndUpload(options: {
  readonly session: RecordedSession;
  readonly sessionId: string;
  readonly serverUrl: string;
  readonly noAi: boolean;
  readonly consent: Parameters<typeof aiPermission>[0]['consent'];
  /** The bearer token for the server. */
  readonly token?: string;
  /** The student identity this recording belongs to. */
  readonly studentId?: string;
  /** The lab the session is recorded against. */
  readonly labId?: string;
  readonly redactor?: Redactor;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<UploadResult> {
  const permission = aiPermission({ noAi: options.noAi, consent: options.consent });

  return uploadSession({
    session: options.session,
    sessionId: options.sessionId,
    serverUrl: options.serverUrl,
    aiAllowed: permission.allowed,
    ...(options.labId === undefined ? {} : { labId: options.labId }),
    ...(options.token === undefined ? {} : { token: options.token }),
    ...(options.studentId === undefined ? {} : { studentId: options.studentId }),
    ...(options.redactor === undefined ? {} : { redactor: options.redactor }),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}
