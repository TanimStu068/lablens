import { useMutation } from '@tanstack/react-query';
import type { DriftAnalysisResponse } from '../api/schemas.js';
import { api } from '../api/context.js';
import { Badge, EmptyState, ErrorState, Skeleton } from './ui.js';
import { RouteIcon, WarningIcon, CheckCircleIcon } from './icons.js';
import { formatPercent } from '../lib/format.js';

/**
 * The drift view.
 *
 * Drift analysis compares the session against the lab's reference solution
 * and reports where the two parted ways. It is computed by the server, so
 * the view asks for it rather than deriving it in the browser.
 */

/** The drift view. */
export function DriftView({
  sessionId,
  analysis,
  loading,
  onRefresh,
}: {
  sessionId: string;
  analysis: DriftAnalysisResponse | undefined;
  loading: boolean;
  onRefresh: () => void;
}): JSX.Element {
  const run = useMutation({
    mutationFn: () => api().analyzeDrift(sessionId),
    onSuccess: onRefresh,
  });

  if (loading) {
    return (
      <div className="space-y-3 p-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  if (analysis === undefined) {
    return (
      <EmptyState
        icon={<RouteIcon className="h-6 w-6" />}
        title="No drift analysis yet"
        description="Drift analysis compares this session against the lab's reference solution and shows where the two parted ways."
        action={
          <button
            type="button"
            onClick={() => run.mutate()}
            disabled={run.isPending}
            className="btn btn-primary"
          >
            {run.isPending ? 'Analysing…' : 'Run drift analysis'}
          </button>
        }
      />
    );
  }

  const result = analysis.analysis;

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Progress</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">
            {formatPercent(result.progressPercent)}
          </p>
          <p className="mt-0.5 text-2xs text-ink-faint">
            {formatPercent(result.alignmentScore * 100)} alignment with the reference
          </p>
        </div>
        <button type="button" onClick={() => run.mutate()} disabled={run.isPending} className="btn">
          {run.isPending ? 'Analysing…' : 'Re-run'}
        </button>
      </div>

      <div className="h-2 overflow-hidden rounded-full bg-canvas-subtle">
        <div
          className={`h-full rounded-full transition-[width] duration-500 ${
            result.progressPercent >= 80
              ? 'bg-good'
              : result.progressPercent >= 40
                ? 'bg-warn'
                : 'bg-bad'
          }`}
          style={{ width: `${result.progressPercent}%` }}
        />
      </div>

      {run.isError ? (
        <p className="rounded-lg border border-bad/25 bg-bad/10 px-3 py-2 text-xs text-bad">
          {run.error instanceof Error ? run.error.message : 'The analysis failed.'}
        </p>
      ) : null}

      <section className="space-y-2">
        <h4 className="eyebrow">Explanation</h4>
        <p className="rounded-xl border border-line bg-canvas-subtle p-3 text-sm leading-relaxed text-ink">
          {result.explanation}
        </p>
        {analysis.modelUsed === false ? (
          <p className="text-2xs text-ink-faint">
            Written by the mechanical analysis; no model was consulted.
          </p>
        ) : null}
      </section>

      {result.firstDivergence !== null ? (
        <section className="space-y-2">
          <h4 className="eyebrow">First divergence</h4>
          <div className="rounded-xl border border-warn/30 bg-warn/5 p-3">
            <p className="text-sm leading-relaxed text-ink">{result.firstDivergence.explanation}</p>
            {result.firstDivergence.stepTitle !== null ? (
              <p className="mt-1.5 text-2xs text-ink-muted">
                In step: {result.firstDivergence.stepTitle}
              </p>
            ) : null}
            <div className="mt-2.5 space-y-1.5">
              {result.firstDivergence.expectedCommand !== null ? (
                <p className="truncate font-mono text-xs text-ink-muted">
                  <span className="text-ink-faint">expected:</span>{' '}
                  {result.firstDivergence.expectedCommand}
                </p>
              ) : null}
              {result.firstDivergence.actualCommand !== null ? (
                <p className="truncate font-mono text-xs text-ink-muted">
                  <span className="text-ink-faint">ran:</span>{' '}
                  {result.firstDivergence.actualCommand}
                </p>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      {result.unsafeActions.length > 0 ? (
        <section className="space-y-2">
          <h4 className="eyebrow">Unsafe actions</h4>
          <ul className="space-y-2">
            {result.unsafeActions.map((action) => (
              <li
                key={`${action.ruleId}-${action.command}`}
                className="rounded-xl border border-bad/30 bg-bad/5 p-3"
              >
                <div className="flex items-start gap-2.5">
                  <WarningIcon className="mt-0.5 h-4 w-4 shrink-0 text-bad" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="bad">{action.severity}</Badge>
                      <span className="text-sm text-ink">{action.message}</span>
                    </div>
                    <p className="mt-1 truncate font-mono text-xs text-ink-muted">
                      ❯ {action.command}
                    </p>
                    <p className="mt-1 text-xs text-ink-muted">{action.recommendation}</p>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {result.detours.length > 0 ? (
        <section className="space-y-2">
          <h4 className="eyebrow">Detours</h4>
          <p className="text-xs text-ink-muted">Commands that matched nothing the lab asked for.</p>
          <ul className="space-y-1">
            {result.detours.map((command, index) => (
              <li key={`${index}-${command}`} className="truncate font-mono text-xs text-ink-faint">
                ❯ {command}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-2">
        <h4 className="eyebrow">Per step</h4>
        <ul className="space-y-1.5">
          {result.steps.map((step) => (
            <li
              key={step.stepId}
              className="flex items-start gap-2.5 rounded-lg border border-line px-3 py-2"
            >
              {step.status === 'completed' ? (
                <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-good" />
              ) : (
                <WarningIcon
                  className={`mt-0.5 h-4 w-4 shrink-0 ${
                    step.status === 'diverged' ? 'text-bad' : 'text-warn'
                  }`}
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-ink">{step.stepTitle}</span>
                  <Badge
                    tone={
                      step.status === 'completed'
                        ? 'good'
                        : step.status === 'diverged'
                          ? 'bad'
                          : step.status === 'out_of_order'
                            ? 'warn'
                            : 'neutral'
                    }
                  >
                    {step.status.replace('_', ' ')}
                  </Badge>
                  <span className="text-2xs tabular-nums text-ink-faint">
                    {formatPercent(step.score * 100)}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-ink-muted">{step.explanation}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** Re-exported so the session page can show the same error state. */
export { ErrorState };
