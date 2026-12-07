import { describe, expect, it } from 'vitest';
import {
  decideHintLevel,
  errorSignature,
  HintLadder,
  HINT_LEVEL_NUMBER,
  levelNameFor,
  REPEAT_THRESHOLD,
  STUCK_THRESHOLD_MS,
} from './hint-ladder.js';

/**
 * Tests for the hint ladder state machine.
 *
 * The ladder is the part of the mentor that decides how much to reveal, so
 * these tests are about *not* revealing too much: every path that could
 * release a level without the student earning it is checked.
 */

const NOW = 1_700_000_000_000;

describe('decideHintLevel', () => {
  it('gives a Nudge for a first occurrence', () => {
    const decision = decideHintLevel({ state: null, now: NOW });

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.nudge);
    expect(decision.levelName).toBe('nudge');
    expect(decision.reason).toBe('first_occurrence');
    expect(decision.escalated).toBe(false);
  });

  it('holds the current level on a second occurrence', () => {
    const decision = decideHintLevel({
      state: {
        signature: 'sig',
        occurrences: 2,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
        releasedLevel: HINT_LEVEL_NUMBER.nudge,
      },
      now: NOW + 1000,
    });

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.nudge);
    expect(decision.escalated).toBe(false);
  });

  it('escalates on the third occurrence of the same error', () => {
    const decision = decideHintLevel({
      state: {
        signature: 'sig',
        occurrences: REPEAT_THRESHOLD,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
        releasedLevel: HINT_LEVEL_NUMBER.nudge,
      },
      now: NOW + 1000,
    });

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.pointer);
    expect(decision.levelName).toBe('pointer');
    expect(decision.reason).toBe('repeat_threshold');
    expect(decision.escalated).toBe(true);
  });

  it('escalates after five minutes on the same error', () => {
    const decision = decideHintLevel({
      state: {
        signature: 'sig',
        occurrences: 1,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
        releasedLevel: HINT_LEVEL_NUMBER.nudge,
      },
      now: NOW + STUCK_THRESHOLD_MS,
    });

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.pointer);
    expect(decision.reason).toBe('time_threshold');
    expect(decision.escalated).toBe(true);
  });

  it('does not escalate just before the time threshold', () => {
    const decision = decideHintLevel({
      state: {
        signature: 'sig',
        occurrences: 1,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
        releasedLevel: HINT_LEVEL_NUMBER.nudge,
      },
      now: NOW + STUCK_THRESHOLD_MS - 1,
    });

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.nudge);
    expect(decision.escalated).toBe(false);
  });

  it('escalates on an explicit request even on the first attempt', () => {
    const decision = decideHintLevel({
      state: {
        signature: 'sig',
        occurrences: 1,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
        releasedLevel: HINT_LEVEL_NUMBER.nudge,
      },
      now: NOW,
      explicitRequest: true,
    });

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.pointer);
    expect(decision.reason).toBe('explicit_request');
    expect(decision.escalated).toBe(true);
  });

  it('never escalates more than one level at a time', () => {
    const decision = decideHintLevel({
      state: {
        signature: 'sig',
        occurrences: 10,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
        releasedLevel: HINT_LEVEL_NUMBER.pointer,
      },
      now: NOW,
      explicitRequest: true,
    });

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.explanation);
  });

  it('does not go past the Solution level', () => {
    const decision = decideHintLevel({
      state: {
        signature: 'sig',
        occurrences: 10,
        firstSeenAt: NOW,
        lastSeenAt: NOW,
        releasedLevel: HINT_LEVEL_NUMBER.solution,
      },
      now: NOW,
      explicitRequest: true,
    });

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.solution);
    expect(decision.levelName).toBe('solution');
  });
});

describe('levelNameFor', () => {
  it('maps the numbers to the names', () => {
    expect(levelNameFor(0)).toBe('nudge');
    expect(levelNameFor(1)).toBe('pointer');
    expect(levelNameFor(2)).toBe('explanation');
    expect(levelNameFor(3)).toBe('solution');
  });

  it('clamps out-of-range numbers', () => {
    expect(levelNameFor(-1)).toBe('nudge');
    expect(levelNameFor(99)).toBe('solution');
  });
});

describe('errorSignature', () => {
  it('gives the same signature for the same error', () => {
    const first = errorSignature('syntax_error', 'Error: invalid character at line 4');
    const second = errorSignature('syntax_error', 'Error: invalid character at line 4');

    expect(first).toBe(second);
  });

  it('gives different signatures for different categories', () => {
    const first = errorSignature('syntax_error', 'permission denied');
    const second = errorSignature('permission_denied', 'permission denied');

    expect(first).not.toBe(second);
  });

  it('normalises numbers so a different line number is not a new error', () => {
    const first = errorSignature('syntax_error', 'invalid character at line 4');
    const second = errorSignature('syntax_error', 'invalid character at line 9');

    expect(first).toBe(second);
  });

  it('normalises whitespace', () => {
    const first = errorSignature('syntax_error', 'invalid   character');
    const second = errorSignature('syntax_error', 'invalid character');

    expect(first).toBe(second);
  });

  it('gives different signatures for genuinely different errors', () => {
    const first = errorSignature('syntax_error', 'mapping values are not allowed');
    const second = errorSignature('syntax_error', 'unexpected end of stream');

    expect(first).not.toBe(second);
  });
});

describe('HintLadder', () => {
  it('starts at Nudge for a new error', () => {
    const ladder = new HintLadder();
    const { decision } = ladder.record('sig', NOW);

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.nudge);
    expect(decision.reason).toBe('first_occurrence');
  });

  it('holds the level on the second occurrence', () => {
    const ladder = new HintLadder();
    ladder.record('sig', NOW);
    const { decision } = ladder.record('sig', NOW + 1000);

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.nudge);
  });

  it('escalates on the third occurrence', () => {
    const ladder = new HintLadder();
    ladder.record('sig', NOW);
    ladder.record('sig', NOW + 1000);
    const { decision } = ladder.record('sig', NOW + 2000);

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.pointer);
    expect(decision.reason).toBe('repeat_threshold');
  });

  it('escalates after five minutes', () => {
    const ladder = new HintLadder();
    ladder.record('sig', NOW);
    const { decision } = ladder.record('sig', NOW + STUCK_THRESHOLD_MS);

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.pointer);
    expect(decision.reason).toBe('time_threshold');
  });

  it('tracks each error signature separately', () => {
    const ladder = new HintLadder();
    ladder.record('sig-a', NOW);
    ladder.record('sig-a', NOW + 1000);
    ladder.record('sig-a', NOW + 2000);
    const { decision } = ladder.record('sig-b', NOW + 3000);

    // A different error starts again at Nudge.
    expect(decision.level).toBe(HINT_LEVEL_NUMBER.nudge);
  });

  it('escalates a specific error without affecting another', () => {
    const ladder = new HintLadder();
    ladder.record('sig-a', NOW);
    ladder.record('sig-a', NOW + 1000);
    ladder.record('sig-a', NOW + 2000);

    const { decision } = ladder.record('sig-b', NOW + 2100);

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.nudge);
    expect(ladder.peek('sig-a')?.releasedLevel).toBe(HINT_LEVEL_NUMBER.pointer);
  });

  it('escalates on an explicit request', () => {
    const ladder = new HintLadder();
    ladder.record('sig', NOW);
    const { decision } = ladder.record('sig', NOW + 1000, true);

    expect(decision.level).toBe(HINT_LEVEL_NUMBER.pointer);
    expect(decision.reason).toBe('explicit_request');
  });

  it('walks up one level per escalation', () => {
    const ladder = new HintLadder();

    expect(ladder.record('sig', NOW).decision.level).toBe(0);
    expect(ladder.record('sig', NOW, true).decision.level).toBe(1);
    expect(ladder.record('sig', NOW, true).decision.level).toBe(2);
    expect(ladder.record('sig', NOW, true).decision.level).toBe(3);
    expect(ladder.record('sig', NOW, true).decision.level).toBe(3);
  });

  it('tracks the occurrence count and the first-seen time', () => {
    const ladder = new HintLadder();
    ladder.record('sig', NOW);
    ladder.record('sig', NOW + 5000);

    const state = ladder.peek('sig');
    expect(state?.occurrences).toBe(2);
    expect(state?.firstSeenAt).toBe(NOW);
    expect(state?.lastSeenAt).toBe(NOW + 5000);
  });

  it('reports how many distinct errors it has seen', () => {
    const ladder = new HintLadder();
    ladder.record('sig-a', NOW);
    ladder.record('sig-b', NOW);

    expect(ladder.size).toBe(2);
  });

  it('forgets everything on clear', () => {
    const ladder = new HintLadder();
    ladder.record('sig', NOW);
    ladder.clear();

    expect(ladder.size).toBe(0);
    expect(ladder.peek('sig')).toBeNull();
  });
});
