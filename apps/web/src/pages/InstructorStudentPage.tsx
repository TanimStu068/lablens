import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { instructorStudentRoute } from '../router.js';
import { Badge, EmptyState, ErrorState, Skeleton } from '../components/ui.js';
import {
  AnalyticsFilterBar,
  CHART_AXIS_PROPS,
  CHART_COLORS,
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
  toSecondsLabel,
} from '../lib/analytics.js';
import { formatDateTime, formatDuration, formatRelative } from '../lib/format.js';

/**
 * The student detail page.
 *
 * One student's whole history: the sessions they have run, how they are
 * getting on, and which steps they keep losing time on.
 */

/** The student detail page. */
export function InstructorStudentPage(): JSX.Element {
  const { studentId } = instructorStudentRoute.useParams();
  const [draft, setDraft] = useState<AnalyticsFilterDraft>({
    ...EMPTY_FILTER_DRAFT,
    studentId,
  });
  const [applied, setApplied] = useState<AnalyticsFilterDraft>({
    ...EMPTY_FILTER_DRAFT,
    studentId,
  });

  const filter = useMemo(() => draftToFilter(applied), [applied]);

  const detailQuery = useQuery({
    queryKey: queryKeys.studentDetail(studentId, filter),
    queryFn: () => api().getStudentDetail(studentId, filter),
    enabled: studentId !== '',
  });

  const detail = detailQuery.data;

  /** The student's step history, shaped for the chart. */
  const stepData = useMemo(
    () =>
      (detail?.steps ?? []).map((row) => ({
        name: row.stepTitle,
        seconds: row.durationMs === null ? 0 : Math.round(row.durationMs / 1000),
        errors: row.errorCount,
        completed: row.completed ? 'Yes' : 'No',
      })),
    [detail],
  );

  /** Exports the student's sessions as a CSV file. */
  const exportCsv = (): void => {
    const csv = toCsv(
      ['Session', 'Lab', 'Level', 'Score', 'Errors', 'Duration (s)', 'Started', 'Ended'],
      (detail?.sessions ?? []).map((row) => [
        row.session.id,
        row.labTitle,
        NEEDS_HELP_LABELS[row.needsHelp.level],
        row.needsHelp.score,
        row.errorCount,
        Math.round(row.durationMs / 1000),
        row.session.startedAt,
        row.session.endedAt ?? '',
      ]),
    );

    downloadCsv(`lablens-student-${studentId}.csv`, csv);
  };

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Student</h1>
          <p className="mt-1 font-mono text-sm text-ink-muted">{studentId}</p>
        </div>

        <button
          type="button"
          className="btn h-9 self-start sm:self-auto"
          onClick={exportCsv}
          disabled={(detail?.sessions.length ?? 0) === 0}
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
          const cleared = { ...EMPTY_FILTER_DRAFT, studentId };
          setDraft(cleared);
          setApplied(cleared);
        }}
      />

      {detailQuery.isPending ? (
        <StudentSkeleton />
      ) : detailQuery.isError ? (
        <div className="card">
          <ErrorState
            message={
              detailQuery.error instanceof Error
                ? detailQuery.error.message
                : 'The student could not be loaded.'
            }
            action={
              <button type="button" onClick={() => void detailQuery.refetch()} className="btn">
                Try again
              </button>
            }
          />
        </div>
      ) : detail === undefined ? (
        <div className="card">
          <EmptyState
            icon={<UsersIcon className="h-6 w-6" />}
            title="No sessions for this student"
            description="Nothing has been recorded under this student id in the selected window."
          />
        </div>
      ) : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-6">
            <MetricTile label="Sessions" value={detail.summary.sessionCount} />
            <MetricTile label="Labs" value={detail.summary.labCount} />
            <MetricTile
              label="Average score"
              value={Math.round(detail.summary.averageNeedsHelpScore)}
              tone={detail.summary.averageNeedsHelpScore >= 50 ? 'warn' : 'neutral'}
            />
            <MetricTile
              label="Worst score"
              value={Math.round(detail.summary.worstNeedsHelpScore)}
              tone={detail.summary.worstNeedsHelpScore >= 75 ? 'bad' : 'neutral'}
            />
            <MetricTile
              label="Errors"
              value={detail.summary.totalErrorCount}
              tone={detail.summary.totalErrorCount > 0 ? 'warn' : 'neutral'}
            />
            <MetricTile
              label="Average time"
              value={formatDuration(detail.summary.averageDurationMs)}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ChartPanel
              title="Time per step"
              description="How long the student spent on each step they have touched."
            >
              {stepData.length === 0 ? (
                <EmptyState
                  icon={<UsersIcon className="h-6 w-6" />}
                  title="No step history"
                  description="The student has not reached a step in this window."
                />
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={stepData} margin={{ top: 4, right: 8, bottom: 24, left: -18 }}>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="rgb(var(--line))"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="name"
                        {...CHART_AXIS_PROPS}
                        interval={0}
                        angle={-18}
                        height={84}
                        textAnchor="end"
                      />
                      <YAxis {...CHART_AXIS_PROPS} unit="s" />
                      <Tooltip
                        cursor={{ fill: 'rgb(var(--ink) / 0.05)' }}
                        contentStyle={CHART_TOOLTIP_STYLE}
                        formatter={(value) => [`${toSecondsLabel(value)}`, 'Time on step']}
                      />
                      <Bar
                        dataKey="seconds"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={44}
                        fill={CHART_COLORS.brand}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </ChartPanel>

            <ChartPanel title="Steps" description="Every step the student has reached.">
              {detail.steps.length === 0 ? (
                <EmptyState
                  icon={<UsersIcon className="h-6 w-6" />}
                  title="No steps yet"
                  description="The student has not completed or reached a step in this window."
                />
              ) : (
                <ul className="space-y-2">
                  {detail.steps.map((row) => (
                    <li
                      key={`${row.stepId}-${row.durationMs ?? 0}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm text-ink">{row.stepTitle}</p>
                        <p className="text-xs text-ink-muted">
                          {formatDuration(row.durationMs)}
                          {row.errorCount > 0
                            ? ` · ${row.errorCount} error${row.errorCount === 1 ? '' : 's'}`
                            : ''}
                        </p>
                      </div>
                      <Badge tone={row.completed ? 'good' : 'warn'}>
                        {row.completed ? 'Completed' : 'Not completed'}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </ChartPanel>
          </div>

          <ChartPanel
            title="Sessions"
            description="Every session this student has run, newest first."
            className="mt-4"
          >
            {detail.sessions.length === 0 ? (
              <EmptyState
                icon={<UsersIcon className="h-6 w-6" />}
                title="No sessions"
                description="Nothing has been recorded under this student id in the selected window."
              />
            ) : (
              <div className="-mx-1 overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-line text-xs uppercase tracking-wide text-ink-faint">
                      <th className="px-1 py-2 font-medium">Lab</th>
                      <th className="px-1 py-2 font-medium">Needs help</th>
                      <th className="px-1 py-2 text-right font-medium">Score</th>
                      <th className="px-1 py-2 text-right font-medium">Errors</th>
                      <th className="px-1 py-2 text-right font-medium">Duration</th>
                      <th className="px-1 py-2 text-right font-medium">Started</th>
                      <th className="px-1 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {detail.sessions.map((row) => (
                      <tr key={row.session.id} className="hover:bg-canvas-subtle">
                        <td className="max-w-[240px] truncate px-1 py-2.5 text-ink">
                          {row.labTitle}
                        </td>
                        <td className="px-1 py-2.5">
                          <Badge tone={NEEDS_HELP_TONES[row.needsHelp.level]}>
                            {NEEDS_HELP_LABELS[row.needsHelp.level]}
                          </Badge>
                        </td>
                        <td className="px-1 py-2.5 text-right tabular-nums text-ink">
                          <span
                            className="inline-flex items-center gap-1.5"
                            title={`Needs-help score ${row.needsHelp.score}`}
                          >
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: needsHelpColor(row.needsHelp.level) }}
                            />
                            {row.needsHelp.score}
                          </span>
                        </td>
                        <td className="px-1 py-2.5 text-right tabular-nums text-ink-muted">
                          {row.errorCount}
                        </td>
                        <td className="px-1 py-2.5 text-right tabular-nums text-ink-muted">
                          {formatDuration(row.durationMs)}
                        </td>
                        <td className="px-1 py-2.5 text-right text-xs text-ink-faint">
                          {row.session.endedAt === null ? (
                            <span className="text-good">Live</span>
                          ) : (
                            formatRelative(row.session.startedAt)
                          )}
                        </td>
                        <td className="px-1 py-2.5 text-right">
                          <Link
                            to="/sessions/$sessionId"
                            params={{ sessionId: row.session.id }}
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

          {detail.sessions.length > 0 ? (
            <p className="mt-3 text-xs text-ink-faint">
              First session started{' '}
              {formatDateTime(detail.sessions[detail.sessions.length - 1]?.session.startedAt)}.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

/** The loading state for the student detail page. */
function StudentSkeleton(): JSX.Element {
  return (
    <div aria-busy="true">
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-6">
        {Array.from({ length: 6 }, (_unused, index) => (
          <div key={index} className="card p-4">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="mt-2 h-7 w-12" />
          </div>
        ))}
      </div>
      <div className="card p-5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="mt-4 h-64 w-full" />
      </div>
    </div>
  );
}
