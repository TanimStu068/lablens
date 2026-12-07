import { z } from 'zod';

/**
 * Secret redaction — the vocabulary.
 *
 * A secret detector answers one question: *is this string a credential?*
 * The kinds are ordered from the most specific to the most general, because
 * the specific ones are trustworthy and the general ones are not. A detector
 * that fires on a pattern rather than on a shape — "this looks like a
 * password because it follows `--password`" — is reliable. One that fires on
 * entropy alone is a guess, so it is a last resort and it is conservative
 * about what it accepts.
 */

/**
 * The kinds of secret the pipeline recognises.
 *
 * Each kind maps to a stable label used in the redaction placeholder, so a
 * reader can tell an AWS key from a bearer token without seeing the value.
 */
export const secretKindSchema = z.enum([
  'private-key',
  'aws-access-key',
  'aws-secret-key',
  'gcp-service-account',
  'gcp-api-key',
  'azure-key',
  'github-token',
  'slack-token',
  'stripe-key',
  'openai-key',
  'anthropic-key',
  'generic-api-key',
  'bearer-token',
  'jwt',
  'url-credentials',
  'password-flag',
  'env-value',
  'connection-string',
  'basic-auth-header',
  'high-entropy',
]);
export type SecretKind = z.infer<typeof secretKindSchema>;

/**
 * A secret found in a body of text.
 *
 * `start` and `end` are offsets into the *original* text, so a caller can
 * replace the exact span rather than searching for the value again — which
 * matters when the same value appears twice and one occurrence should keep
 * its placeholder.
 */
export const secretSchema = z.object({
  kind: secretKindSchema,
  value: z.string().min(1),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  reason: z.string().min(1),
});

/** A secret found in a body of text. */
export type Secret = {
  /** What kind of secret this is. */
  kind: SecretKind;
  /** The secret's value, as it appeared in the text. */
  value: string;
  /** The offset of the first character of the value. */
  start: number;
  /** The offset just past the last character of the value. */
  end: number;
  /** Why the detector fired, for the audit log. */
  reason: string;
};

/**
 * The placeholder that replaces a secret.
 *
 * The format is `[REDACTED:<kind>-<n>]`, where `n` counts the secrets of
 * that kind in the order they were found. The same secret always gets the
 * same placeholder within one redaction pass, so a reader can see that two
 * mentions of the same key are the same key.
 */
export const REDACTED_PREFIX = '[REDACTED:';

/** The placeholder for a secret of a given kind and index. */
export function placeholderFor(kind: SecretKind, index: number): string {
  return `${REDACTED_PREFIX}${kind}-${index}]`;
}

/** Whether a string is a redaction placeholder. */
export function isRedactionPlaceholder(text: string): boolean {
  return /^\[REDACTED:[a-z-]+-\d+\]$/.test(text);
}

/**
 * The mapping from a secret to its placeholder.
 *
 * The mapping is what makes a report readable: the same key is `aws-key-1`
 * everywhere it appears, so a reader can follow one credential through a
 * transcript without ever seeing it.
 */
export const redactionMapSchema = z.object({
  entries: z.record(z.string()),
  counts: z.record(z.number().int().nonnegative()),
});

/** The mapping from a secret to its placeholder. */
export type RedactionMap = {
  /** The placeholder for each secret, keyed by the secret's value. */
  entries: Record<string, string>;
  /** How many secrets of each kind were found. */
  counts: Record<string, number>;
};

/** An empty mapping. */
export function emptyRedactionMap(): RedactionMap {
  return { entries: {}, counts: {} };
}

/**
 * The result of redacting a body of text.
 */
export const redactionResultSchema = z.object({
  text: z.string(),
  secrets: z.array(secretSchema),
  map: redactionMapSchema,
});

/** The result of redacting a body of text. */
export type RedactionResult = {
  /** The text with every secret replaced by a placeholder. */
  text: string;
  /** Every secret that was found. */
  secrets: Secret[];
  /** The mapping from secret values to placeholders. */
  map: RedactionMap;
};

/**
 * The options that control a redaction pass.
 */
export const redactionOptionsSchema = z.object({
  /**
   * Whether to run the high-entropy detector.
   *
   * It is the only detector that guesses, so it is the only one worth
   * turning off — for a transcript full of base64 blobs and hashes, where
   * it would produce a wall of placeholders.
   */
  detectHighEntropy: z.boolean().default(true),
  /**
   * The entropy threshold for the high-entropy detector, in bits per
   * character. Higher means fewer matches.
   */
  entropyThreshold: z.number().min(0).max(8).default(4.2),
  /**
   * The shortest string the high-entropy detector will consider. Shorter
   * strings cannot carry enough entropy to be interesting.
   */
  minEntropyLength: z.number().int().positive().default(24),
});

/** The options that control a redaction pass. */
export type RedactionOptions = {
  /** Whether to run the high-entropy detector. */
  detectHighEntropy: boolean;
  /** The entropy threshold, in bits per character. */
  entropyThreshold: number;
  /** The shortest string the high-entropy detector will consider. */
  minEntropyLength: number;
};
