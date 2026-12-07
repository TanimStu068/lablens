import { resolve } from 'node:path';
import { renderEvalMarkdown, runEval } from './run.js';

/**
 * The evaluation command.
 *
 * Usage: `pnpm --filter @lablens/server eval`
 *
 * Flags:
 *
 *   --output <path>   where the Markdown is written (default: docs/eval-results.md)
 *   --stdout          write to stdout instead of a file
 *   --judge           run the LLM judge over the hints
 *   --no-ai           run the mechanical measurements only
 */

/** The flags the command accepts. */
interface EvalFlags {
  readonly output: string | null;
  readonly stdout: boolean;
  readonly judge: boolean;
  readonly noAi: boolean;
}

/** Parses the command's flags. */
export function parseFlags(args: readonly string[]): EvalFlags {
  let output: string | null = 'docs/eval-results.md';
  let stdout = false;
  let judge = false;
  let noAi = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;

    // `--` is the conventional separator, and package managers forward it
    // through as a literal argument. Ignore it rather than failing on it.
    if (arg === '--') continue;

    switch (arg) {
      case '--stdout':
        stdout = true;
        break;
      case '--judge':
        judge = true;
        break;
      case '--no-ai':
        noAi = true;
        break;
      case '--output': {
        const next = args[index + 1];
        if (next === undefined) throw new Error('Flag "--output" requires a value.');
        output = next;
        index += 1;
        break;
      }
      default:
        throw new Error(
          `Unknown flag "${arg}". Expected one of: --output, --stdout, --judge, --no-ai.`,
        );
    }
  }

  return { output, stdout, judge, noAi };
}

/** Runs the evaluation from the command line. */
async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));

  const output =
    flags.stdout || flags.output === null ? null : resolve(process.cwd(), flags.output);

  const { report } = await runEval({
    output,
    judge: flags.judge,
    aiAllowed: !flags.noAi,
  });

  if (output === null) {
    process.stdout.write(
      renderEvalMarkdown(report, {
        aiConfigured: !flags.noAi,
        judgeRequested: flags.judge,
      }),
    );
  } else {
    process.stdout.write(`wrote ${output}\n`);
  }

  const detection = report.detection;
  process.stdout.write(
    `detection: precision ${(detection.precision * 100).toFixed(1)}%, recall ${(detection.recall * 100).toFixed(1)}%, F1 ${(detection.f1 * 100).toFixed(1)}%\n`,
  );
  process.stdout.write(
    `hints: ${report.hintFixtures.correct} of ${report.hintFixtures.fixtures} rule fixture(s) judged correctly, ` +
      `${report.hintQuality.hintsChecked} session hint(s) checked, ${report.hintQuality.ruleFailures} rule failure(s)${
        report.hintQuality.meanJudgeScore === null
          ? ', no judge'
          : `, mean judge score ${report.hintQuality.meanJudgeScore.toFixed(2)}`
      }\n`,
  );
  process.stdout.write(
    `reports: ${(report.reportFaithfulness.passRate * 100).toFixed(1)}% passed verification\n`,
  );
  process.stdout.write(
    `redaction: ${report.redaction.secretsLeaked} secret(s) leaked, ${report.redaction.negativesDestroyed} non-secret(s) destroyed\n`,
  );
  process.stdout.write(
    `cost: ${report.cost.calls} model call(s), ${
      report.cost.totalCostUsd === null ? 'cost unknown' : `$${report.cost.totalCostUsd.toFixed(4)}`
    }\n`,
  );
}

/**
 * Runs the command only when this file is the entry point.
 *
 * Importing the module to reuse `parseFlags` must not start an evaluation.
 */
if (
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))
) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
