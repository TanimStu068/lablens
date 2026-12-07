import { describe, expect, it } from 'vitest';
import { LabRepository } from '../db/repository.js';
import { seedDemoData } from '../db/seed-demo-cli.js';

/**
 * The demo seed.
 *
 * The seed is what makes a fresh install worth looking at, so the two things
 * that matter are checked here: it loads a classroom with something in every
 * view, and loading it twice leaves the database exactly as it was.
 */

describe('seedDemoData', () => {
  it('loads a lab, a demo session and a classroom', () => {
    const repository = new LabRepository(':memory:');

    try {
      const summary = seedDemoData(repository);

      expect(summary.labIds).toContain('deploy-container-behind-nginx');
      expect(summary.demoSessionId).not.toBe('');
      expect(summary.demoStudentId).not.toBe('');
      expect(summary.classroomSessionIds.length).toBeGreaterThan(0);

      // Every classroom attempt belongs to a different student, so the
      // instructor overview has more than one row in it.
      const students = new Set(
        summary.classroomSessionIds.map(
          (sessionId) => repository.getSession(sessionId)?.studentId ?? '',
        ),
      );
      expect(students.size).toBe(summary.classroomSessionIds.length);
    } finally {
      repository.close();
    }
  });

  it('is idempotent', () => {
    const repository = new LabRepository(':memory:');

    try {
      const first = seedDemoData(repository);
      const sessionsAfterFirst = repository.listAllSessions().length;

      const second = seedDemoData(repository);
      const sessionsAfterSecond = repository.listAllSessions().length;

      expect(sessionsAfterSecond).toBe(sessionsAfterFirst);
      expect(second.classroomSessionIds).toEqual(first.classroomSessionIds);
      expect(second.demoSessionId).toBe(first.demoSessionId);
    } finally {
      repository.close();
    }
  });
});
