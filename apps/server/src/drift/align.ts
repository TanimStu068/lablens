import { normalizeCommand, type NormalizedCommand } from './normalize.js';
import {
  MATCH_THRESHOLD,
  MISMATCH_THRESHOLD,
  conflictingFlagValues,
  similarityOf,
} from './similarity.js';

/**
 * Sequence alignment between the student's commands and the reference.
 *
 * The student did not follow the reference solution in order — that is the
 * whole point of the exercise. They might run `docker ps` to check something,
 * or redo a step, or jump ahead. A plain index-by-index comparison would call
 * all of that drift.
 *
 * So the two sequences are *aligned*, the way a sequence alignment aligns two
 * DNA strands: every command in one sequence is paired with a command in the
 * other, or left unpaired. The alignment maximises the total similarity of
 * the pairs, so a command the student ran out of place still finds its
 * counterpart, and the difference between "out of order" and "never did it"
 * becomes visible.
 *
 * The algorithm is Needleman-Wunsch with a similarity-based substitution
 * score: matches score highly, mismatches score negatively, and gaps cost a
 * fixed amount. The gap cost is what makes the algorithm prefer *shifting* a
 * sequence over *gapping* it, which is exactly the behaviour needed to
 * recognise a reordering rather than a divergence.
 */

/** How one command in the student's sequence aligned to the reference. */
export type AlignmentOp =
  /** The command matches a reference command closely. */
  | 'match'
  /** The command does not match any reference command. */
  | 'substitute'
  /** The student did not run anything for this reference command. */
  | 'gap'
  /** The student ran something that is not in the reference at all. */
  | 'extra';

/** One row of the alignment. */
export interface AlignmentRow {
  /** The kind of alignment. */
  readonly op: AlignmentOp;
  /** The student's command, when there is one. */
  readonly student: NormalizedCommand | null;
  /** The reference command, when there is one. */
  readonly reference: NormalizedCommand | null;
  /** The index of the student's command in the student's sequence. */
  readonly studentIndex: number | null;
  /** The index of the reference command in the reference sequence. */
  readonly referenceIndex: number | null;
  /** How similar the two commands are, from 0 to 1. */
  readonly score: number;
}

/** The result of aligning two command sequences. */
export interface Alignment {
  /** The alignment rows, in reference order. */
  readonly rows: readonly AlignmentRow[];
  /** The overall similarity of the two sequences, from 0 to 1. */
  readonly score: number;
  /** The index of the first row that is not a clean match, or `null`. */
  readonly firstDivergenceIndex: number | null;
}

/**
 * The penalty for aligning a command against a gap.
 *
 * A gap must cost less than a wrong pairing, or the algorithm would rather
 * pair two unrelated commands than shift one sequence along — and then a
 * reordering would be reported as a divergence.
 */
const GAP_PENALTY = -0.45;

/**
 * The penalty for pairing two commands that do not match.
 *
 * A wrong pairing must cost more than leaving a command unmatched *and*
 * gapping the reference command it was going to be paired with. A student
 * command that matches nothing at all is genuinely extra work, not a wrong
 * version of the reference command.
 */
const MISMATCH_PENALTY = -1.05;

/**
 * Aligns the student's commands to the reference solution.
 *
 * @param studentCommands The commands the student ran, in order.
 * @param referenceCommands The reference solution's commands, in order.
 */
export function align(
  studentCommands: readonly string[],
  referenceCommands: readonly string[],
): Alignment {
  const student = studentCommands.map((command) => normalizeCommand(command));
  const reference = referenceCommands.map((command) => normalizeCommand(command));

  return alignNormalized(student, reference);
}

/** Aligns two already-normalised command sequences. */
export function alignNormalized(
  student: readonly NormalizedCommand[],
  reference: readonly NormalizedCommand[],
): Alignment {
  const rows = buildAlignment(student, reference);

  const matched = rows.filter((row) => row.op === 'match');
  const score =
    reference.length === 0
      ? student.length === 0
        ? 1
        : 0
      : Math.max(0, matched.length / reference.length);

  const firstDivergenceIndex = rows.findIndex((row) => row.op !== 'match');

  return {
    rows,
    score,
    firstDivergenceIndex: firstDivergenceIndex === -1 ? null : firstDivergenceIndex,
  };
}

/**
 * Builds the alignment using dynamic programming.
 *
 * The matrix is filled cell by cell, and each cell records which of the three
 * moves — diagonal (pair them), up (gap in the student), left (gap in the
 * reference) — produced the best score. A traceback then walks those moves
 * backwards to produce the rows.
 */
function buildAlignment(
  student: readonly NormalizedCommand[],
  reference: readonly NormalizedCommand[],
): AlignmentRow[] {
  const rows = student.length;
  const columns = reference.length;

  // The score matrix and the chosen move for each cell.
  const scores: number[][] = Array.from({ length: rows + 1 }, () =>
    new Array<number>(columns + 1).fill(0),
  );
  const moves: Array<Array<'diagonal' | 'up' | 'left'>> = Array.from({ length: rows + 1 }, () =>
    new Array<'diagonal' | 'up' | 'left'>(columns + 1).fill('diagonal'),
  );

  // The first row and column are all gaps.
  for (let column = 1; column <= columns; column += 1) {
    scores[0]![column] = scores[0]![column - 1]! + GAP_PENALTY;
    moves[0]![column] = 'left';
  }
  for (let row = 1; row <= rows; row += 1) {
    scores[row]![0] = scores[row - 1]![0]! + GAP_PENALTY;
    moves[row]![0] = 'up';
  }

  for (let row = 1; row <= rows; row += 1) {
    for (let column = 1; column <= columns; column += 1) {
      const studentCommand = student[row - 1]!;
      const referenceCommand = reference[column - 1]!;

      const similarityScore = similarityOf(studentCommand, referenceCommand);

      // Two commands that set the same flag to different values are not the
      // same command, however many tokens they share.
      const conflicts = conflictingFlagValues(studentCommand, referenceCommand);

      const substitution =
        !conflicts && similarityScore.score >= MISMATCH_THRESHOLD
          ? similarityScore.score
          : MISMATCH_PENALTY;

      const diagonal = scores[row - 1]![column - 1]! + substitution;
      const up = scores[row - 1]![column]! + GAP_PENALTY;
      const left = scores[row]![column - 1]! + GAP_PENALTY;

      let best = diagonal;
      let move: 'diagonal' | 'up' | 'left' = 'diagonal';

      // Ties go to the diagonal move. Preferring to *pair* two commands
      // keeps a reordering visible as a reordering, rather than letting the
      // traceback drift into a different alignment of the same score.
      if (up > best) {
        best = up;
        move = 'up';
      }
      if (left > best) {
        best = left;
        move = 'left';
      }

      scores[row]![column] = best;
      moves[row]![column] = move;
    }
  }

  // Traceback, from the bottom-right corner back to the top-left.
  const reversed: AlignmentRow[] = [];
  let row = rows;
  let column = columns;

  while (row > 0 || column > 0) {
    if (row === 0) {
      reversed.push(gapRow(null, reference[column - 1]!, null, column - 1));
      column -= 1;
      continue;
    }
    if (column === 0) {
      reversed.push(extraRow(student[row - 1]!, null, row - 1));
      row -= 1;
      continue;
    }

    const move = moves[row]![column]!;

    if (move === 'diagonal') {
      const studentCommand = student[row - 1]!;
      const referenceCommand = reference[column - 1]!;
      const similarityScore = similarityOf(studentCommand, referenceCommand);
      const conflicts = conflictingFlagValues(studentCommand, referenceCommand);

      reversed.push({
        op: !conflicts && similarityScore.score >= MATCH_THRESHOLD ? 'match' : 'substitute',
        student: studentCommand,
        reference: referenceCommand,
        studentIndex: row - 1,
        referenceIndex: column - 1,
        score: similarityScore.score,
      });
      row -= 1;
      column -= 1;
      continue;
    }

    if (move === 'up') {
      reversed.push(extraRow(student[row - 1]!, null, row - 1));
      row -= 1;
      continue;
    }

    reversed.push(gapRow(null, reference[column - 1]!, null, column - 1));
    column -= 1;
  }

  return reversed.reverse();
}

/** A row where the student ran nothing for a reference command. */
function gapRow(
  student: NormalizedCommand | null,
  reference: NormalizedCommand | null,
  studentIndex: number | null,
  referenceIndex: number | null,
): AlignmentRow {
  return { op: 'gap', student, reference, studentIndex, referenceIndex, score: 0 };
}

/** A row where the student ran something the reference does not contain. */
function extraRow(
  student: NormalizedCommand,
  reference: NormalizedCommand | null,
  studentIndex: number,
): AlignmentRow {
  return { op: 'extra', student, reference, studentIndex, referenceIndex: null, score: 0 };
}
