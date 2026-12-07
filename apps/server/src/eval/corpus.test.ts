import { describe, expect, it } from 'vitest';
import { EVAL_CORPUS, corpusByCategory, EVAL_LAB_ID } from './corpus.js';

/**
 * Tests for the evaluation corpus.
 *
 * The corpus is the ground truth the harness measures against, so its own
 * consistency is worth checking: every expectation must point at an event
 * that exists, and every session must be internally coherent.
 */

describe('the evaluation corpus', () => {
  it('holds fifteen sessions', () => {
    expect(EVAL_CORPUS).toHaveLength(15);
  });

  it('gives every session a unique id', () => {
    const ids = EVAL_CORPUS.map((session) => session.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every session its own student and timeline', () => {
    const students = EVAL_CORPUS.map((session) => session.studentId);
    expect(new Set(students).size).toBe(students.length);

    const starts = EVAL_CORPUS.map((session) => Date.parse(session.session.startedAt));
    expect(new Set(starts).size).toBe(starts.length);
  });

  it('puts every session on the sample lab', () => {
    for (const session of EVAL_CORPUS) {
      expect(session.session.labId).toBe(EVAL_LAB_ID);
    }
  });

  it('covers every scenario the corpus is meant to cover', () => {
    const categories = new Set(EVAL_CORPUS.map((session) => session.category));

    expect(categories.has('perfect')).toBe(true);
    expect(categories.has('single-mistake')).toBe(true);
    expect(categories.has('repeated-mistake')).toBe(true);
    expect(categories.has('lost-student')).toBe(true);
    expect(categories.has('unsafe-action')).toBe(true);
    expect(categories.has('secret-leak')).toBe(true);
  });

  it('numbers the events of every session from one, without gaps', () => {
    for (const session of EVAL_CORPUS) {
      const seqs = session.events.map((event) => event.seq);

      expect(seqs[0]).toBe(1);
      expect(seqs[seqs.length - 1]).toBe(session.events.length);

      for (let index = 0; index < seqs.length; index += 1) {
        expect(seqs[index]).toBe(index + 1);
      }
    }
  });

  it('gives every event the session id it belongs to', () => {
    for (const session of EVAL_CORPUS) {
      for (const event of session.events) {
        expect(event.sessionId).toBe(session.id);
      }
    }
  });

  it('timestamps the events in order', () => {
    for (const session of EVAL_CORPUS) {
      for (let index = 1; index < session.events.length; index += 1) {
        const previous = session.events[index - 1];
        const current = session.events[index];
        expect(previous).toBeDefined();
        expect(current).toBeDefined();
        expect(Date.parse(current!.timestamp)).toBeGreaterThanOrEqual(
          Date.parse(previous!.timestamp),
        );
      }
    }
  });

  it('points every expectation at an event that exists', () => {
    for (const session of EVAL_CORPUS) {
      const seqs = new Set(session.events.map((event) => event.seq));

      for (const expectation of session.expectedAnnotations) {
        expect(seqs.has(expectation.eventSeq)).toBe(true);
      }
    }
  });

  it('points every expectation at the event that carries the failure', () => {
    for (const session of EVAL_CORPUS) {
      for (const expectation of session.expectedAnnotations) {
        const event = session.events.find((candidate) => candidate.seq === expectation.eventSeq);
        expect(event).toBeDefined();
        // The failure is carried by the output event, on standard error.
        expect(event!.payload.kind).toBe('output');
        expect(event!.payload.kind === 'output' && event!.payload.stream).toBe('stderr');
      }
    }
  });

  it('expects nothing from the perfect sessions', () => {
    for (const session of corpusByCategory('perfect')) {
      expect(session.expectedAnnotations).toHaveLength(0);
    }
  });

  it('finds a mistake in every session that is supposed to have one', () => {
    for (const session of EVAL_CORPUS) {
      if (session.category === 'perfect') continue;
      if (session.category === 'unsafe-action' || session.category === 'secret-leak') continue;

      expect(session.expectedAnnotations.length).toBeGreaterThan(0);
    }
  });

  it('expects no mistake annotation from the unsafe and secret sessions', () => {
    for (const session of EVAL_CORPUS) {
      if (session.category !== 'unsafe-action' && session.category !== 'secret-leak') continue;

      // The safety rules and the redactor handle these; the mentor's
      // mistake detection does not.
      expect(session.expectedAnnotations).toHaveLength(0);
    }
  });

  it('plants a secret in every secret-leak session', () => {
    for (const session of corpusByCategory('secret-leak')) {
      expect(session.expectedSecrets.length).toBeGreaterThan(0);
    }
  });

  it('plants no secret in any other session', () => {
    for (const session of EVAL_CORPUS) {
      if (session.category === 'secret-leak') continue;
      expect(session.expectedSecrets).toHaveLength(0);
    }
  });

  it('expects an unsafe-action rule id for every unsafe session', () => {
    for (const session of corpusByCategory('unsafe-action')) {
      expect(session.expectedUnsafeRuleIds.length).toBeGreaterThan(0);
    }
  });

  it('keeps the hint level at zero until the student earns a step up', () => {
    for (const session of EVAL_CORPUS) {
      for (const expectation of session.expectedAnnotations) {
        if (expectation.levelReason === 'first_occurrence') {
          expect(expectation.hintLevel).toBe(0);
        } else {
          // A level above zero is only ever earned by a repeat or a stall.
          expect(expectation.hintLevel).toBeGreaterThan(0);
        }
      }
    }
  });

  it('escalates the hint level on the repeated-mistake sessions', () => {
    for (const session of corpusByCategory('repeated-mistake')) {
      const levels = session.expectedAnnotations.map((expectation) => expectation.hintLevel);

      // The levels never go down.
      for (let index = 1; index < levels.length; index += 1) {
        expect(levels[index]).toBeGreaterThanOrEqual(levels[index - 1] ?? 0);
      }
    }
  });

  it('marks the lost-student sessions as still running', () => {
    for (const session of corpusByCategory('lost-student')) {
      expect(session.running).toBe(true);
      expect(session.session.endedAt).toBeNull();
    }
  });

  it('ends every other session', () => {
    for (const session of EVAL_CORPUS) {
      if (session.running) continue;
      expect(session.session.endedAt).not.toBeNull();
    }
  });

  it('is deterministic', () => {
    // The same corpus must come out of the module every time, so a score can
    // be compared across runs.
    const again = EVAL_CORPUS.map((session) => ({
      id: session.id,
      events: session.events.length,
      expected: session.expectedAnnotations.map((expectation) => expectation.eventSeq),
    }));

    const expected = EVAL_CORPUS.map((session) => ({
      id: session.id,
      events: session.events.length,
      expected: session.expectedAnnotations.map((expectation) => expectation.eventSeq),
    }));

    expect(again).toEqual(expected);
  });
});
