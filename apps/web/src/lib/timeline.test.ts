import { describe, expect, it } from 'vitest';
import type { Annotation, Event } from '@lablens/shared';
import { buildTimeline, currentEntryIndex, entriesUpTo, findMilestones } from './timeline.js';

/**
 * The replay model's tests.
 *
 * The model is pure, so these tests pin down the behaviour the player
 * depends on: how output attaches to commands, where the playhead sits, and
 * which events become milestones.
 */

/** Builds a command event. */
function commandEvent(seq: number, at: string, command: string): Event {
  return {
    id: `evt-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: at,
    type: 'command',
    payload: { kind: 'command', command },
  };
}

/** Builds an output event. */
function outputEvent(
  seq: number,
  at: string,
  text: string,
  stream: 'stdout' | 'stderr' = 'stdout',
): Event {
  return {
    id: `evt-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: at,
    type: 'output',
    payload: { kind: 'output', text, stream },
  };
}

/** Builds an exit event. */
function exitEvent(seq: number, at: string, exitCode: number): Event {
  return {
    id: `evt-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: at,
    type: 'exit',
    payload: { kind: 'exit', exitCode, signal: null },
  };
}

/** Builds an annotation. */
function annotation(seq: number, kind: Annotation['kind']): Annotation {
  return {
    id: `ann-${seq}`,
    sessionId: 'session-1',
    eventSeq: seq,
    kind,
    severity: 'medium',
    message: `something about ${seq}`,
    hintLevel: 1,
  };
}

describe('buildTimeline', () => {
  it('attaches output to the command that produced it', () => {
    const timeline = buildTimeline([
      commandEvent(1, '2024-01-01T10:00:00.000Z', 'npm install'),
      outputEvent(2, '2024-01-01T10:00:05.000Z', 'added 12 packages'),
      exitEvent(3, '2024-01-01T10:00:06.000Z', 0),
    ]);

    expect(timeline.entries).toHaveLength(1);
    expect(timeline.entries[0]?.command).toBe('npm install');
    expect(timeline.entries[0]?.text).toBe('added 12 packages');
    expect(timeline.entries[0]?.exitCode).toBe(0);
    expect(timeline.entries[0]?.failed).toBe(false);
  });

  it('joins several output events onto one command', () => {
    const timeline = buildTimeline([
      commandEvent(1, '2024-01-01T10:00:00.000Z', 'npm test'),
      outputEvent(2, '2024-01-01T10:00:01.000Z', 'first line'),
      outputEvent(3, '2024-01-01T10:00:02.000Z', 'second line'),
      exitEvent(4, '2024-01-01T10:00:03.000Z', 0),
    ]);

    expect(timeline.entries).toHaveLength(1);
    expect(timeline.entries[0]?.text).toBe('first line\nsecond line');
  });

  it('records the failing command and its exit code', () => {
    const timeline = buildTimeline([
      commandEvent(1, '2024-01-01T10:00:00.000Z', 'npm run build'),
      outputEvent(2, '2024-01-01T10:00:02.000Z', 'boom', 'stderr'),
      exitEvent(3, '2024-01-01T10:00:03.000Z', 1),
    ]);

    expect(timeline.entries[0]?.failed).toBe(true);
    expect(timeline.entries[0]?.isError).toBe(true);
    expect(timeline.errorSeqs).toEqual([1]);
  });

  it('keeps an output event that arrives before any command', () => {
    const timeline = buildTimeline([outputEvent(1, '2024-01-01T10:00:00.000Z', 'orphan output')]);

    expect(timeline.entries).toHaveLength(1);
    expect(timeline.entries[0]?.kind).toBe('output');
    expect(timeline.entries[0]?.command).toBeNull();
  });

  it('attaches annotations to the event they refer to', () => {
    const timeline = buildTimeline(
      [commandEvent(1, '2024-01-01T10:00:00.000Z', 'ls')],
      [annotation(1, 'hint')],
    );

    expect(timeline.entries[0]?.annotations).toHaveLength(1);
    expect(timeline.entries[0]?.annotations[0]?.kind).toBe('hint');
  });

  it('measures the duration from the first event to the last', () => {
    const timeline = buildTimeline([
      commandEvent(1, '2024-01-01T10:00:00.000Z', 'a'),
      commandEvent(2, '2024-01-01T10:00:30.000Z', 'b'),
    ]);

    expect(timeline.durationMs).toBe(30_000);
    expect(timeline.commandSeqs).toEqual([1, 2]);
  });
});

describe('entriesUpTo', () => {
  it('shows only the entries that have happened', () => {
    const timeline = buildTimeline([
      commandEvent(1, '2024-01-01T10:00:00.000Z', 'a'),
      commandEvent(2, '2024-01-01T10:00:10.000Z', 'b'),
      commandEvent(3, '2024-01-01T10:00:20.000Z', 'c'),
    ]);

    // The position is an offset from the start of the session, which is what
    // the replay clock tracks.
    const shown = entriesUpTo(timeline, 10_000);

    expect(shown.map((entry) => entry.command)).toEqual(['a', 'b']);
  });

  it('shows nothing before the session starts', () => {
    const timeline = buildTimeline([commandEvent(1, '2024-01-01T10:00:00.000Z', 'a')]);

    expect(entriesUpTo(timeline, -1)).toHaveLength(0);
  });

  it('shows the first entry at the very start of the replay', () => {
    const timeline = buildTimeline([
      commandEvent(1, '2024-01-01T10:00:00.000Z', 'a'),
      commandEvent(2, '2024-01-01T10:00:10.000Z', 'b'),
    ]);

    expect(entriesUpTo(timeline, 0).map((entry) => entry.command)).toEqual(['a']);
  });
});

describe('currentEntryIndex', () => {
  it('points at the last entry that has happened', () => {
    const timeline = buildTimeline([
      commandEvent(1, '2024-01-01T10:00:00.000Z', 'a'),
      commandEvent(2, '2024-01-01T10:00:10.000Z', 'b'),
    ]);

    expect(currentEntryIndex(timeline, 0)).toBe(0);
    expect(currentEntryIndex(timeline, 15_000)).toBe(1);
    expect(currentEntryIndex(timeline, -1000)).toBe(-1);
  });
});

describe('findMilestones', () => {
  it('marks a failing command as an error milestone', () => {
    const timeline = buildTimeline([
      commandEvent(1, '2024-01-01T10:00:00.000Z', 'a'),
      exitEvent(2, '2024-01-01T10:00:01.000Z', 1),
    ]);

    const milestones = findMilestones(timeline);
    const errors = milestones.filter((milestone) => milestone.kind === 'error');

    expect(errors).toHaveLength(1);
    expect(errors[0]?.label).toBe('a');
  });

  it('marks a command with a hint as a hint milestone', () => {
    const timeline = buildTimeline(
      [commandEvent(1, '2024-01-01T10:00:00.000Z', 'a')],
      [annotation(1, 'hint')],
    );

    const milestones = findMilestones(timeline);

    expect(milestones.some((milestone) => milestone.kind === 'hint')).toBe(true);
  });

  it('places a milestone at its position on the track', () => {
    const timeline = buildTimeline([
      commandEvent(1, '2024-01-01T10:00:00.000Z', 'a'),
      commandEvent(2, '2024-01-01T10:00:10.000Z', 'b'),
    ]);

    const milestones = findMilestones(timeline);

    expect(milestones[0]?.position).toBe(0);
    expect(milestones[1]?.position).toBe(1);
  });
});
