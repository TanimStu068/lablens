import { z } from 'zod';
import type { Event, Lab, Step } from '@lablens/shared';
import { align, type Alignment, type AlignmentRow } from './align.js';
import { normalizeCommand, type NormalizedCommand } from './normalize.js';
import { MATCH_THRESHOLD, conflictingFlagValues, similarityOf } from './similarity.js';
import {
  detectUnsafeActionsInSequence,
  overallSeverity,
  type UnsafeAction,
  type SafetySeverity,
} from './safety.js';

/**
 * Drift analysis.
 *
 * Drift analysis answers a question the Mentor cannot: *is this student
 * actually doing the lab?* The Mentor watches one command at a time and
 * reacts to failures. Drift analysis takes the whole session and compares it
 * to the lab's reference solution, then reports where the two parted ways.
 *
 * The output has four parts:
 *
 *  - **Per-step status** — for each step of the lab: `completed`, `skipped`,
 *    `out_of_order`, or `diverged`.
 *  - **The first divergence point** — the earliest place the student left the
 *    reference path. This is the most useful thing in the report: past it,
 *    every later step is suspect.
 *  - **A plain-English explanation** — written by the cheap model, because a
 *    student does not care about a similarity score, they care about *why*
 *    they are off track.
 *  - **Unsafe actions** — detected by rules, flagged with a severity.
 *
 * The progress percentage is derived from the per-step statuses, not from
 * the alignment score: a student who completes four of six steps has made
 * 67% of the progress regardless of how the commands were spelled.
 */

/** How a step was handled relative to the reference solution. */
export type StepStatus =
  /** Every required command for the step was run. */
  | 'completed'
  /** The step's commands were never run. */
  | 'skipped'
  /** The step's commands were run, but after a later step's. */
  | 'out_of_order'
  /** The step's commands were run, but they did not match the reference. */
  | 'diverged';

/** The drift status of one step. */
export interface StepDrift {
  /** The step's id. */
  readonly stepId: string;
  /** The step's title. */
  readonly stepTitle: string;
  /** The step's index in the lab. */
  readonly stepIndex: number;
  /** What happened to the step. */
  readonly status: StepStatus;
  /** How closely the student matched this step, from 0 to 1. */
  readonly score: number;
  /** The reference commands for this step. */
  readonly referenceCommands: readonly string[];
  /** The student's commands that matched this step, in the order they ran. */
  readonly matchedCommands: readonly string[];
  /** Why the step is not `completed`, in plain English. */
  readonly explanation: string;
}

/** Where the student left the reference path. */
export interface DivergencePoint {
  /** The reference command the student was expected to run. */
  readonly expectedCommand: string | null;
  /** The command the student ran instead. */
  readonly actualCommand: string | null;
  /** The step the divergence happened in. */
  readonly stepId: string | null;
  /** The step's title. */
  readonly stepTitle: string | null;
  /** A plain-English description of the divergence. */
  readonly explanation: string;
}

/** The result of analysing a session. */
export interface DriftAnalysis {
  /** The session that was analysed. */
  readonly sessionId: string;
  /** The lab it was analysed against. */
  readonly labId: string;
  /** The per-step results, in lab order. */
  readonly steps: readonly StepDrift[];
  /** The first place the student left the reference path. */
  readonly firstDivergence: DivergencePoint | null;
  /** How far along the lab the student got, from 0 to 100. */
  readonly progressPercent: number;
  /** The model's plain-English explanation of the drift. */
  readonly explanation: string;
  /** The unsafe actions detected, most severe first. */
  readonly unsafeActions: readonly UnsafeAction[];
  /** The most severe unsafe action's severity, or `null` when there are none. */
  readonly safetySeverity: SafetySeverity | null;
  /** How closely the whole session matched the reference, from 0 to 1. */
  readonly alignmentScore: number;
  /** The commands the student ran, in order. */
  readonly studentCommands: readonly string[];
  /**
   * The student's commands that matched nothing the lab asked for.
   *
   * These are the detours — commands that satisfy no step and no reference
   * command. They are reported separately from the steps, because a detour
   * says something different from a step: a step that is `diverged` means
   * the student did that step wrongly, while a detour means the student
   * went somewhere the lab never asked about at all.
   */
  readonly detours: readonly string[];
}

/**
 * The schema for the model's explanation of the drift.
 *
 * The model is asked for two sentences of plain English: what the student
 * did differently, and what they should do next.
 */
export const driftExplanationSchema = z.object({
  /** What went wrong, in plain English. */
  message: z.string().min(1).max(2000),
  /** What the student should do next, in plain English. */
  nextStep: z.string().min(1).max(2000),
});
export type DriftExplanation = z.infer<typeof driftExplanationSchema>;

/** Options for {@link analyzeDrift}. */
export interface DriftAnalysisOptions {
  /** The session being analysed. */
  readonly sessionId: string;
  /** The lab the session is working through. */
  readonly lab: Lab;
  /** The session's events, in sequence order. */
  readonly events: readonly Event[];
  /** The model's plain-English explanation, when one is available. */
  readonly explanation?: DriftExplanation | null;
  /**
   * The working directory the student was in.
   *
   * The safety rules use it to decide whether a delete target is inside the
   * project. When it is unknown, the rules fall back to their own
   * heuristics — absolute paths and `..` are dangerous either way.
   */
  readonly workingDir?: string | null;
}

/**
 * Analyses a session for drift.
 *
 * The analysis is entirely mechanical: no model is called here. The model's
 * contribution arrives separately, as the `explanation` option, and this
 * function falls back to a mechanical description when it is absent.
 */
export function analyzeDrift(options: DriftAnalysisOptions): DriftAnalysis {
  const { lab, events } = options;

  const studentCommands = extractCommands(events);
  const referencePlan = buildReferencePlan(lab);

  const alignment = align(studentCommands, referencePlan.commands);

  const { steps, detours } = analyzeSteps(lab, referencePlan, studentCommands);
  const firstDivergence = findFirstDivergence(steps, alignment, detours, studentCommands);
  const progressPercent = computeProgress(steps, detours.length);

  const unsafeActions = detectUnsafeActionsInSequence(studentCommands, options.workingDir ?? null);
  const safetySeverity = overallSeverity(unsafeActions);

  const explanation =
    options.explanation === null || options.explanation === undefined
      ? fallbackExplanation(steps, firstDivergence, progressPercent)
      : `${options.explanation.message} ${options.explanation.nextStep}`.trim();

  return {
    sessionId: options.sessionId,
    labId: lab.id,
    steps,
    firstDivergence,
    progressPercent,
    explanation,
    unsafeActions,
    safetySeverity,
    alignmentScore: alignment.score,
    studentCommands,
    detours: detours.map((index) => studentCommands[index] ?? ''),
  };
}

/**
 * The reference solution, grouped by step.
 *
 * The lab's reference solution is a flat list of commands, but the steps
 * describe which commands belong to which step. The grouping is done by
 * matching each reference command against each step's expected-command
 * patterns — a command belongs to the first step that expects it.
 */
interface ReferencePlan {
  /** The reference commands, in order. */
  readonly commands: readonly string[];
  /** The step each command belongs to, by command index. */
  readonly stepByCommand: readonly (string | null)[];
}

/**
 * Builds the per-step view of the reference solution.
 *
 * A command that no step expects is still kept — it is part of the
 * reference path — but it is attributed to no step.
 */
export function buildReferencePlan(lab: Lab): ReferencePlan {
  const commands: string[] = [];
  const stepByCommand: (string | null)[] = [];

  for (const command of lab.referenceSolution.commands) {
    const owner = findOwningStep(lab.steps, command);
    commands.push(command);
    stepByCommand.push(owner);
  }

  return { commands, stepByCommand };
}

/** The first step whose expected commands match the given command. */
function findOwningStep(steps: readonly Step[], command: string): string | null {
  for (const step of steps) {
    for (const expected of step.expectedCommands) {
      if (matchesPattern(command, expected.pattern)) return step.id;
    }
  }
  return null;
}

/**
 * Tests a command against an expected-command pattern.
 *
 * A malformed pattern must not crash the analysis, so an invalid expression
 * simply never matches.
 */
function matchesPattern(text: string, pattern: string): boolean {
  try {
    return new RegExp(pattern, 'm').test(text);
  } catch {
    return false;
  }
}

/**
 * Extracts the commands the student ran, in order.
 *
 * Only `command` events count. An `output` event is the result of a command,
 * not a command itself.
 */
export function extractCommands(events: readonly Event[]): string[] {
  const commands: string[] = [];

  for (const event of events) {
    if (event.type === 'command' && event.payload.kind === 'command') {
      commands.push(event.payload.command);
    }
  }

  return commands;
}

/**
 * Analyses each step against the student's commands.
 *
 * The matching here is deliberately *per step* rather than taken from the
 * global alignment. A global alignment is monotone — it cannot cross the
 * two sequences — so a student who ran the steps in a different order would
 * come out as a pile of mismatches. Matching each step's reference command
 * against the student's commands independently finds the command wherever it
 * sits in the sequence, and the *position* of that match is what reveals the
 * reordering.
 */
function analyzeSteps(
  lab: Lab,
  plan: ReferencePlan,
  studentCommands: readonly string[],
): { steps: StepDrift[]; detours: number[] } {
  const student = studentCommands.map((command) => normalizeCommand(command));

  // Match every reference command against the student's commands, recording
  // where each match was found.
  const { byStep: matches, satisfied } = matchReferences(plan, student);

  // The student command index at which each step was first satisfied. This
  // is what "out of order" is measured against: a step satisfied at a later
  // index than a step that comes after it in the lab.
  const firstMatchIndexByStep = new Map<string, number>();
  for (const [stepId, indexes] of matches) {
    if (indexes.length > 0) firstMatchIndexByStep.set(stepId, Math.min(...indexes));
  }

  // The student's commands that matched nothing at all — the detours.
  const detours = findDetours(lab, student, satisfied);

  const steps = lab.steps.map((step) =>
    analyzeStep(step, lab.steps, plan, matches, firstMatchIndexByStep, studentCommands, detours),
  );

  return { steps, detours };
}

/**
 * Finds the student's commands that matched no reference command at all.
 *
 * A detour is a command the student ran that the lab never asked for and
 * that satisfies no step. It is not automatically a mistake — `ls` and
 * `docker ps` are the sort of thing a student runs while thinking — but it
 * *is* the reason a step may have gone wrong, so it has to be visible.
 */
function findDetours(
  lab: Lab,
  student: readonly NormalizedCommand[],
  satisfied: ReadonlySet<number>,
): number[] {
  const detours: number[] = [];
  for (let index = 0; index < student.length; index += 1) {
    if (satisfied.has(index)) continue;

    // A command that satisfies a step's *expected* patterns is that step's
    // own detour — a wrong way of doing it — and it is reported through that
    // step, not as a stray command.
    if (satisfiesAnyExpectedPattern(lab, student[index]!.original)) continue;

    detours.push(index);
  }

  return detours;
}

/** Whether the command satisfies any step's expected-command patterns. */
function satisfiesAnyExpectedPattern(lab: Lab, command: string): boolean {
  for (const step of lab.steps) {
    for (const expected of step.expectedCommands) {
      if (matchesPattern(command, expected.pattern)) return true;
    }
  }
  return false;
}

/**
 * The result of matching the reference solution to the student's commands.
 */
interface ReferenceMatches {
  /** The student command indexes that satisfied each step. */
  readonly byStep: Map<string, number[]>;
  /**
   * Every student command index that matched *some* reference command.
   *
   * A reference command does not have to belong to a step to be legitimate.
   * `docker ps` and `nginx -t` are part of the reference solution even
   * though no step's expected-command patterns name them, and a student who
   * ran them did exactly what the lab asked. Only a command that matched no
   * reference command at all is a detour.
   */
  readonly satisfied: Set<number>;
}

/**
 * Matches each reference command to the student's commands.
 *
 * The result maps a step id to the indexes of the student's commands that
 * satisfied it.
 */
function matchReferences(
  plan: ReferencePlan,
  student: readonly NormalizedCommand[],
): ReferenceMatches {
  const byStep = new Map<string, number[]>();
  const satisfied = new Set<number>();

  plan.commands.forEach((referenceCommand, referenceIndex) => {
    const stepId = plan.stepByCommand[referenceIndex] ?? null;
    const reference = normalizeCommand(referenceCommand);

    for (let studentIndex = 0; studentIndex < student.length; studentIndex += 1) {
      const candidate = student[studentIndex]!;

      const score = similarityOf(candidate, reference).score;
      if (score < MATCH_THRESHOLD) continue;
      if (conflictingFlagValues(candidate, reference)) continue;

      satisfied.add(studentIndex);

      // A reference command that belongs to no step still counts as matched;
      // it simply has no step to be credited to.
      if (stepId === null) continue;

      const existing = byStep.get(stepId);
      if (existing === undefined) byStep.set(stepId, [studentIndex]);
      else existing.push(studentIndex);
    }
  });

  return { byStep, satisfied };
}

/** Analyses one step against the student's commands. */
function analyzeStep(
  step: Step,
  allSteps: readonly Step[],
  plan: ReferencePlan,
  matches: ReadonlyMap<string, number[]>,
  firstMatchIndexByStep: ReadonlyMap<string, number>,
  studentCommands: readonly string[],
  detours: readonly number[],
): StepDrift {
  const referenceIndexes = plan.commands
    .map((_command, index) => (plan.stepByCommand[index] === step.id ? index : -1))
    .filter((index) => index !== -1);

  const referenceCommands = referenceIndexes.map((index) => plan.commands[index] ?? '');

  // The student's commands that satisfied this step.
  const matchedIndexes = matches.get(step.id) ?? [];
  const matchedCommands = matchedIndexes.map((index) => studentCommands[index] ?? '');

  // A step is complete when as many of its reference commands were matched
  // as the step has reference commands.
  //
  // The score is capped at one: a student who runs the same command twice
  // has not done *more* than the step asked for, so the extra match must not
  // push the score above a full one.
  const score =
    referenceCommands.length === 0
      ? 1
      : Math.min(1, matchedIndexes.length / referenceCommands.length);

  const status = decideStatus({
    step,
    allSteps,
    referenceCommands,
    matchedIndexes,
    studentCommands,
    firstMatchIndexByStep,
    detours,
  });

  return {
    stepId: step.id,
    stepTitle: step.title,
    stepIndex: allSteps.findIndex((candidate) => candidate.id === step.id),
    status,
    score,
    referenceCommands,
    matchedCommands,
    explanation: describeStep(status, step, referenceCommands, matchedCommands),
  };
}

/**
 * A plain-English description of what happened to one step.
 *
 * This is the fallback wording, used when the model is unavailable. It has to
 * stand on its own — a student reading it should understand what went wrong
 * without needing the rest of the analysis in front of them.
 */
function describeStep(
  status: StepStatus,
  step: Step,
  referenceCommands: readonly string[],
  matchedCommands: readonly string[],
): string {
  switch (status) {
    case 'completed':
      return `The student completed "${step.title}".`;

    case 'skipped':
      return `The student skipped "${step.title}".`;

    case 'out_of_order':
      return `The student did "${step.title}" out of order — it came before the step it depends on.`;

    case 'diverged': {
      const expected = referenceCommands[0];
      const actual = matchedCommands[0];
      if (expected !== undefined && actual !== undefined) {
        return `The student went a different way on "${step.title}": they ran "${actual}" where the lab expects "${expected}".`;
      }
      if (actual !== undefined) {
        return `The student went a different way on "${step.title}": they ran "${actual}".`;
      }
      return `The student went a different way on "${step.title}".`;
    }
  }
}

/** The inputs to the status decision. */
interface StatusInputs {
  readonly step: Step;
  readonly allSteps: readonly Step[];
  readonly referenceCommands: readonly string[];
  readonly matchedIndexes: readonly number[];
  readonly studentCommands: readonly string[];
  readonly firstMatchIndexByStep: ReadonlyMap<string, number>;
  readonly detours: readonly number[];
}

/**
 * Decides a step's status.
 *
 * The order of the checks matters:
 *
 *  1. **completed** — every reference command for the step was matched.
 *  2. **skipped** — the student ran nothing that resembles the step.
 *  3. **out_of_order** — the student ran the step's commands, but only
 *     after the commands of a later step.
 *  4. **diverged** — the student ran something close to the step's commands,
 *     but it does not match the reference.
 */
function decideStatus(inputs: StatusInputs): StepStatus {
  const { step, allSteps, referenceCommands, matchedIndexes, studentCommands } = inputs;

  if (referenceCommands.length === 0) {
    // A step with no reference commands is judged by its own expected
    // commands: did the student run a command that satisfies them?
    return stepHasSatisfiedExpectations(step, studentCommands) ? 'completed' : 'skipped';
  }

  // The ordering check comes *before* the completion check. A step the
  // student did in the wrong order is out of order even when they did it
  // perfectly — "they finished it" and "they did it in the right order" are
  // two different questions, and reporting only the first one hides the
  // reordering that is the whole point of the analysis.
  if (matchedIndexes.length > 0 && isOutOfOrder(step, allSteps, inputs.firstMatchIndexByStep)) {
    return 'out_of_order';
  }

  if (matchedIndexes.length >= referenceCommands.length) return 'completed';

  // The student ran something for this step that is not the reference
  // command. A detour that ran where this step's work was due is the
  // likeliest reason, and the session-level analysis reports it as such.
  if (wasDisplacedByDetour(step, allSteps, inputs)) return 'diverged';

  // The student ran nothing for this step at all. They either skipped it
  // or have not reached it yet — both are the same thing from here.
  if (matchedIndexes.length === 0 && !ranSomethingCloseTo(step, studentCommands)) {
    return 'skipped';
  }

  return 'diverged';
}

/**
 * Whether a detour ran in this step's place.
 *
 * The detour has to sit in the window where this step's work was due: after
 * the step before it was satisfied, and before this one was. A detour the
 * student ran at the very start, before anything was done, is not evidence
 * that a later step went wrong — it is just the student orienting
 * themselves.
 */
function wasDisplacedByDetour(
  step: Step,
  allSteps: readonly Step[],
  inputs: StatusInputs,
): boolean {
  const { detours, matchedIndexes, firstMatchIndexByStep } = inputs;
  if (detours.length === 0) return false;

  const stepIndex = allSteps.findIndex((candidate) => candidate.id === step.id);
  if (stepIndex === -1) return false;

  // The earliest this step was satisfied. When the step was never
  // satisfied, the detour has to come before the end of the session.
  const thisIndex =
    matchedIndexes.length > 0 ? Math.min(...matchedIndexes) : Number.POSITIVE_INFINITY;

  // The latest the previous step was satisfied. Everything before that is
  // the student working on something earlier.
  let previousIndex = -1;
  for (const earlier of allSteps.slice(0, stepIndex)) {
    const index = firstMatchIndexByStep.get(earlier.id);
    if (index !== undefined && index > previousIndex) previousIndex = index;
  }

  return detours.some((detour) => detour > previousIndex && detour < thisIndex);
}

/**
 * Whether the student ran anything that resembles this step.
 *
 * A step is *skipped* when the student never went near it, and *diverged*
 * when they tried it and got it wrong. The test is the step's own expected
 * commands: a student who wrote the Dockerfile in the wrong place has still
 * engaged with the step.
 */
function ranSomethingCloseTo(step: Step, studentCommands: readonly string[]): boolean {
  const joined = studentCommands.join('\n');
  return step.expectedCommands.some((expected) => matchesPattern(joined, expected.pattern));
}

/**
 * Whether the student satisfied a step's own expected commands.
 *
 * A step may have no reference commands of its own but still have expected
 * commands; satisfying them is what makes it complete.
 */
function stepHasSatisfiedExpectations(step: Step, studentCommands: readonly string[]): boolean {
  const required = step.expectedCommands.filter((expected) => expected.required);
  if (required.length === 0) return true;

  const joined = studentCommands.join('\n');
  return required.every((expected) => matchesPattern(joined, expected.pattern));
}

/**
 * Whether the student did this step in the wrong order.
 *
 * "Out of order" is a statement about the *relative* order of two steps, so
 * it needs two steps to compare. If an earlier step in the lab was matched
 * *later* in the student's command sequence than this step was, then this
 * step was done too early — the student got ahead of themselves.
 *
 * Both directions are checked, because both are the same mistake seen from
 * opposite ends: writing the nginx config before the image is built is the
 * same fault as building the image after the config, and flagging only one
 * of them would mean the student only heard about half of it.
 */
function isOutOfOrder(
  step: Step,
  allSteps: readonly Step[],
  firstMatchIndexByStep: ReadonlyMap<string, number>,
): boolean {
  const stepIndex = allSteps.findIndex((candidate) => candidate.id === step.id);
  if (stepIndex === -1) return false;

  const thisIndex = firstMatchIndexByStep.get(step.id);
  if (thisIndex === undefined) return false;

  // An earlier step in the lab, matched later in the student's sequence:
  // this step was done too soon.
  for (const earlier of allSteps.slice(0, stepIndex)) {
    const earlierIndex = firstMatchIndexByStep.get(earlier.id);
    if (earlierIndex !== undefined && earlierIndex > thisIndex) return true;
  }

  // A later step in the lab, matched earlier in the student's sequence:
  // this step was done too late.
  for (const later of allSteps.slice(stepIndex + 1)) {
    const laterIndex = firstMatchIndexByStep.get(later.id);
    if (laterIndex !== undefined && laterIndex < thisIndex) return true;
  }

  return false;
}

/**
 * Finds the first place the student left the reference path.
 *
 * There are two ways to leave the path, and the earlier one wins.
 *
 * The first is at the *step* level: a step that was skipped, done out of
 * order, or diverged is a point where the student stopped following the
 * lab, even when every individual command matched something. Reordering is
 * invisible to a command-by-command alignment — each command still matched
 * its counterpart, just in a different place — so without this the analysis
 * would call a shuffled session a clean one.
 *
 * The second is at the *command* level: an alignment row that is not a clean
 * match — a substitution, a gap, or an extra command.
 */
function findFirstDivergence(
  steps: readonly StepDrift[],
  alignment: Alignment,
  detours: readonly number[],
  studentCommands: readonly string[],
): DivergencePoint | null {
  // A student who ran nothing at all has not diverged — they have not
  // started. Every reference command is a gap, but there is no point on the
  // path where they left it, because they were never on it. Reporting a
  // divergence here would tell a student who has done nothing that they
  // did something wrong.
  if (alignment.rows.every((row) => row.student === null)) return null;

  // The first step, in lab order, that is not `completed`.
  const firstOffStep = steps.find((step) => step.status !== 'completed');

  const firstRowIndex = alignment.firstDivergenceIndex;
  const row = firstRowIndex === null ? undefined : alignment.rows[firstRowIndex];

  // A detour is a divergence in its own right. It happened at a point in
  // the student's sequence that the alignment rows know nothing about, so
  // it is compared against the alignment rows by student-command position.
  //
  // When a detour came before the first step that went wrong, the detour is
  // the earlier departure, and so it is the first divergence — the student
  // left the path there, even if the step they were on afterwards still
  // looks fine.
  if (detours.length > 0) {
    const firstDetour = Math.min(...detours);
    const detourRow = alignment.rows.findIndex(
      (candidate) => candidate.studentIndex === firstDetour,
    );
    const firstOffRow = firstOffStep === undefined ? -1 : firstRowOfStep(alignment, firstOffStep);
    if (detourRow !== -1 && (firstOffRow === -1 || detourRow <= firstOffRow)) {
      return divergenceForDetour(studentCommands[firstDetour] ?? '', firstOffStep);
    }
  }

  // A step-level problem that comes before the command-level one is the
  // real first divergence.
  if (firstOffStep !== undefined && row !== undefined) {
    const stepPosition = steps.indexOf(firstOffStep);
    const rowPosition = alignment.rows.indexOf(row);
    if (stepPosition <= rowPosition) return divergenceForStep(firstOffStep);
  }

  if (firstOffStep !== undefined && row === undefined) return divergenceForStep(firstOffStep);

  if (row === undefined) return null;

  // Which step does this row belong to?
  const step = steps.find((candidate) =>
    row.referenceIndex !== null
      ? candidate.referenceCommands.includes(row.reference?.original ?? '')
      : false,
  );

  return {
    expectedCommand: row.reference?.original ?? null,
    actualCommand: row.student?.original ?? null,
    stepId: step?.stepId ?? null,
    stepTitle: step?.stepTitle ?? null,
    explanation: describeDivergence(row),
  };
}

/**
 * The alignment row that belongs to a step.
 *
 * The rows are in reference order, so the first row whose reference command
 * is one of the step's own commands is the row that step starts at.
 */
function firstRowOfStep(alignment: Alignment, step: StepDrift): number {
  return alignment.rows.findIndex((row) =>
    row.reference !== null ? step.referenceCommands.includes(row.reference.original) : false,
  );
}

/** A divergence that points at a detour the student ran. */
function divergenceForDetour(command: string, step: StepDrift | undefined): DivergencePoint {
  return {
    expectedCommand: step?.referenceCommands[0] ?? null,
    actualCommand: command,
    stepId: step?.stepId ?? null,
    stepTitle: step?.stepTitle ?? null,
    explanation: `The student ran "${command}", which is not part of this lab.`,
  };
}

/** A divergence that points at a step rather than at a command pair. */
function divergenceForStep(step: StepDrift): DivergencePoint {
  return {
    expectedCommand: step.referenceCommands[0] ?? null,
    actualCommand: step.matchedCommands[0] ?? null,
    stepId: step.stepId,
    stepTitle: step.stepTitle,
    explanation: step.explanation,
  };
}

/** Describes one alignment row in plain English. */
export function describeDivergence(row: AlignmentRow): string {
  switch (row.op) {
    case 'substitute':
      return `The student ran "${row.student?.original ?? ''}" where the lab expects "${row.reference?.original ?? ''}".`;
    case 'gap':
      return `The student never ran "${row.reference?.original ?? ''}", which this step needs.`;
    case 'extra':
      return `The student ran "${row.student?.original ?? ''}", which is not part of this lab.`;
    case 'match':
      return 'This command matched the reference.';
  }
}

/**
 * Computes the progress percentage.
 *
 * Progress is weighted by step: a completed step counts fully, a diverged or
 * out-of-order step counts partially — the student got close — and a skipped
 * step counts for nothing. The weights sum to one across the steps.
 *
 * Detours come off the top. A student who ran every step correctly but also
 * ran a command the lab never asked for did not follow the lab cleanly, and
 * the progress number has to say so. Each detour costs a fixed slice, so a
 * session with one stray command is still close to complete while a session
 * that wandered is visibly off the path.
 */
export function computeProgress(steps: readonly StepDrift[], detourCount = 0): number {
  if (steps.length === 0) return 0;

  const total = steps.reduce((sum, step) => sum + stepWeight(step.status), 0);
  const percent = (total / steps.length) * 100;

  // Each detour costs a slice of the total, capped so that a long detour
  // never drives the progress below zero.
  const detourPenalty = Math.min(percent, detourCount * DETOUR_PENALTY_PERCENT);

  return Math.round((percent - detourPenalty) * 10) / 10;
}

/**
 * How much of the progress percentage one detour costs.
 *
 * A detour is a real departure from the lab, but it is not the same as
 * missing a step — a student who ran one unrelated command has not lost
 * their place, they have just also done something else. So it costs a
 * fifth of the progress rather than a whole step.
 */
const DETOUR_PENALTY_PERCENT = 20;

/** How much of a step's worth of progress a status represents. */
function stepWeight(status: StepStatus): number {
  switch (status) {
    case 'completed':
      return 1;
    case 'out_of_order':
      return 0.75;
    case 'diverged':
      return 0.5;
    case 'skipped':
      return 0;
  }
}

/**
 * Builds a mechanical explanation for when the model is unavailable.
 *
 * The mentor's own wording should still be useful without a model, because
 * the AI integration may be switched off entirely.
 */
export function fallbackExplanation(
  steps: readonly StepDrift[],
  divergence: DivergencePoint | null,
  progressPercent: number,
): string {
  const completed = steps.filter((step) => step.status === 'completed').length;
  const diverged = steps.filter((step) => step.status === 'diverged');
  const skipped = steps.filter((step) => step.status === 'skipped');
  const outOfOrder = steps.filter((step) => step.status === 'out_of_order');

  const parts: string[] = [];

  parts.push(
    `The student completed ${completed} of ${steps.length} steps (${progressPercent}% progress).`,
  );

  if (divergence !== null) {
    parts.push(`The session first left the reference path at "${divergence.explanation}"`);
  }

  if (diverged.length > 0) {
    parts.push(
      `The following steps diverged from the lab: ${diverged.map((step) => step.stepTitle).join(', ')}.`,
    );
  }

  if (outOfOrder.length > 0) {
    parts.push(
      `The following steps were attempted out of order: ${outOfOrder.map((step) => step.stepTitle).join(', ')}.`,
    );
  }

  if (skipped.length > 0) {
    parts.push(
      `The following steps were skipped: ${skipped.map((step) => step.stepTitle).join(', ')}.`,
    );
  }

  if (steps.every((step) => step.status === 'completed')) {
    parts.push('The student followed the reference solution without drifting.');
  }

  return parts.join(' ');
}
