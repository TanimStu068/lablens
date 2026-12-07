import { z } from 'zod';
import {
  classOverviewSchema,
  collectFailures,
  commonMistakesReportSchema,
  errorShapeKey,
  groupErrorPatterns,
  labAnalyticsSchema,
  measureStepTiming,
  mean,
  median,
  scoreNeedsHelp,
  studentDetailSchema,
  type AnalyticsFilter,
  type ClassOverview,
  type ClassSessionRow,
  type CommandFailure,
  type CommonMistakesReport,
  type ErrorPattern,
  type Lab,
  type LabAnalytics,
  type MistakeCluster,
  type Session,
  type StudentDetail,
  type StepFunnelEntry,
} from '@lablens/shared';
import type { LabRepository } from '../db/repository.js';
import type { AiService } from '../ai/service.js';
import { analyzeDrift } from '../drift/analyze.js';

/**
 * The instructor analytics service.
 *
 * Everything an instructor sees is computed here, from the recorded events.
 * The service is deliberately mechanical: the funnel, the durations, the
 * error patterns and the needs-help scores are all derived from the log by
 * deterministic code, so an instructor can trace any number back to the
 * commands that produced it.
 *
 * The one place a model is used is the *suggestion* on each mistake cluster —
 * the advice about how to improve the lab's instructions. The clusters
 * themselves are computed without one, so a class report still works when
 * no model is configured.
 */

/** The schema for the model's clustering output. */
export const mistakeClusteringSchema = z.object({
  clusters: z.array(
    z.object({
      clusterId: z.string().min(1),
      title: z.string().min(1).max(200),
      description: z.string().min(1).max(2000),
      suggestion: z.string().max(2000).default(''),
    }),
  ),
});
export type MistakeClustering = z.infer<typeof mistakeClusteringSchema>;

/** What one session's analysis produced. */
interface SessionAnalysis {
  /** The session. */
  readonly session: Session;
  /** The lab it is an attempt at. */
  readonly lab: Lab;
  /** The session's events. */
  readonly events: ReturnType<LabRepository['listEvents']>;
  /** The annotations recorded against the session. */
  readonly annotations: ReturnType<LabRepository['listAnnotations']>;
  /** The step each command belongs to, by the command's sequence number. */
  readonly stepByEventSeq: Map<number, string>;
  /** The failures in the session. */
  readonly failures: CommandFailure[];
  /** How long the session took, in milliseconds. */
  readonly durationMs: number;
  /** The time spent on each step. */
  readonly timeByStep: ReadonlyMap<string, number>;
  /** The steps the student completed. */
  readonly completedStepIds: Set<string>;
  /** The commands that matched each step. */
  readonly commandsByStep: Map<string, string[]>;
}

export class AnalyticsService {
  readonly #repository: LabRepository;
  readonly #ai: AiService;

  constructor(repository: LabRepository, ai: AiService) {
    this.#repository = repository;
    this.#ai = ai;
  }

  /** Whether the service can ask a model for suggestions. */
  get enabled(): boolean {
    return this.#ai.enabled;
  }

  /**
   * The class overview: every session the filters select, worst first.
   */
  overview(filters: AnalyticsFilter): ClassOverview {
    const sessions = this.#selectSessions(filters);
    const rows: ClassSessionRow[] = [];

    for (const session of sessions) {
      const analysis = this.#analyze(session);
      if (analysis === null) continue;

      rows.push({
        session,
        labTitle: analysis.lab.title,
        needsHelp: this.#score(analysis),
        eventCount: analysis.events.length,
      });
    }

    // The students who are in trouble come first. A class list sorted by
    // session id would hide the one student who needs a teacher.
    rows.sort((left, right) => {
      if (right.needsHelp.score !== left.needsHelp.score) {
        return right.needsHelp.score - left.needsHelp.score;
      }
      return Date.parse(right.session.startedAt) - Date.parse(left.session.startedAt);
    });

    const students = new Set(rows.map((row) => row.session.studentId));
    const active = rows.filter((row) => row.session.endedAt === null);
    const needsHelpCount = rows.filter(
      (row) => row.needsHelp.level === 'stuck' || row.needsHelp.level === 'critical',
    ).length;
    const completed = rows.filter((row) => row.session.endedAt !== null);

    return classOverviewSchema.parse({
      summary: {
        sessionCount: rows.length,
        studentCount: students.size,
        activeSessionCount: active.length,
        needsHelpCount,
        averageNeedsHelpScore: round1(mean(rows.map((row) => row.needsHelp.score)) ?? 0),
        completedSessionCount: completed.length,
      },
      sessions: rows,
      filters,
    });
  }

  /**
   * The analytics for one lab.
   *
   * The funnel is the centre of it: for each step, how many students
   * started it, how many finished it, and how long it took them.
   */
  labAnalytics(labId: string, filters: AnalyticsFilter): LabAnalytics | null {
    const lab = this.#repository.getLab(labId);
    if (lab === null) return null;

    const scoped: AnalyticsFilter = { ...filters, labId };
    const sessions = this.#selectSessions(scoped);

    const started = new Map<string, number>();
    const completed = new Map<string, number>();
    const durations = new Map<string, number[]>();
    const allFailures: CommandFailure[] = [];
    const stepByCommandSeq = new Map<number, string>();
    const hintLevels = new Map<number, number>();
    const hintStudents = new Map<number, Set<string>>();
    const scores: number[] = [];
    const sessionDurations: number[] = [];

    for (const session of sessions) {
      const analysis = this.#analyze(session);
      if (analysis === null) continue;

      scores.push(this.#score(analysis).score);
      sessionDurations.push(analysis.durationMs);

      for (const stepId of analysis.completedStepIds) {
        completed.set(stepId, (completed.get(stepId) ?? 0) + 1);
      }

      // A student "started" a step when one of their commands belongs to it.
      for (const stepId of analysis.commandsByStep.keys()) {
        started.set(stepId, (started.get(stepId) ?? 0) + 1);
      }

      for (const [stepId, duration] of analysis.timeByStep) {
        const list = durations.get(stepId) ?? [];
        list.push(duration);
        durations.set(stepId, list);
      }

      allFailures.push(...analysis.failures);

      for (const failure of analysis.failures) {
        const stepId = analysis.stepByEventSeq.get(failure.seq);
        if (stepId === undefined) continue;
        stepByCommandSeq.set(failure.seq, stepId);
      }

      for (const annotation of analysis.annotations) {
        if (annotation.kind !== 'hint') continue;
        const level = annotation.hintLevel;
        hintLevels.set(level, (hintLevels.get(level) ?? 0) + 1);
        const students = hintStudents.get(level) ?? new Set<string>();
        students.add(session.studentId);
        hintStudents.set(level, students);
      }
    }

    const funnel: StepFunnelEntry[] = lab.steps.map((step, index) => {
      const startedCount = started.get(step.id) ?? 0;
      const completedCount = completed.get(step.id) ?? 0;
      const inProgress = Math.max(0, startedCount - completedCount);
      const times = durations.get(step.id) ?? [];

      return {
        stepId: step.id,
        stepTitle: step.title,
        stepIndex: index,
        started: startedCount,
        completed: completedCount,
        inProgress,
        dropOffRate:
          startedCount === 0 ? 0 : Math.max(0, (startedCount - completedCount) / startedCount),
        averageDurationMs: roundMs(mean(times)),
        medianDurationMs: roundMs(median(times)),
        maxDurationMs: roundMs(times.length === 0 ? null : Math.max(...times)),
      };
    });

    const errorPatterns = groupErrorPatterns({ failures: allFailures, stepByCommandSeq });

    const hintUsage = [0, 1, 2, 3].map((level) => ({
      level,
      name: hintLevelName(level),
      count: hintLevels.get(level) ?? 0,
      studentCount: hintStudents.get(level)?.size ?? 0,
    }));

    const students = new Set(sessions.map((session) => session.studentId));
    const finished = sessions.filter((session) => session.endedAt !== null);
    const failed = sessions.filter((session) => {
      const analysis = this.#analyze(session);
      return analysis !== null && analysis.failures.length > 0;
    });

    return labAnalyticsSchema.parse({
      lab,
      funnel,
      errorPatterns,
      hintUsage,
      summary: {
        sessionCount: sessions.length,
        studentCount: students.size,
        completedCount: finished.length,
        averageScore: Math.round(mean(scores) ?? 0),
        averageDurationMs: roundMs(mean(sessionDurations)) ?? 0,
        failedCount: failed.length,
      },
      filters: scoped,
    });
  }

  /**
   * Everything known about one student.
   */
  studentDetail(studentId: string, filters: AnalyticsFilter): StudentDetail | null {
    const scoped: AnalyticsFilter = { ...filters, studentId };
    const sessions = this.#selectSessions(scoped);
    if (sessions.length === 0) return null;

    const rows: StudentDetail['sessions'] = [];
    const stepRows = new Map<
      string,
      {
        title: string;
        completed: boolean;
        durations: number[];
        errors: number;
        commands: string[];
      }
    >();
    const scores: number[] = [];
    let totalErrors = 0;
    const distinctMistakes = new Set<string>();

    for (const session of sessions) {
      const analysis = this.#analyze(session);
      if (analysis === null) continue;

      const needsHelp = this.#score(analysis);
      scores.push(needsHelp.score);

      totalErrors += analysis.failures.length;
      for (const failure of analysis.failures) {
        distinctMistakes.add(errorShapeKey(failure));
      }

      rows.push({
        session,
        labTitle: analysis.lab.title,
        needsHelp,
        eventCount: analysis.events.length,
        errorCount: analysis.failures.length,
        durationMs: analysis.durationMs,
      });

      for (const [stepId, commands] of analysis.commandsByStep) {
        const key = `${analysis.lab.id}:${stepId}`;
        const existing = stepRows.get(key) ?? {
          title: analysis.lab.steps.find((step) => step.id === stepId)?.title ?? stepId,
          completed: false,
          durations: [],
          errors: 0,
          commands: [],
        };

        existing.completed = existing.completed || analysis.completedStepIds.has(stepId);
        const duration = analysis.timeByStep.get(stepId);
        if (duration !== undefined) existing.durations.push(duration);
        existing.commands.push(...commands);

        stepRows.set(key, existing);
      }

      for (const failure of analysis.failures) {
        const stepId = analysis.stepByEventSeq.get(failure.seq);
        if (stepId === undefined) continue;
        const key = `${analysis.lab.id}:${stepId}`;
        const existing = stepRows.get(key);
        if (existing === undefined) continue;
        existing.errors += 1;
      }
    }

    rows.sort(
      (left, right) => Date.parse(right.session.startedAt) - Date.parse(left.session.startedAt),
    );

    const steps = [...stepRows.entries()].map(([key, value]) => ({
      stepId: key.slice(key.indexOf(':') + 1),
      stepTitle: value.title,
      completed: value.completed,
      durationMs: roundMs(median(value.durations)),
      errorCount: value.errors,
      commands: value.commands,
    }));

    const labCount = new Set(rows.map((row) => row.session.labId)).size;

    return studentDetailSchema.parse({
      studentId,
      sessions: rows,
      steps,
      summary: {
        sessionCount: rows.length,
        labCount,
        averageDurationMs: roundMs(mean(rows.map((row) => row.durationMs))) ?? 0,
        totalErrorCount: totalErrors,
        distinctMistakeCount: distinctMistakes.size,
        averageNeedsHelpScore: round1(mean(scores) ?? 0),
        worstNeedsHelpScore: scores.length === 0 ? 0 : Math.max(...scores),
      },
    });
  }

  /**
   * The common-mistakes report for a lab.
   *
   * The clusters are computed mechanically. The model is asked for a
   * description and a suggestion for each cluster — and only the suggestion
   * matters, because a class report that names the mistakes is useful even
   * without the advice.
   */
  async commonMistakes(
    labId: string,
    filters: AnalyticsFilter,
  ): Promise<CommonMistakesReport | null> {
    const lab = this.#repository.getLab(labId);
    if (lab === null) return null;

    const scoped: AnalyticsFilter = { ...filters, labId };
    const sessions = this.#selectSessions(scoped);

    const failures: CommandFailure[] = [];
    const stepByCommandSeq = new Map<number, string>();
    const studentsByPattern = new Map<string, Set<string>>();

    for (const session of sessions) {
      const analysis = this.#analyze(session);
      if (analysis === null) continue;

      failures.push(...analysis.failures);

      for (const failure of analysis.failures) {
        const stepId = analysis.stepByEventSeq.get(failure.seq);
        if (stepId !== undefined) stepByCommandSeq.set(failure.seq, stepId);

        const key = errorShapeKey(failure);
        const set = studentsByPattern.get(key) ?? new Set<string>();
        set.add(session.studentId);
        studentsByPattern.set(key, set);
      }
    }

    const patterns = groupErrorPatterns({ failures, stepByCommandSeq });

    const mechanical: MistakeCluster[] = patterns.map((pattern) => ({
      clusterId: pattern.patternId,
      title: pattern.label,
      description: describePattern(pattern),
      occurrences: pattern.occurrences,
      affectedStudents: studentsByPattern.get(pattern.patternId)?.size ?? pattern.affectedStudents,
      stepId: pattern.stepId,
      stepTitle:
        pattern.stepId === null
          ? null
          : (lab.steps.find((step) => step.id === pattern.stepId)?.title ?? null),
      exampleCommands: pattern.exampleCommand === null ? [] : [pattern.exampleCommand],
      exampleOutputs: pattern.exampleOutput === null ? [] : [pattern.exampleOutput],
      suggestion: '',
      suggestionWrittenByAi: false,
    }));

    const written = await this.#suggest(lab, mechanical);

    const students = new Set(sessions.map((session) => session.studentId));

    return commonMistakesReportSchema.parse({
      lab,
      clusters: mechanical.map((cluster) => {
        const suggestion = written?.suggestions.get(cluster.clusterId);
        return {
          ...cluster,
          suggestion: suggestion ?? '',
          suggestionWrittenByAi: suggestion !== undefined,
        };
      }),
      sessionCount: sessions.length,
      studentCount: students.size,
      clusterCount: mechanical.length,
      modelUsed: written !== null && written.suggestions.size > 0,
      modelReason: written?.reason ?? null,
      filters: scoped,
    });
  }

  /**
   * Asks the model to describe each cluster and suggest an improvement.
   *
   * A failure is not an error: the report still lists the clusters, with
   * the mechanical descriptions, and says the suggestions are missing.
   */
  async #suggest(
    lab: Lab,
    clusters: readonly MistakeCluster[],
  ): Promise<{ suggestions: Map<string, string>; reason: string | null } | null> {
    if (clusters.length === 0) return { suggestions: new Map(), reason: null };

    if (!this.#ai.enabled) {
      return {
        suggestions: new Map(),
        reason: 'The AI integration is not configured, so no suggestions were written.',
      };
    }

    try {
      const result = await this.#ai.run({
        task: 'mistake_clustering',
        schema: mistakeClusteringSchema,
        system: this.#ai.prompts.system({ task: 'mistake_clustering' }),
        user: buildClusteringPrompt(lab, clusters),
      });

      const suggestions = new Map<string, string>();

      for (const cluster of result.data.clusters) {
        suggestions.set(cluster.clusterId, cluster.suggestion);
      }

      // A model is asked to echo the cluster id back, but it may paraphrase
      // it. When an id does not match any cluster, the suggestion is matched
      // by position instead — the model was given the clusters in order, so
      // the nth suggestion belongs to the nth cluster.
      const unmatched = result.data.clusters.filter(
        (cluster) => !clusters.some((known) => known.clusterId === cluster.clusterId),
      );

      unmatched.forEach((cluster, index) => {
        const target = clusters[index];
        if (target === undefined) return;
        if (suggestions.has(target.clusterId)) return;
        suggestions.set(target.clusterId, cluster.suggestion);
      });

      return { suggestions, reason: null };
    } catch (error) {
      return {
        suggestions: new Map(),
        reason: `The suggestions could not be written: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  /**
   * The sessions the filters select.
   *
   * The filters are applied in the database where they can be — by lab and
   * by student — and in memory where they cannot, which is the date range.
   */
  #selectSessions(filters: AnalyticsFilter): Session[] {
    let sessions: Session[];

    if (filters.studentId !== undefined) {
      sessions = this.#repository.listSessionsByStudent(filters.studentId);
    } else if (filters.labId !== undefined) {
      sessions = this.#repository.listSessionsByLab(filters.labId);
    } else {
      sessions = this.#repository.listAllSessions();
    }

    if (filters.labId !== undefined) {
      sessions = sessions.filter((session) => session.labId === filters.labId);
    }
    if (filters.studentId !== undefined) {
      sessions = sessions.filter((session) => session.studentId === filters.studentId);
    }

    if (filters.from !== undefined) {
      const from = Date.parse(filters.from);
      sessions = sessions.filter((session) => Date.parse(session.startedAt) >= from);
    }
    if (filters.to !== undefined) {
      const to = Date.parse(filters.to);
      sessions = sessions.filter((session) => Date.parse(session.startedAt) < to);
    }

    return sessions;
  }

  /**
   * Loads and analyses one session.
   *
   * Returns `null` when the session's lab has gone, which can happen if a
   * lab was deleted after the session was recorded.
   */
  #analyze(session: Session): SessionAnalysis | null {
    const lab = this.#repository.getLab(session.labId);
    if (lab === null) return null;

    const events = this.#repository.listEvents(session.id);
    const annotations = this.#repository.listAnnotations(session.id);

    // The drift analysis matches the student's commands against the
    // reference solution, and it is what knows which step a command belongs
    // to. Reusing it means the analytics and the session page agree about
    // which step a student was on.
    const drift = analyzeDrift({
      sessionId: session.id,
      lab,
      events,
      explanation: null,
      workingDir: null,
    });

    const completedStepIds = new Set(
      drift.steps.filter((step) => step.status === 'completed').map((step) => step.stepId),
    );

    const commandsByStep = new Map<string, string[]>();
    for (const step of drift.steps) {
      if (step.matchedCommands.length > 0) {
        commandsByStep.set(step.stepId, [...step.matchedCommands]);
      }
    }

    // Map each command event to the step it belongs to.
    //
    // A command that matched a reference command belongs to that step. A
    // command that matched nothing — a detour, or a failing attempt — belongs
    // to the step the student was working on when they ran it, which is the
    // step of the last command before it. That is how a student who keeps
    // failing the same command is attributed to the step they are stuck on,
    // rather than to nothing at all.
    const commandEvents = events
      .filter((event) => event.type === 'command')
      .sort((left, right) => left.seq - right.seq);

    // The command texts the drift analysis matched, in the order the student
    // ran them, paired with the step each belongs to.
    const matchedCommands: { readonly command: string; readonly stepId: string }[] = [];
    for (const step of drift.steps) {
      for (const matched of step.matchedCommands) {
        matchedCommands.push({ command: matched, stepId: step.stepId });
      }
    }

    const stepByEventSeq = new Map<number, string>();
    let currentStepId: string | null = null;
    let matchCursor = 0;

    for (const event of commandEvents) {
      const command =
        event.type === 'command' && event.payload.kind === 'command' ? event.payload.command : null;

      // When this command is the next matched one, it belongs to that step.
      // The drift analysis reports the matched commands in the order the
      // student ran them, so the cursor stays in step with the event list.
      const matched = command === null ? undefined : matchedCommands[matchCursor];
      if (matched !== undefined && matched.command === command) {
        currentStepId = matched.stepId;
        matchCursor += 1;
      }

      // A command that matched nothing — a detour, or a failing attempt —
      // belongs to the step the student was working on when they ran it.
      if (currentStepId !== null) {
        stepByEventSeq.set(event.seq, currentStepId);
      }
    }

    const timing = measureStepTiming({
      events,
      lab,
      stepByEventSeq,
      sessionEndedAt: session.endedAt,
    });

    return {
      session,
      lab,
      events,
      annotations,
      stepByEventSeq,
      failures: collectFailures(events),
      durationMs: sessionLength(session, lastEventTimestamp(events)),
      timeByStep: timing.byStep,
      completedStepIds,
      commandsByStep,
    };
  }

  /** Scores a session for how much trouble the student is in. */
  #score(analysis: SessionAnalysis) {
    return scoreNeedsHelp({
      session: analysis.session,
      lab: analysis.lab,
      events: analysis.events,
      annotations: analysis.annotations,
      stepByEventSeq: analysis.stepByEventSeq,
      helpRequested: this.#repository.listHelpRequests(analysis.session.id).length > 0,
    });
  }
}

/** The name of a hint level. */
function hintLevelName(level: number): string {
  switch (level) {
    case 0:
      return 'no hint';
    case 1:
      return 'nudge';
    case 2:
      return 'pointer';
    case 3:
      return 'solution';
    default:
      return 'unknown';
  }
}

/** Rounds a millisecond value to the nearest second. */
function roundMs(value: number | null): number | null {
  if (value === null) return null;
  return Math.round(value / 1000) * 1000;
}

/** Rounds to one decimal place. */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * How long a session took, in milliseconds.
 *
 * A session that is still running is measured to its last event, not to the
 * wall clock: a session recorded last week has not been "running" for a week,
 * it has simply not been closed. This matches how the needs-help score
 * measures a running session.
 */
function sessionLength(session: Session, lastEventAt: string | null): number {
  const startedAt = Date.parse(session.startedAt);

  if (session.endedAt !== null) {
    return Math.max(0, Date.parse(session.endedAt) - startedAt);
  }

  if (lastEventAt === null) return 0;
  return Math.max(0, Date.parse(lastEventAt) - startedAt);
}

/** The timestamp of the last event in a session, or null when there is none. */
function lastEventTimestamp(events: readonly { readonly timestamp: string }[]): string | null {
  if (events.length === 0) return null;
  const ordered = [...events].sort(
    (left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp),
  );
  return ordered[ordered.length - 1]?.timestamp ?? null;
}

/** A description of an error pattern, without a model. */
function describePattern(pattern: ErrorPattern): string {
  const parts: string[] = [];

  parts.push(
    `The command \`${pattern.exampleCommand ?? 'unknown'}\` failed ${
      pattern.occurrences === 1 ? 'once' : `${pattern.occurrences} times`
    }.`,
  );

  if (pattern.exampleOutput !== null) {
    const first = pattern.exampleOutput.split('\n')[0] ?? '';
    if (first.trim() !== '') parts.push(`The error was: ${first.trim()}`);
  }

  return parts.join(' ');
}

/**
 * The prompt the model sees for the clustering.
 *
 * The clusters are already grouped, so the prompt carries the groups and
 * their examples — not the transcripts. The raw output would crowd out the
 * question, and it is not needed: the grouping has already done that work.
 */
export function buildClusteringPrompt(lab: Lab, clusters: readonly MistakeCluster[]): string {
  const lines: string[] = [];

  lines.push(`Lab: ${lab.title}`);
  lines.push(`Goal: ${lab.description}`);
  lines.push('');

  lines.push('The steps of the lab:');
  for (const [index, step] of lab.steps.entries()) {
    lines.push(`  Step ${index + 1}: ${step.title}`);
  }
  lines.push('');

  lines.push("The mistake clusters, already grouped from the students' command failures:");
  for (const cluster of clusters) {
    lines.push(`- clusterId: ${cluster.clusterId}`);
    lines.push(`  occurrences: ${cluster.occurrences}`);
    lines.push(`  students affected: ${cluster.affectedStudents}`);
    if (cluster.stepTitle !== null) lines.push(`  step: ${cluster.stepTitle}`);
    for (const command of cluster.exampleCommands) {
      lines.push(`  command: ${command}`);
    }
    for (const output of cluster.exampleOutputs) {
      const first = output.split('\n')[0] ?? '';
      if (first.trim() !== '') lines.push(`  error: ${first.trim()}`);
    }
  }
  lines.push('');

  lines.push(
    "Describe each cluster in plain language and suggest how the lab's instructions could be improved to prevent it.",
  );

  return lines.join('\n').trim();
}
