import { z } from 'zod';

/**
 * Consent for AI-backed features.
 *
 * Recording a lab session sends command transcripts somewhere. That is not
 * something a tool should do behind a student's back, so the first run asks
 * — and the answer is remembered.
 *
 * The consent record is deliberately boring: a version, a decision, and a
 * timestamp. It says *what the student agreed to*, not who they are.
 */

/** The kinds of consent the recorder tracks. */
export const consentKindSchema = z.enum(['ai-upload']);
export type ConsentKind = z.infer<typeof consentKindSchema>;

/** Whether the student agreed. */
export const consentDecisionSchema = z.enum(['granted', 'declined']);
export type ConsentDecision = z.infer<typeof consentDecisionSchema>;

/**
 * The stored consent record.
 *
 * The `version` field is what makes a change to the terms meaningful: a
 * record with an old version does not satisfy the current terms, so the
 * student is asked again rather than being held to a promise they did not
 * make.
 */
export const consentRecordSchema = z.object({
  /** What the consent is for. */
  kind: consentKindSchema,
  /** Whether the student agreed. */
  decision: consentDecisionSchema,
  /** The version of the terms that were agreed to. */
  version: z.string().min(1),
  /** When the decision was made, as an ISO-8601 timestamp. */
  decidedAt: z.string().datetime(),
});
export type ConsentRecord = z.infer<typeof consentRecordSchema>;

/**
 * The current version of the consent terms.
 *
 * Bump this when the terms change in a way that would change what a
 * reasonable student would agree to.
 */
export const CONSENT_VERSION = '1';

/**
 * The terms, as shown to the student.
 *
 * They say three things: what leaves the machine, where it goes, and how to
 * stop it. A student who cannot answer those three questions cannot give
 * informed consent.
 */
export const CONSENT_TEXT = [
  'LabLens can send parts of this session to an AI provider to analyse your',
  'work and give you feedback.',
  '',
  'What leaves your machine: the commands you run, the output they produce,',
  'and the steps of the lab you are working through.',
  '',
  'Where it goes: the configured Puku AI API, and nowhere else.',
  '',
  'Before anything is sent, credentials are replaced with placeholders such as',
  '[REDACTED:aws-key-1], so API keys and passwords are not transmitted.',
  '',
  'You can record a session without sending anything to an AI by passing',
  '--no-ai. You can change your mind at any time by deleting the consent file.',
].join('\n');

/** Whether a consent record satisfies the current terms. */
export function isConsentCurrent(record: ConsentRecord | null): boolean {
  if (record === null) return false;
  if (record.version !== CONSENT_VERSION) return false;
  return true;
}

/**
 * Where the consent record is stored.
 *
 * The file lives in the user's home directory rather than the project, so
 * the decision follows the person rather than the checkout.
 */
export function consentFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env['HOME'] ?? env['USERPROFILE'] ?? '.';
  return `${home}/.config/lablens/consent.json`;
}
