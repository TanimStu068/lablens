import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { NeedsHelpLevel } from '@lablens/shared';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { Badge, EmptyState, ErrorState, Skeleton } from '../components/ui.js';
import {
  AnalyticsFilterBar,
  CHART_AXIS_PROPS,
  CHART_TOOLTIP_STYLE,
  ChartPanel,
  EMPTY_FILTER_DRAFT,
  MetricTile,
  type AnalyticsFilterDraft,
  draftToFilter,
} from '../components/Analytics.js';
import { DownloadIcon, UsersIcon } from '../components/icons.js';
import {
  NEEDS_HELP_LABELS,
  NEEDS_HELP_TONES,
  downloadCsv,
  needsHelpColor,
  toCsv,
} from '../lib/analytics.js';
import { formatDuration, formatRelative } from '../lib/format.js';

/**
 * The instructor class overview.
 *
 * The page answers two questions at once: who is working right now, and who
 * is stuck. The first is a live count, the second is the needs-help score,
 * which the server computes from repeated errors and time on a step.
 */

/** One session's row, with the score flattened for the table. */
interface SessionRow {
  readonly sessionId: string;
  readonly studentId: string;
  readonly labId: string;
  readonly labTitle: string;
  readonly level: NeedsHelpLevel;
  readonly score: number;
  readonly errorCount: number;
  readonly distinctErrorCount: number;
  readonly timeOnStepMs: number;
  readonly durationMs: number;
  readonly stuckOnStepTitle: string | null;
  readonly running: boolean;
  readonly startedAt: string;
}

/** The class overview page. */
export function InstructorOverviewPage(): JSX.Element {
  const [draft, setDraft] = useState<AnalyticsFilterDraft>(EMPTY_FILTER_DRAFT);
  const [applied, setApplied] = useState<AnalyticsFilterDraft>(EMPTY_FILTER_DRAFT);

  const filter = useMemo(() => draftToFilter(applied), [applied]);

  const overviewQuery = useQuery({
    queryKey: queryKeys.classOverview(filter),
    queryFn: () => api().getClassOverview(filter),
    refetchInterval: 15_000,
  });

  const helpQuery = useQuery({
    queryKey: queryKeys.helpRequests(),
    queryFn: () => api().listHelpRequests(),
    refetchInterval: 30_000,
  });

  const rows = useMemo<SessionRow[]>(() => {
    const sessions = overviewQuery.data?.sessions ?? [];
    return sessions.map((row) => ({
      sessionId: row.session.id,
      studentId: row.session.studentId,
      labId: row.session.labId,
      labTitle: row.labTitle,
      level: row.needsHelp.level,
      score: row.needsHelp.score,
      errorCount: row.needsHelp.errorCount,
      distinctErrorCount: row.needsHelp.distinctErrorCount,
      timeOnStepMs: row.needsHelp.timeOnStepMs,
      durationMs: row.needsHelp.durationMs,
      stuckOnStepTitle: row.needsHelp.stuckOnStepTitle,
      running: row.session.endedAt === null,
      startedAt: row.session.startedAt,
    }));
  }, [overviewQuery.data]);

  const summary = overviewQuery.data?.summary;

  /** The sessions per needs-help band, for the chart. */
  const bandData = useMemo(() => {
    const bands: NeedsHelpLevel[] = ['ok', 'watch', 'stuck', 'critical'];
    return bands.map((band) => ({
      band,
      name: NEEDS_HELP_LABELS[band],
      count: rows.filter((row) => row.level === band).length,
    }));
  }, [rows]);

  const activeRows = useMemo(() => rows.filter((row) => row.running), [rows]);

  const stuckRows = useMemo(
    () =>
      rows
        .filter((row) => row.level === 'stuck' || row.level === 'critical')
        .sort((a, b) => b.score - a.score),
    [rows],
  );

  const openHelpRequests = useMemo(
    () => (helpQuery.data?.requests ?? []).filter((request) => request.acknowledgedAt === null),
    [helpQuery.data],
  );

  /** Exports the current session table as a CSV file. */
  const exportCsv = (): void => {
    const csv = toCsv(
      [
        'Session',
        'Student',
        'Lab',
        'Needs help',
        'Level',
        'Score',
        'Errors',
        'Distinct errors',
        'Time on step (s)',
        'Duration (s)',
        'Stuck on step',
        'Running',
        'Started',
      ],
      rows.map((row) => [
        row.sessionId,
        row.studentId,
        row.labTitle,
        row.level === 'ok' ? 'no' : 'yes',
        NEEDS_HELP_LABELS[row.level],
        row.score,
        row.errorCount,
        row.distinctErrorCount,
        Math.round(row.timeOnStepMs / 1000),
        Math.round(row.durationMs / 1000),
        row.stuckOnStepTitle ?? '',
        row.running ? 'yes' : 'no',
        row.startedAt,
      ]),
    );

    downloadCsv('lablens-class-overview.csv', csv);
  };

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Class overview</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Who is working now, and who is stuck. The needs-help score rises with repeated errors
            and time spent on a step.
          </p>
        </div>

        <button
          type="button"
          className="btn h-9 self-start sm:self-auto"
          onClick={exportCsv}
          disabled={rows.length === 0}
        >
          <DownloadIcon className="h-4 w-4" />
          Export CSV
        </button>
      </div>

      <AnalyticsFilterBar
        draft={draft}
        onChange={setDraft}
        onApply={() => setApplied(draft)}
        onReset={() => {
          setDraft(EMPTY_FILTER_DRAFT);
          setApplied(EMPTY_FILTER_DRAFT);
        }}
      />

      {overviewQuery.isPending ? (
        <OverviewSkeleton />
      ) : overviewQuery.isError ? (
        <div className="card">
          <ErrorState
            message={
              overviewQuery.error instanceof Error
                ? overviewQuery.error.message
                : 'The class overview could not be loaded.'
            }
            action={
              <button type="button" onClick={() => void overviewQuery.refetch()} className="btn">
                Try again
              </button>
            }
          />
        </div>
      ) : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
            <MetricTile
              label="Active now"
              value={summary?.activeSessionCount ?? 0}
              detail="Sessions still running"
              tone="good"
            />
            <MetricTile
              label="Sessions"
              value={summary?.sessionCount ?? 0}
              detail={`${summary?.studentCount ?? 0} student${
                (summary?.studentCount ?? 0) === 1 ? '' : 's'
              }`}
            />
            <MetricTile
              label="Needs help"
              value={summary?.needsHelpCount ?? 0}
              detail="Stuck or critical"
              tone={(summary?.needsHelpCount ?? 0) > 0 ? 'bad' : 'neutral'}
            />
            <MetricTile
              label="Average score"
              value={Math.round(summary?.averageNeedsHelpScore ?? 0)}
              detail="Mean needs-help score"
              tone={(summary?.averageNeedsHelpScore ?? 0) >= 50 ? 'warn' : 'neutral'}
            />
            <MetricTile
              label="Hand raised"
              value={openHelpRequests.length}
              detail="Open help requests"
              tone={openHelpRequests.length > 0 ? 'warn' : 'neutral'}
            />
          </div>

          <div className="mb-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ChartPanel
              title="Sessions by needs-help band"
              description="How many sessions sit in each band right now."
            >
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={bandData} margin={{ top: 4, right: 8, bottom: 0, left: -18 }}>
                    <XAxis dataKey="name" {...CHART_AXIS_PROPS} />
                    <YAxis allowDecimals={false} {...CHART_AXIS_PROPS} />
                    <Tooltip
                      cursor={{ fill: 'rgb(var(--ink) / 0.05)' }}
                      contentStyle={CHART_TOOLTIP_STYLE}
                      formatter={(value) => [value, 'Sessions']}
                    />
                    <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={56}>
                      {bandData.map((entry) => (
                        <Cell key={entry.band} fill={needsHelpColor(entry.band)} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </ChartPanel>

            <ChartPanel
              title="Who needs help"
              description="The sessions scoring highest, worst first."
            >
              {stuckRows.length === 0 ? (
                <EmptyState
                  icon={<UsersIcon className="h-6 w-6" />}
                  title="Nobody is stuck"
                  description="No session in this window has reached the stuck or critical band."
                />
              ) : (
                <ul className="space-y-2.5">
                  {stuckRows.slice(0, 6).map((row) => (
                    <li key={row.sessionId} className="flex items-center gap-3">
                      <span className="w-24 shrink-0 truncate font-mono text-xs text-ink">
                        {row.studentId}
                      </span>
                      <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-canvas-subtle">
                        <span
                          className="absolute inset-y-0 left-0 rounded-full"
                          style={{
                            width: `${Math.min(100, row.score)}%`,
                            backgroundColor: needsHelpColor(row.level),
                          }}
                        />
                      </span>
                      <span className="w-8 shrink-0 text-right text-xs font-semibold tabular-nums text-ink">
                        {row.score}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </ChartPanel>
          </div>

          {openHelpRequests.length > 0 ? (
            <section className="card mb-5 p-4 sm:p-5">
              <h2 className="text-sm font-semibold text-ink">Hands raised</h2>
              <p className="mt-1 text-xs text-ink-muted">
                Students who asked an instructor for help.
              </p>
              <ul className="mt-3 divide-y divide-line">
                {openHelpRequests.map((request) => (
                  <li
                    key={request.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm text-ink">{request.studentId}</p>
                      {request.note !== '' ? (
                        <p className="truncate text-xs text-ink-muted">{request.note}</p>
                      ) : null}
                    </div>
                    <span className="shrink-0 text-xs text-ink-faint">
                      {formatRelative(request.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <ChartPanel
            title="All sessions"
            description="Every session the filters select, worst first."
            className="mb-5"
          >
            {rows.length === 0 ? (
              <EmptyState
                icon={<UsersIcon className="h-6 w-6" />}
                title="No sessions in this window"
                description="Widen the date range or clear the filters to see the class."
              />
            ) : (
              <div className="-mx-1 overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-line text-xs uppercase tracking-wide text-ink-faint">
                      <th className="px-1 py-2 font-medium">Student</th>
                      <th className="px-1 py-2 font-medium">Lab</th>
                      <th className="px-1 py-2 font-medium">Needs help</th>
                      <th className="px-1 py-2 text-right font-medium">Score</th>
                      <th className="px-1 py-2 text-right font-medium">Errors</th>
                      <th className="px-1 py-2 text-right font-medium">On step</th>
                      <th className="px-1 py-2 text-right font-medium">Started</th>
                      <th className="px-1 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {rows.map((row) => (
                      <tr key={row.sessionId} className="hover:bg-canvas-subtle">
                        <td className="px-1 py-2.5">
                          <Link
                            to="/instructor/students/$studentId"
                            params={{ studentId: row.studentId }}
                            className="font-mono text-xs text-ink underline-offset-2 hover:text-brand-ink hover:underline"
                          >
                            {row.studentId}
                          </Link>
                        </td>
                        <td className="max-w-[220px] truncate px-1 py-2.5 text-ink-muted">
                          {row.labTitle}
                        </td>
                        <td className="px-1 py-2.5">
                          <Badge tone={NEEDS_HELP_TONES[row.level]}>
                            {NEEDS_HELP_LABELS[row.level]}
                          </Badge>
                        </td>
                        <td className="px-1 py-2.5 text-right tabular-nums text-ink">
                          {row.score}
                        </td>
                        <td className="px-1 py-2.5 text-right tabular-nums text-ink-muted">
                          {row.errorCount}
                          {row.distinctErrorCount !== row.errorCount ? (
                            <span className="text-ink-faint"> / {row.distinctErrorCount}</span>
                          ) : null}
                        </td>
                        <td className="px-1 py-2.5 text-right tabular-nums text-ink-muted">
                          {row.timeOnStepMs > 0 ? formatDuration(row.timeOnStepMs) : '—'}
                        </td>
                        <td className="px-1 py-2.5 text-right text-xs text-ink-faint">
                          {row.running ? (
                            <span className="text-good">Live</span>
                          ) : (
                            formatRelative(row.startedAt)
                          )}
                        </td>
                        <td className="px-1 py-2.5 text-right">
                          <Link
                            to="/sessions/$sessionId"
                            params={{ sessionId: row.sessionId }}
                            className="text-xs font-medium text-brand-ink underline-offset-2 hover:underline"
                          >
                            Open
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </ChartPanel>

          {activeRows.length > 0 ? (
            <ChartPanel title="Active sessions" description="The sessions running right now.">
              <ul className="divide-y divide-line">
                {activeRows.map((row) => (
                  <li
                    key={row.sessionId}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm text-ink">
                        {row.studentId} · {row.labTitle}
                      </p>
                      <p className="truncate text-xs text-ink-muted">
                        {row.stuckOnStepTitle !== null
                          ? `On step: ${row.stuckOnStepTitle}`
                          : 'No step attributed yet'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge tone={NEEDS_HELP_TONES[row.level]}>
                        {NEEDS_HELP_LABELS[row.level]} · {row.score}
                      </Badge>
                      <span className="text-xs text-ink-faint">
                        {formatDuration(row.durationMs)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </ChartPanel>
          ) : null}
        </>
      )}
    </div>
  );
}

/** The loading state for the class overview. */
function OverviewSkeleton(): JSX.Element {
  return (
    <div aria-busy="true">
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_unused, index) => (
          <div key={index} className="card p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-2 h-7 w-14" />
          </div>
        ))}
      </div>
      <div className="card p-5">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-4 h-56 w-full" />
      </div>
    </div>
  );
}
