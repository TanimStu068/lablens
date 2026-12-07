import { serverEventSchema, type Event, type Lab } from '@lablens/shared';
import type { LabRepository } from '../db/repository.js';
import type { BroadcastHub } from '../ws/hub.js';
import type { MentorService } from './service.js';

/**
 * Route-side wiring for the mentor.
 *
 * The mentor is a side effect of recording an event: the student's upload is
 * the request, and the mentor's advice is an extra. That distinction matters,
 * because a mentor that fails — no API key, a model timeout, a malformed
 * response — must never fail the upload. The student did the work; losing
 * their event because the tutor was offline would be the worst possible
 * outcome.
 *
 * So every failure in here is swallowed and reported as "no annotation", and
 * the events stay accepted.
 */

/** What {@link runMentor} needs in order to do its job. */
export interface MentorRunOptions {
  /** The session the events belong to. */
  sessionId: string;
  /** The lab the student is working through. */
  lab: Lab | null;
  /** The repository, used to read history and to persist annotations. */
  repository: LabRepository;
  /** The mentor service. */
  mentor: MentorService;
  /** The hub, used to push the annotation to the dashboard. */
  hub: BroadcastHub;
  /** The events that were just recorded. */
  inserted: readonly Event[];
  /** Whether the student explicitly asked for more help. */
  explicitRequest?: boolean;
  /**
   * Whether the session may be sent to an AI provider.
   *
   * The mentor asks a model for its advice, so a session recorded with
   * `--no-ai` never reaches one. The mechanical part of the mentor — the
   * rule-based triage — still runs, because it involves no model at all.
   */
  aiAllowed?: boolean;
}

/**
 * Runs the mentor over freshly recorded events.
 *
 * @returns The ids of the annotations that were persisted. Empty when the
 *   mentor did not intervene or could not run.
 */
export async function runMentor(options: MentorRunOptions): Promise<string[]> {
  const { sessionId, lab, repository, mentor, hub, inserted } = options;

  if (lab === null) return [];
  if (!mentor.enabled) return [];
  if (inserted.length === 0) return [];

  // A session recorded with `--no-ai` never reaches a model. The mentor
  // still runs its rule-based triage — that involves no model — but it
  // asks for no advice.
  const aiAllowed = options.aiAllowed ?? true;

  // The context is the session's history *including* the events just
  // recorded, so the mentor can see what the student did before the failure.
  const events = repository.listEvents(sessionId);
  const annotationIds: string[] = [];

  for (const event of inserted) {
    try {
      const run = await mentor.consider({
        sessionId,
        lab,
        events,
        event,
        aiAllowed,
        ...(options.explicitRequest === undefined
          ? {}
          : { explicitRequest: options.explicitRequest }),
      });

      if (run === null || run.annotation === null) continue;

      const stored = repository.appendAnnotation(run.annotation);
      annotationIds.push(stored.id);

      hub.broadcastToSession(
        sessionId,
        serverEventSchema.parse({
          type: 'annotation.recorded',
          sessionId,
          annotation: stored,
        }),
      );
    } catch {
      // A mentor failure is never the student's problem. The event stays
      // recorded; the student simply gets no hint this time.
    }
  }

  return annotationIds;
}
