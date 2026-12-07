import { escapeHtml, type ReportDocument, type ReportStep } from './report-html-model.js';
import { renderMarkdownInline } from './report-markdown-html.js';

/**
 * The report's HTML template.
 *
 * This is the PDF's design. The rules it follows:
 *
 *   - **One column.** A report is prose and code, not a dashboard. A single
 *     measure of about 80 characters is what a reader can hold.
 *   - **Type scale, not font sizes.** A small number of sizes, used
 *     consistently, reads as designed; a lot of sizes reads as ad hoc.
 *   - **Code is quiet.** Code blocks are a light grey, monospaced, and
 *     visually recessive — the reader is looking at the narrative, and the
 *     code is the evidence.
 *   - **Page breaks are deliberate.** Steps and sections start on a fresh
 *     page only when they would otherwise be split badly.
 *   - **Print colours are real.** The colours here are chosen to survive
 *     being printed on paper, not only seen on a screen.
 */

/** Options for {@link renderHtml}. */
export interface RenderHtmlOptions {
  /** The report to render. */
  readonly document: ReportDocument;
  /** The verification note, when there is one. */
  readonly verificationNote?: string | null;
}

/** Renders the report as HTML. */
export function renderHtml(options: RenderHtmlOptions): string {
  const { document } = options;

  const body: string[] = [];

  body.push(renderHeader(document));
  body.push(renderObjective(document));
  body.push(renderSummary(document));
  body.push(renderSteps(document));
  body.push(renderTimeline(document));
  body.push(renderResult(document));
  body.push(renderLearned(document));

  if (options.verificationNote !== null && options.verificationNote !== undefined) {
    body.push(`<footer class="verification">${escapeHtml(options.verificationNote)}</footer>`);
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(document.title)}</title>
<style>${STYLES}</style>
</head>
<body>
<main>
${body.join('\n')}
</main>
</body>
</html>
`;
}

/** The title block and the metadata. */
function renderHeader(document: ReportDocument): string {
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

  const items = metadata
    .map(
      ([label, value]) =>
        `<div class="meta-item"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`,
    )
    .join('');

  return `<header class="report-header">
<h1>${escapeHtml(document.title)}</h1>
<dl class="meta">${items}</dl>
</header>`;
}

/** The objective. */
function renderObjective(document: ReportDocument): string {
  const objective = document.objective?.trim();
  if (objective === undefined || objective.length === 0) return '';

  return `<section class="objective">
<h2>Objective</h2>
<p>${escapeHtml(objective)}</p>
</section>`;
}

/** The summary table. */
function renderSummary(document: ReportDocument): string {
  const rows = document.steps
    .map((step) => {
      const outcome = formatOutcome(step.outcome);
      return `<tr>
<td>${escapeHtml(step.title)}</td>
<td class="outcome outcome-${step.outcome}">${escapeHtml(outcome)}</td>
<td class="time">${escapeHtml(formatDuration(step.durationMs))}</td>
</tr>`;
    })
    .join('');

  return `<section class="summary">
<h2>Summary</h2>
<table>
<thead><tr><th>Step</th><th>Outcome</th><th class="time">Time</th></tr></thead>
<tbody>${rows}</tbody>
</table>
<p class="summary-total">${document.result.completedSteps.length} of ${document.steps.length} steps completed &middot; ${escapeHtml(formatDuration(document.totalDurationMs))} total</p>
</section>`;
}

/** The per-step sections. */
function renderSteps(document: ReportDocument): string {
  const sections = document.steps.map((step, index) => {
    const parts: string[] = [];

    parts.push(
      `<h3 class="step-title"><span class="step-number">${index + 1}</span>${escapeHtml(step.title)}</h3>`,
    );

    parts.push(
      `<p class="step-meta"><span class="badge badge-${step.outcome}">${escapeHtml(formatOutcome(step.outcome))}</span><span class="dot">·</span><span>${escapeHtml(formatDuration(step.durationMs))}</span></p>`,
    );

    if (step.instructions.trim().length > 0) {
      parts.push(
        `<div class="instructions">${renderMarkdownInline(step.instructions.trim())}</div>`,
      );
    }

    if (step.narrative !== null && step.narrative.trim().length > 0) {
      parts.push(`<p class="narrative">${escapeHtml(step.narrative.trim())}</p>`);
    }

    if (step.commands.length === 0) {
      parts.push('<p class="empty">No commands were run for this step.</p>');
    } else {
      const commandList = dedupeCommandList(step.commands)
        .map((command) => `<li><code>${escapeHtml(command)}</code></li>`)
        .join('');
      parts.push(
        `<div class="commands"><h4>Commands</h4><ul class="command-list">${commandList}</ul></div>`,
      );

      const withOutput = step.commands.filter((command) => command.output.length > 0);
      if (withOutput.length > 0) {
        const blocks = withOutput
          .map(
            (command) => `<div class="output-block">
<div class="output-caption"><code>${escapeHtml(command.command)}</code></div>
<pre>${escapeHtml(trimOutput(command.output))}</pre>
</div>`,
          )
          .join('');
        parts.push(`<div class="outputs"><h4>Output</h4>${blocks}</div>`);
      }

      const failures = step.commands.filter(
        (command) => command.exitCode !== null && command.exitCode !== 0,
      );
      if (failures.length > 0) {
        const items = failures
          .map(
            (failure) =>
              `<li><code>${escapeHtml(failure.command)}</code> exited with status ${failure.exitCode}</li>`,
          )
          .join('');
        parts.push(`<div class="errors"><h4>Errors</h4><ul>${items}</ul></div>`);
      }
    }

    if (step.mistakes.length > 0) {
      const items = step.mistakes
        .map((mistake) => {
          const resolution =
            mistake.resolution === null
              ? '<span class="unresolved">Not resolved in this session.</span>'
              : `Resolved by running <code>${escapeHtml(mistake.resolution)}</code>.`;
          return `<li><span class="severity severity-${mistake.severity}">${escapeHtml(formatSeverity(mistake.severity))}</span> ${escapeHtml(mistake.message)} ${resolution}</li>`;
        })
        .join('');
      parts.push(
        `<div class="mistakes"><h4>Mistakes and how they were resolved</h4><ul>${items}</ul></div>`,
      );
    }

    return `<section class="step">${parts.join('\n')}</section>`;
  });

  return `<section class="steps">
<h2>Steps</h2>
${sections.join('\n')}
</section>`;
}

/** The timeline. */
function renderTimeline(document: ReportDocument): string {
  if (document.timeline.length === 0) {
    return `<section class="timeline">
<h2>Timeline</h2>
<p class="empty">Nothing was recorded during this session.</p>
</section>`;
  }

  const start = Date.parse(document.startedAt);

  const items = document.timeline
    .map((entry) => {
      const offset =
        Number.isNaN(start) || Number.isNaN(Date.parse(entry.at))
          ? ''
          : formatDuration(Date.parse(entry.at) - start);
      const status =
        entry.exitCode === null
          ? ''
          : entry.exitCode === 0
            ? '<span class="tick tick-ok">✓</span>'
            : `<span class="tick tick-fail">✗ ${entry.exitCode}</span>`;

      return `<li>
<span class="timeline-time">${escapeHtml(offset)}</span>
<span class="timeline-body">${entry.description.startsWith('`') ? `<code>${escapeHtml(entry.description.replace(/`/g, ''))}</code>${status}` : `${escapeHtml(entry.description)}${status}`}</span>
</li>`;
    })
    .join('');

  return `<section class="timeline">
<h2>Timeline</h2>
<ol class="timeline-list">${items}</ol>
</section>`;
}

/** The final result. */
function renderResult(document: ReportDocument): string {
  const result = document.result;

  const parts: string[] = [];

  parts.push(`<div class="result-summary">
<div><span class="result-label">Status</span><span class="result-value status-${result.status}">${escapeHtml(formatStatus(result.status))}</span></div>
<div><span class="result-label">Progress</span><span class="result-value">${result.progressPercent}%</span></div>
<div><span class="result-label">Score</span><span class="result-value">${result.score}</span></div>
</div>`);

  if (result.firstDivergence !== null) {
    parts.push(
      `<p class="divergence"><span class="result-label">First divergence</span> ${escapeHtml(result.firstDivergence)}</p>`,
    );
  }

  if (result.detours.length > 0) {
    const items = result.detours
      .map((detour) => `<li><code>${escapeHtml(detour)}</code></li>`)
      .join('');
    parts.push(
      `<div class="detours"><span class="result-label">Detours</span><ul>${items}</ul></div>`,
    );
  }

  if (result.unattributedMistakes.length > 0) {
    const items = result.unattributedMistakes
      .map((mistake) => {
        const resolution =
          mistake.resolution === null
            ? '<span class="unresolved">Not resolved in this session.</span>'
            : `Resolved by running <code>${escapeHtml(mistake.resolution)}</code>.`;
        return `<li><span class="severity severity-${mistake.severity}">${escapeHtml(formatSeverity(mistake.severity))}</span> ${escapeHtml(mistake.message)} ${resolution}</li>`;
      })
      .join('');
    parts.push(
      `<div class="mistakes"><span class="result-label">Other mistakes</span><ul>${items}</ul></div>`,
    );
  }

  if (result.failedSteps.length > 0) {
    const titles = result.failedSteps
      .map((id) => document.steps.find((step) => step.id === id)?.title ?? id)
      .map((title) => `<li>${escapeHtml(title)}</li>`)
      .join('');
    parts.push(
      `<div class="failed"><span class="result-label">Steps not completed</span><ul>${titles}</ul></div>`,
    );
  }

  return `<section class="result">
<h2>Result</h2>
${parts.join('\n')}
</section>`;
}

/** The AI reflection. */
function renderLearned(document: ReportDocument): string {
  const learned = document.learned;

  if (learned.text.trim().length === 0) {
    return `<section class="learned">
<h2>What I learned</h2>
<p class="empty">${escapeHtml(learned.reason ?? 'There is no reflection for this session.')}</p>
</section>`;
  }

  const attribution = learned.writtenByAi
    ? learned.verified
      ? '<p class="attribution">Written with AI assistance and checked against the session log.</p>'
      : '<p class="attribution attribution-warn">Written with AI assistance. Some claims could not be verified against the session log.</p>'
    : '';

  return `<section class="learned">
<h2>What I learned</h2>
<div class="learned-body">${escapeHtml(learned.text.trim())}</div>
${attribution}
</section>`;
}

/** Trims a command's output for display. */
function trimOutput(output: string, maxLines = 14): string {
  const lines = output.split('\n').filter((line) => line.length > 0);
  if (lines.length <= maxLines) return lines.join('\n');

  const head = Math.ceil((maxLines - 1) / 2);
  const tail = maxLines - head - 1;

  return [
    ...lines.slice(0, head),
    `… ${lines.length - head - tail} more lines …`,
    ...lines.slice(lines.length - tail),
  ].join('\n');
}

/**
 * The distinct commands in a step, in the order they were first run.
 *
 * A command the student ran twice appears once. The runs are shown
 * separately under the output, where the difference between them is the
 * point.
 */
function dedupeCommandList(commands: readonly ReportStep['commands'][number][]): string[] {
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
function formatOutcome(outcome: ReportDocument['steps'][number]['outcome']): string {
  switch (outcome) {
    case 'completed':
      return 'Completed';
    case 'partial':
      return 'Partially completed';
    case 'blocked':
      return 'Blocked';
    case 'not_attempted':
      return 'Not attempted';
  }
}

/** A status, in words. */
function formatStatus(status: ReportDocument['result']['status']): string {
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
function formatSeverity(severity: 'info' | 'low' | 'medium' | 'high' | 'critical'): string {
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

/** A duration, in words. */
function formatDuration(durationMs: number | null): string {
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
function formatTimestamp(timestamp: string): string {
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) return timestamp;

  return new Date(parsed)
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d+Z$/, ' UTC');
}

/**
 * The stylesheet.
 *
 * The colours are picked for paper: a deep ink for text, a warm grey for
 * the code blocks, and two accent colours for outcomes and errors. Nothing
 * depends on a background image or a webfont, so the PDF renders the same
 * on a machine with no network.
 */
const STYLES = `
@page {
  size: A4;
  margin: 18mm 16mm 16mm 16mm;
}

:root {
  --ink: #16191d;
  --ink-soft: #4a5158;
  --ink-faint: #79828b;
  --rule: #dfe3e8;
  --rule-soft: #eef1f4;
  --paper: #ffffff;
  --code-bg: #f6f7f9;
  --code-ink: #22272e;
  --accent: #2f5d8a;
  --ok: #2c7a52;
  --ok-bg: #eaf5ef;
  --warn: #9a6b1c;
  --warn-bg: #fbf3e4;
  --error: #a33a34;
  --error-bg: #fbeeed;
}

* { box-sizing: border-box; }

html {
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: "Charter", "Georgia", "Times New Roman", serif;
  font-size: 10.5pt;
  line-height: 1.55;
}

main {
  max-width: 165mm;
  margin: 0 auto;
}

h1, h2, h3, h4 {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  color: var(--ink);
  letter-spacing: -0.01em;
}

/* --- Header --- */

.report-header {
  border-bottom: 2px solid var(--ink);
  padding-bottom: 14px;
  margin-bottom: 26px;
}

.report-header h1 {
  font-size: 21pt;
  font-weight: 650;
  line-height: 1.2;
  margin: 0 0 16px;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 26px;
  margin: 0;
}

.meta-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.meta dt {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  font-size: 7.5pt;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--ink-faint);
}

.meta dd {
  margin: 0;
  font-size: 9.5pt;
  color: var(--ink-soft);
}

/* --- Sections --- */

section { margin-bottom: 26px; }

h2 {
  font-size: 12pt;
  font-weight: 650;
  margin: 0 0 12px;
  padding-bottom: 5px;
  border-bottom: 1px solid var(--rule);
}

h3.step-title {
  font-size: 11pt;
  font-weight: 650;
  margin: 0 0 5px;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.step-number {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--ink);
  color: #fff;
  font-size: 8.5pt;
  font-weight: 600;
  flex: none;
  transform: translateY(1px);
}

h4 {
  font-size: 8.5pt;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--ink-faint);
  margin: 14px 0 7px;
}

p { margin: 0 0 10px; }

code, pre {
  font-family: "SF Mono", "JetBrains Mono", "Fira Code", Menlo, Consolas, monospace;
}

code {
  font-size: 9pt;
  background: var(--code-bg);
  padding: 1px 4px;
  border-radius: 3px;
  color: var(--code-ink);
}

/* --- Objective --- */

.objective p {
  margin: 0;
  font-size: 10.5pt;
  color: var(--ink-soft);
  border-left: 3px solid var(--accent);
  padding-left: 12px;
}

/* --- Summary table --- */

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 9.5pt;
}

thead th {
  text-align: left;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  font-size: 8pt;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--ink-faint);
  padding: 0 8px 6px 0;
  border-bottom: 1px solid var(--rule);
}

tbody td {
  padding: 7px 8px 7px 0;
  border-bottom: 1px solid var(--rule-soft);
  vertical-align: top;
}

th.time, td.time {
  text-align: right;
  white-space: nowrap;
  padding-right: 0;
  font-variant-numeric: tabular-nums;
}

.summary-total {
  margin: 9px 0 0;
  font-size: 9pt;
  color: var(--ink-faint);
}

/* --- Outcome badges --- */

.badge {
  display: inline-block;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  font-size: 7.5pt;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: 2px 7px;
  border-radius: 3px;
}

.badge-completed { background: var(--ok-bg); color: var(--ok); }
.badge-partial { background: var(--warn-bg); color: var(--warn); }
.badge-blocked { background: var(--error-bg); color: var(--error); }
.badge-not_attempted { background: var(--rule-soft); color: var(--ink-faint); }

.outcome-completed { color: var(--ok); }
.outcome-partial { color: var(--warn); }
.outcome-blocked { color: var(--error); }
.outcome-not_attempted { color: var(--ink-faint); }

.step-meta {
  margin: 0 0 10px;
  font-size: 9pt;
  color: var(--ink-faint);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
}

.dot { margin: 0 5px; }

.instructions {
  font-size: 10pt;
  color: var(--ink-soft);
  background: var(--rule-soft);
  border-radius: 4px;
  padding: 9px 12px;
  margin-bottom: 11px;
}

/* The instructions are Markdown; this is what it turns into. */
.instructions > :first-child { margin-top: 0; }
.instructions > :last-child { margin-bottom: 0; }

.instructions p {
  margin: 0 0 7px;
}

.instructions ul,
.instructions ol {
  margin: 0 0 7px;
  padding-left: 18px;
}

.instructions li {
  margin-bottom: 2px;
}

.instructions pre {
  margin: 7px 0;
  background: var(--paper);
  border-color: var(--rule);
}

.instructions h3,
.instructions h4,
.instructions h5 {
  font-size: 9.5pt;
  margin: 9px 0 4px;
}

.narrative { color: var(--ink-soft); }

.empty {
  color: var(--ink-faint);
  font-style: italic;
  font-size: 9.5pt;
}

/* --- Commands and output --- */

.command-list {
  margin: 0;
  padding: 0;
  list-style: none;
  counter-reset: cmd;
}

.command-list li {
  padding: 4px 0 4px 26px;
  position: relative;
  border-bottom: 1px solid var(--rule-soft);
  counter-increment: cmd;
}

.command-list li:last-child { border-bottom: none; }

.command-list li::before {
  content: counter(cmd);
  position: absolute;
  left: 0;
  top: 5px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  font-size: 7.5pt;
  color: var(--ink-faint);
  font-variant-numeric: tabular-nums;
}

.command-list code {
  background: none;
  padding: 0;
  font-size: 9pt;
  color: var(--ink);
}

.output-block {
  margin-bottom: 11px;
  break-inside: avoid;
}

.output-caption {
  font-size: 8.5pt;
  color: var(--ink-faint);
  margin-bottom: 3px;
}

.output-caption code {
  background: none;
  padding: 0;
  color: var(--ink-soft);
  font-size: 8.5pt;
}

pre {
  background: var(--code-bg);
  border: 1px solid var(--rule-soft);
  border-radius: 4px;
  padding: 9px 11px;
  margin: 0;
  font-size: 8.5pt;
  line-height: 1.5;
  color: var(--code-ink);
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
}

.errors ul, .mistakes ul, .detours ul, .failed ul {
  margin: 0;
  padding-left: 17px;
  font-size: 9.5pt;
}

.errors li, .mistakes li, .detours li, .failed li {
  margin-bottom: 5px;
}

.errors li { color: var(--error); }

.severity {
  display: inline-block;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  font-size: 7.5pt;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: 1px 6px;
  border-radius: 3px;
  margin-right: 5px;
}

.severity-info { background: var(--rule-soft); color: var(--ink-faint); }
.severity-low { background: var(--rule-soft); color: var(--ink-faint); }
.severity-medium { background: var(--warn-bg); color: var(--warn); }
.severity-high { background: var(--error-bg); color: var(--error); }
.severity-critical { background: var(--error-bg); color: var(--error); }

.unresolved { color: var(--warn); }

/* --- Timeline --- */

.timeline-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.timeline-list li {
  display: flex;
  gap: 12px;
  padding: 5px 0;
  border-bottom: 1px solid var(--rule-soft);
  font-size: 9.5pt;
  break-inside: avoid;
}

.timeline-list li:last-child { border-bottom: none; }

.timeline-time {
  flex: none;
  width: 62px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  font-size: 8pt;
  color: var(--ink-faint);
  font-variant-numeric: tabular-nums;
  padding-top: 1px;
}

.timeline-body { flex: 1; color: var(--ink-soft); }

.timeline-body code {
  background: none;
  padding: 0;
  color: var(--ink);
  font-size: 8.5pt;
}

.tick { font-size: 8.5pt; margin-left: 5px; }
.tick-ok { color: var(--ok); }
.tick-fail { color: var(--error); }

/* --- Result --- */

.result-summary {
  display: flex;
  gap: 34px;
  padding: 13px 15px;
  background: var(--rule-soft);
  border-radius: 5px;
  margin-bottom: 12px;
}

.result-summary > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.result-label {
  display: block;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  font-size: 7.5pt;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--ink-faint);
  margin-bottom: 4px;
}

.result-value {
  font-size: 13pt;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}

.status-completed { color: var(--ok); }
.status-failed { color: var(--warn); }
.status-pending { color: var(--ink-faint); }

.divergence {
  font-size: 9.5pt;
  color: var(--ink-soft);
}

/* --- Learned --- */

.learned {
  background: #fbfcfd;
  border: 1px solid var(--rule);
  border-radius: 5px;
  padding: 15px 17px;
}

.learned h2 {
  border-bottom: none;
  padding-bottom: 0;
  margin-bottom: 10px;
}

.learned-body {
  font-size: 10.5pt;
  font-style: italic;
  color: var(--ink);
}

.attribution {
  margin: 11px 0 0;
  font-size: 8.5pt;
  font-style: normal;
  color: var(--ink-faint);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
}

.attribution-warn { color: var(--warn); }

/* --- Verification footer --- */

.verification {
  margin-top: 22px;
  padding-top: 10px;
  border-top: 1px solid var(--rule);
  font-size: 8pt;
  color: var(--ink-faint);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
}

/* --- Page breaks --- */

.step, .timeline, .result, .learned { break-inside: auto; }

h2, h3.step-title { break-after: avoid; }

.output-block, .command-list li, .timeline-list li { break-inside: avoid; }
`;
