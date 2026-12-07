import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Lab } from '@lablens/shared';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { dateInputToIso } from '../lib/analytics.js';

/**
 * The instructor filter bar.
 *
 * The instructor views all take the same three filters — a lab, a student and
 * a date range — so the bar is written once and every page mounts it.
 */

/** The values the filter bar holds while the user is editing them. */
export interface AnalyticsFilterDraft {
  /** The lab to restrict to. Empty means every lab. */
  readonly labId: string;
  /** The student to restrict to. Empty means every student. */
  readonly studentId: string;
  /** The first day of the window, as `YYYY-MM-DD`. */
  readonly from: string;
  /** The last day of the window, as `YYYY-MM-DD`. */
  readonly to: string;
}

/** An empty draft. */
export const EMPTY_FILTER_DRAFT: AnalyticsFilterDraft = {
  labId: '',
  studentId: '',
  from: '',
  to: '',
};

/**
 * Turns a draft into the filter the API takes.
 *
 * The `from` day is inclusive and the `to` day is inclusive too — the API's
 * `to` is exclusive, so the end of the chosen day is sent instead of its
 * start. That way "the 3rd" means the whole of the 3rd.
 */
export function draftToFilter(draft: AnalyticsFilterDraft): {
  labId?: string;
  studentId?: string;
  from?: string;
  to?: string;
} {
  const filter: { labId?: string; studentId?: string; from?: string; to?: string } = {};

  if (draft.labId.trim() !== '') filter.labId = draft.labId.trim();
  if (draft.studentId.trim() !== '') filter.studentId = draft.studentId.trim();

  const from = dateInputToIso(draft.from);
  if (from !== undefined) filter.from = from;

  const to = dateInputToIso(draft.to, true);
  if (to !== undefined) filter.to = to;

  return filter;
}

/** The filter bar. */
export function AnalyticsFilterBar({
  draft,
  onChange,
  onApply,
  onReset,
  disabled = false,
}: {
  draft: AnalyticsFilterDraft;
  onChange: (draft: AnalyticsFilterDraft) => void;
  onApply: () => void;
  onReset: () => void;
  disabled?: boolean;
}): JSX.Element {
  const labsQuery = useQuery({
    queryKey: queryKeys.labs(),
    queryFn: () => api().listLabs(),
    staleTime: 60_000,
  });

  const labs = labsQuery.data?.labs ?? [];

  return (
    <form
      className="card mb-5 flex flex-col gap-3 p-4 sm:flex-row sm:flex-wrap sm:items-end"
      onSubmit={(event) => {
        event.preventDefault();
        onApply();
      }}
    >
      <div className="flex min-w-[180px] flex-1 flex-col gap-1.5">
        <label className="eyebrow" htmlFor="filter-lab">
          Lab
        </label>
        <select
          id="filter-lab"
          value={draft.labId}
          disabled={disabled}
          onChange={(event) => onChange({ ...draft, labId: event.target.value })}
          className="h-9 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink outline-none focus:border-brand/60 disabled:opacity-50"
        >
          <option value="">All labs</option>
          {labs.map((lab) => (
            <option key={lab.id} value={lab.id}>
              {lab.title}
            </option>
          ))}
        </select>
      </div>

      <div className="flex min-w-[160px] flex-1 flex-col gap-1.5">
        <label className="eyebrow" htmlFor="filter-student">
          Student
        </label>
        <input
          id="filter-student"
          value={draft.studentId}
          disabled={disabled}
          placeholder="Any student"
          onChange={(event) => onChange({ ...draft, studentId: event.target.value })}
          className="h-9 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-brand/60 disabled:opacity-50"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="eyebrow" htmlFor="filter-from">
          From
        </label>
        <input
          id="filter-from"
          type="date"
          value={draft.from}
          disabled={disabled}
          onChange={(event) => onChange({ ...draft, from: event.target.value })}
          className="h-9 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink outline-none focus:border-brand/60 disabled:opacity-50"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="eyebrow" htmlFor="filter-to">
          To
        </label>
        <input
          id="filter-to"
          type="date"
          value={draft.to}
          disabled={disabled}
          onChange={(event) => onChange({ ...draft, to: event.target.value })}
          className="h-9 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink outline-none focus:border-brand/60 disabled:opacity-50"
        />
      </div>

      <div className="flex items-center gap-2">
        <button type="submit" className="btn btn-primary h-9" disabled={disabled}>
          Apply
        </button>
        <button type="button" className="btn h-9" onClick={onReset} disabled={disabled}>
          Reset
        </button>
      </div>
    </form>
  );
}

/** A row of headline numbers. */
export function MetricTile({
  label,
  value,
  detail,
  tone = 'neutral',
}: {
  label: string;
  value: string | number;
  detail?: string;
  tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'brand';
}): JSX.Element {
  const tones: Record<string, string> = {
    neutral: 'text-ink',
    good: 'text-good',
    warn: 'text-warn',
    bad: 'text-bad',
    brand: 'text-brand-ink',
  };

  return (
    <div className="card p-4">
      <p className="eyebrow">{label}</p>
      <p className={`mt-1.5 text-2xl font-semibold tabular-nums ${tones[tone] ?? tones.neutral}`}>
        {value}
      </p>
      {detail !== undefined ? (
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">{detail}</p>
      ) : null}
    </div>
  );
}

/** A panel that holds a chart. */
export function ChartPanel({
  title,
  description,
  action,
  children,
  className = '',
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <section className={`card p-4 sm:p-5 ${className}`}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {description !== undefined ? (
            <p className="mt-1 text-xs leading-relaxed text-ink-muted">{description}</p>
          ) : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A legend entry used by the charts that share one colour scale. */
export function LegendSwatch({
  color,
  label,
  value,
}: {
  color: string;
  label: string;
  value?: string | number;
}): JSX.Element {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
      <span
        className="h-2.5 w-2.5 shrink-0 rounded-sm"
        style={{ backgroundColor: color }}
        aria-hidden="true"
      />
      {label}
      {value !== undefined ? <span className="font-medium text-ink">{value}</span> : null}
    </span>
  );
}

/**
 * The colours the instructor charts share, so a bar and a line mean the same
 * thing.
 *
 * The theme tokens are RGB triplets, so they are written as `rgb(var(--token))`
 * rather than as hex. A chart that hard-codes a colour would not follow the
 * light and dark themes.
 */
export const CHART_COLORS = {
  brand: 'rgb(var(--brand))',
  good: 'rgb(var(--good))',
  warn: 'rgb(var(--warn))',
  bad: 'rgb(var(--bad))',
  critical: 'rgb(var(--bad))',
  info: 'rgb(var(--info))',
  muted: 'rgb(var(--ink-faint))',
} as const;

/** The tooltip style the charts share. */
export const CHART_TOOLTIP_STYLE = {
  backgroundColor: 'rgb(var(--surface))',
  border: '1px solid rgb(var(--line))',
  borderRadius: '8px',
  color: 'rgb(var(--ink))',
  fontSize: '12px',
} as const;

/** The axis style the charts share. */
export const CHART_AXIS_PROPS = {
  stroke: 'rgb(var(--ink-faint))',
  tick: { fill: 'rgb(var(--ink-muted))', fontSize: 11 },
  tickLine: false,
  axisLine: { stroke: 'rgb(var(--line))' },
} as const;

/** A hook that lists the labs once, for the pages that need the titles. */
export function useLabs(): Lab[] {
  const labsQuery = useQuery({
    queryKey: queryKeys.labs(),
    queryFn: () => api().listLabs(),
    staleTime: 60_000,
  });

  return useMemo(() => labsQuery.data?.labs ?? [], [labsQuery.data]);
}
