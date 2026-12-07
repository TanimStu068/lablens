import type { EvaluationReport, SessionEvaluation } from './harness.js';
import { HINT_FIXTURES } from './hint-fixtures.js';

/**
 * The results table.
 *
 * The table is what a person reads, so it is Markdown rather than JSON. Two
 * tables are produced: one for the whole corpus, and one per session, so a
 * single bad session can be traced back to the events that caused it.
 */

/** The corpus-wide results table. */
export function renderSummaryTable(report: EvaluationReport): string {
  const lines: string[] = [];

  lines.push('| Metric | Result |');
  lines.push('| --- | --- |');

  lines.push(`| Mistake detection — precision | ${percent(report.detection.precision)} |`);
  lines.push(`| Mistake detection — recall | ${percent(report.detection.recall)} |`);
  lines.push(`| Mistake detection — F1 | ${percent(report.detection.f1)} |`);
  lines.push(`| Mistake detection — true positives | ${report.detection.truePositives} |`);
  lines.push(`| Mistake detection — false positives | ${report.detection.falsePositives} |`);
  lines.push(`| Mistake detection — false negatives | ${report.detection.falseNegatives} |`);
  lines.push(
    `| Mistake detection — false positives on clean sessions | ${report.detection.perfectRunFalsePositives} across ${report.detection.perfectRunSessions} clean sessions |`,
  );
  lines.push(
    `| Mistake detection — misses the rules could have caught | ${report.detection.missesWithinRules} |`,
  );
  lines.push(
    `| Mistake detection — misses that needed a model to classify | ${report.detection.missesNeedingModel} |`,
  );

  lines.push('');
  lines.push(`| Hint quality — hints checked | ${report.hintQuality.hintsChecked} |`);
  // With no hints to check, a pass rate of 0.0% would read as a total failure
  // rather than as "nothing was measured". Say which it is.
  lines.push(
    `| Hint quality — mechanical rule pass rate | ${report.hintQuality.hintsChecked === 0 ? 'not measured (no hints produced)' : percent(report.hintQuality.rulePassRate)} |`,
  );
  lines.push(`| Hint quality — hints scored by the LLM judge | ${report.hintQuality.judged} |`);
  lines.push(
    `| Hint quality — mean judge score (0–5) | ${report.hintQuality.meanJudgeScore === null ? 'not run' : report.hintQuality.meanJudgeScore.toFixed(2)} |`,
  );
  lines.push(
    `| Hint quality — judge scores of 4 or above | ${report.hintQuality.judged === 0 ? 'not run' : report.hintQuality.judgePasses} |`,
  );
  lines.push(
    `| Hint quality — rule fixtures judged correctly | ${report.hintFixtures.correct} of ${report.hintFixtures.fixtures} |`,
  );
  lines.push(`| Hint quality — rule fixture accuracy | ${percent(report.hintFixtures.accuracy)} |`);

  lines.push('');
  lines.push(
    `| Report faithfulness — reports checked | ${report.reportFaithfulness.reportsChecked} |`,
  );
  lines.push(
    `| Report faithfulness — verification pass rate | ${percent(report.reportFaithfulness.passRate)} |`,
  );
  lines.push(
    `| Report faithfulness — share of claims supported by the log | ${percent(report.reportFaithfulness.claimSupportRate)} |`,
  );
  lines.push(
    `| Report faithfulness — commands confirmed | ${report.reportFaithfulness.verifiedCommandCount} of ${report.reportFaithfulness.commandCount} |`,
  );
  lines.push(
    `| Report faithfulness — numbers confirmed | ${report.reportFaithfulness.verifiedNumberCount} of ${report.reportFaithfulness.numberCount} |`,
  );
  lines.push(
    `| Report faithfulness — unsupported claims dropped | ${report.reportFaithfulness.droppedClaims} |`,
  );
  lines.push(
    `| Report faithfulness — unsupported claims flagged | ${report.reportFaithfulness.flaggedClaims} |`,
  );

  lines.push('');
  lines.push(`| Redaction — sessions checked | ${report.redaction.sessionsChecked} |`);
  lines.push(`| Redaction — secrets planted | ${report.redaction.secretsPlanted} |`);
  lines.push(`| Redaction — secrets replaced (recall) | ${percent(report.redaction.recall)} |`);
  lines.push(
    `| Redaction — non-secrets preserved (precision) | ${percent(report.redaction.precision)} |`,
  );
  lines.push(`| Redaction — secrets that leaked | ${report.redaction.secretsLeaked} |`);
  lines.push(
    `| Redaction — non-secrets destroyed | ${report.redaction.negativesDestroyed} of ${report.redaction.negativesChecked} |`,
  );

  lines.push('');
  lines.push(`| Cost — sessions analysed | ${report.cost.sessions} |`);
  lines.push(`| Cost — model calls | ${report.cost.calls} |`);
  lines.push(`| Cost — prompt tokens | ${report.cost.inputTokens.toLocaleString('en-US')} |`);
  lines.push(`| Cost — completion tokens | ${report.cost.outputTokens.toLocaleString('en-US')} |`);
  lines.push(
    `| Cost — total | ${report.cost.totalCostUsd === null ? 'unknown (no price available)' : `$${report.cost.totalCostUsd.toFixed(4)}`} |`,
  );
  lines.push(
    `| Cost — per session | ${report.cost.costPerSessionUsd === null ? 'unknown (no price available)' : `$${report.cost.costPerSessionUsd.toFixed(4)}`} |`,
  );
  lines.push(`| Cost — model calls per session | ${report.cost.callsPerSession.toFixed(2)} |`);

  return lines.join('\n');
}

/** The per-session table. */
export function renderSessionTable(report: EvaluationReport): string {
  const lines: string[] = [];

  lines.push(
    '| Session | Student | Scenario | Expected | Found | TP | FP | FN | Precision | Recall | F1 |',
  );
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');

  for (const session of report.sessions) {
    lines.push(
      row([
        session.sessionId,
        session.studentId,
        escapeCell(session.scenario),
        String(session.expected.length),
        String(session.detected.length),
        String(session.truePositives),
        String(session.falsePositives),
        String(session.falseNegatives),
        session.precision === null ? '—' : percent(session.precision),
        session.recall === null ? '—' : percent(session.recall),
        session.f1 === null ? '—' : percent(session.f1),
      ]),
    );
  }

  return lines.join('\n');
}

/** The table of unsafe actions. */
export function renderSafetyTable(report: EvaluationReport): string {
  const lines: string[] = [];

  lines.push('| Session | Unsafe actions found | Expected | Match |');
  lines.push('| --- | --- | --- | --- |');

  for (const session of report.sessions) {
    if (session.expectedUnsafeRuleIds.length === 0 && session.unsafeRuleIds.length === 0) {
      continue;
    }

    const found = [...new Set(session.unsafeRuleIds)].sort();
    const expected = [...new Set(session.expectedUnsafeRuleIds)].sort();
    const match =
      expected.length === found.length && expected.every((ruleId) => found.includes(ruleId));

    lines.push(
      row([
        session.sessionId,
        found.length === 0 ? '—' : found.map((ruleId) => `\`${ruleId}\``).join(', '),
        expected.length === 0 ? '—' : expected.map((ruleId) => `\`${ruleId}\``).join(', '),
        match ? 'yes' : 'no',
      ]),
    );
  }

  if (lines.length === 2) {
    return '_No session in the corpus triggered an unsafe-action rule._';
  }

  return lines.join('\n');
}

/**
 * The table of hint-rule fixtures.
 *
 * The fixtures are run through the same rules as the real hints, so this
 * table is the rules' own regression test: it says which fixture the rules
 * judged wrongly, if any.
 */
export function renderFixtureTable(report: EvaluationReport): string {
  const lines: string[] = [];

  lines.push('| Fixture | Level | Expected | Rules concluded | Rules involved |');
  lines.push('| --- | --- | --- | --- | --- |');

  const byId = new Map(report.hintFixtures.failures.map((failure) => [failure.id, failure]));

  for (const fixture of HINT_FIXTURES) {
    const failure = byId.get(fixture.id);
    const concluded = failure?.concluded ?? (fixture.expectedToPass ? 'pass' : 'fail');
    const expected = fixture.expectedToPass ? 'pass' : 'fail';
    const ruleIds =
      failure?.ruleIds === undefined || failure.ruleIds.length === 0
        ? '—'
        : failure.ruleIds.map((ruleId) => `\`${ruleId}\``).join(', ');

    lines.push(
      row([
        fixture.id,
        String(fixture.level),
        expected,
        concluded === expected ? `${concluded} ✓` : `${concluded} ✗`,
        ruleIds,
      ]),
    );
  }

  return lines.join('\n');
}

/** The table of hint judgements. */
export function renderHintTable(report: EvaluationReport): string {
  const lines: string[] = [];

  lines.push('| Session | Event | Level | Rules | Rule failures | Judge score |');
  lines.push('| --- | --- | --- | --- | --- | --- |');

  let count = 0;
  for (const session of report.sessions) {
    for (const hint of session.hints) {
      count += 1;
      const failures = hint.rules.filter((rule) => !rule.passed);
      lines.push(
        row([
          session.sessionId,
          String(hint.eventSeq),
          hint.levelName,
          hint.rulesPassed ? 'pass' : 'FAIL',
          failures.length === 0 ? '—' : failures.map((rule) => rule.id).join(', '),
          hint.judgeScore === null ? 'not judged' : hint.judgeScore.toFixed(1),
        ]),
      );
    }
  }

  if (count === 0) {
    return '_No hints were produced in this run._';
  }

  return lines.join('\n');
}

/** The table of redaction results. */
export function renderRedactionTable(report: EvaluationReport): string {
  const lines: string[] = [];

  lines.push(
    '| Session | Secrets planted | Secrets leaked | Non-secrets checked | Non-secrets destroyed |',
  );
  lines.push('| --- | --- | --- | --- | --- |');

  for (const session of report.sessions) {
    if (session.secretsPlanted === 0 && session.negativesPlanted === 0) continue;

    lines.push(
      row([
        session.sessionId,
        String(session.secretsPlanted),
        session.leakedSecrets.length === 0
          ? '0'
          : session.leakedSecrets.map((s) => `\`${s}\``).join(', '),
        String(session.negativesPlanted),
        session.overRedacted.length === 0
          ? '0'
          : session.overRedacted.map((s) => `\`${s}\``).join(', '),
      ]),
    );
  }

  if (lines.length === 2) {
    return '_No session in the corpus planted a secret._';
  }

  return lines.join('\n');
}

/** The detailed notes for a session that went wrong. */
export function renderFailureNotes(report: EvaluationReport): string {
  const notes: string[] = [];

  for (const failure of report.hintFixtures.failures) {
    notes.push(
      `- **Hint-rule fixture \`${failure.id}\` judged wrongly**: the rules concluded "${failure.concluded}" but the fixture expected "${failure.expected}" (${failure.purpose}). Rules involved: ${failure.ruleIds.length === 0 ? 'none' : failure.ruleIds.map((ruleId) => `\`${ruleId}\``).join(', ')}.`,
    );
  }

  if (notes.length > 0) notes.push('');

  for (const session of report.sessions) {
    const problems: string[] = [];

    for (const detection of session.detected) {
      if (detection.matched) continue;
      problems.push(
        `- **False positive** at event ${detection.eventSeq}: the mentor reported "${detection.category}" for \`${truncate(detection.command, 80)}\`, but no mistake was expected there.`,
      );
    }

    for (const expectation of session.expected) {
      const found = session.detected.find(
        (detection) => detection.eventSeq === expectation.eventSeq,
      );
      if (found !== undefined) continue;

      const neededModel = session.missesNeedingModel.includes(expectation.eventSeq);
      problems.push(
        neededModel
          ? `- **False negative** at event ${expectation.eventSeq}: ${expectation.description} was not reported. The rules could not classify this failure, so reporting it needed a model.`
          : `- **False negative** at event ${expectation.eventSeq}: ${expectation.description} was not reported. The rules classified this failure confidently, so this is a miss within the rule-based stage.`,
      );
    }

    for (const expectation of session.expected) {
      const found = session.detected.find(
        (detection) => detection.eventSeq === expectation.eventSeq,
      );
      if (found === undefined) continue;
      if (found.hintLevel === expectation.hintLevel) continue;
      problems.push(
        `- **Wrong hint level** at event ${expectation.eventSeq}: expected level ${expectation.hintLevel} (${expectation.levelReason}), released level ${found.hintLevel} (${found.escalationReason}).`,
      );
    }

    if (session.leakedSecrets.length > 0) {
      problems.push(
        `- **Secret leaked**: ${session.leakedSecrets.map((secret) => `\`${secret}\``).join(', ')} survived redaction.`,
      );
    }

    if (session.overRedacted.length > 0) {
      problems.push(
        `- **Over-redaction**: ${session.overRedacted.map((value) => `\`${value}\``).join(', ')} was destroyed but is not a secret.`,
      );
    }

    for (const hint of session.hints) {
      for (const rule of hint.rules) {
        if (rule.passed) continue;
        problems.push(`- **Hint rule \`${rule.id}\`** at event ${hint.eventSeq}: ${rule.detail}`);
      }
    }

    for (const claim of session.report.dropped) {
      problems.push(
        `- **Unsupported report claim** (${claim.kind}): \`${truncate(claim.text, 80)}\` — ${claim.reason}`,
      );
    }

    if (problems.length === 0) continue;

    notes.push(`#### ${session.sessionId}`);
    notes.push('');
    notes.push(...problems);
    notes.push('');
  }

  if (notes.length === 0) {
    return '_Every session matched its expectations._';
  }

  return notes.join('\n').trim();
}

/** The headline numbers, rendered for the summary paragraph. */
export function renderHeadline(report: EvaluationReport): string {
  // With no hints produced at all, neither the rules nor the judge had
  // anything to score. Saying "measured with the mechanical rules only" would
  // imply the rules ran over real hints.
  const hintQuality =
    report.hintQuality.hintsChecked === 0
      ? 'Hint quality was not measured — no hints were produced in this run, so neither the mechanical rules nor the LLM judge had anything to score.'
      : report.hintQuality.meanJudgeScore === null
        ? 'Hint quality was measured with the mechanical rules only — no LLM judge ran.'
        : `Hint quality was measured with a mean judge score of ${report.hintQuality.meanJudgeScore.toFixed(2)} out of 5 across ${report.hintQuality.judged} hints.`;

  const missed = report.detection.missesWithinRules + report.detection.missesNeedingModel;
  const missedNote =
    missed === 0
      ? ''
      : ` Of the ${missed} missed mistake${missed === 1 ? '' : 's'}, ` +
        `${report.detection.missesWithinRules} fell within the rule-based stage and ` +
        `${report.detection.missesNeedingModel} needed a model to classify.`;

  return (
    `Across ${report.sessions.length} sessions, mistake detection reached ` +
    `${percent(report.detection.precision)} precision and ${percent(report.detection.recall)} recall ` +
    `(F1 ${percent(report.detection.f1)}).${missedNote} ${hintQuality} ` +
    `${percent(report.reportFaithfulness.passRate)} of reports passed verification against the session log, ` +
    `and ${percent(report.redaction.recall)} of the planted secrets were redacted with ` +
    `${percent(report.redaction.precision)} of the non-secrets preserved.`
  );
}

/** Formats a ratio as a percentage. */
function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/**
 * Builds a Markdown table row from its cells.
 *
 * The caller supplies the cells without the outer pipes; this adds them so the
 * rendered table carries no stray whitespace around each separator.
 */
function row(cells: string[]): string {
  return `| ${cells.join(' | ')} |`;
}

/** Escapes a cell so the Markdown table stays intact. */
function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|');
}

/** Truncates a string for a table cell. */
function truncate(text: string, maxLength: number): string {
  const trimmed = text.trim();
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}…` : trimmed;
}

/** The sessions that failed, for a quick summary. */
export function failingSessions(report: EvaluationReport): readonly SessionEvaluation[] {
  return report.sessions.filter(
    (session) =>
      session.falsePositives > 0 ||
      session.falseNegatives > 0 ||
      session.leakedSecrets.length > 0 ||
      session.overRedacted.length > 0,
  );
}
