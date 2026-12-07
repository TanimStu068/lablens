import { describe, expect, it } from 'vitest';
import { buildDriftAnnotations, persistDriftAnalysis } from './wiring.js';
import { analyzeDrift, type DriftAnalysis } from './analyze.js';
import { LabRepository } from '../db/repository.js';
import type { BroadcastHub } from '../ws/hub.js';
import {
  perfectSession,
  sampleLab,
  divergedSession,
  skippingSession,
  unsafeSession,
} from './fixtures.js';

/**
 * Tests for turning a drift analysis into annotations.
 *
 * An annotation is a claim that something needs attention, so the tests
 * focus on two things: the right findings become annotations, and a clean
 * session produces none at all.
 */

/** A stable id generator, so the tests can assert on ids. */
function ids(): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `annotation-${counter}`;
  };
}

/** The analysis of a session against the sample lab. */
function analyze(events: Parameters<typeof analyzeDrift>[0]['events']): DriftAnalysis {
  return analyzeDrift({ sessionId: 'session-1', lab: sampleLab, events });
}

describe('buildDriftAnnotations', () => {
  it('records nothing for a session with no drift', () => {
    const analysis = analyze(perfectSession);

    // A session that followed the reference solution has no divergence and
    // no unsafe actions, so there is nothing to say about it.
    expect(analysis.firstDivergence).toBeNull();
    expect(analysis.unsafeActions).toHaveLength(0);

    const annotations = buildDriftAnnotations({
      sessionId: 'session-1',
      analysis,
      events: perfectSession,
      generateId: ids(),
    });

    expect(annotations).toHaveLength(0);
  });

  it('records the first divergence as a drift annotation', () => {
    const annotations = buildDriftAnnotations({
      sessionId: 'session-1',
      analysis: analyze(skippingSession),
      events: skippingSession,
      generateId: ids(),
    });

    const drift = annotations.filter((annotation) => annotation.kind === 'drift');
    expect(drift.length).toBeGreaterThan(0);
    expect(drift[0]?.severity).toBe('medium');
    expect(drift[0]?.hintLevel).toBe(2);
  });

  it('records an unsafe action as a mistake', () => {
    const annotations = buildDriftAnnotations({
      sessionId: 'session-1',
      analysis: analyze(unsafeSession),
      events: unsafeSession,
      generateId: ids(),
    });

    const mistakes = annotations.filter((annotation) => annotation.kind === 'mistake');
    expect(mistakes.length).toBe(unsafeSession.length ? 3 : 0);
    expect(mistakes.some((annotation) => annotation.severity === 'critical')).toBe(true);
    // An unsafe action is not a gentle hint.
    expect(mistakes.every((annotation) => annotation.hintLevel === 3)).toBe(true);
  });

  it('anchors the annotations to the last event of the session', () => {
    const annotations = buildDriftAnnotations({
      sessionId: 'session-1',
      analysis: analyze(skippingSession),
      events: skippingSession,
      generateId: ids(),
    });

    const lastSeq = skippingSession[skippingSession.length - 1]?.seq ?? 1;
    expect(annotations.every((annotation) => annotation.eventSeq === lastSeq)).toBe(true);
  });

  it('falls back to the first sequence number for an empty session', () => {
    const annotations = buildDriftAnnotations({
      sessionId: 'session-1',
      analysis: analyze([]),
      events: [],
      generateId: ids(),
    });

    expect(annotations.every((annotation) => annotation.eventSeq === 1)).toBe(true);
  });

  it('gives every annotation a unique id', () => {
    const annotations = buildDriftAnnotations({
      sessionId: 'session-1',
      analysis: analyze(unsafeSession),
      events: unsafeSession,
      generateId: ids(),
    });

    const annotationIds = annotations.map((annotation) => annotation.id);
    expect(new Set(annotationIds).size).toBe(annotationIds.length);
  });

  /**
   * A detour is often the same command as the first divergence.
   *
   * When the two descriptions come out as the same sentence, recording it
   * twice shows the student the same finding twice. The builder checks for
   * that, so the check is worth asserting.
   */
  it('records an equivalent divergence and detour only once', () => {
    const analysis = analyze(divergedSession);

    // The analysis has to have both a divergence and a detour for this to
    // be a meaningful case.
    expect(analysis.firstDivergence).not.toBeNull();
    expect(analysis.detours.length).toBeGreaterThan(0);

    const annotations = buildDriftAnnotations({
      sessionId: 'session-1',
      analysis,
      events: divergedSession,
      generateId: ids(),
    });

    const messages = annotations.map((annotation) => annotation.message);
    expect(new Set(messages).size).toBe(messages.length);
  });
});

describe('persistDriftAnalysis', () => {
  /**
   * A hub that records what it was asked to broadcast.
   *
   * The stub is typed as the real hub, so the test can read the call count
   * without casting its way past the type checker.
   */
  function stubHub(): { hub: BroadcastHub; broadcasts: () => number } {
    let count = 0;
    const hub = {
      broadcastToSession: (): void => {
        count += 1;
      },
    } as unknown as BroadcastHub;

    return { hub, broadcasts: () => count };
  }

  /**
   * A repository with the session and the lab already in it.
   *
   * Annotations point at their session, so the session has to exist before
   * one can be stored.
   */
  function repositoryWithSession(): LabRepository {
    const repository = new LabRepository(':memory:');
    repository.upsertLab(sampleLab);
    repository.upsertSession({
      id: 'session-1',
      studentId: 'student-1',
      labId: sampleLab.id,
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:05:00.000Z',
      os: 'linux',
      shell: 'bash',
    });
    return repository;
  }

  /**
   * Running the analysis twice must not double the findings.
   *
   * The analysis is derived from the session, so it is the same every time.
   * The dashboard polls for annotations, and a student may press "Re-run"
   * as often as they like — neither should produce a second copy of a
   * finding they have already been shown.
   */
  it('does not duplicate findings that are already stored', () => {
    const repository = repositoryWithSession();
    const { hub } = stubHub();

    const analysis = analyze(divergedSession);

    const first = persistDriftAnalysis({
      sessionId: 'session-1',
      analysis,
      events: divergedSession,
      repository,
      hub,
      generateId: ids(),
    });

    const afterFirst = repository.listAnnotations('session-1');

    const second = persistDriftAnalysis({
      sessionId: 'session-1',
      analysis,
      events: divergedSession,
      repository,
      hub,
      generateId: ids(),
    });

    const afterSecond = repository.listAnnotations('session-1');

    // The second run returns the same ids — the findings it found are the
    // findings that were already there.
    expect(second).toEqual(first);
    expect(afterSecond).toHaveLength(afterFirst.length);
    expect(afterSecond.length).toBeGreaterThan(0);

    const messages = afterSecond.map((annotation) => annotation.message);
    expect(new Set(messages).size).toBe(messages.length);

    repository.close();
  });

  it('broadcasts only the annotations it actually stored', () => {
    const repository = repositoryWithSession();
    const { hub, broadcasts } = stubHub();

    const analysis = analyze(divergedSession);

    persistDriftAnalysis({
      sessionId: 'session-1',
      analysis,
      events: divergedSession,
      repository,
      hub,
      generateId: ids(),
    });

    const afterFirst = broadcasts();

    persistDriftAnalysis({
      sessionId: 'session-1',
      analysis,
      events: divergedSession,
      repository,
      hub,
      generateId: ids(),
    });

    // Nothing new was stored, so nothing new should have been pushed.
    expect(afterFirst).toBeGreaterThan(0);
    expect(broadcasts()).toBe(afterFirst);

    repository.close();
  });
});
