import { useCallback, useEffect, useRef, useState } from 'react';
import type { Milestone, Timeline } from '../lib/timeline.js';
import { formatDuration, formatTime } from '../lib/format.js';

/**
 * The scrubbable timeline.
 *
 * The timeline is the map of the session: where the commands were, where it
 * broke, where the mentor spoke. The student drags the playhead along it to
 * jump to any moment.
 */

/** The props the timeline takes. */
export interface SessionTimelineProps {
  /** The session's timeline. */
  readonly timeline: Timeline;
  /** The milestones to mark. */
  readonly milestones: readonly Milestone[];
  /** The playhead position, in milliseconds since the session started. */
  readonly positionMs: number;
  /** Moves the playhead. */
  readonly onSeek: (positionMs: number) => void;
  /** The annotation kinds currently visible. */
  readonly visibleKinds: ReadonlySet<Milestone['kind']>;
}

/** The scrubber. */
export function SessionTimeline({
  timeline,
  milestones,
  positionMs,
  onSeek,
  visibleKinds,
}: SessionTimelineProps): JSX.Element {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const duration = Math.max(1, timeline.durationMs);
  const progress = Math.max(0, Math.min(1, positionMs / duration));

  const positionFromClientX = useCallback(
    (clientX: number): number => {
      const track = trackRef.current;
      if (track === null) return 0;
      const rect = track.getBoundingClientRect();
      if (rect.width === 0) return 0;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return ratio * duration;
    },
    [duration],
  );

  useEffect(() => {
    if (!dragging) return;

    const onPointerMove = (event: PointerEvent) => {
      onSeek(positionFromClientX(event.clientX));
    };
    const onPointerUp = () => setDragging(false);

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [dragging, onSeek, positionFromClientX]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(true);
    onSeek(positionFromClientX(event.clientX));
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? duration / 10 : duration / 100;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onSeek(Math.max(0, positionMs - step));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onSeek(Math.min(duration, positionMs + step));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onSeek(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onSeek(duration);
    }
  };

  const visibleMilestones = milestones.filter((milestone) => visibleKinds.has(milestone.kind));

  return (
    <div className="space-y-2">
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Session timeline"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(positionMs)}
        aria-valuetext={`${formatDuration(positionMs)} of ${formatDuration(duration)}`}
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}
        className="group relative h-9 cursor-pointer select-none touch-none rounded-lg bg-canvas-subtle outline-none"
      >
        {/* The filled part of the track. */}
        <div
          className="absolute inset-y-0 left-0 rounded-l-lg bg-brand/25"
          style={{ width: `${progress * 100}%` }}
        />

        {/* The milestones. */}
        {visibleMilestones.map((milestone) => (
          <span
            key={`${milestone.kind}-${milestone.seq}`}
            className={`absolute top-1/2 h-3 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full ${milestoneTone(milestone.kind)}`}
            style={{ left: `${milestone.position * 100}%` }}
            title={`${milestone.label} — ${formatTime(milestone.timestamp)}`}
          />
        ))}

        {/* The playhead. */}
        <span
          className="absolute top-1/2 h-6 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand shadow-sm ring-2 ring-brand/25"
          style={{ left: `${progress * 100}%` }}
        />
        <span
          className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-brand bg-surface opacity-0 shadow-sm transition-opacity group-hover:opacity-100"
          style={{ left: `${progress * 100}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-2xs text-ink-faint">
        <span className="tabular-nums">
          {formatTime(
            timeline.startedAtMs === 0 ? null : new Date(timeline.startedAtMs).toISOString(),
          )}
        </span>
        <span className="tabular-nums">
          {formatDuration(positionMs)} / {formatDuration(timeline.durationMs)}
        </span>
        <span className="tabular-nums">
          {timeline.startedAtMs === 0
            ? '—'
            : formatTime(new Date(timeline.endedAtMs).toISOString())}
        </span>
      </div>
    </div>
  );
}

/** The colour of a milestone marker. */
function milestoneTone(kind: Milestone['kind']): string {
  switch (kind) {
    case 'error':
      return 'bg-bad';
    case 'hint':
      return 'bg-warn';
    case 'milestone':
      return 'bg-good';
    case 'annotation':
      return 'bg-info';
    case 'command':
      return 'bg-ink-faint';
  }
}

/** The legend that explains the milestone colours. */
export function TimelineLegend({
  visibleKinds,
  onToggle,
}: {
  visibleKinds: ReadonlySet<Milestone['kind']>;
  onToggle: (kind: Milestone['kind']) => void;
}): JSX.Element {
  const items: { kind: Milestone['kind']; label: string; tone: string }[] = [
    { kind: 'command', label: 'Command', tone: 'bg-ink-faint' },
    { kind: 'error', label: 'Error', tone: 'bg-bad' },
    { kind: 'hint', label: 'Hint', tone: 'bg-warn' },
    { kind: 'milestone', label: 'Milestone', tone: 'bg-good' },
  ];

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {items.map((item) => {
        const active = visibleKinds.has(item.kind);
        return (
          <button
            key={item.kind}
            type="button"
            onClick={() => onToggle(item.kind)}
            aria-pressed={active}
            className={`inline-flex items-center gap-1.5 text-2xs font-medium transition-opacity ${
              active ? 'text-ink-muted' : 'text-ink-faint opacity-50'
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${item.tone}`} />
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
