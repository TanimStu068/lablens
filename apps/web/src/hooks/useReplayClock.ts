import { useCallback, useEffect, useRef, useState } from 'react';
import type { Timeline } from '../lib/timeline.js';

/**
 * The replay clock.
 *
 * The player is a wall-clock player: it holds a position in milliseconds
 * since the session started, and while it is playing a timer advances that
 * position. The speed multiplier scales how fast the position moves, so a
 * student can watch a long session quickly or crawl through a mistake.
 */

/** The speeds the player offers. */
export const PLAYBACK_SPEEDS = [0.5, 1, 2, 4, 8] as const;

/** One of the offered speeds. */
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

/** How often the clock ticks, in milliseconds. */
const TICK_MS = 100;

/** The state and controls the replay clock exposes. */
export interface ReplayClock {
  /** The current position, in milliseconds since the session started. */
  readonly positionMs: number;
  /** Whether the clock is running. */
  readonly playing: boolean;
  /** The current speed multiplier. */
  readonly speed: PlaybackSpeed;
  /** Starts or stops the clock. */
  readonly toggle: () => void;
  /** Starts the clock. */
  readonly play: () => void;
  /** Stops the clock. */
  readonly pause: () => void;
  /** Moves the playhead to a position. */
  readonly seek: (positionMs: number) => void;
  /** Jumps to the start. */
  readonly restart: () => void;
  /** Jumps to the end. */
  readonly skipToEnd: () => void;
  /** Steps forward one entry. */
  readonly stepForward: () => void;
  /** Steps back one entry. */
  readonly stepBackward: () => void;
  /** Changes the speed. */
  readonly setSpeed: (speed: PlaybackSpeed) => void;
  /** Whether the playhead is at the very end. */
  readonly atEnd: boolean;
}

/**
 * Runs the replay clock.
 *
 * @param timeline The session's timeline.
 * @param onEnd Called when the playhead reaches the end of the session.
 */
export function useReplayClock(timeline: Timeline | undefined, onEnd?: () => void): ReplayClock {
  const [positionMs, setPositionMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeedState] = useState<PlaybackSpeed>(1);

  const durationMs = timeline?.durationMs ?? 0;
  const speedRef = useRef(speed);
  speedRef.current = speed;

  // The end callback is kept in a ref so that changing it does not restart
  // the timer.
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;

  // The clock only advances while the session has a length; a session with
  // one event has nothing to play.
  const canPlay = durationMs > 0;

  useEffect(() => {
    if (!playing || !canPlay) return;

    const timer = window.setInterval(() => {
      setPositionMs((current) => {
        const next = current + TICK_MS * speedRef.current;
        if (next >= durationMs) {
          onEndRef.current?.();
          return durationMs;
        }
        return next;
      });
    }, TICK_MS);

    return () => window.clearInterval(timer);
  }, [playing, canPlay, durationMs]);

  // A new timeline restarts the replay from the beginning.
  useEffect(() => {
    setPositionMs(0);
    setPlaying(false);
  }, [timeline?.startedAtMs, timeline?.endedAtMs]);

  const seek = useCallback(
    (next: number) => {
      setPositionMs(Math.max(0, Math.min(durationMs, next)));
    },
    [durationMs],
  );

  const play = useCallback(() => {
    if (!canPlay) return;
    setPlaying((current) => {
      // Pressing play at the end restarts rather than doing nothing.
      if (!current && positionMs >= durationMs) setPositionMs(0);
      return true;
    });
  }, [canPlay, durationMs, positionMs]);

  const pause = useCallback(() => setPlaying(false), []);

  const toggle = useCallback(() => {
    if (playing) pause();
    else play();
  }, [playing, play, pause]);

  const restart = useCallback(() => {
    setPositionMs(0);
  }, []);

  const skipToEnd = useCallback(() => {
    setPositionMs(durationMs);
  }, [durationMs]);

  const stepForward = useCallback(() => {
    setPositionMs((current) => Math.min(durationMs, current + TICK_MS * 10));
  }, [durationMs]);

  const stepBackward = useCallback(() => {
    setPositionMs((current) => Math.max(0, current - TICK_MS * 10));
  }, []);

  const setSpeed = useCallback((next: PlaybackSpeed) => {
    setSpeedState(next);
  }, []);

  return {
    positionMs,
    playing,
    speed,
    toggle,
    play,
    pause,
    seek,
    restart,
    skipToEnd,
    stepForward,
    stepBackward,
    setSpeed,
    atEnd: canPlay && positionMs >= durationMs,
  };
}
