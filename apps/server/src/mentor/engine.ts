import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  annotationSchema,
  type Annotation,
  type Event,
  type Lab,
  type Severity,
} from '@lablens/shared';
import type { AiService } from '../ai/service.js';
import {
  buildContext,
  renderContext,
  renderRootCauseContext,
  type MentorContext,
} from './context.js';
import {
  errorSignature,
  HintLadder,
  HINT_LEVEL_NUMBER,
  levelNameFor,
  type EscalationReason,
  type HintLevelName,
} from './hint-ladder.js';
import {
  failureClassificationSchema,
  mentorHintSchema,
  rootCauseAnalysisSchema,
  type FailureClassification,
  type MentorHint,
  type RootCauseAnalysis,
} from './schemas.js';
import { isUnclassified, triage, type TriageResult } from './triage.js';

/**
 * The Mentor engine.
 *
 * When a command fails, the mentor decides whether to intervene and what to
 * say. The pipeline has two stages, deliberately ordered by cost:
 *
 *   1. **Triage** — cheap rules first (no model at all), then a cheap
 *      classification on `puku-2.7` when the rules are not decisive.
 *   2. **Root cause** — the expensive model `opus-4.8` is used *only* when a
 *      failure repeats or the rules could not classify it.
 *
 * The hint ladder governs what may be said, and the lab context decides how
 * it is phrased. The result is stored as an annotation and pushed over the
 * WebSocket.
 */

/** Why the mentor decided to intervene, or not. */
export type MentorDecision =
  /** The command succeeded, or no failure was detected. */
  | 'no_failure'
  /** The command failed but is not a mistake worth annotating. */
  | 'not_a_mistake'
  /** The mentor produced a hint. */
  | 'hint'
  /** The mentor produced a root-cause analysis. */
  | 'root_cause';

/** The outcome of one mentor run. */
export interface MentorResult {
  /** What the mentor decided to do. */
  decision: MentorDecision;
  /** The triage result, when triage ran. */
  triage: TriageResult | null;
  /** The classification, when the classifier ran. */
  classification: FailureClassification | null;
  /** The root-cause analysis, when the expensive model ran. */
  rootCause: RootCauseAnalysis | null;
  /** The hint that was released, when one was. */
  hint: MentorHint | null;
  /** The level that was released. */
  hintLevel: number | null;
  /** Why that level was released. */
  escalationReason: EscalationReason | null;
  /** The annotation to persist, when the mentor intervened. */
  annotation: Annotation | null;
}

/** Options for {@link MentorEngine.consider}. */
export interface MentorOptions {
  /** The lab the student is working through. */
  lab: Lab;
  /** The session's events, in sequence order. */
  events: readonly Event[];
  /** The event that triggered this run. */
  event: Event;
  /** The current time, in milliseconds since the epoch. */
  now?: number;
  /** Whether the student explicitly asked for more help. */
  explicitRequest?: boolean;
  /** The step the student is on, when known. */
  step?: MentorContext['step'];
  /**
   * Whether a model may be consulted.
   *
   * A session recorded with `--no-ai` never reaches a model. The
   * rule-based triage still runs — it involves no model — so the student
   * still gets the mechanical findings, just without a written hint.
   */
  aiAllowed?: boolean;
}

/** Dependencies for {@link MentorEngine}. */
export interface MentorEngineDeps {
  /** The AI service used for classification and hints. */
  ai: AiService;
  /** The hint ladder. One per session. */
  ladder?: HintLadder;
  /** Injectable id generator, so annotation ids are predictable in tests. */
  generateId?: () => string;
  /** Injectable clock. */
  now?: () => number;
}

export class MentorEngine {
  readonly #ai: AiService;
  readonly #ladder: HintLadder;
  readonly #generateId: () => string;
  readonly #now: () => number;

  constructor(deps: MentorEngineDeps) {
    this.#ai = deps.ai;
    this.#ladder = deps.ladder ?? new HintLadder();
    this.#generateId = deps.generateId ?? (() => randomUUID());
    this.#now = deps.now ?? (() => Date.now());
  }

  /** The hint ladder this engine uses. */
  get ladder(): HintLadder {
    return this.#ladder;
  }

  /**
   * Decides whether to intervene on an event, and produces what to say.
   *
   * The pipeline is skipped entirely when the event is not a failure, so the
   * common case — a command that worked — costs nothing.
   */
  async consider(options: MentorOptions): Promise<MentorResult> {
    const now = options.now ?? this.#now();

    // -- Stage 0: is this a failure at all? ---------------------------------
    const triageResult = triage(options.event);
    if (!triageResult.isFailure) {
      return {
        decision: 'no_failure',
        triage: triageResult,
        classification: null,
        rootCause: null,
        hint: null,
        hintLevel: null,
        escalationReason: null,
        annotation: null,
      };
    }

    const context = buildContext({
      lab: options.lab,
      events: options.events,
      ...(options.step === undefined ? {} : { step: options.step }),
    });

    // Whether a model may be consulted at all. A session recorded with
    // `--no-ai` still gets its rule-based triage; it just never reaches a
    // model.
    const aiAllowed = options.aiAllowed ?? true;

    // -- Stage 1: cheap classification --------------------------------------
    const classification = await this.#classify(triageResult, context, aiAllowed);

    if (!classification.isMistake) {
      return {
        decision: 'not_a_mistake',
        triage: triageResult,
        classification,
        rootCause: null,
        hint: null,
        hintLevel: null,
        escalationReason: null,
        annotation: null,
      };
    }

    // -- Stage 2: the expensive model, only when it is warranted -------------
    const signature = errorSignature(triageResult.category, triageResult.evidence);
    const { decision: ladderDecision } = this.#ladder.record(
      signature,
      now,
      options.explicitRequest ?? false,
    );

    const needsRootCause =
      isUnclassified(triageResult.category) ||
      ladderDecision.reason === 'repeat_threshold' ||
      ladderDecision.reason === 'time_threshold';

    const rootCause = needsRootCause
      ? await this.#analyzeRootCause(context, triageResult, aiAllowed)
      : null;

    // -- Stage 3: the hint, at the level the student has earned --------------
    const hint = await this.#writeHint(
      ladderDecision.level,
      classification,
      rootCause,
      context,
      triageResult,
      aiAllowed,
    );

    const annotation = this.#toAnnotation(
      options.event,
      hint,
      ladderDecision.level,
      classification,
    );

    return {
      decision: rootCause === null ? 'hint' : 'root_cause',
      triage: triageResult,
      classification,
      rootCause,
      hint,
      hintLevel: ladderDecision.level,
      escalationReason: ladderDecision.reason,
      annotation,
    };
  }

  /**
   * Classifies a failure.
   *
   * A confident rule match is trusted without a model call — that is the
   * whole point of doing the rules first. Everything else goes to the cheap
   * classifier.
   */
  async #classify(
    triageResult: TriageResult,
    context: MentorContext,
    aiAllowed: boolean,
  ): Promise<FailureClassification> {
    // A rule that is certain about the category does not need a second
    // opinion: the category *is* the classification.
    if (triageResult.confidence === 'certain' && triageResult.ruleId !== null) {
      return {
        isMistake: true,
        category: triageResult.category,
        severity: severityFor(triageResult.category),
        confidence: 0.95,
        message: triageResult.summary,
      };
    }

    if (!this.#ai.enabled || !aiAllowed) {
      // Without an AI service the rules are all there is. A likely match is
      // still worth acting on; an unknown one is not. The same applies when
      // the student recorded the session with `--no-ai`.
      return {
        isMistake: triageResult.category !== 'unknown',
        category: triageResult.category,
        severity: severityFor(triageResult.category),
        confidence: triageResult.confidence === 'likely' ? 0.7 : 0.3,
        message: triageResult.summary,
      };
    }

    const result = await this.#ai.run({
      task: 'classify_event',
      schema: failureClassificationSchema,
      system: this.#ai.prompts.system({ task: 'classify_event' }),
      user: [
        renderContext(context),
        '',
        'The failure:',
        triageResult.evidence,
        '',
        `Rule-based triage guessed "${triageResult.category}" (${triageResult.confidence}).`,
        'Decide whether this is a genuine mistake by the student, and what kind.',
      ].join('\n'),
    });

    return result.data;
  }

  /**
   * Runs root-cause analysis with the expensive model.
   *
   * This is the only place `opus-4.8` is used, and only when the rules
   * could not classify the failure or the student has hit it repeatedly.
   */
  async #analyzeRootCause(
    context: MentorContext,
    triageResult: TriageResult,
    aiAllowed: boolean,
  ): Promise<RootCauseAnalysis | null> {
    if (!this.#ai.enabled || !aiAllowed) return null;

    const result = await this.#ai.run({
      task: 'root_cause',
      schema: rootCauseAnalysisSchema,
      system: this.#ai.prompts.system({ task: 'root_cause' }),
      user: renderRootCauseContext(context, triageResult.evidence),
    });

    return result.data;
  }

  /**
   * Writes the hint at the released level.
   *
   * The prompt names the level explicitly and states what that level is
   * allowed to contain, because "give a hint" is ambiguous in a way that
   * "give a level 1 hint: a question that makes the student think" is not.
   */
  async #writeHint(
    level: number,
    classification: FailureClassification,
    rootCause: RootCauseAnalysis | null,
    context: MentorContext,
    triageResult: TriageResult,
    aiAllowed: boolean,
  ): Promise<MentorHint> {
    const levelName = levelNameFor(level);

    if (!this.#ai.enabled || !aiAllowed) {
      return {
        level: levelName,
        message: classification.message,
        suggestedCommand: '',
      };
    }

    const result = await this.#ai.run({
      task: 'generate_hint',
      schema: mentorHintSchema,
      system: this.#ai.prompts.system({ task: 'generate_hint' }),
      user: [
        renderContext(context),
        '',
        'The failure:',
        triageResult.evidence,
        '',
        `The student has already been told: ${classification.message}`,
        ...(rootCause === null
          ? []
          : [
              '',
              `Root cause: ${rootCause.rootCause}`,
              `Fix: ${rootCause.suggestedFix.join('; ')}`,
            ]),
        '',
        `Write a level ${level} hint ("${levelName}").`,
        describeLevel(levelName),
        '',
        `The hint level is ${HINT_LEVEL_NUMBER[levelName]}.`,
      ].join('\n'),
    });

    return result.data;
  }

  /** Builds the annotation that records what the mentor said. */
  #toAnnotation(
    event: Event,
    hint: MentorHint,
    level: number,
    classification: FailureClassification,
  ): Annotation {
    return annotationSchema.parse({
      id: `mentor-${this.#generateId()}`,
      sessionId: event.sessionId,
      eventSeq: event.seq,
      kind: 'hint',
      severity: classification.severity,
      message: hint.message,
      hintLevel: level,
    });
  }
}

/**
 * Describes what a hint level is allowed to contain.
 *
 * These descriptions are the difference between a ladder that works and one
 * that does not: without them, a model asked for a "nudge" will happily
 * include the fix.
 */
export function describeLevel(level: HintLevelName): string {
  switch (level) {
    case 'nudge':
      return (
        'Ask a question that makes the student think. Do NOT reveal what to do, ' +
        'where to look, or why it fails.'
      );
    case 'pointer':
      return (
        'Point to where the student should look. Name the file, flag, or command ' +
        'to examine. Do NOT explain why it fails and do NOT give the fix.'
      );
    case 'explanation':
      return (
        'Explain why the failure happens. State the cause. Do NOT give the exact ' +
        'fix — the student should still have to work out the correction.'
      );
    case 'solution':
      return 'Give the exact fix, including the precise command or change to make.';
  }
}

/**
 * Maps a failure category to a severity.
 *
 * A missing command is trivial; a denied permission or an unparseable config
 * blocks the student outright.
 */
export function severityFor(category: string): Severity {
  switch (category) {
    case 'permission_denied':
    case 'syntax_error':
    case 'port_in_use':
      return 'high';
    case 'command_not_found':
    case 'wrong_directory':
    case 'file_not_found':
      return 'medium';
    case 'network':
      return 'low';
    default:
      return 'medium';
  }
}

/** A zod schema for the mentor's options, used by the routes. */
export const mentorRequestSchema = z.object({
  sessionId: z.string().min(1),
  question: z.string().min(1).max(10_000).optional(),
  explicitRequest: z.boolean().default(false),
});
export type MentorRequest = z.infer<typeof mentorRequestSchema>;
