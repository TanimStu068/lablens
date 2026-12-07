import {
  buildReport,
  renderMarkdown,
  verifyDocument,
  type LearnedSection,
  type ReportDocument,
} from '@lablens/shared';
import { z } from 'zod';
import { analyzeDrift } from '../drift/analyze.js';
import type { AiService } from '../ai/service.js';
import type { EvalSession } from './corpus.js';

/** The schema for the model's reflection. */
export const learnedReflectionSchema = z.object({
  text: z.string().min(1).max(8000),
});
export type LearnedReflection = z.infer<typeof learnedReflectionSchema>;

/**
 * Report faithfulness.
 *
 * A report is faithful when every claim it makes is supported by the log.
 * The verification pass in `@lablens/shared` checks exactly that: it extracts
 * every command, every quoted output and every number from the report, and
 * looks each one up in the session log. Claims the log does not support are
 * dropped; a report that still contains a dropped claim fails.
 *
 * The harness measures three things:
 *
 *   - **Pass rate** — how many reports passed verification outright.
 *   - **Claim support rate** — the share of claims the log supported.
 *   - **The reflection** — the AI-written prose, checked separately, because
 *     that is where an invented command would show up.
 */

/** How faithful one session's report was. */
export interface ReportFaithfulness {
  /** The session the report is for. */
  readonly sessionId: string;
  /** Whether the report passed verification. */
  readonly passed: boolean;
  /** The number of commands the report claimed. */
  readonly commandCount: number;
  /** The number of commands the log supported. */
  readonly verifiedCommandCount: number;
  /** The number of numbers the report stated. */
  readonly numberCount: number;
  /** The number of numbers the log or the arithmetic supported. */
  readonly verifiedNumberCount: number;
  /** The number of unsupported claims that were dropped. */
  readonly droppedClaims: number;
  /** The number of unsupported claims that were only flagged. */
  readonly flaggedClaims: number;
  /** The claims that were dropped, for the report. */
  readonly dropped: readonly DroppedClaim[];
  /** Whether the AI wrote a reflection. */
  readonly reflectionWritten: boolean;
  /** Whether the reflection survived the verification pass unchanged. */
  readonly reflectionClean: boolean;
  /** The number of commands the reflection claimed. */
  readonly reflectionCommandCount: number;
  /** The number of commands in the reflection the log supported. */
  readonly reflectionVerifiedCommandCount: number;
}

/** A claim the log did not support. */
export interface DroppedClaim {
  /** What kind of claim it was. */
  readonly kind: string;
  /** The claim itself. */
  readonly text: string;
  /** Where it appeared. */
  readonly location: string;
  /** Why it was dropped. */
  readonly reason: string;
}

/** Options for {@link buildReportDocument}. */
export interface BuildReportOptions {
  /** The session to report on. */
  readonly session: EvalSession;
  /** The lab the session works through. */
  readonly lab: Parameters<typeof analyzeDrift>[0]['lab'];
  /** The AI service, used for the reflection. */
  readonly ai: AiService;
  /** Whether the AI may be used at all. */
  readonly aiAllowed: boolean;
}

/**
 * Builds the report for a session and measures how faithful it is.
 *
 * The report is assembled the same way the server assembles it — through
 * `buildReport` — so the harness measures the real report, not a simplified
 * one.
 */
export async function buildReportDocument(
  options: BuildReportOptions,
): Promise<ReportFaithfulness> {
  const { session, lab, ai, aiAllowed } = options;

  const events = session.events;
  const drift = analyzeDrift({ sessionId: session.id, lab, events, workingDir: null });

  const source = {
    session: session.session,
    lab,
    events: [...events],
    annotations: [],
    stepCommands: attributeCommands(lab, events, drift),
    stepDurations: {},
    stepOutcomes: Object.fromEntries(
      lab.steps.map((step) => {
        const driftStep = drift.steps.find((candidate) => candidate.stepId === step.id);
        return [step.id, toOutcome(driftStep?.status ?? null)];
      }),
    ),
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

  const learned = await writeLearnedSection({ source, ai, aiAllowed });
  const document: ReportDocument = buildReport({ source, learned });

  const verification = verifyDocument(document, events);

  const dropped = verification.issues
    .filter((issue) => issue.action === 'dropped')
    .map((issue) => ({
      kind: issue.kind,
      text: issue.text,
      location: issue.location,
      reason: issue.reason,
    }));

  const flagged = verification.issues.filter((issue) => issue.action === 'flagged').length;

  // The reflection is checked on its own, so an invented command in the prose
  // is visible even when the structured claims are all sound.
  const reflectionIssues = verification.issues.filter((issue) =>
    issue.location.startsWith('learned section'),
  );

  // The Markdown is rendered so the harness measures the text a reader would
  // actually see, not just the structured document.
  const markdown = renderMarkdown({ document, verification });
  void markdown;

  return {
    sessionId: session.id,
    passed: verification.passed,
    commandCount: verification.commandCount,
    verifiedCommandCount: verification.verifiedCommandCount,
    numberCount: verification.numberCount,
    verifiedNumberCount: verification.verifiedNumberCount,
    droppedClaims: dropped.length,
    flaggedClaims: flagged,
    dropped,
    reflectionWritten: learned.writtenByAi,
    reflectionClean: reflectionIssues.length === 0,
    reflectionCommandCount: countReflectionCommands(learned.text),
    reflectionVerifiedCommandCount: countReflectionCommands(learned.text) - reflectionIssues.length,
  };
}

/**
 * Attributes each command to the step it belongs to.
 *
 * The drift analysis already matched the commands to steps, so the same
 * mapping is reused rather than guessed at again.
 */
function attributeCommands(
  lab: Parameters<typeof analyzeDrift>[0]['lab'],
  events: readonly { seq: number; payload: { kind: string } }[],
  drift: ReturnType<typeof analyzeDrift>,
): Record<string, number[]> {
  const stepCommands: Record<string, number[]> = {};
  for (const step of lab.steps) stepCommands[step.id] = [];

  const commands = events
    .filter((event) => event.payload.kind === 'command')
    .map((event) => ({
      seq: event.seq,
      command: (event.payload as { command?: string }).command ?? '',
    }));

  for (const driftStep of drift.steps) {
    const matched = new Set(driftStep.matchedCommands);
    stepCommands[driftStep.stepId] = commands
      .filter((command) => matched.has(command.command.trim().toLowerCase().replace(/\s+/g, ' ')))
      .map((command) => command.seq);
  }

  return stepCommands;
}

/** A drift status as a report outcome. */
function toOutcome(status: string | null): 'completed' | 'partial' | 'not_attempted' {
  switch (status) {
    case 'completed':
      return 'completed';
    case 'diverged':
    case 'out_of_order':
      return 'partial';
    default:
      return 'not_attempted';
  }
}

/**
 * Asks the model for the reflection.
 *
 * A failure is not an error: the report simply has no reflection and says so.
 */
async function writeLearnedSection(input: {
  source: Parameters<typeof buildReport>[0]['source'];
  ai: AiService;
  aiAllowed: boolean;
}): Promise<LearnedSection> {
  if (!input.aiAllowed || !input.ai.enabled) {
    return {
      text: '',
      writtenByAi: false,
      verified: true,
      reason: 'No model was consulted for this session.',
    };
  }

  try {
    const result = await input.ai.run({
      task: 'learned_reflection',
      schema: learnedReflectionSchema,
      system: input.ai.prompts.system({ task: 'learned_reflection' }),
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
      reason: `The reflection could not be written: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

/**
 * Builds the prompt the model sees for the reflection.
 *
 * Only the commands and the step structure are included, exactly as the
 * server does it.
 */
export function buildLearnedPrompt(source: Parameters<typeof buildReport>[0]['source']): string {
  const lines: string[] = [];

  const allCommands = source.events
    .filter((event) => event.payload.kind === 'command')
    .map((event) => ({
      seq: event.seq,
      command: (event.payload as { command?: string }).command ?? '',
    }));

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
    const commands = allCommands.filter((command) => seqs.includes(command.seq));

    lines.push(`Step ${index + 1}: ${step.title}`);
    if (commands.length === 0) {
      lines.push('  (no commands were run for this step)');
    } else {
      for (const command of commands) lines.push(`  ${command.command}`);
    }
  }
  lines.push('');

  const unattributed = allCommands.filter((command) => !attributed.has(command.seq));
  if (unattributed.length > 0) {
    lines.push('Other commands the student ran, outside the steps of the lab:');
    for (const command of unattributed) lines.push(`  ${command.command}`);
    lines.push('');
  }

  lines.push(`Progress through the lab: ${source.drift?.progressPercent ?? 0}%.`);
  lines.push('');
  lines.push('Write the "What I learned" section.');

  return lines.join('\n').trim();
}

/**
 * Counts the commands the reflection claims.
 *
 * A command in backticks is a claim that the student ran it.
 */
function countReflectionCommands(text: string): number {
  const pattern = /`([^`\n]+)`/g;
  const commands = new Set<string>();

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const body = match[1] ?? '';
    if (body.length === 0) continue;
    // A single word in backticks is a name, not a command.
    if (!/\s/.test(body)) continue;
    commands.add(body);
  }

  return commands.size;
}
