import type { Event, Lab } from '@lablens/shared';
import type { AiService } from '../ai/service.js';
import {
  analyzeDrift,
  driftExplanationSchema,
  type DriftAnalysis,
  type DriftExplanation,
} from './analyze.js';

/**
 * The drift service.
 *
 * The mechanical analysis — alignment, per-step status, progress, safety — is
 * done without a model. The model is asked for one thing only: a plain-English
 * explanation of what the student did differently and what to do next.
 *
 * That split matters. The mechanical part is deterministic and testable; the
 * model's part is a nicer way of saying something the analysis already knows.
 * When the AI is unavailable the analysis still works, and the explanation
 * falls back to the mechanical description.
 */

/** Options for {@link DriftService.analyze}. */
export interface DriftAnalysisRequest {
  /** The session being analysed. */
  readonly sessionId: string;
  /** The lab the session is working through. */
  readonly lab: Lab;
  /** The session's events, in sequence order. */
  readonly events: readonly Event[];
  /** The working directory the student was in. */
  readonly workingDir?: string | null;
  /**
   * Whether a model may be consulted.
   *
   * A session recorded with `--no-ai` never reaches a model. The mechanical
   * analysis still runs — it involves no model — so the drift findings are
   * the same; only the written explanation is left out.
   */
  readonly aiAllowed?: boolean;
}

/** The result of an analysis. */
export interface DriftAnalysisResult {
  /** The analysis. */
  readonly analysis: DriftAnalysis;
  /** The model's explanation, or `null` when the model was not used. */
  readonly explanation: DriftExplanation | null;
  /** Whether the model was consulted. */
  readonly modelUsed: boolean;
}

export class DriftService {
  readonly #ai: AiService;

  constructor(ai: AiService) {
    this.#ai = ai;
  }

  /** Whether the service can ask a model for an explanation. */
  get enabled(): boolean {
    return this.#ai.enabled;
  }

  /**
   * Analyses a session for drift.
   *
   * The explanation is best-effort: a model failure never loses the analysis,
   * it only means the mechanical explanation is used instead.
   */
  async analyze(request: DriftAnalysisRequest): Promise<DriftAnalysisResult> {
    const explanation = await this.#explain(request);

    const analysis = analyzeDrift({
      sessionId: request.sessionId,
      lab: request.lab,
      events: request.events,
      explanation,
      workingDir: request.workingDir ?? null,
    });

    return {
      analysis,
      explanation,
      modelUsed: explanation !== null,
    };
  }

  /**
   * Asks the cheap model to explain the drift.
   *
   * The prompt carries the lab's goal, the per-step comparison, the first
   * divergence, and the unsafe actions — but not the raw command transcript,
   * which would crowd out the question.
   */
  async #explain(request: DriftAnalysisRequest): Promise<DriftExplanation | null> {
    if (!this.#ai.enabled) return null;
    if (!(request.aiAllowed ?? true)) return null;

    // The mechanical analysis is needed first, to know *what* to explain.
    const mechanical = analyzeDrift({
      sessionId: request.sessionId,
      lab: request.lab,
      events: request.events,
      workingDir: request.workingDir ?? null,
    });

    try {
      const result = await this.#ai.run({
        task: 'drift_analysis',
        schema: driftExplanationSchema,
        system: this.#ai.prompts.system({ task: 'drift_analysis' }),
        user: buildDriftPrompt(request, mechanical),
      });

      return result.data;
    } catch {
      // A model failure must not lose the analysis.
      return null;
    }
  }
}

/**
 * Builds the prompt the model sees.
 *
 * The rendering is compact on purpose: the per-step table is the important
 * part, and a wall of transcript would crowd it out.
 */
export function buildDriftPrompt(request: DriftAnalysisRequest, analysis: DriftAnalysis): string {
  const lines: string[] = [];

  lines.push(`Lab: ${request.lab.title}`);
  lines.push(`Goal: ${request.lab.description}`);
  lines.push('');

  lines.push('How the session compares to the reference solution:');
  for (const step of analysis.steps) {
    lines.push(`- Step ${step.stepIndex + 1} (${step.stepTitle}): ${step.status}`);
    if (step.status !== 'completed' && step.referenceCommands.length > 0) {
      lines.push(`    expected: ${step.referenceCommands.join(' ; ')}`);
    }
    if (step.matchedCommands.length > 0) {
      lines.push(`    ran: ${step.matchedCommands.join(' ; ')}`);
    }
  }
  lines.push('');

  if (analysis.firstDivergence !== null) {
    lines.push('The first point where the session left the reference solution:');
    lines.push(
      `  expected: ${analysis.firstDivergence.expectedCommand ?? '(nothing — the step was skipped)'}`,
    );
    lines.push(`  ran: ${analysis.firstDivergence.actualCommand ?? '(nothing)'}`);
    if (analysis.firstDivergence.stepTitle !== null) {
      lines.push(`  in step: ${analysis.firstDivergence.stepTitle}`);
    }
    lines.push('');
  } else {
    lines.push('The session followed the reference solution throughout.');
    lines.push('');
  }

  if (analysis.unsafeActions.length > 0) {
    lines.push('Unsafe actions detected:');
    for (const action of analysis.unsafeActions) {
      lines.push(`- [${action.severity}] ${action.message}`);
      lines.push(`  command: ${action.command}`);
    }
    lines.push('');
  }

  lines.push(`Progress through the lab: ${analysis.progressPercent}%.`);
  lines.push('');
  lines.push('Explain what the student did differently and what they should do next.');

  return lines.join('\n').trim();
}
