import type { Annotation, Event } from '@lablens/shared';

/**
 * The replay model.
 *
 * The recorder writes a flat, ordered list of events. The replay turns that
 * list into a timeline the student can scrub through, and works out what
 * happened at each point: which command ran, what it printed, whether it
 * failed, and which annotations belong to it.
 *
 * The model is pure. The player owns the clock; the model owns the truth
 * about what the session contains.
 */

/** What kind of thing a timeline entry is. */
export type TimelineKind = 'command' | 'output' | 'exit' | 'fileChange' | 'note';

/** One entry on the scrubbable timeline. */
export interface TimelineEntry {
  /** The event's sequence number. */
  readonly seq: number;
  /** The event's id. */
  readonly id: string;
  /** When it happened. */
  readonly timestamp: string;
  /** The kind of event. */
  readonly kind: TimelineKind;
  /** The command, when the entry is a command. */
  readonly command: string | null;
  /** The working directory, when the recorder recorded one. */
  readonly cwd: string | null;
  /** The output text, when the entry carries output. */
  readonly text: string | null;
  /** Whether the output came from stderr. */
  readonly isError: boolean;
  /** The exit code, when the entry carries one. */
  readonly exitCode: number | null;
  /** The signal, when a signal killed the command. */
  readonly signal: string | null;
  /** The changed path, when the entry is a file change. */
  readonly path: string | null;
  /** The change kind, when the entry is a file change. */
  readonly change: string | null;
  /** Whether this entry ended a command unsuccessfully. */
  readonly failed: boolean;
  /** The annotations that refer to this entry. */
  readonly annotations: readonly Annotation[];
}

/** The result of building a timeline. */
export interface Timeline {
  /** The entries, in order. */
  readonly entries: readonly TimelineEntry[];
  /** The first moment on the timeline, in milliseconds since the epoch. */
  readonly startedAtMs: number;
  /** The last moment on the timeline, in milliseconds since the epoch. */
  readonly endedAtMs: number;
  /** The whole session's length, in milliseconds. */
  readonly durationMs: number;
  /** The events that ended a command with a non-zero exit code. */
  readonly errorSeqs: readonly number[];
  /** The sequence numbers of the commands. */
  readonly commandSeqs: readonly number[];
}

/**
 * Builds the timeline for a session.
 *
 * An output event belongs to the command that came before it, so the entries
 * are grouped: a command opens a group, and the output, exit and file-change
 * events that follow it are attached to it. An event that arrives before any
 * command — a note, or output from a command the recorder missed — gets an
 * entry of its own rather than being dropped.
 */
export function buildTimeline(
  events: readonly Event[],
  annotations: readonly Annotation[] = [],
): Timeline {
  const annotationsBySeq = new Map<number, Annotation[]>();
  for (const annotation of annotations) {
    const existing = annotationsBySeq.get(annotation.eventSeq);
    if (existing === undefined) annotationsBySeq.set(annotation.eventSeq, [annotation]);
    else existing.push(annotation);
  }

  const entries: TimelineEntry[] = [];
  const errorSeqs: number[] = [];
  const commandSeqs: number[] = [];

  // The command currently collecting output, and where it sits in the
  // entries array. The index is tracked explicitly because the entry is
  // replaced — never mutated — as output arrives.
  let currentCommand: TimelineEntry | null = null;
  let currentIndex = -1;

  for (const event of events) {
    const eventAnnotations = annotationsBySeq.get(event.seq) ?? [];

    switch (event.payload.kind) {
      case 'command': {
        currentCommand = {
          seq: event.seq,
          id: event.id,
          timestamp: event.timestamp,
          kind: 'command',
          command: event.payload.command,
          cwd: event.payload.cwd ?? null,
          text: null,
          isError: false,
          exitCode: null,
          signal: null,
          path: null,
          change: null,
          failed: false,
          annotations: eventAnnotations,
        };
        entries.push(currentCommand);
        currentIndex = entries.length - 1;
        commandSeqs.push(event.seq);
        continue;
      }

      case 'output': {
        const text = event.payload.text;
        if (currentCommand === null) {
          entries.push({
            seq: event.seq,
            id: event.id,
            timestamp: event.timestamp,
            kind: 'output',
            command: null,
            cwd: null,
            text,
            isError: event.payload.stream === 'stderr',
            exitCode: null,
            signal: null,
            path: null,
            change: null,
            failed: false,
            annotations: eventAnnotations,
          });
          continue;
        }

        // The output is appended to the command that produced it.
        const previous: string = currentCommand.text ?? '';
        const joined: string = previous === '' ? text : `${previous}\n${text}`;
        currentCommand = {
          ...currentCommand,
          text: joined,
          isError: currentCommand.isError || event.payload.stream === 'stderr',
          annotations: [...currentCommand.annotations, ...eventAnnotations],
        };
        entries[currentIndex] = currentCommand;
        continue;
      }

      case 'exit': {
        const exitCode = event.payload.exitCode;
        if (currentCommand === null) {
          entries.push({
            seq: event.seq,
            id: event.id,
            timestamp: event.timestamp,
            kind: 'exit',
            command: null,
            cwd: null,
            text: null,
            isError: exitCode !== 0,
            exitCode,
            signal: event.payload.signal ?? null,
            path: null,
            change: null,
            failed: exitCode !== 0,
            annotations: eventAnnotations,
          });
          continue;
        }

        currentCommand = {
          ...currentCommand,
          exitCode,
          signal: event.payload.signal ?? null,
          failed: exitCode !== 0,
          annotations: [...currentCommand.annotations, ...eventAnnotations],
        };
        entries[currentIndex] = currentCommand;
        if (exitCode !== 0) errorSeqs.push(currentCommand.seq);
        continue;
      }

      case 'fileChange': {
        const change = {
          seq: event.seq,
          id: event.id,
          timestamp: event.timestamp,
          kind: 'fileChange' as const,
          command: currentCommand?.command ?? null,
          cwd: currentCommand?.cwd ?? null,
          text: null,
          isError: false,
          exitCode: null,
          signal: null,
          path: event.payload.path,
          change: event.payload.change,
          failed: false,
          annotations: eventAnnotations,
        };
        entries.push(change);
        continue;
      }

      case 'note': {
        entries.push({
          seq: event.seq,
          id: event.id,
          timestamp: event.timestamp,
          kind: 'note',
          command: null,
          cwd: null,
          text: event.payload.text,
          isError: false,
          exitCode: null,
          signal: null,
          path: null,
          change: null,
          failed: false,
          annotations: eventAnnotations,
        });
        continue;
      }
    }
  }

  const timestamps = events.map((event) => new Date(event.timestamp).getTime());
  const validTimestamps = timestamps.filter((value) => !Number.isNaN(value));
  const startedAtMs = validTimestamps.length === 0 ? Date.now() : Math.min(...validTimestamps);
  const endedAtMs = validTimestamps.length === 0 ? startedAtMs : Math.max(...validTimestamps);

  return {
    entries,
    startedAtMs,
    endedAtMs,
    durationMs: Math.max(0, endedAtMs - startedAtMs),
    errorSeqs,
    commandSeqs,
  };
}

/**
 * The entries that should be on screen at a given point in the replay.
 *
 * The player works in *offset* time: `atMs` is how far into the session the
 * playhead is, counted from the first event. Each entry has a timestamp, and
 * scrubbing to a moment shows every entry up to that moment. That is what
 * makes the replay faithful — a student sees the session as it happened,
 * with the gaps a real session had.
 *
 * The offset is relative rather than absolute so that the model never has to
 * know the wall-clock time of the session; only the span between its events.
 */
export function entriesUpTo(timeline: Timeline, atMs: number): TimelineEntry[] {
  return timeline.entries.filter((entry) => {
    const time = new Date(entry.timestamp).getTime();
    return !Number.isNaN(time) && time - timeline.startedAtMs <= atMs;
  });
}

/**
 * The index of the entry that is current at a given moment.
 *
 * The current entry is the last one that has happened, which is what the
 * player highlights. The position is an offset from the start of the session,
 * matching {@link entriesUpTo}.
 */
export function currentEntryIndex(timeline: Timeline, atMs: number): number {
  let index = -1;
  for (let position = 0; position < timeline.entries.length; position += 1) {
    const time = new Date(timeline.entries[position]!.timestamp).getTime();
    if (Number.isNaN(time) || time - timeline.startedAtMs > atMs) break;
    index = position;
  }
  return index;
}

/**
 * The milestones on the timeline.
 *
 * A milestone is anything a student would want to jump to: a command, a
 * failure, an annotation, or a hint. The scrubber marks them so the student
 * can navigate by significance rather than by time.
 */
export interface Milestone {
  /** The sequence number of the event. */
  readonly seq: number;
  /** The timestamp. */
  readonly timestamp: string;
  /** The position on the timeline, from 0 to 1. */
  readonly position: number;
  /** What kind of milestone it is. */
  readonly kind: 'command' | 'error' | 'annotation' | 'hint' | 'milestone';
  /** A short label. */
  readonly label: string;
}

/**
 * Finds the milestones in a timeline.
 *
 * Only *significant* commands become milestones — a `ls` in the middle of a
 * directory listing is noise. The rule used here is: a command that failed,
 * or a command that has an annotation attached to it.
 */
export function findMilestones(timeline: Timeline): Milestone[] {
  const span = Math.max(1, timeline.durationMs);
  const milestones: Milestone[] = [];

  for (const entry of timeline.entries) {
    const time = new Date(entry.timestamp).getTime();
    const position = Math.max(0, Math.min(1, (time - timeline.startedAtMs) / span));

    if (entry.failed) {
      milestones.push({
        seq: entry.seq,
        timestamp: entry.timestamp,
        position,
        kind: 'error',
        label: entry.command ?? 'Command failed',
      });
      continue;
    }

    const hasHint = entry.annotations.some((annotation) => annotation.kind === 'hint');
    const hasMilestone = entry.annotations.some((annotation) => annotation.kind === 'milestone');
    const hasMistake = entry.annotations.some((annotation) => annotation.kind === 'mistake');

    if (hasHint) {
      milestones.push({
        seq: entry.seq,
        timestamp: entry.timestamp,
        position,
        kind: 'hint',
        label: 'Hint given',
      });
      continue;
    }

    if (hasMilestone) {
      milestones.push({
        seq: entry.seq,
        timestamp: entry.timestamp,
        position,
        kind: 'milestone',
        label:
          entry.annotations.find((annotation) => annotation.kind === 'milestone')?.message ??
          'Milestone',
      });
      continue;
    }

    if (hasMistake && entry.command !== null) {
      milestones.push({
        seq: entry.seq,
        timestamp: entry.timestamp,
        position,
        kind: 'error',
        label: 'Mistake flagged',
      });
      continue;
    }

    // A command that did not fail is a plain command milestone. A command
    // with no recorded exit code still counts: it simply has not finished.
    if (entry.kind === 'command' && !entry.failed && entry.annotations.length === 0) {
      milestones.push({
        seq: entry.seq,
        timestamp: entry.timestamp,
        position,
        kind: 'command',
        label: entry.command ?? 'Command',
      });
    }
  }

  return milestones;
}
