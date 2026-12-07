import {
  buildReport,
  renderMarkdown,
  renderHtml,
  pruneDocument,
  verifyDocument,
  type LearnedSection,
  type ReportDocument,
  type ReportSource,
  type StepOutcome,
} from '@lablens/shared';
import { z } from 'zod';
import type { AiService } from '../ai/service.js';
import type { LabRepository } from '../db/repository.js';
import { analyzeDrift, type DriftAnalysis } from '../drift/analyze.js';
import { renderPdf } from './pdf.js';

/**
 * The report service.
 *
 * This is where a session becomes a report. The service reads the session,
 * the lab, the events and the annotations, works out what happened in each
 * step, optionally asks a model for a reflection, and then verifies the
 * result against the log before handing it over.
 *
 * The ordering matters: the verification runs last, over the finished
 * text, so it catches claims from the model as well as claims from the
 * assembler.
 */

/** Options for {@link ReportService.generate}. */
export interface GenerateReportOptions {
  /** The session to report on. */
  readonly sessionId: string;
  /** Whether a model may be asked for the reflection. */
  readonly aiAllowed?: boolean;
  /** Whether to render a PDF. A PDF needs a browser. */
  readonly includePdf?: boolean;
  /** Where the PDF is written, when one is requested. */
  readonly pdfPath?: string;
  /** The Chrome executable to use for the PDF. */
  readonly chromePath?: string;
  /** When the report is generated. */
  readonly now?: Date;
}

/** The result of generating a report. */
export interface GeneratedReport {
  /** The structured report. */
  readonly document: ReportDocument;
  /** The rendered Markdown. */
  readonly markdown: string;
  /** The rendered HTML, when a PDF was requested. */
  readonly html?: string;
  /** The PDF bytes, when one was rendered. */
  readonly pdf?: Buffer;
  /** Whether the verification pass found nothing unsupported. */
  readonly verificationPassed: boolean;
}

/** The schema for the model's reflection. */
export const learnedReflectionSchema = z.object({
  text: z.string().min(1).max(8000),
});
export type LearnedReflection = z.infer<typeof learnedReflectionSchema>;

export class ReportService {
  readonly #repository: LabRepository;
  readonly #ai: AiService;

  constructor(repository: LabRepository, ai: AiService) {
    this.#repository = repository;
    this.#ai = ai;
  }

  /**
   * Generates a report for a session.
   *
   * @throws When the session does not exist.
   */
  async generate(options: GenerateReportOptions): Promise<GeneratedReport> {
    const session = this.#repository.getSession(options.sessionId);
    if (session === null) {
      throw new Error(`Session "${options.sessionId}" was not found.`);
    }

    const lab = this.#repository.getLab(session.labId);
    if (lab === null) {
      throw new Error(`Lab "${session.labId}" was not found.`);
    }

    const events = this.#repository.listEvents(session.id);
    const annotations = this.#repository.listAnnotations(session.id);

    const drift = analyzeDrift({
      sessionId: session.id,
      lab,
      events,
      workingDir: null,
    });

    const source = this.#buildSource({ session, lab, events, annotations, drift });

    // The reflection is asked for first, so that the verification pass can
    // check it along with everything else.
    const learned = await this.#writeLearnedSection({
      source,
      aiAllowed: options.aiAllowed ?? true,
    });

    const document = buildReport({
      source,
      learned,
      ...(options.now === undefined ? {} : { now: options.now }),
    });

    const verification = this.#verify(document, events);

    // The document is pruned before it is rendered, so the structured
    // claims and the rendered text agree. A command the log does not
    // support is removed from the step it was in; a command the AI invented
    // is removed from the reflection.
    const verifiedDocument = pruneDocument(document, verification);
    verifiedDocument.verification = verification;

    const markdown = renderMarkdown({ document: verifiedDocument, verification });

    const html = renderHtml({
      document: verifiedDocument,
      verificationNote: verificationNote(verification),
    });

    let pdf: Buffer | undefined;
    if (options.includePdf === true && options.pdfPath !== undefined) {
      await renderPdf({
        html,
        outputPath: options.pdfPath,
        ...(options.chromePath === undefined ? {} : { chromePath: options.chromePath }),
      });
      const { readFile } = await import('node:fs/promises');
      pdf = await readFile(options.pdfPath);
    }

    this.#repository.upsertReportDocument({
      sessionId: session.id,
      document: verifiedDocument,
      markdown,
      verificationPassed: verification.passed,
      generatedAt: verifiedDocument.generatedAt,
      pdf: pdf ?? null,
    });

    return {
      document: verifiedDocument,
      markdown,
      html,
      ...(pdf === undefined ? {} : { pdf }),
      verificationPassed: verification.passed,
    };
  }

  /**
   * Runs the verification pass over the report.
   *
   * The structured claims are checked against the log field by field, and
   * the AI's reflection is checked by extracting its commands and numbers.
   */
  #verify(
    document: ReportDocument,
    events: Parameters<typeof analyzeDrift>[0]['events'],
  ): ReportDocument['verification'] {
    return verifyDocument(document, events);
  }

  /**
   * Builds the source the report is assembled from.
   *
   * The hard part here is attributing commands to steps. Drift analysis
   * already matched each command to a step, so that mapping is reused rather
   * than guessed at again.
   */
  #buildSource(input: {
    session: NonNullable<ReturnType<LabRepository['getSession']>>;
    lab: NonNullable<ReturnType<LabRepository['getLab']>>;
    events: ReturnType<LabRepository['listEvents']>;
    annotations: ReturnType<LabRepository['listAnnotations']>;
    drift: DriftAnalysis;
  }): ReportSource {
    const { session, lab, events, annotations, drift } = input;

    // Which step each command sequence number belongs to.
    const stepCommands: Record<string, number[]> = {};
    for (const step of lab.steps) {
      stepCommands[step.id] = [];
    }

    // The drift analysis matched commands to steps by their normalized form.
    // The same normalization maps them back to the raw event sequence
    // numbers, so the report can point at exact events.
    const commands = collectRawCommands(events);

    for (const driftStep of drift.steps) {
      const matched = new Set(driftStep.matchedCommands);
      const seqs = commands
        .filter((command) => matched.has(normalizeForMatch(command.command)))
        .map((command) => command.seq);
      stepCommands[driftStep.stepId] = seqs;
    }

    // A step's duration is the span from its first command to its last.
    const stepDurations: Record<string, number> = {};
    for (const step of lab.steps) {
      const seqs = stepCommands[step.id] ?? [];
      if (seqs.length === 0) continue;

      const ordered = [...seqs].sort((left, right) => left - right);
      const first = events.find((event) => event.seq === ordered[0]);
      const last = events.find((event) => event.seq === ordered[ordered.length - 1]);
      if (first === undefined || last === undefined) continue;

      const duration = Date.parse(last.timestamp) - Date.parse(first.timestamp);
      if (Number.isNaN(duration)) continue;

      stepDurations[step.id] = Math.max(0, duration);
    }

    // The step outcomes come from the drift analysis, which is mechanical.
    const stepOutcomes: Record<string, StepOutcome> = {};
    for (const step of lab.steps) {
      const driftStep = drift.steps.find((candidate) => candidate.stepId === step.id);
      stepOutcomes[step.id] = toOutcome(driftStep?.status ?? null);
    }

    return {
      session,
      lab,
      events,
      annotations,
      stepCommands,
      stepDurations,
      stepOutcomes,
      aiSummary: null,
      drift: {
        progressPercent: drift.progressPercent,
        firstDivergence:
          drift.firstDivergence === null
            ? null
            : {
                expectedCommand: drift.firstDivergence.expectedCommand,
                actualCommand: drift.firstDivergence.actualCommand,
                stepTitle: drift.firstDivergence.stepTitle,
              },
        detours: [...drift.detours],
        alignmentScore: drift.alignmentScore,
      },
    };
  }

  /**
   * Asks the model for the reflection.
   *
   * A failure is not an error: the report simply has no reflection, and
   * says so. A student without a reflection is better served than a student
   * waiting for one.
   */
  async #writeLearnedSection(input: {
    source: ReportSource;
    aiAllowed: boolean;
  }): Promise<LearnedSection> {
    if (!input.aiAllowed) {
      return {
        text: '',
        writtenByAi: false,
        verified: true,
        reason: 'This session was recorded with AI assistance turned off.',
      };
    }

    if (!this.#ai.enabled) {
      return {
        text: '',
        writtenByAi: false,
        verified: true,
        reason: 'The AI integration is not configured, so no reflection was written.',
      };
    }

    try {
      const result = await this.#ai.run({
        task: 'learned_reflection',
        schema: learnedReflectionSchema,
        system: this.#ai.prompts.system({ task: 'learned_reflection' }),
        user: buildLearnedPrompt(input.source),
      });

      return {
        text: result.data.text,
        writtenByAi: true,
        verified: true,
        reason: '',
      };
    } catch (error) {
      return {
        text: '',
        writtenByAi: false,
        verified: true,
        reason: `The reflection could not be written: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}

/**
 * Builds the prompt the model sees for the reflection.
 *
 * Only the commands, their outcomes and the step structure are included. The
 * raw output is left out: the model is writing a reflection, not a
 * transcript, and a transcript in the prompt is a transcript the model might
 * quote.
 */
export function buildLearnedPrompt(source: ReportSource): string {
  const lines: string[] = [];

  const allCommands = collectRawCommands(source.events);
  const attributed = new Set<number>();
  for (const seqs of Object.values(source.stepCommands)) {
    for (const seq of seqs) attributed.add(seq);
  }

  lines.push(`Lab: ${source.lab.title}`);
  lines.push(`Goal: ${source.lab.description}`);
  lines.push('');

  lines.push('The steps of the lab and what the student did in each:');
  for (const [index, step] of source.lab.steps.entries()) {
    const seqs = source.stepCommands[step.id] ?? [];
    const commands = allCommands
      .filter((command) => seqs.includes(command.seq))
      .map((command) => {
        const outcome = command.exitCode === null ? '' : ` (exit ${command.exitCode})`;
        return `  ${command.command}${outcome}`;
      });

    lines.push(`Step ${index + 1}: ${step.title}`);
    if (commands.length === 0) {
      lines.push('  (no commands were run for this step)');
    } else {
      lines.push(...commands);
    }
  }
  lines.push('');

  // Commands that belong to no step still happened. A detour is part of the
  // session, and the reflection has to be able to talk about it.
  const unattributed = allCommands.filter((command) => !attributed.has(command.seq));
  if (unattributed.length > 0) {
    lines.push('Other commands the student ran, outside the steps of the lab:');
    for (const command of unattributed) {
      const outcome = command.exitCode === null ? '' : ` (exit ${command.exitCode})`;
      lines.push(`  ${command.command}${outcome}`);
    }
    lines.push('');
  }

  const failures = allCommands.filter(
    (command) => command.exitCode !== null && command.exitCode !== 0,
  );
  if (failures.length > 0) {
    lines.push('Commands that failed:');
    for (const failure of failures) {
      lines.push(`  ${failure.command} (exit ${failure.exitCode})`);
    }
    lines.push('');
  }

  const drift = source.drift;
  if (
    drift !== undefined &&
    drift.firstDivergence !== null &&
    drift.firstDivergence !== undefined
  ) {
    lines.push('The first point where the session left the reference solution:');
    lines.push(`  expected: ${drift.firstDivergence.expectedCommand ?? '(nothing)'}`);
    lines.push(`  ran: ${drift.firstDivergence.actualCommand ?? '(nothing)'}`);
    lines.push('');
  }

  lines.push(`Progress through the lab: ${drift?.progressPercent ?? 0}%.`);
  lines.push('');
  lines.push('Write the "What I learned" section.');

  return lines.join('\n').trim();
}

/** A raw command from the log, with its exit code. */
interface RawCommand {
  readonly seq: number;
  readonly command: string;
  readonly exitCode: number | null;
}

/** The commands in a log, with their exit codes. */
function collectRawCommands(
  events: readonly {
    seq: number;
    timestamp: string;
    payload: { kind: string; [key: string]: unknown };
  }[],
): RawCommand[] {
  const ordered = [...events].sort((left, right) => left.seq - right.seq);
  const commands: RawCommand[] = [];

  for (const event of ordered) {
    if (event.payload.kind === 'command') {
      commands.push({
        seq: event.seq,
        command: event.payload.command as string,
        exitCode: null,
      });
      continue;
    }

    if (event.payload.kind === 'exit') {
      // The exit belongs to the command that came before it.
      const last = commands[commands.length - 1];
      if (last !== undefined && last.exitCode === null) {
        commands[commands.length - 1] = {
          ...last,
          exitCode: event.payload.exitCode as number,
        };
      }
    }
  }

  return commands;
}

/**
 * The form a command takes when compared to a reference command.
 *
 * This mirrors the normalization the drift analysis uses, so that the
 * commands it matched are the commands the report attributes to the step.
 */
function normalizeForMatch(command: string): string {
  return command.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** A drift status as a report outcome. */
function toOutcome(status: string | null): StepOutcome {
  switch (status) {
    case 'completed':
      return 'completed';
    case 'diverged':
      return 'partial';
    case 'out_of_order':
      return 'partial';
    case 'skipped':
      return 'not_attempted';
    default:
      return 'not_attempted';
  }
}

/** The note that appears at the foot of the PDF. */
export function verificationNote(verification: ReportDocument['verification']): string {
  if (verification.issues.length === 0) {
    return `Verified against the session log: ${verification.verifiedCommandCount} of ${verification.commandCount} commands and ${verification.verifiedNumberCount} of ${verification.numberCount} numbers confirmed.`;
  }

  const dropped = verification.issues.filter((issue) => issue.action === 'dropped').length;
  const flagged = verification.issues.filter((issue) => issue.action === 'flagged').length;

  return `Verified against the session log: ${dropped} unsupported claim${dropped === 1 ? '' : 's'} dropped, ${flagged} flagged, ${verification.verifiedCommandCount} of ${verification.commandCount} commands confirmed.`;
}
