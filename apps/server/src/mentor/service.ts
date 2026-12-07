import { z } from 'zod';
import { eventSchema, type Annotation, type Event, type Lab } from '@lablens/shared';
import type { AiService } from '../ai/service.js';
import { MentorEngine, type MentorResult } from './engine.js';
import { HintLadder } from './hint-ladder.js';

/**
 * The mentor service.
 *
 * The engine itself is stateless apart from the hint ladder, and the ladder
 * must be *per session*: two students working on the same lab are stuck on
 * their own problems, and one student's three failed attempts must not
 * escalate the other student's hints.
 *
 * The service owns one ladder per session and creates an engine per session
 * that needs one. Ladders are dropped when a session ends, so a long-lived
 * server does not accumulate state for sessions that are long gone.
 */

/** Options for {@link MentorService}. */
export interface MentorServiceOptions {
  /** The AI service used for classification, root cause and hints. */
  ai: AiService;
  /** Injectable id generator, so annotation ids are predictable in tests. */
  generateId?: () => string;
  /** Injectable clock. */
  now?: () => number;
}

/** A mentor run for one event. */
export interface MentorRun {
  /** The result of the mentor's decision. */
  result: MentorResult;
  /** The annotation to persist, when the mentor intervened. */
  annotation: Annotation | null;
}

export class MentorService {
  readonly #ai: AiService;
  readonly #generateId: () => string;
  readonly #now: () => number;
  readonly #ladders = new Map<string, HintLadder>();

  constructor(options: MentorServiceOptions) {
    this.#ai = options.ai;
    this.#generateId = options.generateId ?? (() => randomId());
    this.#now = options.now ?? (() => Date.now());
  }

  /** Whether the mentor can run — it needs a configured AI service. */
  get enabled(): boolean {
    return this.#ai.enabled;
  }

  /** How many sessions currently have a hint ladder. */
  get trackedSessionCount(): number {
    return this.#ladders.size;
  }

  /** The ladder for a session, created on first use. */
  ladderFor(sessionId: string): HintLadder {
    const existing = this.#ladders.get(sessionId);
    if (existing !== undefined) return existing;

    const ladder = new HintLadder();
    this.#ladders.set(sessionId, ladder);
    return ladder;
  }

  /** Forgets the ladder for a session. */
  forget(sessionId: string): void {
    this.#ladders.delete(sessionId);
  }

  /** Forgets every ladder. */
  reset(): void {
    this.#ladders.clear();
  }

  /**
   * Runs the mentor over one event.
   *
   * The event must be a failure; anything else returns `null` without a model
   * call, so the common case costs nothing.
   */
  async consider(options: {
    sessionId: string;
    lab: Lab;
    events: readonly Event[];
    event: Event;
    explicitRequest?: boolean;
    aiAllowed?: boolean;
  }): Promise<MentorRun | null> {
    if (!this.#ai.enabled) return null;

    const engine = new MentorEngine({
      ai: this.#ai,
      ladder: this.ladderFor(options.sessionId),
      generateId: this.#generateId,
      now: this.#now,
    });

    const result = await engine.consider({
      lab: options.lab,
      events: options.events,
      event: options.event,
      now: this.#now(),
      ...(options.explicitRequest === undefined
        ? {}
        : { explicitRequest: options.explicitRequest }),
      ...(options.aiAllowed === undefined ? {} : { aiAllowed: options.aiAllowed }),
    });

    return { result, annotation: result.annotation };
  }
}

/** Generates a random id for annotations. */
function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

/**
 * A zod schema for the mentor's HTTP request body.
 *
 * The request asks the mentor for help on a session. `explicitRequest` is what
 * unlocks the next rung of the hint ladder.
 */
export const mentorHintRequestSchema = z.object({
  /** A question from the student. */
  question: z.string().min(1).max(10_000).optional(),
  /** Whether the student is explicitly asking for a higher hint level. */
  explicitRequest: z.boolean().default(false),
});
export type MentorHintRequest = z.infer<typeof mentorHintRequestSchema>;

/** Re-exported so the routes do not need to import the domain directly. */
export { eventSchema };
