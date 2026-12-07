import { writeFile } from 'node:fs/promises';
import { loadAiConfig } from '@lablens/ai';
import { nginxContainerLab } from '../db/seed-labs.js';
import { runEvaluation, summariseForOutput, type EvaluationReport } from './harness.js';
import {
  renderFailureNotes,
  renderFixtureTable,
  renderHeadline,
  renderHintTable,
  renderRedactionTable,
  renderSafetyTable,
  renderSessionTable,
  renderSummaryTable,
} from './report-table.js';

/**
 * The evaluation runner.
 *
 * This is the command that produces `docs/eval-results.md`. It runs the
 * harness over the corpus and writes the results out.
 *
 * The AI integration is optional. Without an API key the mechanical
 * measurements still run — detection, safety, redaction and report
 * faithfulness are all mechanical — and the report says plainly that no
 * model was consulted and no LLM judge ran. That is the honest outcome, not
 * a degraded one.
 */

/** Options for {@link runEval}. */
export interface RunEvalOptions {
  /** Where the Markdown is written. `null` writes to stdout. */
  readonly output: string | null;
  /** Whether the LLM judge should score the hints. */
  readonly judge: boolean;
  /** Whether the AI may be used at all. */
  readonly aiAllowed: boolean;
}

/**
 * Runs the evaluation and writes the results.
 *
 * @returns The evaluation report, and the Markdown that was written.
 */
export async function runEval(
  options: RunEvalOptions,
): Promise<{ report: EvaluationReport; markdown: string }> {
  // The configuration is loaded here rather than inside the harness, so that
  // a missing key is reported as a fact rather than thrown.
  let aiConfig: ReturnType<typeof loadAiConfig> | undefined;
  let aiConfigured = false;

  if (options.aiAllowed) {
    try {
      aiConfig = loadAiConfig();
      aiConfigured = true;
    } catch {
      aiConfigured = false;
    }
  }

  const report = await runEvaluation({
    lab: nginxContainerLab,
    ...(aiConfig === undefined ? {} : { aiConfig }),
    judge: options.judge,
    aiAllowed: options.aiAllowed,
  });

  const markdown = renderEvalMarkdown(report, { aiConfigured, judgeRequested: options.judge });

  if (options.output !== null) {
    await writeFile(options.output, markdown, 'utf8');
  }

  return { report, markdown };
}

/**
 * Renders the whole results document.
 *
 * The document states up front what was and was not measured, so a reader
 * never has to guess whether a number came from a model or from a rule.
 */
export function renderEvalMarkdown(
  report: EvaluationReport,
  context: { aiConfigured: boolean; judgeRequested: boolean },
): string {
  const lines: string[] = [];

  lines.push('# Evaluation results');
  lines.push('');
  lines.push(
    'These are the results of running LabLens over a corpus of fifteen synthetic sessions for the sample lab. Each session has a known-correct set of annotations, so every number below is measured against ground truth rather than against a feeling.',
  );
  lines.push('');

  // --- What was measured, and how.
  lines.push('## What was measured');
  lines.push('');
  lines.push('| Dimension | How it is measured |');
  lines.push('| --- | --- |');
  lines.push(
    "| Mistake detection | Precision and recall of the mentor's annotations against the expected annotations, matched by event sequence number. A second detection on the same event counts as a false positive. |",
  );
  lines.push(
    '| Hint quality | Mechanical rules that every hint must pass — chief among them "a nudge must not reveal the answer" — plus an optional LLM judge scoring a five-dimension rubric. |',
  );
  lines.push(
    '| Report faithfulness | The report is assembled the way the server assembles it and then verified against the session log: every command, quoted output and number must be traceable to the log. |',
  );
  lines.push(
    '| Redaction accuracy | Whether every planted secret was replaced by a placeholder, and whether anything that was not a secret was destroyed. |',
  );
  lines.push(
    '| Cost | The token usage and estimated dollar cost of every model call the run made, divided by the number of sessions. |',
  );
  lines.push('');

  // --- The honesty section: what was and was not available.
  lines.push('## What was available in this run');
  lines.push('');
  lines.push(
    context.aiConfigured
      ? '- A Puku AI key was configured, so the mentor and the report reflection used the models they route to in production.'
      : "- **No Puku AI key was configured.** The mentor's rule-based triage, the hint ladder, the safety rules, the report assembly and the verification pass all ran. The AI-written hint text and the report reflection did not, so no model was consulted for this run.",
  );
  lines.push(
    context.judgeRequested && context.aiConfigured
      ? '- The LLM judge ran and scored the hints against the rubric.'
      : '- **The LLM judge did not run.** Hint quality is reported from the mechanical rules alone, and the judge columns are marked "not judged" rather than filled with a guess.',
  );
  lines.push('');

  lines.push('## Summary');
  lines.push('');
  lines.push(renderHeadline(report));
  lines.push('');
  lines.push(renderSummaryTable(report));
  lines.push('');

  // --- Per session.
  lines.push('## Per-session detection');
  lines.push('');
  lines.push(renderSessionTable(report));
  lines.push('');

  // --- Safety.
  lines.push('## Unsafe-action detection');
  lines.push('');
  lines.push(
    'The safety rules work over the whole command sequence at once, so they are reported per session rather than per event.',
  );
  lines.push('');
  lines.push(renderSafetyTable(report));
  lines.push('');

  // --- Hints.
  lines.push('## Hint quality');
  lines.push('');
  lines.push(
    "The mechanical rules are the ones that decide whether the ladder's promise was kept. The judge score is the opinion of a model, and it is reported separately so the two are never confused.",
  );
  lines.push('');
  lines.push(renderHintTable(report));
  lines.push('');

  // --- The rule fixtures.
  lines.push('### Hint-rule fixtures');
  lines.push('');
  lines.push(
    "The fixtures are a fixed set of hints, half of them deliberately broken, run through the same rules as the real hints. They are the rules' own regression test: they are checked on every run, whether or not a model is available.",
  );
  lines.push('');
  lines.push(renderFixtureTable(report));
  lines.push('');

  // --- Redaction.
  lines.push('## Redaction');
  lines.push('');
  lines.push(renderRedactionTable(report));
  lines.push('');

  // --- Findings.
  lines.push('## Findings');
  lines.push('');
  lines.push(renderFailureNotes(report));
  lines.push('');

  // --- The summary block.
  lines.push('## Machine-readable summary');
  lines.push('');
  lines.push('```json');
  lines.push(JSON.stringify(summariseForOutput(report), null, 2));
  lines.push('```');
  lines.push('');

  return lines.join('\n');
}
