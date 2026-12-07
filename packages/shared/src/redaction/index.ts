/**
 * The redaction pipeline.
 *
 * Everything a student types can contain a credential, and two things
 * happen with it: it may be uploaded to the server, and it may be sent to an
 * AI provider. Neither should carry a live key. So the content is redacted
 * before it goes anywhere, and the mapping of what was replaced is kept
 * locally so a report can still show *which* key was used without showing
 * the key.
 *
 * The pipeline is in `packages/shared` because both ends need it: the CLI
 * redacts before uploading, and the server redacts again before any AI
 * call. Redacting twice is safe — the second pass finds the placeholders
 * and leaves them alone — and it means a session uploaded by an older
 * recorder, or by a third-party tool, is still safe to analyse.
 */

export * from './types.js';
export * from './detectors.js';
export * from './masker.js';
export * from './consent.js';
