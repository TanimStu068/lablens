import { annotationSchema, serverEventSchema, type Annotation, type Event } from '@lablens/shared';
import type { LabRepository } from '../db/repository.js';
import type { BroadcastHub } from '../ws/hub.js';
import type { DriftAnalysis } from './analyze.js';

/**
 * Turning a drift analysis into annotations.
 *
 * The analysis itself is a pure function of the session's commands. What
 * this module adds is the part that makes it visible to the people watching
 * the session: the annotations on the timeline, and the frames that push
 * them to the dashboard.
 *
 * The annotations follow the same shape as the mentor's, so a dashboard
 * that already renders mentor hints renders drift findings without changes:
 * a kind, a severity, a message, and a hint level.
 */

/** What {@link buildDriftAnnotations} needs in order to do its job. */
export interface DriftAnnotationOptions {
  /** The session the analysis belongs to. */
  readonly sessionId: string;
  /** The analysis to turn into annotations. */
  readonly analysis: DriftAnalysis;
  /** The events of the session, used to anchor annotations to a sequence number. */
  readonly events: readonly Event[];
  /** Injectable id generator, so annotation ids are predictable in tests. */
  readonly generateId?: () => string;
}

/**
 * Builds the annotations for a drift analysis.
 *
 * Three kinds of finding become annotations:
 *
 *   - **Unsafe actions** — the dangerous commands, one annotation each. The
 *     severity comes from the safety rule, not from the analysis.
 *   - **The first divergence** — where the student left the reference path.
 *   - **A detour** — a command the lab never asked for.
 *
 * A session with no drift at all produces no annotations. That matters: an
 * annotation is a claim that something needs attention, and a clean session
 * does not need one.
 */
export function buildDriftAnnotations(options: DriftAnnotationOptions): Annotation[] {
  const { sessionId, analysis, events } = options;
  const generateId = options.generateId ?? (() => randomId());

  // Annotations are anchored to the last event of the session, because a
  // drift finding is about the session as a whole rather than about one
  // command in it.
  const eventSeq = events.length === 0 ? 1 : (events[events.length - 1]?.seq ?? 1);

  const annotations: Annotation[] = [];

  for (const action of analysis.unsafeActions) {
    annotations.push(
      annotationSchema.parse({
        id: generateId(),
        sessionId,
        eventSeq,
        kind: 'mistake',
        severity: action.severity,
        message: action.message,
        // An unsafe action is not a hint the student can act on gently —
        // it needs the full explanation.
        hintLevel: 3,
      }),
    );
  }

  if (analysis.firstDivergence !== null) {
    annotations.push(
      annotationSchema.parse({
        id: generateId(),
        sessionId,
        eventSeq,
        kind: 'drift',
        severity: 'medium',
        message: analysis.firstDivergence.explanation,
        hintLevel: 2,
      }),
    );
  }

  for (const detour of analysis.detours) {
    const message = `The student ran "${detour}", which is not part of this lab.`;

    // The first divergence is often the first detour, and the two
    // descriptions are then the same sentence. Recording it twice would
    // show the student the same finding twice.
    if (annotations.some((annotation) => annotation.message === message)) continue;

    annotations.push(
      annotationSchema.parse({
        id: generateId(),
        sessionId,
        eventSeq,
        kind: 'drift',
        severity: 'info',
        message,
        hintLevel: 1,
      }),
    );
  }

  return annotations;
}

/** Options for {@link persistDriftAnalysis}. */
export interface PersistDriftOptions {
  /** The session the analysis belongs to. */
  readonly sessionId: string;
  /** The analysis to persist. */
  readonly analysis: DriftAnalysis;
  /** The events of the session. */
  readonly events: readonly Event[];
  /** The repository, used to persist the annotations. */
  readonly repository: LabRepository;
  /** The hub, used to push the annotations to the dashboard. */
  readonly hub: BroadcastHub;
  /** Injectable id generator, so annotation ids are predictable in tests. */
  readonly generateId?: () => string;
}

/**
 * Persists the annotations for an analysis and broadcasts them.
 *
 * The annotations are broadcast one frame each, in the order they were
 * built, so a dashboard that renders them in order shows the worst problem
 * first.
 *
 * The analysis is derived from the session, so running it twice must not
 * leave two copies of every finding. An annotation whose content matches one
 * that is already stored is left alone.
 *
 * @returns The ids of the annotations that were persisted.
 */
export function persistDriftAnalysis(options: PersistDriftOptions): string[] {
  const { sessionId, analysis, events, repository, hub } = options;

  const annotations = buildDriftAnnotations({
    sessionId,
    analysis,
    events,
    ...(options.generateId === undefined ? {} : { generateId: options.generateId }),
  });

  const ids: string[] = [];
  for (const annotation of annotations) {
    const existing = repository.findAnnotationByContent(annotation);
    if (existing !== null) {
      ids.push(existing.id);
      continue;
    }

    const stored = repository.appendAnnotation(annotation);
    ids.push(stored.id);

    hub.broadcastToSession(
      sessionId,
      serverEventSchema.parse({
        type: 'annotation.recorded',
        sessionId,
        annotation: stored,
      }),
    );
  }

  return ids;
}

/** Generates a random id for annotations. */
function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
