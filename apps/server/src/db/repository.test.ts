import { describe, expect, it, afterEach } from 'vitest';
import type { Annotation, Event, Lab, Report, Session } from '@lablens/shared';
import { LabRepository } from './repository.js';
import { nginxContainerLab } from './seed-labs.js';
import { seedLabs } from './seed.js';

const repositories: LabRepository[] = [];

function makeRepository(): LabRepository {
  const repository = new LabRepository(':memory:');
  repositories.push(repository);
  return repository;
}

afterEach(() => {
  while (repositories.length > 0) {
    repositories.pop()?.close();
  }
});

const sampleLab: Lab = {
  id: 'lab-1',
  title: 'Deploy a containerized app behind nginx',
  description: 'Proxy an app through nginx.',
  steps: [
    {
      id: 'step-1',
      title: 'Build the image',
      instructions: 'Build it.',
      expectedCommands: [{ description: 'Build', pattern: '^docker build', required: true }],
      checks: [{ kind: 'commandRan', pattern: '^docker build' }],
    },
  ],
  referenceSolution: {
    commands: ['docker build -t app .'],
    files: [{ path: 'Dockerfile', content: 'FROM node:20' }],
    notes: 'Build then proxy.',
  },
};

const sampleSession: Session = {
  id: 'session-1',
  studentId: 'student-1',
  labId: 'lab-1',
  startedAt: '2025-01-01T00:00:00.000Z',
  endedAt: null,
  os: 'linux',
  shell: 'bash',
};

function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    id: 'event-1',
    sessionId: 'session-1',
    seq: 1,
    timestamp: '2025-01-01T00:00:01.000Z',
    type: 'command',
    payload: { kind: 'command', command: 'docker build -t app .' },
    ...overrides,
  };
}

describe('LabRepository — labs', () => {
  it('inserts and reads back a lab', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);

    const loaded = repository.getLab('lab-1');
    expect(loaded?.title).toBe(sampleLab.title);
    expect(loaded?.steps).toHaveLength(1);
    expect(loaded?.steps[0]?.expectedCommands[0]?.pattern).toBe('^docker build');
    expect(loaded?.referenceSolution.commands).toEqual(['docker build -t app .']);
  });

  it('returns null for an unknown lab', () => {
    expect(makeRepository().getLab('missing')).toBeNull();
  });

  it('lists labs', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertLab({ ...sampleLab, id: 'lab-2', title: 'Second' });

    expect(repository.listLabs().map((lab) => lab.id)).toEqual(['lab-1', 'lab-2']);
  });

  it('upserts idempotently — re-seeding does not duplicate', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertLab(sampleLab);

    expect(repository.listLabs()).toHaveLength(1);
  });

  it('updates an existing lab on re-seed', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertLab({ ...sampleLab, title: 'Updated title' });

    expect(repository.getLab('lab-1')?.title).toBe('Updated title');
  });

  it('rejects a lab that does not satisfy the schema', () => {
    const repository = makeRepository();
    expect(() => repository.upsertLab({ ...sampleLab, id: '' })).toThrow();
  });

  it('deletes a lab and reports whether it existed', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);

    expect(repository.deleteLab('lab-1')).toBe(true);
    expect(repository.deleteLab('lab-1')).toBe(false);
  });
});

describe('LabRepository — sessions', () => {
  it('inserts and reads back a session', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    expect(repository.getSession('session-1')).toEqual(sampleSession);
  });

  it('returns null for an unknown session', () => {
    expect(makeRepository().getSession('missing')).toBeNull();
  });

  it('ends a session', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    expect(repository.endSession('session-1', '2025-01-01T02:00:00.000Z')).toBe(true);
    expect(repository.getSession('session-1')?.endedAt).toBe('2025-01-01T02:00:00.000Z');
  });

  it('lists sessions by student', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);
    repository.upsertSession({
      ...sampleSession,
      id: 'session-2',
      startedAt: '2025-02-01T00:00:00.000Z',
    });
    repository.upsertSession({
      ...sampleSession,
      id: 'session-3',
      studentId: 'student-2',
      startedAt: '2025-03-01T00:00:00.000Z',
    });

    expect(repository.listSessionsByStudent('student-1').map((s) => s.id)).toEqual([
      'session-2',
      'session-1',
    ]);
  });

  it('lists sessions by lab', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    expect(repository.listSessionsByLab('lab-1')).toHaveLength(1);
  });

  it('rejects a session referencing a lab that does not exist', () => {
    const repository = makeRepository();
    expect(() => repository.upsertSession(sampleSession)).toThrow();
  });
});

describe('LabRepository — events', () => {
  it('appends and reads back an event', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);
    repository.appendEvent(makeEvent());

    const event = repository.getEvent('event-1');
    expect(event?.seq).toBe(1);
    expect(event?.payload.kind).toBe('command');
  });

  it('lists events in sequence order regardless of insert order', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    repository.appendEvent(makeEvent({ id: 'event-2', seq: 2 }));
    repository.appendEvent(makeEvent({ id: 'event-1', seq: 1 }));

    expect(repository.listEvents('session-1').map((event) => event.seq)).toEqual([1, 2]);
  });

  it('reports the next sequence number, starting at 1', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    expect(repository.nextEventSeq('session-1')).toBe(1);
    repository.appendEvent(makeEvent());
    expect(repository.nextEventSeq('session-1')).toBe(2);
  });

  it('keeps sequence numbers scoped per session', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);
    repository.upsertSession({ ...sampleSession, id: 'session-2' });

    repository.appendEvent(makeEvent());
    expect(repository.nextEventSeq('session-2')).toBe(1);
  });

  it('rejects a duplicate sequence number within a session', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    repository.appendEvent(makeEvent());
    expect(() => repository.appendEvent(makeEvent({ id: 'event-2' }))).toThrow();
  });

  it('rejects an event with a mismatched type and payload kind', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    expect(() =>
      repository.appendEvent(
        makeEvent({ type: 'exit', payload: { kind: 'command', command: 'ls' } }),
      ),
    ).toThrow();
  });

  it('deletes a session’s events', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);
    repository.appendEvent(makeEvent());

    expect(repository.deleteEvents('session-1')).toBe(1);
    expect(repository.listEvents('session-1')).toEqual([]);
  });
});

describe('LabRepository — annotations', () => {
  const annotation: Annotation = {
    id: 'annotation-1',
    sessionId: 'session-1',
    eventSeq: 1,
    kind: 'mistake',
    severity: 'high',
    message: 'The image was never built.',
    hintLevel: 2,
  };

  it('inserts and reads back an annotation', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);
    repository.upsertAnnotation(annotation);

    expect(repository.getAnnotation('annotation-1')?.kind).toBe('mistake');
  });

  it('lists annotations ordered by the event they refer to', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    repository.upsertAnnotation({ ...annotation, id: 'a2', eventSeq: 2 });
    repository.upsertAnnotation({ ...annotation, id: 'a1', eventSeq: 1 });

    expect(repository.listAnnotations('session-1').map((a) => a.id)).toEqual(['a1', 'a2']);
  });

  it('lists annotations for a single event', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    repository.upsertAnnotation({ ...annotation, id: 'a1', eventSeq: 1 });
    repository.upsertAnnotation({ ...annotation, id: 'a2', eventSeq: 2 });

    expect(repository.listAnnotationsForEvent('session-1', 1).map((a) => a.id)).toEqual(['a1']);
  });

  it('upserts idempotently', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    repository.upsertAnnotation(annotation);
    repository.upsertAnnotation({ ...annotation, message: 'Updated message' });

    expect(repository.listAnnotations('session-1')).toHaveLength(1);
    expect(repository.getAnnotation('annotation-1')?.message).toBe('Updated message');
  });
});

describe('LabRepository — reports', () => {
  const report: Report = {
    id: 'report-1',
    sessionId: 'session-1',
    status: 'completed',
    summary: 'Deployed successfully.',
    score: { overall: 90, perStep: { 'step-1': 90 } },
    rootCause: null,
    suggestedFix: [],
    completedSteps: ['step-1'],
    failedSteps: [],
    generatedAt: '2025-01-01T03:00:00.000Z',
  };

  it('inserts and reads back a report', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);
    repository.upsertReport(report);

    const loaded = repository.getReport('session-1');
    expect(loaded?.score.overall).toBe(90);
    expect(loaded?.score.perStep['step-1']).toBe(90);
  });

  it('returns null when no report exists', () => {
    expect(makeRepository().getReport('session-1')).toBeNull();
  });

  it('replaces the report for a session', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);

    repository.upsertReport(report);
    repository.upsertReport({ ...report, id: 'report-2', summary: 'Regenerated.' });

    expect(repository.getReport('session-1')?.id).toBe('report-2');
    expect(repository.getReport('session-1')?.summary).toBe('Regenerated.');
  });

  it('lists reports', () => {
    const repository = makeRepository();
    repository.upsertLab(sampleLab);
    repository.upsertSession(sampleSession);
    repository.upsertReport(report);

    expect(repository.listReports()).toHaveLength(1);
  });
});

describe('LabRepository — schema', () => {
  it('reports the current schema version after migrating', () => {
    const repository = makeRepository();
    expect(repository.schemaVersion()).toBeGreaterThan(0);
  });
});

describe('seedLabs', () => {
  it('loads the sample lab', () => {
    const repository = makeRepository();
    const seeded = seedLabs(repository);

    expect(seeded).toHaveLength(1);
    expect(repository.getLab(nginxContainerLab.id)?.title).toBe(
      'Deploy a containerized app behind nginx',
    );
  });

  it('is idempotent', () => {
    const repository = makeRepository();
    seedLabs(repository);
    seedLabs(repository);

    expect(repository.listLabs()).toHaveLength(1);
  });

  it('the sample lab has 6 steps', () => {
    expect(nginxContainerLab.steps).toHaveLength(6);
  });

  it('the sample lab has a non-empty reference solution', () => {
    expect(nginxContainerLab.referenceSolution.commands.length).toBeGreaterThan(0);
    expect(nginxContainerLab.referenceSolution.files.length).toBeGreaterThan(0);
    expect(nginxContainerLab.referenceSolution.notes).not.toBe('');
  });

  it('the sample lab step ids are unique', () => {
    const ids = nginxContainerLab.steps.map((step) => step.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every sample lab step has expected commands and checks', () => {
    for (const step of nginxContainerLab.steps) {
      expect(step.expectedCommands.length).toBeGreaterThan(0);
      expect(step.checks.length).toBeGreaterThan(0);
    }
  });
});
