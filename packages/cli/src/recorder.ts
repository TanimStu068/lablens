import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  CONSENT_VERSION,
  Redactor,
  consentFilePath,
  consentRecordSchema,
  isConsentCurrent,
  type ConsentRecord,
} from '@lablens/shared';

/**
 * The recorder's upload path.
 *
 * Everything a student types goes through here before it leaves the
 * machine, and three things happen on the way out:
 *
 *   1. **Redaction.** Credentials are replaced with placeholders. The
 *      mapping is kept locally so the report can show *which* key was used
 *      without showing the key.
 *   2. **Consent.** The first run asks whether the session may be sent to
 *      an AI provider. The answer is remembered.
 *   3. **The `--no-ai` gate.** With that flag, nothing from the session
 *      reaches an AI provider at all. The session is still uploaded, so the
 *      dashboard can show it.
 *
 * The order matters. Redaction runs first so that the consent prompt — and
 * anything else that touches the transcript — never sees a raw credential.
 */

/** A command the student ran. */
export interface RecordedCommand {
  /** The command line, as typed. */
  readonly command: string;
  /** What the command printed. */
  readonly output?: string;
  /** When it ran, as an ISO-8601 timestamp. */
  readonly at: string;
}

/** The session being recorded. */
export interface RecordedSession {
  /** The title the student gave it. */
  readonly title: string;
  /** The commands, in order. */
  readonly commands: readonly RecordedCommand[];
}

/** A session with its credentials already replaced. */
export interface RedactedSession {
  /** The title. */
  readonly title: string;
  /** The commands, with credentials replaced. */
  readonly commands: readonly RecordedCommand[];
  /** How many distinct credentials were found. */
  readonly secretCount: number;
}

/**
 * Redacts a session.
 *
 * The same redactor should be reused across a whole recording, so that a
 * key that appears in two commands gets the same placeholder in both. That
 * is what lets a reader follow one credential through the transcript.
 */
export function redactSession(
  session: RecordedSession,
  redactor: Redactor = new Redactor(),
): RedactedSession {
  const commands = session.commands.map((command) => ({
    command: redactor.redact(command.command).text,
    ...(command.output === undefined ? {} : { output: redactor.redact(command.output).text }),
    at: command.at,
  }));

  return {
    title: redactor.redact(session.title).text,
    commands,
    secretCount: redactor.secretCount,
  };
}

/**
 * Whether a session may be sent to an AI provider.
 *
 * Three things have to be true: the student has not passed `--no-ai`, the
 * consent record is current, and that record says they agreed.
 */
export interface AiPermission {
  /** Whether any of it may go to an AI provider. */
  readonly allowed: boolean;
  /** Why not, when it is not allowed. */
  readonly reason: AiBlockReason | null;
}

/** Why a session may not be sent to an AI provider. */
export type AiBlockReason =
  /** The `--no-ai` flag was passed. */
  | 'no-ai-flag'
  /** The student has not consented, or has not been asked. */
  | 'no-consent'
  /** The student has actively declined. */
  | 'declined';

/**
 * Decides whether a session may be sent to an AI provider.
 *
 * The `--no-ai` flag wins over everything. It is the flag a student
 * reaches for when they want to be certain, so it has to be certain.
 */
export function aiPermission(options: {
  /** Whether `--no-ai` was passed. */
  readonly noAi: boolean;
  /** The stored consent record, or `null` if there is none. */
  readonly consent: ConsentRecord | null;
}): AiPermission {
  if (options.noAi) {
    return { allowed: false, reason: 'no-ai-flag' };
  }

  if (options.consent === null || !isConsentCurrent(options.consent)) {
    return { allowed: false, reason: 'no-consent' };
  }

  if (options.consent.decision === 'declined') {
    return { allowed: false, reason: 'declined' };
  }

  return { allowed: true, reason: null };
}

// ---------------------------------------------------------------------------
// Consent storage
// ---------------------------------------------------------------------------

/** Reads the stored consent record. */
export async function readConsent(path: string = consentFilePath()): Promise<ConsentRecord | null> {
  try {
    const contents = await readFile(path, 'utf8');
    const parsed = consentRecordSchema.safeParse(JSON.parse(contents));

    if (!parsed.success) return null;

    // A record from an older version of the terms is not consent to the
    // current terms, so it is treated the same as no record at all. The
    // student is asked again rather than being held to a promise they did
    // not make.
    if (!isConsentCurrent(parsed.data)) return null;

    return parsed.data;
  } catch {
    // A missing or unreadable file means "not asked yet", which is the
    // same thing as far as the recorder is concerned.
    return null;
  }
}

/** Writes the consent record. */
export async function writeConsent(
  record: ConsentRecord,
  path: string = consentFilePath(),
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
}

/** Builds a consent record for a decision made now. */
export function buildConsentRecord(
  decision: 'granted' | 'declined',
  now: Date = new Date(),
): ConsentRecord {
  return consentRecordSchema.parse({
    kind: 'ai-upload',
    decision,
    version: CONSENT_VERSION,
    decidedAt: now.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// The consent prompt
// ---------------------------------------------------------------------------

/** The answer to the consent prompt. */
export type ConsentAnswer = 'granted' | 'declined';

/** A prompt that asks the student. */
export interface ConsentPrompt {
  /** The terms, as shown to the student. */
  readonly text: string;
  /**
   * Asks the question.
   *
   * Returns `null` when the student could not be asked — for example when
   * there is no terminal, or the prompt was dismissed. A `null` answer
   * means "no", because the alternative is sending data without an answer.
   */
  ask(): Promise<ConsentAnswer | null>;
}

/** How the prompt is presented when there is no interactive terminal. */
export interface NonInteractivePromptOptions {
  /** Whether a terminal is attached. */
  readonly interactive: boolean;
  /** Where the prompt is written. */
  readonly write: (text: string) => void;
  /** Whether the student answered yes. */
  readonly assumeYes: boolean;
}

/**
 * Builds the prompt used when there is no way to ask.
 *
 * A non-interactive run either proceeds (when the student has already
 * consented, or has passed the explicit flag) or stops. It never silently
 * sends the session to an AI provider.
 */
export function nonInteractiveConsentPrompt(
  text: string,
  options: NonInteractivePromptOptions,
): ConsentPrompt {
  return {
    text,
    ask(): Promise<ConsentAnswer | null> {
      if (options.assumeYes) return Promise.resolve('granted');

      options.write(text);
      options.write(
        '\nNo terminal is attached, so the consent prompt cannot be answered. ' +
          'Pass --no-ai to record without sending anything to an AI provider.\n',
      );

      return Promise.resolve(null);
    },
  };
}

/**
 * The question asked once the terms have been shown.
 */
export const CONSENT_QUESTION = 'May LabLens send this session to an AI provider? [y/N] ';

/**
 * Reads an answer from the standard input.
 *
 * The answer has to start with `y` or `Y`. Anything else — including an
 * empty line — is a no, because the default of a privacy prompt should be
 * the safe answer.
 */
export function parseConsentAnswer(answer: string): ConsentAnswer | null {
  const trimmed = answer.trim().toLowerCase();

  if (trimmed === 'y' || trimmed === 'yes') return 'granted';
  if (trimmed === 'n' || trimmed === 'no' || trimmed === '') return 'declined';

  return null;
}
