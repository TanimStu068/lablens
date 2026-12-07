import { PLAYBACK_SPEEDS, type PlaybackSpeed, type ReplayClock } from '../hooks/useReplayClock.js';
import { PauseIcon, PlayIcon, RestartIcon, SkipBackIcon, SkipForwardIcon } from './icons.js';

/**
 * The playback controls.
 *
 * The controls mirror what a media player offers: play and pause, step back
 * and forward, restart, and a speed control. The speed matters here — a
 * student replaying a mistake wants it slow, and a student skimming a long
 * session wants it fast.
 */

/** The props the controls take. */
export interface PlaybackControlsProps {
  /** The replay clock. */
  readonly clock: ReplayClock;
  /** Whether the session can be played at all. */
  readonly disabled: boolean;
}

export function PlaybackControls({ clock, disabled }: PlaybackControlsProps): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={clock.restart}
        disabled={disabled}
        className="btn btn-ghost btn-icon"
        aria-label="Restart the replay"
        title="Restart"
      >
        <RestartIcon className="h-4 w-4" />
      </button>

      <button
        type="button"
        onClick={clock.stepBackward}
        disabled={disabled}
        className="btn btn-ghost btn-icon"
        aria-label="Step backward"
        title="Step backward"
      >
        <SkipBackIcon className="h-4 w-4" />
      </button>

      <button
        type="button"
        onClick={clock.toggle}
        disabled={disabled}
        className="btn btn-primary h-10 w-10 rounded-full p-0"
        aria-label={clock.playing ? 'Pause the replay' : 'Play the replay'}
        title={clock.playing ? 'Pause' : 'Play'}
      >
        {clock.playing ? (
          <PauseIcon className="h-4 w-4" />
        ) : (
          <PlayIcon className="h-4 w-4 translate-x-px" />
        )}
      </button>

      <button
        type="button"
        onClick={clock.stepForward}
        disabled={disabled}
        className="btn btn-ghost btn-icon"
        aria-label="Step forward"
        title="Step forward"
      >
        <SkipForwardIcon className="h-4 w-4" />
      </button>

      <div
        className="ml-1 flex items-center gap-0.5 rounded-lg border border-line bg-canvas-subtle p-0.5"
        role="group"
        aria-label="Playback speed"
      >
        {PLAYBACK_SPEEDS.map((speed: PlaybackSpeed) => (
          <button
            key={speed}
            type="button"
            onClick={() => clock.setSpeed(speed)}
            disabled={disabled}
            aria-pressed={clock.speed === speed}
            className={`rounded-md px-2 py-1 text-2xs font-semibold tabular-nums transition-colors ${
              clock.speed === speed
                ? 'bg-surface text-ink shadow-sm'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            {speed}×
          </button>
        ))}
      </div>
    </div>
  );
}
