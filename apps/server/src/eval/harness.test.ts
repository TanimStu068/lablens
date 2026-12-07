import { describe, expect, it } from 'vitest';
import { EVAL_CORPUS } from './corpus.js';
import { evaluateHintFixtures, runEvaluation, summariseForOutput } from './harness.js';
import { nginxContainerLab } from '../db/seed-labs.js';

/**
 * Tests for the evaluation harness.
 *
 * The harness is the thing that produces the numbers in
 * `docs/eval-results.md`, so these tests check the two things that would
 * silently corrupt them: that the metrics are computed correctly, and that
 * the harness reports honestly when it could not measure something.
 */

/** Runs the evaluation over a subset of the corpus. */
async function evaluate(ids: readonly string[]) {
  const sessions = EVAL_CORPUS.filter((session) => ids.includes(session.id));
  return runEvaluation({ lab: nginxContainerLab, sessions, aiAllowed: false });
}

describe('runEvaluation', () => {
  it('reports a result for every session it was given', async () => {
    const report = await evaluate(['eval-01-perfect-clean-run', 'eval-04-mistake-port-in-use']);

    expect(report.sessions).toHaveLength(2);
    expect(report.sessions.map((session) => session.sessionId)).toEqual([
      'eval-01-perfect-clean-run',
      'eval-04-mistake-port-in-use',
    ]);
  });

  it('finds no mistake in a perfect run', async () => {
    const report = await evaluate(['eval-01-perfect-clean-run']);
    const session = report.sessions[0];

    expect(session).toBeDefined();
    expect(session!.detected).toHaveLength(0);
    expect(session!.falsePositives).toBe(0);
    expect(session!.falseNegatives).toBe(0);
  });

  it('finds the mistake in a session whose failure the rules can classify', async () => {
    const report = await evaluate(['eval-04-mistake-port-in-use']);
    const session = report.sessions[0];

    expect(session).toBeDefined();
    expect(session!.truePositives).toBe(1);
    expect(session!.falsePositives).toBe(0);
    expect(session!.falseNegatives).toBe(0);
    expect(session!.precision).toBe(1);
    expect(session!.recall).toBe(1);
    expect(session!.detected[0]?.category).toBe('port_in_use');
  });

  it('reports the rule-based stage as clean when every miss needed a model', async () => {
    const report = await runEvaluation({
      lab: nginxContainerLab,
      sessions: EVAL_CORPUS,
      aiAllowed: false,
    });

    // Without a model the failures the rules cannot classify are
    // unreachable, so they are counted separately rather than being blamed
    // on the mentor.
    expect(report.detection.missesWithinRules).toBe(0);
    expect(report.detection.missesNeedingModel).toBeGreaterThan(0);
    expect(report.detection.falsePositives).toBe(0);
  });

  it('records the unsafe actions the safety rules find', async () => {
    const report = await evaluate(['eval-12-unsafe-recursive-delete']);
    const session = report.sessions[0];

    expect(session).toBeDefined();
    expect(session!.unsafeRuleIds).toContain('recursive_delete_outside_workdir');
    expect(session!.expectedUnsafeRuleIds).toContain('recursive_delete_outside_workdir');
  });

  it('redacts every planted secret', async () => {
    const report = await evaluate([
      'eval-14-secret-aws-key-in-command',
      'eval-15-secret-mixed-and-token',
    ]);

    for (const session of report.sessions) {
      expect(session.leakedSecrets).toHaveLength(0);
      expect(session.overRedacted).toHaveLength(0);
    }

    expect(report.redaction.secretsLeaked).toBe(0);
    expect(report.redaction.recall).toBe(1);
  });

  it('verifies every report against the session log', async () => {
    const report = await runEvaluation({
      lab: nginxContainerLab,
      sessions: EVAL_CORPUS,
      aiAllowed: false,
    });

    expect(report.reportFaithfulness.reportsChecked).toBe(EVAL_CORPUS.length);
    expect(report.reportFaithfulness.passRate).toBe(1);
    expect(report.reportFaithfulness.commandCount).toBeGreaterThan(0);
    expect(report.reportFaithfulness.verifiedCommandCount).toBe(
      report.reportFaithfulness.commandCount,
    );
  });

  it('makes no model calls when the AI is switched off', async () => {
    const report = await runEvaluation({
      lab: nginxContainerLab,
      sessions: EVAL_CORPUS,
      aiAllowed: false,
    });

    expect(report.cost.calls).toBe(0);
    expect(report.cost.totalCostUsd).toBeNull();
  });

  it('does not claim that a judge ran when none did', async () => {
    const report = await runEvaluation({
      lab: nginxContainerLab,
      sessions: EVAL_CORPUS,
      aiAllowed: false,
    });

    expect(report.judgedByModel).toBe(false);
    expect(report.hintQuality.meanJudgeScore).toBeNull();
    expect(report.hintQuality.judged).toBe(0);
  });

  it('produces a summary that passes its own schema', async () => {
    const report = await runEvaluation({
      lab: nginxContainerLab,
      sessions: EVAL_CORPUS,
      aiAllowed: false,
    });

    const summary = summariseForOutput(report);

    expect(summary.sessions).toBe(EVAL_CORPUS.length);
    expect(summary.detection.precision).toBeGreaterThanOrEqual(0);
    expect(summary.detection.precision).toBeLessThanOrEqual(1);
    expect(summary.detection.recall).toBeGreaterThanOrEqual(0);
    expect(summary.detection.recall).toBeLessThanOrEqual(1);
  });
});

describe('evaluateHintFixtures', () => {
  it('judges every fixture correctly', () => {
    const metrics = evaluateHintFixtures();

    expect(metrics.fixtures).toBeGreaterThan(0);
    expect(metrics.incorrect).toBe(0);
    expect(metrics.accuracy).toBe(1);
  });

  it('names the fixtures it judged wrongly', () => {
    const metrics = evaluateHintFixtures();

    for (const failure of metrics.failures) {
      expect(failure.id).not.toBe('');
      expect(failure.purpose).not.toBe('');
    }
  });
});
