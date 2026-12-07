import { z } from 'zod';
import {
  idSchema,
  isoTimestampSchema,
  labSchema,
  sessionSchema,
  type Annotation,
  type Event,
  type Lab,
  type Session,
} from './domain.js';

/**
 * Instructor analytics.
 *
 * The instructor's questions are different from the student's. A student
 * wants to know what happened in their own session; an instructor wants to
 * know *how the class is doing* — who is stuck, which step loses people, and
 * what mistakes keep repeating.
 *
 * Everything in this file is a pure function of recorded data. The scoring
 * is mechanical, not learned: a "needs help" score is computed from the
 * errors a student hit and the time they spent on the step they were on.
 * That matters — an instructor acting on a number needs to know where the
 * number came from, and "two failed commands and eleven minutes on one
 * step" is an answer they can check, while "the model thinks they are
 * stuck" is not.
 */

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

/**
 * The filters an instructor view can be narrowed by.
 *
 * `labId` and `studentId` narrow the sessions the analytics are computed
 * over. `from` and `to` bound the window by session start, and are
 * inclusive at the start and exclusive at the end so that consecutive
 * windows do not double-count a session.
 */
export const analyticsFilterSchema = z.object({
  /** Only sessions for this lab. */
  labId: idSchema.optional(),
  /** Only sessions for this student. */
  studentId: idSchema.optional(),
  /** Only sessions that started at or after this instant. */
  from: isoTimestampSchema.optional(),
  /** Only sessions that started before this instant. */
  to: isoTimestampSchema.optional(),
});
export type AnalyticsFilter = z.infer<typeof analyticsFilterSchema>;

// ---------------------------------------------------------------------------
// Needs help
// ---------------------------------------------------------------------------

/**
 * How much trouble a student is in.
 *
 * The score is a number from 0 to 100. Zero means the session is going fine.
 * The thresholds are what the interface turns into words:
 *
 *   - `ok`      — under 25. Nothing is wrong.
 *   - `watch`   — 25 to 49. Slow, but moving.
 *   - `stuck`   — 50 to 74. Repeating the same mistake.
 *   - `critical`— 75 and above. Cannot get past a step.
 */
export const needsHelpLevelSchema = z.enum(['ok', 'watch', 'stuck', 'critical']);
export type NeedsHelpLevel = z.infer<typeof needsHelpLevelSchema>;

/** The verdict on one session. */
export const needsHelpSchema = z.object({
  /** The session the verdict is about. */
  sessionId: idSchema,
  /** The student the session belongs to. */
  studentId: idSchema,
  /** The lab the session is an attempt at. */
  labId: idSchema,
  /** The score, from 0 to 100. */
  score: z.number().min(0).max(100),
  /** The band the score falls into. */
  level: needsHelpLevelSchema,
  /**
   * The step the student was on when the session was last observed.
   *
   * `null` when the session finished, or when no step could be attributed.
   */
  stuckOnStepId: idSchema.nullable().default(null),
  /** The title of that step, for display. */
  stuckOnStepTitle: z.string().nullable().default(null),
  /** How many commands in the session failed. */
  errorCount: z.number().int().nonnegative(),
  /**
   * How many *distinct* failures there were.
   *
   * A student who ran the same broken command five times has one mistake,
   * not five. Counting distinct mistakes keeps a student from being marked
   * as struggling because they retried.
   */
  distinctErrorCount: z.number().int().nonnegative(),
  /** How long the session has been running, in milliseconds. */
  durationMs: z.number().nonnegative(),
  /** How long the student spent on the step they are stuck on. */
  timeOnStepMs: z.number().nonnegative(),
  /** The highest hint level the mentor had to give. */
  maxHintLevel: z.number().int().min(0).max(3),
  /** How many hints were given in total. */
  hintCount: z.number().int().nonnegative(),
  /** Whether the student asked for help. */
  helpRequested: z.boolean().default(false),
  /** Why the score came out the way it did. */
  reasons: z.array(z.string()).default([]),
});
export type NeedsHelp = z.infer<typeof needsHelpSchema>;

// ---------------------------------------------------------------------------
// Class overview
// ---------------------------------------------------------------------------

/** One session's row in the class overview. */
export const classSessionRowSchema = z.object({
  session: sessionSchema,
  /** The title of the lab the session is an attempt at. */
  labTitle: z.string(),
  /** The verdict on the session. */
  needsHelp: needsHelpSchema,
  /** How many events the session recorded. */
  eventCount: z.number().int().nonnegative(),
});
export type ClassSessionRow = z.infer<typeof classSessionRowSchema>;

/** The headline numbers for the class. */
export const classOverviewSummarySchema = z.object({
  /** How many sessions the filters selected. */
  sessionCount: z.number().int().nonnegative(),
  /** How many distinct students took part. */
  studentCount: z.number().int().nonnegative(),
  /** How many sessions are still running. */
  activeSessionCount: z.number().int().nonnegative(),
  /** How many sessions are in the `stuck` or `critical` band. */
  needsHelpCount: z.number().int().nonnegative(),
  /** The mean of the needs-help scores. */
  averageNeedsHelpScore: z.number().min(0).max(100),
  /** How many sessions have ended. */
  completedSessionCount: z.number().int().nonnegative(),
});
export type ClassOverviewSummary = z.infer<typeof classOverviewSummarySchema>;

/** The class overview: the whole cohort at a glance. */
export const classOverviewSchema = z.object({
  /** The headline numbers. */
  summary: classOverviewSummarySchema,
  /** One row per session, worst first. */
  sessions: z.array(classSessionRowSchema),
  /** The filters the overview was computed with. */
  filters: analyticsFilterSchema,
});
export type ClassOverview = z.infer<typeof classOverviewSchema>;

// ---------------------------------------------------------------------------
// Per-lab analytics
// ---------------------------------------------------------------------------

/**
 * One step of the funnel.
 *
 * The funnel answers "where do people stop?". Each step says how many
 * students *started* it, how many *finished* it, and how many are still on
 * it.
 */
export const stepFunnelEntrySchema = z.object({
  /** The step. */
  stepId: idSchema,
  /** The step's title. */
  stepTitle: z.string(),
  /** The step's position in the lab, counting from zero. */
  stepIndex: z.number().int().nonnegative(),
  /** How many students started this step. */
  started: z.number().int().nonnegative(),
  /** How many students completed this step. */
  completed: z.number().int().nonnegative(),
  /** How many students are still working on it. */
  inProgress: z.number().int().nonnegative(),
  /**
   * The share of students who started this step and did not finish it.
   *
   * From 0 to 1. A value of 1 means everyone who started the step dropped
   * out at it.
   */
  dropOffRate: z.number().min(0).max(1),
  /** The mean time spent on the step, in milliseconds. */
  averageDurationMs: z.number().nonnegative().nullable().default(null),
  /** The median time spent on the step, in milliseconds. */
  medianDurationMs: z.number().nonnegative().nullable().default(null),
  /** How long the longest attempt took, in milliseconds. */
  maxDurationMs: z.number().nonnegative().nullable().default(null),
});
export type StepFunnelEntry = z.infer<typeof stepFunnelEntrySchema>;

/**
 * A derived grouping key.
 *
 * Unlike an opaque identifier, this is computed from the content of the
 * errors it groups — the program name and the shape of the output — so it
 * contains characters such as `:` and `/`. It is never used as a path
 * component, so it does not need the stricter character set, but it is
 * bounded so a pathological error message cannot produce an unbounded key.
 */
export const groupingKeySchema = z.string().min(1).max(300);

/** A group of similar errors. */
export const errorPatternSchema = z.object({
  /** A stable key for the group, so the same group keeps its identity. */
  patternId: groupingKeySchema,
  /** A short human label for the group. */
  label: z.string(),
  /** The command that failed, when the failures share one. */
  exampleCommand: z.string().nullable().default(null),
  /** The error text that appeared. */
  exampleOutput: z.string().nullable().default(null),
  /** How many times the error occurred. */
  occurrences: z.number().int().nonnegative(),
  /** How many students hit it. */
  affectedStudents: z.number().int().nonnegative(),
  /** The step the error belongs to, when it could be attributed. */
  stepId: idSchema.nullable().default(null),
  /** The severity of the worst occurrence. */
  severity: z.enum(['info', 'low', 'medium', 'high', 'critical']).default('info'),
});
export type ErrorPattern = z.infer<typeof errorPatternSchema>;

/** How often each hint level was used. */
export const hintLevelUsageSchema = z.object({
  /** The level, from 0 to 3. */
  level: z.number().int().min(0).max(3),
  /** The name of the level. */
  name: z.string(),
  /** How many times a hint at this level was given. */
  count: z.number().int().nonnegative(),
  /** How many distinct students received a hint at this level. */
  studentCount: z.number().int().nonnegative(),
});
export type HintLevelUsage = z.infer<typeof hintLevelUsageSchema>;

/** The analytics for one lab. */
export const labAnalyticsSchema = z.object({
  /** The lab. */
  lab: labSchema,
  /** The funnel, one entry per step. */
  funnel: z.array(stepFunnelEntrySchema),
  /** The error patterns, most frequent first. */
  errorPatterns: z.array(errorPatternSchema),
  /** The hint level usage. */
  hintUsage: z.array(hintLevelUsageSchema),
  /** The headline numbers. */
  summary: z.object({
    /** How many sessions were analysed. */
    sessionCount: z.number().int().nonnegative(),
    /** How many students took part. */
    studentCount: z.number().int().nonnegative(),
    /** How many sessions finished the lab. */
    completedCount: z.number().int().nonnegative(),
    /** The mean score of the sessions. */
    averageScore: z.number().min(0).max(100),
    /** The mean length of a session, in milliseconds. */
    averageDurationMs: z.number().nonnegative(),
    /** How many sessions ended in a failure. */
    failedCount: z.number().int().nonnegative(),
  }),
  /** The filters the analytics were computed with. */
  filters: analyticsFilterSchema,
});
export type LabAnalytics = z.infer<typeof labAnalyticsSchema>;

// ---------------------------------------------------------------------------
// Student detail
// ---------------------------------------------------------------------------

/** One step in a student's history. */
export const studentStepRowSchema = z.object({
  stepId: idSchema,
  stepTitle: z.string(),
  /** Whether the student completed it. */
  completed: z.boolean(),
  /** How long they spent on it, in milliseconds. */
  durationMs: z.number().nonnegative().nullable().default(null),
  /** How many commands failed while they were on it. */
  errorCount: z.number().int().nonnegative().default(0),
  /** The commands they ran that matched this step. */
  commands: z.array(z.string()).default([]),
});
export type StudentStepRow = z.infer<typeof studentStepRowSchema>;

/** One of a student's sessions. */
export const studentSessionRowSchema = z.object({
  session: sessionSchema,
  labTitle: z.string(),
  needsHelp: needsHelpSchema,
  /** How many events the session recorded. */
  eventCount: z.number().int().nonnegative(),
  /** How many commands failed. */
  errorCount: z.number().int().nonnegative(),
  /** How long the session took, in milliseconds. */
  durationMs: z.number().nonnegative(),
});
export type StudentSessionRow = z.infer<typeof studentSessionRowSchema>;

/** Everything the instructor knows about one student. */
export const studentDetailSchema = z.object({
  /** The student's id. */
  studentId: idSchema,
  /** The student's sessions, newest first. */
  sessions: z.array(studentSessionRowSchema),
  /** The per-step history, per lab. */
  steps: z.array(studentStepRowSchema),
  /** The headline numbers. */
  summary: z.object({
    /** How many sessions the student has. */
    sessionCount: z.number().int().nonnegative(),
    /** How many labs the student has attempted. */
    labCount: z.number().int().nonnegative(),
    /** The mean length of a session, in milliseconds. */
    averageDurationMs: z.number().nonnegative(),
    /** How many commands failed across every session. */
    totalErrorCount: z.number().int().nonnegative(),
    /** How many distinct mistakes the student has made. */
    distinctMistakeCount: z.number().int().nonnegative(),
    /** The mean of the needs-help scores. */
    averageNeedsHelpScore: z.number().min(0).max(100),
    /** The highest score the student has reached. */
    worstNeedsHelpScore: z.number().min(0).max(100),
  }),
});
export type StudentDetail = z.infer<typeof studentDetailSchema>;

// ---------------------------------------------------------------------------
// Common mistakes
// ---------------------------------------------------------------------------

/** One cluster of similar mistakes. */
export const mistakeClusterSchema = z.object({
  /** A stable key for the cluster. */
  clusterId: groupingKeySchema,
  /** A short label for the cluster. */
  title: z.string(),
  /** The mistake the students made, described. */
  description: z.string(),
  /** How many times the mistake occurred. */
  occurrences: z.number().int().nonnegative(),
  /** How many students made it. */
  affectedStudents: z.number().int().nonnegative(),
  /** The step it belongs to, when it could be attributed. */
  stepId: idSchema.nullable().default(null),
  /** The title of that step. */
  stepTitle: z.string().nullable().default(null),
  /** The commands that exemplify the mistake. */
  exampleCommands: z.array(z.string()).default([]),
  /** The error output that exemplifies it. */
  exampleOutputs: z.array(z.string()).default([]),
  /**
   * What the lab's instructions could say better.
   *
   * Empty when the model was not consulted, or when it had nothing to add.
   */
  suggestion: z.string().default(''),
  /** Whether the suggestion came from the model. */
  suggestionWrittenByAi: z.boolean().default(false),
});
export type MistakeCluster = z.infer<typeof mistakeClusterSchema>;

/** The common-mistakes report for a lab. */
export const commonMistakesReportSchema = z.object({
  /** The lab the report is about. */
  lab: labSchema,
  /** The clusters, most frequent first. */
  clusters: z.array(mistakeClusterSchema),
  /** How many sessions were analysed. */
  sessionCount: z.number().int().nonnegative(),
  /** How many students took part. */
  studentCount: z.number().int().nonnegative(),
  /** How many distinct clusters were found. */
  clusterCount: z.number().int().nonnegative(),
  /**
   * Whether the model was consulted for the suggestions.
   *
   * The clusters themselves are computed mechanically; only the
   * suggestions come from the model.
   */
  modelUsed: z.boolean().default(false),
  /** Why the model was not consulted, when it was not. */
  modelReason: z.string().nullable().default(null),
  /** The filters the report was computed with. */
  filters: analyticsFilterSchema,
});
export type CommonMistakesReport = z.infer<typeof commonMistakesReportSchema>;

// ---------------------------------------------------------------------------
// Help requests
// ---------------------------------------------------------------------------

/**
 * A student's request for an instructor to look in.
 *
 * The student may add a note saying what they are stuck on. The note is
 * free text, so it is stored as written and is never sent to a model
 * without being redacted first.
 */
export const helpRequestSchema = z.object({
  id: idSchema,
  sessionId: idSchema,
  studentId: idSchema,
  labId: idSchema,
  /** What the student said, when they said anything. */
  note: z.string().max(4000).default(''),
  /** When the request was made. */
  createdAt: isoTimestampSchema,
  /** When an instructor acknowledged it. */
  acknowledgedAt: isoTimestampSchema.nullable().default(null),
});
export type HelpRequest = z.infer<typeof helpRequestSchema>;

// ---------------------------------------------------------------------------
// The scoring
// ---------------------------------------------------------------------------

/**
 * The weights the needs-help score is built from.
 *
 * They are exported so that the thresholds are documented in one place and
 * can be asserted in tests rather than rediscovered by reading arithmetic.
 */
export const NEEDS_HELP_WEIGHTS = Object.freeze({
  /** Points per distinct mistake. */
  perDistinctError: 12,
  /** Points per failed command, beyond the first two. */
  perRepeatedError: 6,
  /** Points per minute spent on the step the student is stuck on. */
  perMinuteOnStep: 4,
  /** Points per hint level the mentor had to reach. */
  perHintLevel: 5,
  /** Points when the student asked for help themselves. */
  forHelpRequest: 8,
  /** Points per minute the whole session ran, when it ended badly. */
  perSessionMinute: 2,
  /** The score above which a session counts as `critical`. */
  criticalThreshold: 75,
  /** The score above which a session counts as `stuck`. */
  stuckThreshold: 50,
  /** The score above which a session counts as `watch`. */
  watchThreshold: 25,
  /** How many failed commands count as "a mistake" rather than "a retry". */
  freeFailures: 2,
  /** How long a step may take before it counts as time spent. */
  stepTimeGraceMs: 30_000,
});

/** The inputs the scoring needs about one session. */
export interface NeedsHelpInput {
  /** The session being scored. */
  readonly session: Session;
  /** The lab the session is an attempt at. */
  readonly lab: Lab;
  /** The session's events, in order. */
  readonly events: readonly Event[];
  /** The annotations recorded against the session. */
  readonly annotations: readonly Annotation[];
  /**
   * The step each command belongs to, keyed by the command's sequence number.
   *
   * The drift analysis produces this mapping, and it is what lets the score
   * say *which* step a student is stuck on rather than merely how long the
   * session took.
   */
  readonly stepByEventSeq?: ReadonlyMap<number, string>;
  /** Whether the student asked for help. */
  readonly helpRequested?: boolean;
  /** The current time, for sessions that have not ended. */
  readonly now?: number;
}

/**
 * Scores one session for how much trouble the student is in.
 *
 * The score is the sum of the contributions in
 * {@link NEEDS_HELP_WEIGHTS}, capped at 100. Every contribution is listed in
 * `reasons`, so the number can always be explained.
 */
export function scoreNeedsHelp(input: NeedsHelpInput): NeedsHelp {
  const { session, lab, events, annotations } = input;
  const reasons: string[] = [];

  // -- The failures -------------------------------------------------------
  const failures = collectFailures(events);
  const errorCount = failures.length;

  // Distinct mistakes: the same command failing twice is one mistake. The
  // key is the command text, so two different commands that fail the same
  // way still count as two.
  const distinctErrors = new Set(failures.map((failure) => failure.command));
  const distinctErrorCount = distinctErrors.size;

  // -- The step the student is on -----------------------------------------
  // `exactOptionalPropertyTypes` is on, so the optional map is only passed
  // when it is actually there.
  const stepTiming = measureStepTiming({
    events,
    lab,
    ...(input.stepByEventSeq !== undefined ? { stepByEventSeq: input.stepByEventSeq } : {}),
    sessionEndedAt: session.endedAt,
  });

  const lastFailure = failures[failures.length - 1];
  const lastEvent = events[events.length - 1];

  // The step the student is stuck on is the step of the last thing that went
  // wrong. A session that ended cleanly is not stuck on anything.
  let stuckOnStepId: string | null = null;
  let stuckOnStepTitle: string | null = null;

  if (lastFailure !== undefined && input.stepByEventSeq !== undefined) {
    const stepId = input.stepByEventSeq.get(lastFailure.seq);
    if (stepId !== undefined) {
      stuckOnStepId = stepId;
      stuckOnStepTitle = lab.steps.find((step) => step.id === stepId)?.title ?? null;
    }
  }

  if (stuckOnStepId === null && lastEvent !== undefined && input.stepByEventSeq !== undefined) {
    const stepId = input.stepByEventSeq.get(lastEvent.seq);
    if (stepId !== undefined) {
      stuckOnStepId = stepId;
      stuckOnStepTitle = lab.steps.find((step) => step.id === stepId)?.title ?? null;
    }
  }

  // -- The hints ----------------------------------------------------------
  const hintAnnotations = annotations.filter(
    (annotation) => annotation.kind === 'hint' || annotation.hintLevel > 0,
  );
  const hintCount = hintAnnotations.length;
  const maxHintLevel = hintAnnotations.reduce((highest, annotation) => {
    return Math.max(highest, annotation.hintLevel);
  }, 0);

  // -- The time -----------------------------------------------------------
  // A session that is still running is measured to its last event, not to
  // the wall clock: a session recorded last week has not been "running" for
  // a week, it has simply not been closed. `now` is only the fallback for a
  // running session that has no events at all.
  const now = input.now ?? Date.now();
  const startedAt = Date.parse(session.startedAt);
  const lastEventAt =
    events.length === 0 ? null : Date.parse(events[events.length - 1]?.timestamp ?? '');
  const endedAt = session.endedAt === null ? (lastEventAt ?? now) : Date.parse(session.endedAt);
  const durationMs = Math.max(0, endedAt - startedAt);

  const timeOnStepMs = stuckOnStepId === null ? 0 : (stepTiming.byStep.get(stuckOnStepId) ?? 0);

  // -- The score ----------------------------------------------------------
  let score = 0;

  if (distinctErrorCount > 0) {
    const contribution = distinctErrorCount * NEEDS_HELP_WEIGHTS.perDistinctError;
    score += contribution;
    reasons.push(
      `${distinctErrorCount} distinct ${distinctErrorCount === 1 ? 'mistake' : 'mistakes'}`,
    );
  }

  const repeatedFailures = Math.max(0, errorCount - NEEDS_HELP_WEIGHTS.freeFailures);
  if (repeatedFailures > 0) {
    score += repeatedFailures * NEEDS_HELP_WEIGHTS.perRepeatedError;
    reasons.push(`${repeatedFailures} failed ${repeatedFailures === 1 ? 'command' : 'commands'}`);
  }

  // Time only counts once it passes the grace period. Two minutes of
  // fumbling around one step is normal; ten minutes is not.
  const billableStepTime = Math.max(0, timeOnStepMs - NEEDS_HELP_WEIGHTS.stepTimeGraceMs);
  if (billableStepTime > 0) {
    const minutes = billableStepTime / 60_000;
    score += minutes * NEEDS_HELP_WEIGHTS.perMinuteOnStep;
    reasons.push(`${formatMinutes(minutes)} on one step`);
  }

  if (maxHintLevel > 0) {
    score += maxHintLevel * NEEDS_HELP_WEIGHTS.perHintLevel;
    reasons.push(`needed a level ${maxHintLevel} hint`);
  }

  if (input.helpRequested === true) {
    score += NEEDS_HELP_WEIGHTS.forHelpRequest;
    reasons.push('asked for help');
  }

  // A long session only counts against the student when it ended badly.
  if (session.endedAt !== null && errorCount > 0) {
    const minutes = durationMs / 60_000;
    score += minutes * NEEDS_HELP_WEIGHTS.perSessionMinute;
    if (minutes >= 1) reasons.push(`${formatMinutes(minutes)} long with failures`);
  }

  const capped = Math.min(100, Math.max(0, Math.round(score)));

  return {
    sessionId: session.id,
    studentId: session.studentId,
    labId: session.labId,
    score: capped,
    level: levelForScore(capped),
    stuckOnStepId,
    stuckOnStepTitle,
    errorCount,
    distinctErrorCount,
    durationMs,
    timeOnStepMs,
    maxHintLevel,
    hintCount,
    helpRequested: input.helpRequested === true,
    reasons,
  };
}

/** The band a score falls into. */
export function levelForScore(score: number): NeedsHelpLevel {
  if (score >= NEEDS_HELP_WEIGHTS.criticalThreshold) return 'critical';
  if (score >= NEEDS_HELP_WEIGHTS.stuckThreshold) return 'stuck';
  if (score >= NEEDS_HELP_WEIGHTS.watchThreshold) return 'watch';
  return 'ok';
}

/** A failed command. */
export interface CommandFailure {
  /** The sequence number of the command event. */
  readonly seq: number;
  /** The command that failed. */
  readonly command: string;
  /** The exit code it returned. */
  readonly exitCode: number;
  /** The error output, when there was any. */
  readonly output: string | null;
  /** When it failed. */
  readonly timestamp: string;
}

/**
 * The failed commands in a session.
 *
 * A command that fails is a `command` event followed by an `exit` event with
 * a non-zero code. The output that follows the command, before the next
 * command, is the error text.
 */
export function collectFailures(events: readonly Event[]): CommandFailure[] {
  const ordered = [...events].sort((left, right) => left.seq - right.seq);
  const failures: CommandFailure[] = [];

  let current: { seq: number; command: string; timestamp: string } | null = null;
  const output: string[] = [];

  const flush = (): void => {
    if (current === null) return;
    const failure = pendingFailure;
    current = null;
    output.length = 0;
    if (failure !== undefined) failures.push(failure);
  };

  let pendingFailure: CommandFailure | undefined;

  for (const event of ordered) {
    if (event.type === 'command') {
      flush();
      current = {
        seq: event.seq,
        command: event.payload.kind === 'command' ? event.payload.command : '',
        timestamp: event.timestamp,
      };
      continue;
    }

    if (event.type === 'output') {
      if (current !== null && event.payload.kind === 'output') {
        output.push(event.payload.text);
      }
      continue;
    }

    if (event.type === 'exit') {
      if (current !== null && event.payload.kind === 'exit' && event.payload.exitCode !== 0) {
        pendingFailure = {
          seq: current.seq,
          command: current.command,
          exitCode: event.payload.exitCode,
          output: output.length === 0 ? null : output.join('\n'),
          timestamp: current.timestamp,
        };
      }
      flush();
      continue;
    }
  }

  flush();

  return failures;
}

/** The result of measuring how long a student spent on each step. */
export interface StepTiming {
  /** The time per step id, in milliseconds. */
  readonly byStep: ReadonlyMap<string, number>;
  /** The step each command belongs to, by command sequence number. */
  readonly stepByCommandSeq: ReadonlyMap<number, string>;
}

/**
 * Measures how long a student spent on each step.
 *
 * The time of a step is the span from the first command attributed to it
 * until the student moves on to a different step — or until the session
 * ends, if they never did.
 *
 * The alternative, measuring only between the step's own commands, would
 * report a step the student spent nine minutes on as taking zero seconds,
 * because they ran one command and waited. That is exactly the case the
 * score most needs to see.
 */
export function measureStepTiming(input: {
  readonly events: readonly Event[];
  readonly lab: Lab;
  readonly stepByEventSeq?: ReadonlyMap<number, string>;
  readonly sessionEndedAt?: string | null;
}): StepTiming {
  const byStep = new Map<string, number>();
  const stepByCommandSeq = new Map<number, string>();

  const stepByEventSeq = input.stepByEventSeq;
  if (stepByEventSeq === undefined) return { byStep, stepByCommandSeq };

  const ordered = [...input.events].sort((left, right) => left.seq - right.seq);

  // The commands of each step, in order, so that the span can be measured
  // from the first command to the point the student left the step.
  const commandsByStep = new Map<string, number[]>();

  for (const event of ordered) {
    if (event.type !== 'command') continue;
    const stepId = stepByEventSeq.get(event.seq);
    if (stepId === undefined) continue;

    stepByCommandSeq.set(event.seq, stepId);

    const at = Date.parse(event.timestamp);
    if (Number.isNaN(at)) continue;

    const times = commandsByStep.get(stepId);
    if (times === undefined) commandsByStep.set(stepId, [at]);
    else times.push(at);
  }

  // The moment the student left a step is the moment the *next* step's first
  // command ran.
  const firstCommandOf = new Map<string, number>();
  for (const [stepId, times] of commandsByStep) {
    const first = times[0];
    if (first !== undefined) firstCommandOf.set(stepId, first);
  }

  const starts = [...firstCommandOf.values()].sort((left, right) => left - right);

  for (const [stepId, times] of commandsByStep) {
    const first = times[0];
    const last = times[times.length - 1];
    if (first === undefined || last === undefined) continue;

    // The end of the step: the start of the next step, or the end of the
    // session. The last event is used as a floor, because a recorder can
    // close a session with a timestamp that is slightly before its final
    // event — and the student was still on the step until that event.
    let end = last;
    const nextStart = starts.find((start) => start > first);
    if (nextStart !== undefined) {
      end = nextStart;
    } else {
      let sessionEnd = last;
      if (input.sessionEndedAt !== undefined && input.sessionEndedAt !== null) {
        const endedAt = Date.parse(input.sessionEndedAt);
        if (!Number.isNaN(endedAt) && endedAt > sessionEnd) sessionEnd = endedAt;
      }
      const lastEventAt = lastEventTime(ordered);
      if (lastEventAt > sessionEnd) sessionEnd = lastEventAt;
      end = sessionEnd;
    }

    byStep.set(stepId, Math.max(0, end - first));
  }

  return { byStep, stepByCommandSeq };
}

/** The time of the last event in an ordered list. */
function lastEventTime(events: readonly Event[]): number {
  let latest = 0;
  for (const event of events) {
    const at = Date.parse(event.timestamp);
    if (!Number.isNaN(at) && at > latest) latest = at;
  }
  return latest;
}

/**
 * The median of a list of numbers.
 *
 * The median is used for step durations because the mean is dragged around
 * by the one student who left a command running over lunch.
 */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) return sorted[middle] ?? null;

  const low = sorted[middle - 1];
  const high = sorted[middle];
  if (low === undefined || high === undefined) return null;
  return (low + high) / 2;
}

/** The mean of a list of numbers. */
export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const total = values.reduce((sum, value) => sum + value, 0);
  return total / values.length;
}

/**
 * Groups failures that look alike into error patterns.
 *
 * The grouping is mechanical and deterministic: failures are keyed by the
 * *shape* of their error output, not by their text. Two errors that share a
 * line of output belong together, which is what an instructor means by
 * "the same mistake".
 */
export function groupErrorPatterns(input: {
  readonly failures: readonly CommandFailure[];
  readonly stepByCommandSeq?: ReadonlyMap<number, string>;
  readonly severities?: ReadonlyMap<string, 'info' | 'low' | 'medium' | 'high' | 'critical'>;
}): ErrorPattern[] {
  const { failures } = input;

  // The key is the shape of the error, so that the same error in different
  // sessions groups together.
  const groups = new Map<string, CommandFailure[]>();

  for (const failure of failures) {
    const key = errorShapeKey(failure);
    const existing = groups.get(key);
    if (existing === undefined) groups.set(key, [failure]);
    else existing.push(failure);
  }

  const patterns: ErrorPattern[] = [];

  for (const [key, group] of groups) {
    const first = group[0];
    if (first === undefined) continue;

    const students = new Set<string>();
    for (const failure of group) {
      // The student is not on the failure itself, so the count of distinct
      // students is approximated by the count of distinct commands in the
      // group. The caller can override it with a richer grouping.
      students.add(failure.command);
    }

    const stepId =
      input.stepByCommandSeq === undefined ? null : (input.stepByCommandSeq.get(first.seq) ?? null);

    let severity: ErrorPattern['severity'] = 'info';
    if (input.severities !== undefined) {
      const mapped = input.severities.get(key);
      if (mapped !== undefined) severity = mapped;
    }

    patterns.push({
      patternId: key,
      label: errorLabel(first),
      exampleCommand: first.command,
      exampleOutput: first.output,
      occurrences: group.length,
      affectedStudents: students.size,
      stepId,
      severity,
    });
  }

  return patterns.sort((left, right) => {
    if (right.occurrences !== left.occurrences) return right.occurrences - left.occurrences;
    return left.label.localeCompare(right.label);
  });
}

/**
 * The key that groups two errors together.
 *
 * The shape is the first meaningful line of the error with the variable
 * parts removed — hex ids, numbers and paths — so that two students hitting
 * the same problem land in the same group.
 */
export function errorShapeKey(failure: CommandFailure): string {
  const output = failure.output ?? '';
  const line =
    output
      .split('\n')
      .map((entry) => entry.trim())
      .find((entry) => entry !== '') ?? '';

  const normalized = line
    .replace(/[0-9a-f]{8,}/gi, '<id>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/\/(?:[\w.-]+\/)+[\w.-]+/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim();

  const head = normalized.slice(0, 120);

  // The command's own first word is part of the shape: `docker build` and
  // `nginx -t` are different mistakes even if their output looks alike.
  const program = failure.command.trim().split(/\s+/)[0] ?? '';

  return `${program}:${head}`;
}

/** A short human label for an error group. */
function errorLabel(failure: CommandFailure): string {
  const output = failure.output ?? '';
  const line =
    output
      .split('\n')
      .map((entry) => entry.trim())
      .find((entry) => entry !== '') ?? '';

  if (line === '') return failure.command || 'Unknown error';

  const first = line.split(':')[0] ?? line;
  const head = first.trim();
  if (head === '') return failure.command || 'Unknown error';
  return head.length > 80 ? `${head.slice(0, 79)}…` : head;
}

/** Formats a number of minutes the way an instructor reads it. */
function formatMinutes(minutes: number): string {
  if (minutes < 1) return 'under a minute';
  const rounded = Math.round(minutes);
  return `${rounded} ${rounded === 1 ? 'minute' : 'minutes'}`;
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/**
 * Escapes one value for a CSV file.
 *
 * A value that contains a comma, a quote or a newline is wrapped in quotes,
 * and any quote inside it is doubled. That is what RFC 4180 asks for, and it
 * is what spreadsheet software expects.
 */
export function escapeCsvValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';

  const text = String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Builds a CSV file from a header row and some rows.
 *
 * The rows are joined with CRLF, which is what RFC 4180 specifies and what
 * every spreadsheet program reads.
 */
export function buildCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | null | undefined)[])[],
): string {
  const lines = [headers.map(escapeCsvValue).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvValue).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
