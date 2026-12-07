import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { instructorMistakesRoute } from '../router.js';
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
import { DownloadIcon, LayersIcon, SparkIcon } from '../components/icons.js';
import { downloadCsv, slugify, toCsv } from '../lib/analytics.js';

/**
 * The common mistakes report.
 *
 * The clusters themselves are computed mechanically by the server, so the
 * same mistakes always land in the same group. Only the suggestions — what
 * the lab's instructions could say better — come from the model.
 */

/** The common mistakes page. */
export function InstructorMistakesPage(): JSX.Element {
  const { labId } = instructorMistakesRoute.useParams();
  const [draft, setDraft] = useState<AnalyticsFilterDraft>({ ...EMPTY_FILTER_DRAFT, labId });
  const [applied, setApplied] = useState<AnalyticsFilterDraft>({ ...EMPTY_FILTER_DRAFT, labId });

  const filter = useMemo(() => draftToFilter(applied), [applied]);

  const mistakesQuery = useQuery({
    queryKey: queryKeys.commonMistakes(labId, filter),
    queryFn: () => api().getCommonMistakes(labId, filter),
    enabled: labId !== '',
  });

  const report = mistakesQuery.data;

  /** The clusters, shaped for the chart. */
  const clusterData = useMemo(
    () =>
      (report?.clusters ?? []).map((cluster) => ({
        // The chart's Y axis has room for a few words, so the cluster title is
        // shortened. The full title is in the list below the chart.
        name: cluster.title.length > 26 ? `${cluster.title.slice(0, 25)}…` : cluster.title,
        occurrences: cluster.occurrences,
        students: cluster.affectedStudents,
      })),
    [report],
  );

  /** Exports the clusters as a CSV file. */
  const exportCsv = (): void => {
    const csv = toCsv(
      [
        'Cluster',
        'Description',
        'Occurrences',
        'Students',
        'Step',
        'Example commands',
        'Suggestion',
      ],
      (report?.clusters ?? []).map((cluster) => [
        cluster.title,
        cluster.description,
        cluster.occurrences,
        cluster.affectedStudents,
        cluster.stepTitle ?? '',
        cluster.exampleCommands.join(' | '),
        cluster.suggestion,
      ]),
    );

    downloadCsv(`lablens-${slugify(labId)}-mistakes.csv`, csv);
  };

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Common mistakes</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {report?.lab.title ?? 'The mistakes the class made in this lab'}, clustered by what
            actually happened.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to="/instructor/labs/$labId/analytics"
            params={{ labId }}
            className="btn h-9 self-start sm:self-auto"
          >
            Lab analytics
          </Link>
          <button
            type="button"
            className="btn h-9 self-start sm:self-auto"
            onClick={exportCsv}
            disabled={(report?.clusters.length ?? 0) === 0}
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

      {mistakesQuery.isPending ? (
        <MistakesSkeleton />
      ) : mistakesQuery.isError ? (
        <div className="card">
          <ErrorState
            message={
              mistakesQuery.error instanceof Error
                ? mistakesQuery.error.message
                : 'The common mistakes report could not be loaded.'
            }
            action={
              <button type="button" onClick={() => void mistakesQuery.refetch()} className="btn">
                Try again
              </button>
            }
          />
        </div>
      ) : report === undefined ? (
        <div className="card">
          <EmptyState
            icon={<LayersIcon className="h-6 w-6" />}
            title="No report yet"
            description="No sessions have been recorded for this lab in the selected window."
          />
        </div>
      ) : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricTile label="Clusters" value={report.clusterCount} />
            <MetricTile label="Sessions" value={report.sessionCount} />
            <MetricTile label="Students" value={report.studentCount} />
            <MetricTile
              label="Suggestions"
              value={report.clusters.filter((cluster) => cluster.suggestion !== '').length}
              detail={report.modelUsed ? 'Written by puku-2.8' : 'No model consulted'}
              tone={report.modelUsed ? 'brand' : 'neutral'}
            />
          </div>

          {report.modelReason !== null ? (
            <p className="mb-4 rounded-lg border border-line bg-canvas-subtle px-3 py-2 text-xs text-ink-muted">
              The suggestions were not written by a model: {report.modelReason}. The clusters below
              are computed from the recorded commands and outputs.
            </p>
          ) : null}

          <ChartPanel
            title="How often each mistake came up"
            description="The clusters, most frequent first."
            className="mb-4"
          >
            {clusterData.length === 0 ? (
              <EmptyState
                icon={<LayersIcon className="h-6 w-6" />}
                title="No mistakes found"
                description="No command failed in this window, so there is nothing to cluster."
              />
            ) : (
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={clusterData}
                    layout="vertical"
                    margin={{ top: 4, right: 16, bottom: 0, left: 8 }}
                  >
                    <XAxis type="number" allowDecimals={false} {...CHART_AXIS_PROPS} />
                    <YAxis type="category" dataKey="name" width={168} {...CHART_AXIS_PROPS} />
                    <Tooltip
                      cursor={{ fill: 'rgb(var(--ink) / 0.05)' }}
                      contentStyle={CHART_TOOLTIP_STYLE}
                      formatter={(value) => [value, 'Occurrences']}
                    />
                    <Bar dataKey="occurrences" radius={[0, 4, 4, 0]} maxBarSize={28}>
                      {clusterData.map((entry, index) => (
                        <Cell
                          key={entry.name}
                          fill={index === 0 ? CHART_COLORS.bad : CHART_COLORS.muted}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </ChartPanel>

          {report.clusters.length === 0 ? (
            <div className="card">
              <EmptyState
                icon={<LayersIcon className="h-6 w-6" />}
                title="No mistakes found"
                description="No command failed in this window, so there is nothing to cluster."
              />
            </div>
          ) : (
            <div className="space-y-4">
              {report.clusters.map((cluster) => (
                <article key={cluster.clusterId} className="card p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold text-ink">{cluster.title}</h2>
                      <p className="mt-1 text-xs text-ink-muted">{cluster.description}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {cluster.stepTitle !== null ? (
                        <Badge tone="neutral">{cluster.stepTitle}</Badge>
                      ) : null}
                      <Badge tone="brand">
                        {cluster.occurrences} occurrence{cluster.occurrences === 1 ? '' : 's'}
                      </Badge>
                    </div>
                  </div>

                  <p className="mt-2 text-xs text-ink-faint">
                    {cluster.affectedStudents} student
                    {cluster.affectedStudents === 1 ? '' : 's'} hit this
                  </p>

                  {cluster.exampleCommands.length > 0 ? (
                    <pre className="mt-3 overflow-x-auto rounded-md bg-surface-sunken px-3 py-2 font-mono text-xs text-ink-muted">
                      {cluster.exampleCommands.join('\n')}
                    </pre>
                  ) : null}

                  {cluster.suggestion !== '' ? (
                    <div className="mt-3 rounded-lg border border-brand/20 bg-brand/5 p-3">
                      <p className="flex items-center gap-1.5 text-xs font-medium text-brand-ink">
                        <SparkIcon className="h-3.5 w-3.5" />
                        Suggested improvement to the instructions
                        {cluster.suggestionWrittenByAi ? '' : ' (from the stored pattern)'}
                      </p>
                      <p className="mt-1.5 text-sm leading-relaxed text-ink">
                        {cluster.suggestion}
                      </p>
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The loading state for the common mistakes page. */
function MistakesSkeleton(): JSX.Element {
  return (
    <div aria-busy="true">
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_unused, index) => (
          <div key={index} className="card p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-2 h-7 w-12" />
          </div>
        ))}
      </div>
      <div className="space-y-4">
        {Array.from({ length: 2 }, (_unused, index) => (
          <div key={index} className="card p-5">
            <Skeleton className="h-4 w-56" />
            <Skeleton className="mt-3 h-3 w-full" />
            <Skeleton className="mt-2 h-3 w-4/5" />
          </div>
        ))}
      </div>
    </div>
  );
}
