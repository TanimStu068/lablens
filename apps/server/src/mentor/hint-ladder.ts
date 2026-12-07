import { z } from 'zod';

/**
 * The progressive hint ladder.
 *
 * A student should not be handed the answer by a chatbot. The ladder starts
 * at the gentlest level and only escalates when the student has earned it:
 *
 *   1. **Nudge**     — a question that makes the student think
 *   2. **Pointer**   — where to look
 *   3. **Explanation** — why it fails
 *   4. **Solution**  — the exact fix
 *
 * A level above the current one is never released unless one of three
 * conditions holds:
 *
 *   - the student explicitly asked for more help;
 *   - the student hit the *same* error three times;
 *   - the student has been stuck on the same error for five minutes.
 *
 * The escalation state is per *error signature*, not per session. A student
 * who fixes one problem and then hits an unrelated one starts again at
 * Nudge — being stuck is not a global condition.
 */

/** The four levels of the hint ladder. */
export const hintLevelNameSchema = z.enum(['nudge', 'pointer', 'explanation', 'solution']);
export type HintLevelName = z.infer<typeof hintLevelNameSchema>;

/** Every level, from gentlest to most revealing. */
export const HINT_LEVELS: readonly HintLevelName[] = [
  'nudge',
  'pointer',
  'explanation',
  'solution',
];

/**
 * The numeric level of each name.
 *
 * These map onto the shared domain's `hintLevel` (0–3), which is what gets
 * persisted on an annotation.
 */
export const HINT_LEVEL_NUMBER: Readonly<Record<HintLevelName, number>> = Object.freeze({
  nudge: 0,
  pointer: 1,
  explanation: 2,
  solution: 3,
});

/** The number of times the same error may recur before the ladder escalates. */
export const REPEAT_THRESHOLD = 3;

/** How long a student may be stuck on one error before the ladder escalates. */
export const STUCK_THRESHOLD_MS = 5 * 60 * 1000;

/** The state kept for one error signature within one session. */
export interface ErrorState {
  /** The signature that identifies this error. */
  signature: string;
  /** How many times this error has been seen. */
  occurrences: number;
  /** When the error was first seen. */
  firstSeenAt: number;
  /** When the error was last seen. */
  lastSeenAt: number;
  /** The highest level already released for this error. */
  releasedLevel: number;
}

/** Why the ladder returned the level it did. */
export type EscalationReason =
  /** The student has not yet earned anything above the current level. */
  | 'first_occurrence'
  /** The same error was seen enough times. */
  | 'repeat_threshold'
  /** The student has been stuck long enough. */
  | 'time_threshold'
  /** The student explicitly asked for more help. */
  | 'explicit_request';

/** The decision the ladder made. */
export interface LadderDecision {
  /** The level that may be shown now. */
  level: number;
  /** The name of that level. */
  levelName: HintLevelName;
  /** Why this level was chosen. */
  reason: EscalationReason;
  /** Whether the student explicitly asked for escalation. */
  escalated: boolean;
}

/** Options for {@link decideHintLevel}. */
export interface LadderInput {
  /** The state for this error signature, or `null` when it is new. */
  state: ErrorState | null;
  /** The current time, in milliseconds since the epoch. */
  now: number;
  /** Whether the student explicitly asked for a higher level. */
  explicitRequest?: boolean;
}

/**
 * Decides which hint level may be shown.
 *
 * The rules, in order:
 *
 *  - An explicit request always releases the next level.
 *  - The first occurrence of an error yields Nudge.
 *  - A third occurrence of the *same* error releases the next level.
 *  - Five minutes on the *same* error releases the next level.
 *
 * The returned level is never more than one step above the highest level
 * already released, so the student walks the ladder rather than jumping to
 * the end of it.
 */
export function decideHintLevel(input: LadderInput): LadderDecision {
  const { state, now, explicitRequest = false } = input;

  if (state === null) {
    return {
      level: HINT_LEVEL_NUMBER.nudge,
      levelName: 'nudge',
      reason: 'first_occurrence',
      escalated: false,
    };
  }

  const currentLevel = state.releasedLevel;
  const nextLevel = Math.min(currentLevel + 1, HINT_LEVEL_NUMBER.solution);

  if (explicitRequest) {
    return {
      level: nextLevel,
      levelName: levelNameFor(nextLevel),
      reason: 'explicit_request',
      escalated: true,
    };
  }

  if (state.occurrences >= REPEAT_THRESHOLD) {
    return {
      level: nextLevel,
      levelName: levelNameFor(nextLevel),
      reason: 'repeat_threshold',
      escalated: true,
    };
  }

  const stuckFor = now - state.firstSeenAt;
  if (stuckFor >= STUCK_THRESHOLD_MS) {
    return {
      level: nextLevel,
      levelName: levelNameFor(nextLevel),
      reason: 'time_threshold',
      escalated: true,
    };
  }

  // The student is repeating the error but has not earned an escalation yet.
  return {
    level: currentLevel,
    levelName: levelNameFor(currentLevel),
    reason: 'first_occurrence',
    escalated: false,
  };
}

/** Maps a numeric level back to its name. */
export function levelNameFor(level: number): HintLevelName {
  const clamped = Math.max(0, Math.min(level, HINT_LEVEL_NUMBER.solution));
  return HINT_LEVELS[clamped] ?? 'nudge';
}

/**
 * Builds a signature that identifies "the same error".
 *
 * Two failures are the same error when they share a category *and* the same
 * normalising text. The category keeps a permission error from being
 * confused with a syntax error that happens to mention the same word, and
 * the text keeps two different syntax errors apart.
 */
export function errorSignature(category: string, output: string): string {
  const normalized = output
    .toLowerCase()
    .replace(/\b[0-9a-f]{8,}\b/g, '#')
    .replace(/\b\d+\b/g, '#')
    .replace(/['"`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

  return `${category}:${normalized}`;
}

/**
 * Tracks error states for a session.
 *
 * The state is in-memory because it describes a live coaching conversation,
 * not a durable fact. The annotations that result are persisted; the ladder's
 * bookkeeping is a runtime concern.
 */
export class HintLadder {
  readonly #states = new Map<string, ErrorState>();

  /**
   * Records an occurrence of an error and returns the level to release.
   *
   * @param signature The error signature, from {@link errorSignature}.
   * @param now The current time, in milliseconds since the epoch.
   * @param explicitRequest Whether the student asked for more help.
   */
  record(
    signature: string,
    now: number,
    explicitRequest = false,
  ): { decision: LadderDecision; state: ErrorState } {
    const existing = this.#states.get(signature);

    if (existing === undefined) {
      const state: ErrorState = {
        signature,
        occurrences: 1,
        firstSeenAt: now,
        lastSeenAt: now,
        releasedLevel: HINT_LEVEL_NUMBER.nudge,
      };
      this.#states.set(signature, state);

      return {
        decision: decideHintLevel({ state: null, now, explicitRequest }),
        state,
      };
    }

    const occurrences = existing.occurrences + 1;
    const decision = decideHintLevel({
      state: { ...existing, occurrences },
      now,
      explicitRequest,
    });

    const state: ErrorState = {
      ...existing,
      occurrences,
      lastSeenAt: now,
      releasedLevel: decision.level,
    };
    this.#states.set(signature, state);

    return { decision, state };
  }

  /** The current state for a signature, or `null` when it is new. */
  peek(signature: string): ErrorState | null {
    return this.#states.get(signature) ?? null;
  }

  /** How many distinct errors have been seen. */
  get size(): number {
    return this.#states.size;
  }

  /** Forgets every tracked error. */
  clear(): void {
    this.#states.clear();
  }
}
