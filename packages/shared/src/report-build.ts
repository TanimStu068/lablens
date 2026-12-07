import {
  reportDocumentSchema,
  type LearnedSection,
  type ReportCommand,
  type ReportDocument,
  type ReportMistake,
  type ReportResult,
  type ReportSource,
  type ReportStep,
  type ReportTimelineEntry,
} from './report.js';
import type { Annotation, Event } from './domain.js';

/**
 * Building the report's structure.
 *
 * This is the deterministic half of the report: everything here is derived
 * from the session log by rule, not by a model. The model is asked for one
 * thing — a short reflection in the student's voice — and even that is
 * checked afterwards.
 *
 * The rule throughout is that nothing appears in the report that is not in
 * the log. Commands come from the log. Outputs come from the log. Numbers
 * are counted from the log.
 */

/** Options for {@link buildReport}. */
export interface BuildReportOptions {
  /** The session, the lab, and everything recorded during the session. */
  readonly source: ReportSource;
  /** The AI's reflection, when one was written. */
  readonly learned?: LearnedSection | null;
  /** When the report is being generated. */
  readonly now?: Date;
}

/**
 * Builds the report document.
 *
 * The steps come out in lab order, and each step carries the commands the
 * student ran while working on it. A command that belongs to no step — a
 * detour — still appears in the timeline, because it happened, but it does
 * not appear in a step section, because it was not part of that step.
 */
export function buildReport(options: BuildReportOptions): ReportDocument {
  const { source } = options;
  const now = options.now ?? new Date();

  const commands = collectCommands(source.events);
  const mistakes = collectMistakes(source.annotations, source.events);
  const totalDurationMs = computeTotalDuration(source.session, source.events);

  const steps = source.lab.steps.map((step: ReportSource['lab']['steps'][number]) =>
    buildStep({
      step,
      source,
      commands,
      mistakes,
    }),
  );

  const timeline = buildTimeline({ source, commands });
  const result = buildResult({ source, steps, mistakes });

  return reportDocumentSchema.parse({
    session: source.session,
    lab: source.lab,
    title: `${source.lab.title} — session report`,
    objective: source.lab.description,
    studentName: source.session.studentId,
    startedAt: source.session.startedAt,
    endedAt: source.session.endedAt,
    totalDurationMs,
    steps,
    timeline,
    result,
    learned: options.learned ?? emptyLearned(),
    // The verification pass fills this in. It runs over the rendered text,
    // not over the structure, so it is set here as a placeholder and
    // replaced by the caller.
    verification: {
      passed: true,
      issues: [],
      commandCount: 0,
      verifiedCommandCount: 0,
      numberCount: 0,
      verifiedNumberCount: 0,
    },
    generatedAt: now.toISOString(),
  });
}

/** A section with nothing in it. */
function emptyLearned(): LearnedSection {
  return {
    text: '',
    writtenByAi: false,
    verified: true,
    reason: 'The AI reflection was not requested for this report.',
  };
}

/**
 * The commands the student ran, with their outputs.
 *
 * The output of a command is the output events that follow it and precede
 * the next command. That is the only way to attribute output to a command
 * without a shell parser: the recorder writes them in order.
 */
export function collectCommands(events: readonly Event[]): ReportCommand[] {
  const ordered = [...events].sort((left, right) => left.seq - right.seq);
  const commands: ReportCommand[] = [];

  let current: ReportCommand | null = null;
  let output: string[] = [];

  const flush = (): void => {
    if (current === null) return;
    commands.push({ ...current, output: output.join('').trim() });
    current = null;
    output = [];
  };

  for (const event of ordered) {
    if (event.payload.kind === 'command') {
      flush();
      current = {
        command: event.payload.command,
        output: '',
        exitCode: null,
        signal: null,
        at: event.timestamp,
        durationMs: null,
        seq: event.seq,
      };
      continue;
    }

    if (current === null) continue;

    if (event.payload.kind === 'output') {
      output.push(event.payload.text);
      continue;
    }

    if (event.payload.kind === 'exit') {
      current = { ...current, exitCode: event.payload.exitCode, signal: event.payload.signal };
    }
  }

  flush();

  return commands;
}

/**
 * The mistakes the student made, and how they were resolved.
 *
 * A mistake is resolved when a later command in the same session succeeded
 * where the mistake's command failed. That is a claim the log supports: the
 * failed command exited non-zero, and a later one exited zero.
 */
export function collectMistakes(
  annotations: readonly Annotation[],
  events: readonly Event[],
): ReportMistake[] {
  const commands = collectCommands(events);
  const succeededAfter = new Map<number, string>();

  // A later successful command is the resolution of the failure before it.
  let lastFailureSeq: number | null = null;
  for (const command of commands) {
    if (lastFailureSeq !== null && command.exitCode === 0) {
      succeededAfter.set(lastFailureSeq, command.command);
      lastFailureSeq = null;
      continue;
    }
    if (command.exitCode !== null && command.exitCode !== 0) {
      lastFailureSeq = command.seq;
    }
  }

  return annotations
    .filter((annotation) => annotation.kind === 'mistake')
    .map((annotation) => ({
      eventSeq: annotation.eventSeq,
      severity: annotation.severity,
      message: annotation.message,
      resolution: succeededAfter.get(annotation.eventSeq) ?? null,
    }));
}

/** How long the whole session took. */
export function computeTotalDuration(
  session: { startedAt: string; endedAt: string | null },
  events: readonly Event[],
): number | null {
  if (session.endedAt !== null) {
    return Math.max(0, Date.parse(session.endedAt) - Date.parse(session.startedAt));
  }

  if (events.length === 0) return null;

  const first = [...events].sort((left, right) => left.seq - right.seq)[0];
  const last = [...events].sort((left, right) => right.seq - left.seq)[0];
  if (first === undefined || last === undefined) return null;

  return Math.max(0, Date.parse(last.timestamp) - Date.parse(first.timestamp));
}

/** Builds one step's section. */
function buildStep(input: {
  step: ReportSource['lab']['steps'][number];
  source: ReportSource;
  commands: readonly ReportCommand[];
  mistakes: readonly ReportMistake[];
}): ReportStep {
  const { step, source, commands, mistakes } = input;

  const commandSeqs: number[] = source.stepCommands[step.id] ?? [];
  const stepCommands = commandSeqs
    .map((seq: number) => commands.find((command: ReportCommand) => command.seq === seq))
    .filter((command): command is ReportCommand => command !== undefined);

  // A mistake belongs to the step whose commands produced it. A step with
  // no commands has no mistakes — unless it is the only step with none, in
  // which case the mistake cannot be attributed to anything and is left
  // out rather than guessed at.
  const stepMistakes = mistakes.filter((mistake) => commandSeqs.includes(mistake.eventSeq));

  return {
    id: step.id,
    title: step.title,
    instructions: step.instructions,
    outcome: source.stepOutcomes[step.id] ?? 'not_attempted',
    commands: stepCommands,
    mistakes: stepMistakes,
    durationMs: source.stepDurations[step.id] ?? null,
    narrative: null,
  };
}

/**
 * Builds the timeline.
 *
 * Every event is an entry, because the timeline is the record of what
 * happened. Commands get their output trimmed and their exit code; other
 * events get a short description.
 */
function buildTimeline(input: {
  source: ReportSource;
  commands: readonly ReportCommand[];
}): ReportTimelineEntry[] {
  const { source, commands } = input;
  const ordered = [...source.events].sort((left, right) => left.seq - right.seq);
  const bySeq = new Map(commands.map((command) => [command.seq, command]));

  // Which step each command belongs to, so the timeline can say where the
  // student was.
  const stepOfCommand = new Map<number, string>();
  for (const [stepId, seqs] of Object.entries(source.stepCommands)) {
    for (const seq of seqs) stepOfCommand.set(seq, stepId);
  }

  const entries: ReportTimelineEntry[] = [];

  for (const event of ordered) {
    if (event.payload.kind === 'command') {
      const command = bySeq.get(event.seq);
      entries.push({
        seq: event.seq,
        at: event.timestamp,
        command: event.payload.command,
        exitCode: command?.exitCode ?? null,
        durationMs: command?.durationMs ?? null,
        description: describeCommand(event.payload.command, command?.exitCode ?? null),
        stepId: stepOfCommand.get(event.seq) ?? null,
      });
      continue;
    }

    if (event.payload.kind === 'output') {
      // The output is already attached to its command; a separate timeline
      // entry for it would be noise.
      continue;
    }

    if (event.payload.kind === 'exit') {
      // The exit belongs to the command that came before it, and the
      // command's entry already carries the status. A separate entry would
      // say the same thing twice.
      continue;
    }

    if (event.payload.kind === 'fileChange') {
      entries.push({
        seq: event.seq,
        at: event.timestamp,
        command: null,
        exitCode: null,
        durationMs: null,
        description: `${event.payload.change} ${event.payload.path}`,
        stepId: null,
      });
      continue;
    }

    entries.push({
      seq: event.seq,
      at: event.timestamp,
      command: null,
      exitCode: null,
      durationMs: null,
      description: event.payload.text,
      stepId: null,
    });
  }

  return entries;
}

/** A short description of a command. */
function describeCommand(command: string, exitCode: number | null): string {
  if (exitCode !== null && exitCode !== 0) {
    return `\`${command}\` failed with status ${exitCode}.`;
  }
  return `\`${command}\``;
}

/**
 * The first line of a command.
 *
 * A command can be many lines — a heredoc, a multi-line argument — and the
 * report needs one line that identifies it.
 */
function firstLine(command: string | null | undefined): string | null {
  if (command === null || command === undefined) return null;

  const line = command.split('\n')[0]?.trim() ?? '';
  return line.length === 0 ? null : line;
}

/** Builds the result section. */
function buildResult(input: {
  source: ReportSource;
  steps: readonly ReportStep[];
  mistakes: readonly ReportMistake[];
}): ReportResult {
  const { source, steps, mistakes } = input;

  const completedSteps = steps
    .filter((step) => step.outcome === 'completed')
    .map((step) => step.id);
  const failedSteps = steps.filter((step) => step.outcome !== 'completed').map((step) => step.id);

  // A mistake that is not in any step's section is reported here rather
  // than dropped.
  const attributed = new Set(
    steps.flatMap((step) => step.mistakes.map((mistake) => mistake.eventSeq)),
  );
  const unattributedMistakes = mistakes.filter((mistake) => !attributed.has(mistake.eventSeq));

  const total = steps.length;
  const progressPercent = total === 0 ? 0 : Math.round((completedSteps.length / total) * 100);

  const drift = source.drift as
    | {
        progressPercent?: number;
        firstDivergence?: { expectedCommand?: string | null; actualCommand?: string | null } | null;
        detours?: readonly string[];
      }
    | undefined;

  const status: ReportResult['status'] =
    total > 0 && completedSteps.length === total
      ? 'completed'
      : completedSteps.length > 0
        ? 'failed'
        : 'pending';

  const firstDivergence = drift?.firstDivergence ?? null;

  // A reference command can be a heredoc, which is many lines. The report
  // shows the first line of it, which is enough to recognise, rather than
  // a wall of shell in the middle of a sentence.
  const divergenceText =
    firstDivergence === null
      ? null
      : `Expected \`${firstLine(firstDivergence.expectedCommand) ?? '(nothing)'}\` but ran \`${firstLine(firstDivergence.actualCommand) ?? '(nothing)'}\`.`;

  return {
    status,
    progressPercent: drift?.progressPercent ?? progressPercent,
    score: progressPercent,
    completedSteps,
    failedSteps,
    firstDivergence: divergenceText,
    detours: [...(drift?.detours ?? [])],
    unattributedMistakes: [...unattributedMistakes],
  };
}
