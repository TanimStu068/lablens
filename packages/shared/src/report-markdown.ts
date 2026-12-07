import type {
  ReportDocument,
  ReportStep,
  VerificationIssue,
  VerificationResult,
} from './report.js';
import { stripUnverified } from './report-verify.js';

/**
 * Rendering a report as Markdown.
 *
 * The template is the product. A report a student reads to understand what
 * they did, and an instructor reads to check it, has to be scannable: the
 * answer first, the evidence underneath, and no decoration competing with
 * the code.
 */

/** Options for {@link renderMarkdown}. */
export interface RenderMarkdownOptions {
  /** The report to render. */
  readonly document: ReportDocument;
  /** The verification result, applied to the rendered text. */
  readonly verification?: VerificationResult | null;
  /** The maximum number of output lines kept per command. */
  readonly maxOutputLines?: number;
}

/** The default number of output lines kept per command. */
const DEFAULT_MAX_OUTPUT_LINES = 12;

/**
 * Renders the report as Markdown.
 *
 * When a verification result is supplied, claims the log does not support
 * are removed from the text first. The verification is not a note at the
 * bottom of the report — it is a filter over the report.
 */
export function renderMarkdown(options: RenderMarkdownOptions): string {
  const { document } = options;
  const maxOutputLines = options.maxOutputLines ?? DEFAULT_MAX_OUTPUT_LINES;

  const sections: string[] = [];

  sections.push(renderHeader(document));
  sections.push(renderObjective(document));
  sections.push(renderSummary(document));
  sections.push(renderSteps(document, maxOutputLines));
  sections.push(renderTimeline(document));
  sections.push(renderResult(document));
  sections.push(renderLearned(document));

  if (options.verification !== null && options.verification !== undefined) {
    sections.push(renderVerification(options.verification));
  }

  let text = sections.filter((section) => section.trim().length > 0).join('\n\n');

  // The document is expected to have been pruned already — the caller runs
  // the verification pass and removes what the log does not support before
  // rendering. Stripping again here would remove the commands that *are*
  // in the log, because they appear in the report more than once.
  if (options.verification !== null && options.verification !== undefined) {
    text = stripUnverified(text, onlyProseIssues(options.verification));
  }

  return `${text.trim()}\n`;
}

/**
 * The issues that belong to the prose rather than to the structure.
 *
 * A structured issue names a command in a step; that command has already
 * been removed from the document. Only the prose issues — the ones the AI's
 * reflection produced — are left to strip from the text.
 */
function onlyProseIssues(verification: VerificationResult): VerificationIssue[] {
  return verification.issues.filter((issue) => issue.location.startsWith('line '));
}

/** The title block and the metadata table. */
function renderHeader(document: ReportDocument): string {
  const lines: string[] = [];

  lines.push(`# ${document.title}`);
  lines.push('');

  const metadata: Array<[string, string]> = [
    ['Lab', document.lab.title],
    ['Session', document.session.id],
    [
      'Student',
      document.studentName.length > 0 ? document.studentName : document.session.studentId,
    ],
    ['Started', formatTimestamp(document.startedAt)],
  ];

  if (document.endedAt !== null) {
    metadata.push(['Ended', formatTimestamp(document.endedAt)]);
  }

  metadata.push(['Duration', formatDuration(document.totalDurationMs)]);

  const rows = metadata.map(([label, value]) => `| ${label} | ${escapeCell(value)} |`);
  lines.push('| | |');
  lines.push('| --- | --- |');
  lines.push(...rows);

  return lines.join('\n');
}

/** The objective. */
function renderObjective(document: ReportDocument): string {
  const objective = document.objective?.trim();
  if (objective === undefined || objective.length === 0) return '';

  return ['## Objective', '', objective].join('\n');
}

/** The summary table: one row per step, with the time it took. */
function renderSummary(document: ReportDocument): string {
  const lines: string[] = [];

  lines.push('## Summary');
  lines.push('');
  lines.push('| Step | Outcome | Time |');
  lines.push('| --- | --- | --- |');

  for (const step of document.steps) {
    lines.push(
      `| ${escapeCell(step.title)} | ${formatOutcome(step.outcome)} | ${formatDuration(step.durationMs)} |`,
    );
  }

  lines.push('');
  lines.push(
    `Total time: ${formatDuration(document.totalDurationMs)}. Steps completed: ${document.result.completedSteps.length} of ${document.steps.length}.`,
  );

  return lines.join('\n');
}

/** The per-step sections. */
function renderSteps(document: ReportDocument, maxOutputLines: number): string {
  const lines: string[] = [];

  lines.push('## Steps');
  lines.push('');

  for (const [index, step] of document.steps.entries()) {
    lines.push(`### ${index + 1}. ${step.title}`);
    lines.push('');

    if (step.instructions.trim().length > 0) {
      lines.push(step.instructions.trim());
      lines.push('');
    }

    lines.push(`**Outcome:** ${formatOutcome(step.outcome)}  `);
    lines.push(`**Time:** ${formatDuration(step.durationMs)}`);
    lines.push('');

    if (step.narrative !== null && step.narrative.trim().length > 0) {
      lines.push(step.narrative.trim());
      lines.push('');
    }

    if (step.commands.length === 0) {
      lines.push('_No commands were run for this step._');
      lines.push('');
    } else {
      lines.push('**Commands**');
      lines.push('');
      lines.push('```bash');
      // A command the student ran twice appears once in the list. The runs
      // are shown separately under the output, where the difference between
      // them is the point.
      for (const command of dedupeCommands(step.commands)) {
        lines.push(command);
      }
      lines.push('```');
      lines.push('');

      const withOutput = step.commands.filter((command) => command.output.length > 0);
      if (withOutput.length > 0) {
        lines.push('**Output**');
        lines.push('');
        for (const command of withOutput) {
          lines.push(`\`${command.command}\``);
          lines.push('');
          lines.push('```output');
          lines.push(...trimOutput(command.output, maxOutputLines));
          lines.push('```');
          lines.push('');
        }
      }

      const failures = step.commands.filter(
        (command) => command.exitCode !== null && command.exitCode !== 0,
      );
      if (failures.length > 0) {
        lines.push('**Errors**');
        lines.push('');
        for (const failure of failures) {
          lines.push(`- \`${failure.command}\` exited with status ${failure.exitCode}.`);
        }
        lines.push('');
      }
    }

    if (step.mistakes.length > 0) {
      lines.push('**Mistakes and how they were resolved**');
      lines.push('');
      for (const mistake of step.mistakes) {
        const resolution =
          mistake.resolution === null
            ? 'This was not resolved in the recorded session.'
            : `Resolved by running \`${mistake.resolution}\`.`;
        lines.push(`- **${formatSeverity(mistake.severity)}:** ${mistake.message} ${resolution}`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

/** The timeline. */
function renderTimeline(document: ReportDocument): string {
  const lines: string[] = [];

  lines.push('## Timeline');
  lines.push('');

  if (document.timeline.length === 0) {
    lines.push('_Nothing was recorded during this session._');
    return lines.join('\n');
  }

  const start = Date.parse(document.startedAt);
  const items = document.timeline.map((entry) => {
    const offset =
      Number.isNaN(start) || Number.isNaN(Date.parse(entry.at))
        ? ''
        : `+${formatDuration(Date.parse(entry.at) - start)}`;
    const marker =
      entry.exitCode === null ? '' : entry.exitCode === 0 ? ' ✓' : ` ✗ (${entry.exitCode})`;
    return { offset, text: `${entry.description}${marker}`, entry };
  });

  for (const item of items) {
    // The description already carries its own backticks around the command,
    // so the time is put outside them.
    const time = item.offset.length > 0 ? `**${item.offset}** — ` : '';
    lines.push(`- ${time}${item.text}`);
  }

  return lines.join('\n');
}

/** The final result. */
function renderResult(document: ReportDocument): string {
  const lines: string[] = [];

  lines.push('## Result');
  lines.push('');

  const result = document.result;
  lines.push(`**Status:** ${formatStatus(result.status)}  `);
  lines.push(`**Progress:** ${result.progressPercent}%  `);
  lines.push(`**Score:** ${result.score}`);
  lines.push('');

  if (result.firstDivergence !== null) {
    lines.push(`**First divergence:** ${result.firstDivergence}`);
    lines.push('');
  }

  if (result.detours.length > 0) {
    lines.push('**Detours:**');
    lines.push('');
    for (const detour of result.detours) {
      lines.push(`- \`${detour}\``);
    }
    lines.push('');
  }

  if (result.unattributedMistakes.length > 0) {
    lines.push('**Other mistakes**');
    lines.push('');
    for (const mistake of result.unattributedMistakes) {
      const resolution =
        mistake.resolution === null
          ? 'This was not resolved in the recorded session.'
          : `Resolved by running \`${mistake.resolution}\`.`;
      lines.push(`- **${formatSeverity(mistake.severity)}:** ${mistake.message} ${resolution}`);
    }
    lines.push('');
  }

  if (result.failedSteps.length > 0) {
    const titles = result.failedSteps
      .map((id) => document.steps.find((step) => step.id === id)?.title ?? id)
      .map((title) => `- ${title}`);
    lines.push('**Steps not completed:**');
    lines.push('');
    lines.push(...titles);
    lines.push('');
  }

  return lines.join('\n');
}

/** The AI reflection. */
function renderLearned(document: ReportDocument): string {
  const lines: string[] = [];

  lines.push('## What I learned');
  lines.push('');

  const learned = document.learned;

  if (learned.text.trim().length === 0) {
    lines.push(learned.reason ?? 'There is no reflection for this session.');
    return lines.join('\n');
  }

  lines.push(learned.text.trim());
  lines.push('');

  if (learned.writtenByAi) {
    lines.push(
      learned.verified
        ? '_Written with AI assistance and checked against the session log._'
        : '_Written with AI assistance. Some claims could not be verified against the session log._',
    );
  }

  return lines.join('\n');
}

/** The verification note. */
function renderVerification(verification: VerificationResult): string {
  const lines: string[] = [];

  lines.push('---');
  lines.push('');
  lines.push('## Verification');
  lines.push('');

  if (verification.issues.length === 0) {
    lines.push(
      `Every claim in this report was checked against the session log: ${verification.verifiedCommandCount} of ${verification.commandCount} commands and ${verification.verifiedNumberCount} of ${verification.numberCount} numbers verified.`,
    );
    return lines.join('\n');
  }

  lines.push(
    `Checked against the session log: ${verification.verifiedCommandCount} of ${verification.commandCount} commands and ${verification.verifiedNumberCount} of ${verification.numberCount} numbers verified.`,
  );
  lines.push('');

  for (const issue of verification.issues) {
    lines.push(
      `- **${formatIssueKind(issue.kind)}** (${issue.action}) at ${issue.location}: ${issue.reason}`,
    );
  }

  return lines.join('\n');
}

/**
 * Trims a command's output to the lines that matter.
 *
 * Long output is cut from the middle rather than the end, so the first
 * lines and the error stay visible.
 */
export function trimOutput(output: string, maxLines: number): string[] {
  const lines = output.split('\n').filter((line) => line.length > 0);

  if (lines.length <= maxLines) return lines;

  const head = Math.ceil((maxLines - 1) / 2);
  const tail = maxLines - head - 1;

  return [
    ...lines.slice(0, head),
    `… ${lines.length - head - tail} more lines …`,
    ...lines.slice(lines.length - tail),
  ];
}

/**
 * The distinct commands in a step, in the order they were first run.
 */
export function dedupeCommands(commands: readonly ReportStep['commands'][number][]): string[] {
  const seen = new Set<string>();
  const distinct: string[] = [];

  for (const command of commands) {
    if (seen.has(command.command)) continue;
    seen.add(command.command);
    distinct.push(command.command);
  }

  return distinct;
}

/** An outcome, in words. */
export function formatOutcome(outcome: ReportStep['outcome']): string {
  switch (outcome) {
    case 'completed':
      return 'completed';
    case 'partial':
      return 'partially completed';
    case 'blocked':
      return 'blocked';
    case 'not_attempted':
      return 'not attempted';
  }
}

/** A status, in words. */
export function formatStatus(status: ReportDocument['result']['status']): string {
  switch (status) {
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Not fully completed';
    case 'pending':
      return 'Not started';
  }
}

/** A severity, in words. */
export function formatSeverity(severity: 'info' | 'low' | 'medium' | 'high' | 'critical'): string {
  switch (severity) {
    case 'info':
      return 'Note';
    case 'low':
      return 'Note';
    case 'medium':
      return 'Warning';
    case 'high':
      return 'Error';
    case 'critical':
      return 'Critical error';
  }
}

/** An issue kind, in words. */
function formatIssueKind(kind: 'unknown-command' | 'unknown-number' | 'unknown-output'): string {
  switch (kind) {
    case 'unknown-command':
      return 'Unknown command';
    case 'unknown-number':
      return 'Unknown number';
    case 'unknown-output':
      return 'Unknown output';
  }
}

/**
 * A duration, in words.
 *
 * A duration under a second is not worth the digits.
 */
export function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return '—';
  if (durationMs < 1000) return `${durationMs} ms`;

  const totalSeconds = Math.round(durationMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds} s`;

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes === 0 ? `${hours} h` : `${hours} h ${remainingMinutes} min`;
}

/** A timestamp, in a readable form. */
export function formatTimestamp(timestamp: string): string {
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) return timestamp;

  return new Date(parsed)
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d+Z$/, ' UTC');
}

/** Escapes the characters that break a Markdown table cell. */
function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
