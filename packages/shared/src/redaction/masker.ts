import { defaultDetectors, type Detector, type Span } from './detectors.js';
import {
  placeholderFor,
  type RedactionMap,
  type RedactionOptions,
  type RedactionResult,
  type Secret,
  type SecretKind,
} from './types.js';

/**
 * The redactor.
 *
 * A redactor holds the mapping from secret values to placeholders, so the
 * same secret is replaced with the same placeholder everywhere it appears —
 * in one transcript, or across a whole session. That is what lets a reader
 * follow a single credential through a report without ever seeing it.
 *
 * The redactor is stateful by design, and that state is the point: the
 * numbering (`aws-key-1`, `aws-key-2`) is per-kind and per-redactor, so the
 * first AWS key in a session is always `aws-key-1`.
 */
export class Redactor {
  readonly #detectors: readonly Detector[];
  readonly #placeholders = new Map<string, string>();
  readonly #counts = new Map<SecretKind, number>();
  readonly #options: RedactionOptions;

  constructor(options: Partial<RedactionOptions> = {}) {
    this.#options = {
      detectHighEntropy: options.detectHighEntropy ?? true,
      entropyThreshold: options.entropyThreshold ?? 4.2,
      minEntropyLength: options.minEntropyLength ?? 24,
    };

    const detectors = defaultDetectors({
      entropyThreshold: this.#options.entropyThreshold,
      minEntropyLength: this.#options.minEntropyLength,
    });

    // The detectors run in order of specificity — most specific first. That
    // ordering is what makes the `exclude` mechanism work: a detector that
    // finds a credential by its vendor prefix has to see the text before a
    // broader rule can claim the same span.
    const enabled = this.#options.detectHighEntropy
      ? detectors
      : detectors.filter((detector) => detector.kind !== 'high-entropy');

    this.#detectors = [...enabled].sort(
      (left, right) => (right.specificity ?? 50) - (left.specificity ?? 50),
    );
  }

  /** The options in force. */
  get options(): RedactionOptions {
    return this.#options;
  }

  /**
   * Redacts a body of text.
   *
   * Secrets already seen are replaced with the placeholder they were given
   * the first time, so the numbering stays stable across calls.
   */
  redact(text: string): RedactionResult {
    const secrets = this.#detect(text);

    // Two detectors can find the same credential with different spans. The
    // more specific detector wins, because it names the credential rather
    // than a container it happens to sit in.
    const accepted: Candidate[] = [];

    for (const candidate of secrets) {
      const overlap = findOverlap(candidate.secret, accepted);

      if (overlap === null) {
        accepted.push(candidate);
        continue;
      }

      const existing = accepted[overlap.index];
      if (existing === undefined) continue;

      if (
        Redactor.#better(
          existing.secret,
          existing.specificity,
          candidate.secret,
          candidate.specificity,
        )
      ) {
        accepted[overlap.index] = candidate;
      }
    }

    // Back into text order for the replacement walk.
    accepted.sort((left, right) => left.secret.start - right.secret.start);
    const ordered = accepted.map((candidate) => candidate.secret);

    let output = '';
    let cursor = 0;

    for (const secret of ordered) {
      output += text.slice(cursor, secret.start);
      output += this.#placeholderFor(secret);
      cursor = secret.end;
    }

    output += text.slice(cursor);

    return {
      text: output,
      secrets: ordered,
      map: this.map(),
    };
  }

  /**
   * Redacts every string in a structure, leaving the structure intact.
   *
   * The keys of an object are redacted too — a secret in a key is still a
   * secret, and a map like `{"token": "..."}` is common.
   */
  redactDeep<T>(value: T): T {
    return this.#redactValue(value) as T;
  }

  /** The mapping so far. */
  map(): RedactionMap {
    const entries: Record<string, string> = {};
    const counts: Record<string, number> = {};

    for (const [secret, placeholder] of this.#placeholders) {
      entries[secret] = placeholder;
    }

    for (const [kind, count] of this.#counts) {
      counts[kind] = count;
    }

    return { entries, counts };
  }

  /** How many distinct secrets have been seen. */
  get secretCount(): number {
    return this.#placeholders.size;
  }

  /** Forgets every secret seen so far. */
  reset(): void {
    this.#placeholders.clear();
    this.#counts.clear();
  }

  /**
   * Runs every detector and collects the secrets.
   *
   * Each detector sees the spans claimed by the detectors before it, so a
   * precise rule always wins over a general one.
   */
  #detect(text: string): Candidate[] {
    const found: Candidate[] = [];
    const claimed: Span[] = [];

    for (const detector of this.#detectors) {
      // A detector that honours `exclude` has already skipped the spans
      // claimed by earlier detectors. One that does not may still report an
      // overlapping match, so the resolution happens once every detector
      // has run.
      const matches = detector.find(text, claimed);
      const specificity = detector.specificity ?? 50;

      for (const match of matches) {
        claimed.push({ start: match.start, end: match.end });
        found.push({ secret: match, specificity });
      }
    }

    return found;
  }

  /**
   * Chooses which of two overlapping matches is the better answer.
   *
   * Two detectors can find the same credential with different spans. The
   * more *specific* detector wins, because it names the credential rather
   * than a container it happens to sit in: the GitHub-token rule beats the
   * entropy guess, and the PEM-block rule beats both.
   *
   * When the two spans differ but the specificity is the same, the earlier
   * detector wins — they are listed in order of trustworthiness.
   */
  static #better(
    current: Secret,
    currentSpecificity: number,
    candidate: Secret,
    candidateSpecificity: number,
  ): boolean {
    // Specificity decides first. A rule that recognises a PEM block or a
    // service-account document knows what it is looking at; a rule that
    // recognises a credential by the variable it was assigned to is making
    // a weaker claim, even when it pinpoints a narrower span.
    if (candidateSpecificity !== currentSpecificity) {
      return candidateSpecificity > currentSpecificity;
    }

    // Same specificity: the wider span wins, because it identifies the
    // whole credential. A PEM block inside a service-account document is
    // still part of the service account, and reporting the document as one
    // secret is what a reader expects.
    const currentLength = current.end - current.start;
    const candidateLength = candidate.end - candidate.start;

    if (candidateLength !== currentLength) return candidateLength > currentLength;
    return false;
  }

  /** The placeholder for a secret, allocating one if it is new. */
  #placeholderFor(secret: Secret): string {
    const existing = this.#placeholders.get(secret.value);
    if (existing !== undefined) return existing;

    const next = (this.#counts.get(secret.kind) ?? 0) + 1;
    this.#counts.set(secret.kind, next);

    const placeholder = placeholderFor(secret.kind, next);
    this.#placeholders.set(secret.value, placeholder);

    return placeholder;
  }

  /** Recursively redacts a value. */
  #redactValue(value: unknown): unknown {
    if (typeof value === 'string') return this.redact(value).text;

    if (Array.isArray(value)) {
      return value.map((item) => this.#redactValue(item));
    }

    if (value !== null && typeof value === 'object') {
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        output[this.redact(key).text] = this.#redactValue(item);
      }
      return output;
    }

    return value;
  }
}

/**
 * A secret found by a detector, with how specific that detector was.
 */
interface Candidate {
  readonly secret: Secret;
  readonly specificity: number;
}

/**
 * The accepted candidate that a new match overlaps, and its index.
 */
function findOverlap(secret: Secret, accepted: readonly Candidate[]): { index: number } | null {
  for (const [index, candidate] of accepted.entries()) {
    const span = candidate.secret;
    if (secret.start < span.end && secret.end > span.start) return { index };
  }
  return null;
}

/**
 * Redacts a body of text with a throwaway redactor.
 *
 * For one-off use where no mapping needs to be kept. The placeholder
 * numbering is stable within the call, so the same secret twice in one
 * string still gets the same placeholder.
 */
export function redactText(text: string, options: Partial<RedactionOptions> = {}): RedactionResult {
  return new Redactor(options).redact(text);
}
