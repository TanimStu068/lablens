import type { Lab, Step } from '@lablens/shared';
import { Badge, Skeleton } from './ui.js';
import { CheckCircleIcon, CircleIcon, WarningIcon } from './icons.js';
import { formatDuration } from '../lib/format.js';
import type { DriftStepStatus } from '../api/schemas.js';

/**
 * The step progress tracker.
 *
 * It shows the lab's steps, how each one turned out, and — once the drift
 * analysis has run — where the session left the reference path.
 */

/** How a step turned out. */
export type StepOutcome = 'completed' | 'partial' | 'not_attempted' | 'blocked' | 'unknown';

/** One step's row. */
export interface StepProgressRow {
  /** The step. */
  readonly step: Step;
  /** How it turned out. */
  readonly outcome: StepOutcome;
  /** How long the student spent on it, in milliseconds. */
  readonly durationMs: number | null;
  /** The commands the student ran for it. */
  readonly commands: readonly string[];
  /** The drift status, when the analysis has run. */
  readonly driftStatus: DriftStepStatus | null;
  /** The drift explanation, when the analysis has run. */
  readonly explanation: string | null;
}

/** The tracker. */
export function StepProgressTracker({
  lab,
  rows,
  loading,
}: {
  lab: Lab | undefined;
  rows: readonly StepProgressRow[];
  loading: boolean;
}): JSX.Element {
  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 4 }, (_unused, index) => (
          <div key={index} className="flex items-center gap-3 rounded-xl border border-line p-3">
            <Skeleton className="h-5 w-5 rounded-full" />
            <Skeleton className="h-4 flex-1" />
            <Skeleton className="h-3 w-16" />
          </div>
        ))}
      </div>
    );
  }

  if (lab === undefined) {
    return (
      <p className="px-4 py-8 text-center text-sm text-ink-muted">
        The lab for this session could not be loaded.
      </p>
    );
  }

  const completed = rows.filter((row) => row.outcome === 'completed').length;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 px-1">
        <p className="text-xs text-ink-muted">
          <span className="font-semibold text-ink tabular-nums">
            {completed}/{rows.length}
          </span>{' '}
          steps completed
        </p>
        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-canvas-subtle">
          <div
            className="h-full rounded-full bg-good transition-[width] duration-500"
            style={{
              width: `${rows.length === 0 ? 0 : (completed / rows.length) * 100}%`,
            }}
          />
        </div>
      </div>

      <ol className="space-y-2">
        {rows.map((row, index) => (
          <StepRow key={row.step.id} row={row} index={index} />
        ))}
      </ol>
    </div>
  );
}

/** One step's row. */
function StepRow({ row, index }: { row: StepProgressRow; index: number }): JSX.Element {
  const tone = outcomeTone(row.outcome);
  const Icon =
    row.outcome === 'completed'
      ? CheckCircleIcon
      : row.outcome === 'blocked' || row.outcome === 'partial'
        ? WarningIcon
        : CircleIcon;

  return (
    <li className="rounded-xl border border-line bg-surface p-3">
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${tone.icon}`} />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-ink">
              <span className="mr-1.5 text-ink-faint tabular-nums">{index + 1}.</span>
              {row.step.title}
            </span>
            <Badge tone={tone.badge}>{tone.label}</Badge>
            {row.driftStatus !== null && row.driftStatus !== 'completed' ? (
              <Badge tone={driftTone(row.driftStatus)}>{row.driftStatus.replace('_', ' ')}</Badge>
            ) : null}
          </div>

          {row.explanation !== null ? (
            <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">{row.explanation}</p>
          ) : null}

          {row.commands.length > 0 ? (
            <ul className="mt-2 space-y-1">
              {row.commands.slice(0, 4).map((command, commandIndex) => (
                <li
                  key={`${commandIndex}-${command}`}
                  className="truncate font-mono text-xs text-ink-faint"
                >
                  ❯ {command}
                </li>
              ))}
              {row.commands.length > 4 ? (
                <li className="text-2xs text-ink-faint">
                  +{row.commands.length - 4} more command
                  {row.commands.length - 4 === 1 ? '' : 's'}
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>

        {row.durationMs !== null ? (
          <span className="shrink-0 text-2xs tabular-nums text-ink-faint">
            {formatDuration(row.durationMs)}
          </span>
        ) : null}
      </div>
    </li>
  );
}

/** The presentation of one outcome. */
function outcomeTone(outcome: StepOutcome): {
  label: string;
  badge: 'good' | 'warn' | 'neutral' | 'bad';
  icon: string;
} {
  switch (outcome) {
    case 'completed':
      return { label: 'completed', badge: 'good', icon: 'text-good' };
    case 'partial':
      return { label: 'partial', badge: 'warn', icon: 'text-warn' };
    case 'blocked':
      return { label: 'blocked', badge: 'bad', icon: 'text-bad' };
    case 'not_attempted':
      return { label: 'not attempted', badge: 'neutral', icon: 'text-ink-faint' };
    case 'unknown':
      return { label: 'unknown', badge: 'neutral', icon: 'text-ink-faint' };
  }
}

/** The badge tone for a drift status. */
function driftTone(status: DriftStepStatus): 'warn' | 'bad' | 'neutral' | 'good' {
  switch (status) {
    case 'diverged':
      return 'bad';
    case 'out_of_order':
      return 'warn';
    case 'skipped':
      return 'neutral';
    case 'completed':
      return 'good';
  }
}
