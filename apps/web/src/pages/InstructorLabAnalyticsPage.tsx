import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { instructorLabAnalyticsRoute } from '../router.js';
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
import { DownloadIcon, LayersIcon } from '../components/icons.js';
import { downloadCsv, slugify, toCsv, toSecondsLabel } from '../lib/analytics.js';
import { formatDuration } from '../lib/format.js';

/**
 * The per-lab analytics.
 *
 * The page answers "where do people stop?" The funnel says how many students
 * started each step and how many finished it, the timing chart says how long
 * each step took, and the two tables below say what went wrong and how often
 * the mentor had to step in.
 */

/** The per-lab analytics page. */
export function InstructorLabAnalyticsPage(): JSX.Element {
  const { labId } = instructorLabAnalyticsRoute.useParams();
  const [draft, setDraft] = useState<AnalyticsFilterDraft>({ ...EMPTY_FILTER_DRAFT, labId });
  const [applied, setApplied] = useState<AnalyticsFilterDraft>({ ...EMPTY_FILTER_DRAFT, labId });

  const filter = useMemo(() => draftToFilter(applied), [applied]);

  const analyticsQuery = useQuery({
    queryKey: queryKeys.labAnalytics(labId, filter),
    queryFn: () => api().getLabAnalytics(labId, filter),
    enabled: labId !== '',
  });

  const mistakesQuery = useQuery({
    queryKey: queryKeys.commonMistakes(labId, filter),
    queryFn: () => api().getCommonMistakes(labId, filter),
    enabled: labId !== '',
  });

  const analytics = analyticsQuery.data;

  /** The funnel, shaped for the chart. */
  const funnelData = useMemo(
    () =>
      (analytics?.funnel ?? []).map((entry) => ({
        name: `${entry.stepIndex + 1}. ${entry.stepTitle}`,
        started: entry.started,
        completed: entry.completed,
        inProgress: entry.inProgress,
        dropOff: Math.round(entry.dropOffRate * 100),
      })),
    [analytics],
  );

  /** The timing, shaped for the chart. */
  const timingData = useMemo(
    () =>
      (analytics?.funnel ?? []).map((entry) => ({
        name: `${entry.stepIndex + 1}. ${entry.stepTitle}`,
        average:
          entry.averageDurationMs === null ? null : Math.round(entry.averageDurationMs / 1000),
        median: entry.medianDurationMs === null ? null : Math.round(entry.medianDurationMs / 1000),
      })),
    [analytics],
  );

  const hintData = useMemo(
    () =>
      (analytics?.hintUsage ?? []).map((entry) => ({
        name: `Level ${entry.level} · ${entry.name}`,
        count: entry.count,
        students: entry.studentCount,
      })),
    [analytics],
  );

  /** Exports the funnel and the timings as one CSV file. */
  const exportCsv = (): void => {
    const rows: (string | number)[][] = [];
    rows.push([
      'Step',
      'Index',
      'Started',
      'Completed',
      'In progress',
      'Drop-off %',
      'Average s',
      'Median s',
      'Max s',
    ]);
    for (const entry of analytics?.funnel ?? []) {
      rows.push([
        entry.stepTitle,
        entry.stepIndex + 1,
        entry.started,
        entry.completed,
        entry.inProgress,
        Math.round(entry.dropOffRate * 100),
        entry.averageDurationMs === null ? '' : Math.round(entry.averageDurationMs / 1000),
        entry.medianDurationMs === null ? '' : Math.round(entry.medianDurationMs / 1000),
        entry.maxDurationMs === null ? '' : Math.round(entry.maxDurationMs / 1000),
      ]);
    }

    rows.push([]);
    rows.push(['Error pattern', 'Occurrences', 'Students', 'Severity', 'Step', 'Example command']);
    for (const pattern of analytics?.errorPatterns ?? []) {
      rows.push([
        pattern.label,
        pattern.occurrences,
        pattern.affectedStudents,
        pattern.severity,
        pattern.stepId ?? '',
        pattern.exampleCommand ?? '',
      ]);
    }

    rows.push([]);
    rows.push(['Hint level', 'Name', 'Times used', 'Students']);
    for (const hint of analytics?.hintUsage ?? []) {
      rows.push([hint.level, hint.name, hint.count, hint.studentCount]);
    }

    downloadCsv(`lablens-${slugify(labId)}-analytics.csv`, toCsv([], rows));
  };

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            {analytics?.lab.title ?? 'Lab analytics'}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            The step funnel, the time on each step, the error patterns and the hint usage.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to="/instructor/labs/$labId/mistakes"
            params={{ labId }}
            className="btn h-9 self-start sm:self-auto"
          >
            Common mistakes
          </Link>
          <button
            type="button"
            className="btn h-9 self-start sm:self-auto"
            onClick={exportCsv}
            disabled={(analytics?.funnel.length ?? 0) === 0}
          >
            <DownloadIcon className="h-4 w-4" />
            Export CSV
          </button>
        </div>
      </div>

      <AnalyticsFilterBar
        draft={draft}
        onChange={setDraft}
        onApply={() => setApplied(draft)}
        onReset={() => {
          const cleared = { ...EMPTY_FILTER_DRAFT, labId };
          setDraft(cleared);
          setApplied(cleared);
        }}
      />

      {analyticsQuery.isPending ? (
        <LabSkeleton />
      ) : analyticsQuery.isError ? (
        <div className="card">
          <ErrorState
            message={
              analyticsQuery.error instanceof Error
                ? analyticsQuery.error.message
                : 'The lab analytics could not be loaded.'
            }
            action={
              <button type="button" onClick={() => void analyticsQuery.refetch()} className="btn">
                Try again
              </button>
            }
          />
        </div>
      ) : analytics === undefined ? (
        <div className="card">
          <EmptyState
            icon={<LayersIcon className="h-6 w-6" />}
            title="No analytics yet"
            description="No sessions have been recorded for this lab in the selected window."
          />
        </div>
      ) : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-6">
            <MetricTile label="Sessions" value={analytics.summary.sessionCount} />
            <MetricTile label="Students" value={analytics.summary.studentCount} />
            <MetricTile label="Completed" value={analytics.summary.completedCount} tone="good" />
            <MetricTile
              label="Failed"
              value={analytics.summary.failedCount}
              tone={analytics.summary.failedCount > 0 ? 'bad' : 'neutral'}
            />
            <MetricTile
              label="Average score"
              value={Math.round(analytics.summary.averageScore)}
              tone={analytics.summary.averageScore >= 50 ? 'warn' : 'neutral'}
            />
            <MetricTile
              label="Average time"
              value={formatDuration(analytics.summary.averageDurationMs)}
            />
          </div>

          <ChartPanel
            title="Step funnel"
            description="How many students started each step and how many finished it. A long grey gap is where people drop off."
            className="mb-4"
          >
            {funnelData.length === 0 ? (
              <EmptyState
                icon={<LayersIcon className="h-6 w-6" />}
                title="No steps to show"
                description="This lab has no recorded sessions in the selected window."
              />
            ) : (
              <div className="h-80 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={funnelData} margin={{ top: 4, right: 8, bottom: 24, left: -18 }}>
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
                    <YAxis allowDecimals={false} {...CHART_AXIS_PROPS} />
                    <Tooltip
                      cursor={{ fill: 'rgb(var(--ink) / 0.05)' }}
                      contentStyle={CHART_TOOLTIP_STYLE}
                    />
                    <Legend
                      verticalAlign="top"
                      align="right"
                      height={24}
                      wrapperStyle={{ fontSize: 12, color: 'rgb(var(--ink-muted))' }}
                    />
                    <Bar
                      dataKey="started"
                      name="Started"
                      fill={CHART_COLORS.muted}
                      radius={[4, 4, 0, 0]}
                    />
                    <Bar
                      dataKey="completed"
                      name="Completed"
                      fill={CHART_COLORS.good}
                      radius={[4, 4, 0, 0]}
                    />
                    <Bar
                      dataKey="inProgress"
                      name="Still on it"
                      fill={CHART_COLORS.warn}
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </ChartPanel>

          <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ChartPanel
              title="Time on each step"
              description="The average and the median, in seconds. A median far below the average means a few students are dragging the step out."
            >
              {timingData.length === 0 ? (
                <EmptyState
                  icon={<LayersIcon className="h-6 w-6" />}
                  title="No timings yet"
                  description="No step has been timed in this window."
                />
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={timingData}
                      margin={{ top: 4, right: 8, bottom: 24, left: -18 }}
                    >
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
                        contentStyle={CHART_TOOLTIP_STYLE}
                        formatter={(value, name) => [
                          `${toSecondsLabel(value)}`,
                          name === 'average' ? 'Average' : 'Median',
                        ]}
                      />
                      <Legend
                        verticalAlign="top"
                        align="right"
                        height={24}
                        wrapperStyle={{ fontSize: 12, color: 'rgb(var(--ink-muted))' }}
                      />
                      <Line
                        type="monotone"
                        dataKey="average"
                        name="average"
                        stroke={CHART_COLORS.brand}
                        strokeWidth={2}
                        dot={{ r: 3, fill: CHART_COLORS.brand }}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="median"
                        name="median"
                        stroke={CHART_COLORS.info}
                        strokeWidth={2}
                        strokeDasharray="4 3"
                        dot={{ r: 3, fill: CHART_COLORS.info }}
                        connectNulls
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </ChartPanel>

            <ChartPanel
              title="Hint level usage"
              description="How often the mentor had to go to each level. A high level three means students could not get a hint without the answer."
            >
              {hintData.length === 0 ? (
                <EmptyState
                  icon={<LayersIcon className="h-6 w-6" />}
                  title="No hints used"
                  description="The mentor did not have to give any hints in this window."
                />
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={hintData} margin={{ top: 4, right: 8, bottom: 24, left: -18 }}>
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
                      <YAxis allowDecimals={false} {...CHART_AXIS_PROPS} />
                      <Tooltip
                        cursor={{ fill: 'rgb(var(--ink) / 0.05)' }}
                        contentStyle={CHART_TOOLTIP_STYLE}
                        formatter={(value) => [value, 'Times used']}
                      />
                      <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={48}>
                        {hintData.map((entry, index) => (
                          <Cell
                            key={entry.name}
                            fill={
                              index === 0
                                ? CHART_COLORS.good
                                : index === 1
                                  ? CHART_COLORS.warn
                                  : index === 2
                                    ? CHART_COLORS.bad
                                    : CHART_COLORS.critical
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </ChartPanel>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ChartPanel title="Step timing" description="The detail behind the charts above.">
              {analytics.funnel.length === 0 ? (
                <EmptyState
                  icon={<LayersIcon className="h-6 w-6" />}
                  title="No steps to show"
                  description="This lab has no recorded sessions in the selected window."
                />
              ) : (
                <div className="-mx-1 overflow-x-auto">
                  <table className="w-full min-w-[520px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-line text-xs uppercase tracking-wide text-ink-faint">
                        <th className="px-1 py-2 font-medium">Step</th>
                        <th className="px-1 py-2 text-right font-medium">Started</th>
                        <th className="px-1 py-2 text-right font-medium">Done</th>
                        <th className="px-1 py-2 text-right font-medium">Drop-off</th>
                        <th className="px-1 py-2 text-right font-medium">Average</th>
                        <th className="px-1 py-2 text-right font-medium">Median</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {analytics.funnel.map((entry) => (
                        <tr key={entry.stepId}>
                          <td className="px-1 py-2.5 text-ink">
                            <span className="mr-1.5 text-ink-faint">{entry.stepIndex + 1}.</span>
                            {entry.stepTitle}
                          </td>
                          <td className="px-1 py-2.5 text-right tabular-nums text-ink-muted">
                            {entry.started}
                          </td>
                          <td className="px-1 py-2.5 text-right tabular-nums text-ink-muted">
                            {entry.completed}
                          </td>
                          <td className="px-1 py-2.5 text-right tabular-nums">
                            <span
                              className={
                                entry.dropOffRate >= 0.5
                                  ? 'text-bad'
                                  : entry.dropOffRate > 0
                                    ? 'text-warn'
                                    : 'text-ink-faint'
                              }
                            >
                              {Math.round(entry.dropOffRate * 100)}%
                            </span>
                          </td>
                          <td className="px-1 py-2.5 text-right tabular-nums text-ink-muted">
                            {formatDuration(entry.averageDurationMs)}
                          </td>
                          <td className="px-1 py-2.5 text-right tabular-nums text-ink-muted">
                            {formatDuration(entry.medianDurationMs)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </ChartPanel>

            <ChartPanel
              title="Top error patterns"
              description="The mistakes that came up most often."
            >
              {analytics.errorPatterns.length === 0 ? (
                <EmptyState
                  icon={<LayersIcon className="h-6 w-6" />}
                  title="No errors recorded"
                  description="No command failed in this window."
                />
              ) : (
                <ul className="space-y-3">
                  {analytics.errorPatterns.map((pattern) => (
                    <li key={pattern.patternId} className="rounded-lg border border-line p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-medium text-ink">{pattern.label}</span>
                        <Badge
                          tone={
                            pattern.severity === 'critical' || pattern.severity === 'high'
                              ? 'bad'
                              : pattern.severity === 'medium'
                                ? 'warn'
                                : 'neutral'
                          }
                        >
                          {pattern.severity}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-ink-muted">
                        {pattern.occurrences} occurrence
                        {pattern.occurrences === 1 ? '' : 's'} · {pattern.affectedStudents} student
                        {pattern.affectedStudents === 1 ? '' : 's'}
                      </p>
                      {pattern.exampleCommand !== null ? (
                        <pre className="mt-2 overflow-x-auto rounded-md bg-surface-sunken px-2.5 py-1.5 font-mono text-xs text-ink-muted">
                          {pattern.exampleCommand}
                        </pre>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </ChartPanel>
          </div>

          {mistakesQuery.data !== undefined ? (
            <p className="mt-4 text-xs text-ink-faint">
              {mistakesQuery.data.clusterCount} mistake cluster
              {mistakesQuery.data.clusterCount === 1 ? '' : 's'} found.{' '}
              <Link
                to="/instructor/labs/$labId/mistakes"
                params={{ labId }}
                className="text-brand-ink underline-offset-2 hover:underline"
              >
                Read the common mistakes report
              </Link>
              .
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

/** The loading state for the lab analytics. */
function LabSkeleton(): JSX.Element {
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
        <Skeleton className="mt-4 h-72 w-full" />
      </div>
    </div>
  );
}
