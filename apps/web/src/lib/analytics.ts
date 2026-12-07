import type { NeedsHelpLevel } from '@lablens/shared';

/**
 * Instructor analytics helpers.
 *
 * These are the small decisions that appear in more than one instructor view:
 * how a needs-help band is named and coloured, how a filter is turned into a
 * query string, and how a table becomes a CSV file.
 */

/** The label shown for each needs-help band. */
export const NEEDS_HELP_LABELS: Record<NeedsHelpLevel, string> = {
  ok: 'On track',
  watch: 'Watch',
  stuck: 'Stuck',
  critical: 'Critical',
};

/** The description shown for each needs-help band. */
export const NEEDS_HELP_DESCRIPTIONS: Record<NeedsHelpLevel, string> = {
  ok: 'No trouble detected. The session is progressing normally.',
  watch: 'Slow but moving. Worth a check in if it does not speed up.',
  stuck: 'Repeating the same mistake. A nudge would help.',
  critical: 'Cannot get past this step. Needs an instructor now.',
};

/** The tone used for each needs-help band. */
export const NEEDS_HELP_TONES: Record<
  NeedsHelpLevel,
  'neutral' | 'good' | 'warn' | 'bad' | 'info' | 'brand'
> = {
  ok: 'good',
  watch: 'warn',
  stuck: 'bad',
  critical: 'bad',
};

/** The bands that mean the student needs help, worst first. */
export const NEEDS_HELP_LEVELS: readonly NeedsHelpLevel[] = [
  'critical',
  'stuck',
  'watch',
  'ok',
] as const;

/** Returns true when the band means the student is in trouble. */
export function needsAttention(level: NeedsHelpLevel): boolean {
  return level === 'stuck' || level === 'critical';
}

/**
 * The colour a needs-help score is drawn in.
 *
 * The theme tokens are RGB triplets, so the colour is written as
 * `rgb(var(--token))` and follows the light and dark themes.
 */
export function needsHelpColor(level: NeedsHelpLevel): string {
  switch (level) {
    case 'ok':
      return 'rgb(var(--good))';
    case 'watch':
      return 'rgb(var(--warn))';
    case 'stuck':
      return 'rgb(var(--bad))';
    case 'critical':
      return 'rgb(var(--bad))';
    default:
      return 'rgb(var(--ink-faint))';
  }
}

/** A date input value (`YYYY-MM-DD`) turned into an ISO instant. */
export function dateInputToIso(value: string, endOfDay = false): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return undefined;

  const parsed = new Date(`${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`);
  if (Number.isNaN(parsed.getTime())) return undefined;

  return parsed.toISOString();
}

/** An ISO instant turned into a date input value (`YYYY-MM-DD`). */
export function isoToDateInput(iso: string | undefined): string {
  if (iso === undefined || iso === '') return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Escapes a single CSV field.
 *
 * A field that contains a comma, a quote or a newline is wrapped in quotes and
 * its quotes are doubled, so a spreadsheet reads it back as one cell.
 */
export function escapeCsvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (!/[",\n\r]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

/** A table turned into CSV text. */
export function toCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | null | undefined)[])[],
): string {
  const lines = [headers.map(escapeCsvField).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvField).join(','));
  }
  // A trailing newline keeps `wc -l` and spreadsheet imports happy.
  return `${lines.join('\n')}\n`;
}

/**
 * Offers a CSV file to the browser.
 *
 * The object URL is revoked after the click, so the download does not leak.
 */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Turns a lab id into a file-name-safe slug. */
export function slugify(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'lab'
  );
}

/**
 * Formats a chart value as a number of seconds.
 *
 * Recharts hands the formatter a `ValueType`, which may be a number, a
 * string, or an array of either. Only a plain number is meaningful here, so
 * anything else becomes a dash.
 */
export function toSecondsLabel(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return `${value}s`;
  if (typeof value === 'string' && value.trim() !== '') return `${value}s`;
  return '—';
}
