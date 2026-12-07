import { describe, expect, it } from 'vitest';
import { redactText } from './masker.js';
import {
  CORPUS,
  CORPUS_SIZE,
  NON_SECRET_SAMPLE_COUNT,
  SECRET_SAMPLE_COUNT,
  SECRET_SAMPLES,
  type CorpusSample,
} from './corpus.js';

/**
 * The corpus scorecard.
 *
 * Two numbers matter, and they pull in opposite directions:
 *
 *   - **Recall** — of the samples that do contain a credential, how many had
 *     the credential actually masked? A miss here is a leak.
 *   - **Precision** — of the samples the detector flagged, how many really
 *     did contain a credential? A false positive here destroys a student's
 *     work, and it trains them to ignore the redactions that matter.
 *
 * The thresholds below are the line between "good enough to ship" and "not".
 * They are deliberately strict on recall, because the cost of a miss is a
 * leaked credential and the cost of a false positive is a redacted command.
 */

interface Score {
  /** Samples that should have been redacted and were not. */
  readonly falseNegatives: readonly CorpusSample[];
  /** Samples that should not have been redacted and were. */
  readonly falsePositives: readonly CorpusSample[];
  /** Samples that were handled as expected. */
  readonly truePositives: number;
  readonly trueNegatives: number;
}

/**
 * Scores the corpus.
 *
 * A secret sample passes only when *every* expected substring is gone from
 * the redacted text. A partial redaction — the key masked but the password
 * beside it left in the clear — is a miss, not a partial pass.
 */
function scoreCorpus(): Score {
  const falseNegatives: CorpusSample[] = [];
  const falsePositives: CorpusSample[] = [];
  let truePositives = 0;
  let trueNegatives = 0;

  for (const sample of CORPUS) {
    const result = redactText(sample.text);

    if (sample.secret) {
      const expected = sample.expect ?? [];
      const missed = expected.filter((value) => result.text.includes(value));

      if (missed.length > 0) {
        falseNegatives.push(sample);
      } else {
        truePositives += 1;
      }
    } else if (result.text !== sample.text) {
      falsePositives.push(sample);
    } else {
      trueNegatives += 1;
    }
  }

  return {
    falseNegatives,
    falsePositives,
    truePositives,
    trueNegatives,
  };
}

/** The fraction of samples handled correctly, between 0 and 1. */
function rate(numerator: number, denominator: number): number {
  if (denominator === 0) return 1;
  return numerator / denominator;
}

describe('redaction corpus', () => {
  const score = scoreCorpus();

  it('has at least 60 samples', () => {
    expect(CORPUS_SIZE).toBeGreaterThanOrEqual(60);
  });

  it('has both secret and non-secret samples', () => {
    expect(SECRET_SAMPLE_COUNT).toBeGreaterThanOrEqual(25);
    expect(NON_SECRET_SAMPLE_COUNT).toBeGreaterThanOrEqual(25);
  });

  it('has unique sample ids', () => {
    const ids = CORPUS.map((sample) => sample.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every secret sample an expected substring', () => {
    for (const sample of SECRET_SAMPLES) {
      expect(sample.expect, `${sample.id} has no expectation`).toBeDefined();
      expect(sample.expect?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('masks every credential in the secret samples', () => {
    // The headline requirement: no credential in the corpus survives.
    const missed = score.falseNegatives.map((sample) => sample.id);
    expect(missed, `credentials left in the clear: ${missed.join(', ')}`).toEqual([]);
  });

  it('reports the expected kind for the samples that name one', () => {
    const wrongKind: string[] = [];

    for (const sample of SECRET_SAMPLES) {
      if (sample.expectKind === undefined) continue;

      const result = redactText(sample.text);
      const expected = sample.expect?.[0];
      if (expected === undefined) continue;

      const found = result.secrets.find(
        (secret) => secret.value === expected || secret.value.includes(expected),
      );
      if (found === undefined) {
        wrongKind.push(`${sample.id}: not detected at all`);
        continue;
      }
      if (found.kind !== sample.expectKind) {
        wrongKind.push(`${sample.id}: expected ${sample.expectKind}, got ${found.kind}`);
      }
    }

    expect(wrongKind, wrongKind.join('; ')).toEqual([]);
  });

  it('leaves the non-secret samples untouched', () => {
    const changed = score.falsePositives.map((sample) => ({
      id: sample.id,
      was: sample.text,
      now: redactText(sample.text).text,
    }));

    expect(changed, JSON.stringify(changed, null, 2)).toEqual([]);
  });

  it('keeps the false-negative rate at zero', () => {
    const falseNegativeRate = rate(score.falseNegatives.length, SECRET_SAMPLE_COUNT);
    expect(falseNegativeRate).toBe(0);
  });

  it('keeps the false-positive rate below 5%', () => {
    const falsePositiveRate = rate(score.falsePositives.length, NON_SECRET_SAMPLE_COUNT);
    expect(falsePositiveRate).toBeLessThan(0.05);
  });

  it('keeps overall accuracy above 95%', () => {
    const correct = score.truePositives + score.trueNegatives;
    expect(rate(correct, CORPUS_SIZE)).toBeGreaterThan(0.95);
  });
});

describe('corpus scoring detail', () => {
  it('reports a recall of 100% on the secret samples', () => {
    const score = scoreCorpus();
    expect(rate(score.truePositives, SECRET_SAMPLE_COUNT)).toBe(1);
  });

  it('reports a precision of at least 95%', () => {
    const score = scoreCorpus();
    const flagged = score.truePositives + score.falsePositives.length;
    expect(rate(score.truePositives, flagged)).toBeGreaterThanOrEqual(0.95);
  });
});
