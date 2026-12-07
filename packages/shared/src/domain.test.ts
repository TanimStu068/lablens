import { describe, expect, it } from 'vitest';
import {
  annotationSchema,
  checkSchema,
  eventPayloadSchema,
  eventSchema,
  eventTypeSchema,
  expectedCommandSchema,
  hintLevelSchema,
  labSchema,
  osSchema,
  referenceSolutionSchema,
  reportSchema,
  sessionSchema,
  severitySchema,
  shellSchema,
  stepSchema,
  type Lab,
  type Step,
} from './domain.js';

// The explicit `Step` annotation keeps the discriminated `kind` literals
// narrow, so the fixture can be assigned to a `Lab` without a cast.
const validStep: Step = {
  id: 'step-1',
  title: 'Build the image',
  instructions: 'Create a Dockerfile that builds the app.',
  expectedCommands: [{ description: 'Build image', pattern: '^docker build', required: true }],
  checks: [{ kind: 'commandRan', pattern: '^docker build' }],
};

const validLab: Lab = {
  id: 'lab-1',
  title: 'Deploy a containerized app behind nginx',
  description: 'Serve the app through an nginx reverse proxy.',
  steps: [validStep],
  referenceSolution: {
    commands: ['docker build -t app .'],
    files: [{ path: 'Dockerfile', content: 'FROM node:20' }],
    notes: 'Build, then proxy.',
  },
};

describe('stepSchema', () => {
  it('accepts a fully populated step', () => {
    expect(stepSchema.parse(validStep).title).toBe('Build the image');
  });

  it('defaults expectedCommands and checks to empty arrays', () => {
    const parsed = stepSchema.parse({
      id: 'step-1',
      title: 'Minimal',
      instructions: 'Do something.',
    });
    expect(parsed.expectedCommands).toEqual([]);
    expect(parsed.checks).toEqual([]);
  });

  it('rejects an empty title', () => {
    const result = stepSchema.safeParse({ ...validStep, title: '' });
    expect(result.success).toBe(false);
  });

  it('rejects a missing id', () => {
    const { id: _id, ...withoutId } = validStep;
    expect(stepSchema.safeParse(withoutId).success).toBe(false);
  });
});

describe('expectedCommandSchema', () => {
  it('defaults required to true', () => {
    const parsed = expectedCommandSchema.parse({ description: 'Build', pattern: 'docker build' });
    expect(parsed.required).toBe(true);
  });

  it('rejects an empty pattern', () => {
    expect(expectedCommandSchema.safeParse({ description: 'Build', pattern: '' }).success).toBe(
      false,
    );
  });
});

describe('checkSchema', () => {
  it('accepts every check kind', () => {
    const kinds = [
      { kind: 'commandRan', pattern: '^ls' },
      { kind: 'exitCode', expected: 0 },
      { kind: 'fileExists', path: '/etc/nginx/nginx.conf' },
      { kind: 'fileContains', path: 'a.txt', contains: 'hello' },
      { kind: 'manual', description: 'Looks right' },
    ] as const;

    for (const kind of kinds) {
      expect(checkSchema.safeParse(kind).success).toBe(true);
    }
  });

  it('rejects an unknown check kind', () => {
    expect(checkSchema.safeParse({ kind: 'telepathy' }).success).toBe(false);
  });

  it('rejects a check missing its required fields', () => {
    expect(checkSchema.safeParse({ kind: 'exitCode' }).success).toBe(false);
  });

  it('rejects a check carrying fields from another kind', () => {
    const result = checkSchema.safeParse({ kind: 'manual', description: 'x', pattern: 'y' });
    expect(result.success).toBe(false);
  });
});

describe('labSchema', () => {
  it('accepts a complete lab', () => {
    const parsed = labSchema.parse(validLab);
    expect(parsed.steps).toHaveLength(1);
    expect(parsed.referenceSolution.commands).toEqual(['docker build -t app .']);
  });

  it('defaults reference solution collections', () => {
    const parsed = labSchema.parse({
      id: 'lab-1',
      title: 'Minimal lab',
      description: 'x',
      steps: [],
      referenceSolution: {},
    });
    expect(parsed.referenceSolution.commands).toEqual([]);
    expect(parsed.referenceSolution.files).toEqual([]);
    expect(parsed.referenceSolution.notes).toBe('');
  });

  it('rejects a lab with no title', () => {
    const result = labSchema.safeParse({ ...validLab, title: '' });
    expect(result.success).toBe(false);
  });
});

describe('referenceSolutionSchema', () => {
  it('accepts an empty solution', () => {
    expect(referenceSolutionSchema.safeParse({}).success).toBe(true);
  });

  it('rejects an empty command string', () => {
    const result = referenceSolutionSchema.safeParse({ commands: [''] });
    expect(result.success).toBe(false);
  });
});

describe('sessionSchema', () => {
  const validSession = {
    id: 'session-1',
    studentId: 'student-1',
    labId: 'lab-1',
    startedAt: '2025-01-01T00:00:00.000Z',
    endedAt: null,
    os: 'linux',
    shell: 'bash',
  };

  it('accepts a running session with a null endedAt', () => {
    expect(sessionSchema.parse(validSession).endedAt).toBeNull();
  });

  it('accepts a finished session', () => {
    const parsed = sessionSchema.parse({
      ...validSession,
      endedAt: '2025-01-01T01:00:00.000Z',
    });
    expect(parsed.endedAt).toBe('2025-01-01T01:00:00.000Z');
  });

  it('rejects a non-ISO timestamp', () => {
    const result = sessionSchema.safeParse({ ...validSession, startedAt: 'yesterday' });
    expect(result.success).toBe(false);
  });

  it('rejects an unknown operating system', () => {
    const result = sessionSchema.safeParse({ ...validSession, os: 'plan9' });
    expect(result.success).toBe(false);
  });

  it('rejects an unknown shell', () => {
    const result = sessionSchema.safeParse({ ...validSession, shell: 'csh' });
    expect(result.success).toBe(false);
  });

  it('exposes the supported operating systems and shells', () => {
    expect(osSchema.options).toContain('win32');
    expect(shellSchema.options).toContain('powershell');
  });
});

describe('eventTypeSchema', () => {
  it('accepts every documented event type', () => {
    expect(eventTypeSchema.options).toEqual(['command', 'output', 'exit', 'fileChange', 'note']);
  });
});

describe('eventPayloadSchema', () => {
  it('accepts a command payload', () => {
    const parsed = eventPayloadSchema.parse({
      kind: 'command',
      command: 'docker build -t app .',
    });
    expect(parsed.kind).toBe('command');
  });

  it('defaults the output stream to stdout', () => {
    const parsed = eventPayloadSchema.parse({ kind: 'output', text: 'hello' });
    expect(parsed.kind === 'output' && parsed.stream).toBe('stdout');
  });

  it('accepts an exit payload and defaults signal to null', () => {
    const parsed = eventPayloadSchema.parse({ kind: 'exit', exitCode: 1 });
    expect(parsed.kind === 'exit' && parsed.signal).toBeNull();
  });

  it('accepts a fileChange payload', () => {
    const parsed = eventPayloadSchema.parse({
      kind: 'fileChange',
      path: 'Dockerfile',
      change: 'created',
    });
    expect(parsed.kind).toBe('fileChange');
  });

  it('accepts a note payload', () => {
    expect(eventPayloadSchema.parse({ kind: 'note', text: 'thinking' }).kind).toBe('note');
  });

  it('rejects an unknown payload kind', () => {
    expect(eventPayloadSchema.safeParse({ kind: 'telemetry' }).success).toBe(false);
  });

  it('rejects a command payload with an empty command', () => {
    expect(eventPayloadSchema.safeParse({ kind: 'command', command: '' }).success).toBe(false);
  });

  it('rejects a fileChange payload with an unknown change type', () => {
    const result = eventPayloadSchema.safeParse({
      kind: 'fileChange',
      path: 'a',
      change: 'touched',
    });
    expect(result.success).toBe(false);
  });
});

describe('eventSchema', () => {
  const validEvent = {
    id: 'event-1',
    sessionId: 'session-1',
    seq: 1,
    timestamp: '2025-01-01T00:00:00.000Z',
    type: 'command',
    payload: { kind: 'command', command: 'ls' },
  };

  it('accepts a valid event', () => {
    expect(eventSchema.parse(validEvent).seq).toBe(1);
  });

  it('rejects a non-positive sequence number', () => {
    expect(eventSchema.safeParse({ ...validEvent, seq: 0 }).success).toBe(false);
    expect(eventSchema.safeParse({ ...validEvent, seq: -1 }).success).toBe(false);
  });

  it('rejects a fractional sequence number', () => {
    expect(eventSchema.safeParse({ ...validEvent, seq: 1.5 }).success).toBe(false);
  });

  it('rejects an invalid timestamp', () => {
    expect(eventSchema.safeParse({ ...validEvent, timestamp: 'now' }).success).toBe(false);
  });

  it('rejects a mismatched payload kind', () => {
    const result = eventSchema.safeParse({
      ...validEvent,
      type: 'exit',
      payload: { kind: 'command', command: 'ls' },
    });
    expect(result.success).toBe(false);
  });
});

describe('annotationSchema', () => {
  const validAnnotation = {
    id: 'annotation-1',
    sessionId: 'session-1',
    eventSeq: 3,
    kind: 'mistake',
    severity: 'high',
    message: 'The container was never built before the run.',
    hintLevel: 2,
  };

  it('accepts a valid annotation', () => {
    expect(annotationSchema.parse(validAnnotation).kind).toBe('mistake');
  });

  it('rejects an unknown kind', () => {
    expect(annotationSchema.safeParse({ ...validAnnotation, kind: 'praise' }).success).toBe(false);
  });

  it('rejects an unknown severity', () => {
    expect(annotationSchema.safeParse({ ...validAnnotation, severity: 'meh' }).success).toBe(false);
  });

  it('rejects a hint level outside 0..3', () => {
    expect(annotationSchema.safeParse({ ...validAnnotation, hintLevel: 4 }).success).toBe(false);
    expect(annotationSchema.safeParse({ ...validAnnotation, hintLevel: -1 }).success).toBe(false);
  });

  it('rejects an empty message', () => {
    expect(annotationSchema.safeParse({ ...validAnnotation, message: '' }).success).toBe(false);
  });

  it('rejects a non-positive eventSeq', () => {
    expect(annotationSchema.safeParse({ ...validAnnotation, eventSeq: 0 }).success).toBe(false);
  });

  it('accepts every annotation kind', () => {
    for (const kind of ['mistake', 'hint', 'milestone', 'drift']) {
      expect(annotationSchema.safeParse({ ...validAnnotation, kind }).success).toBe(true);
    }
  });
});

describe('hintLevelSchema', () => {
  it('accepts levels 0 through 3', () => {
    for (const level of [0, 1, 2, 3]) {
      expect(hintLevelSchema.safeParse(level).success).toBe(true);
    }
  });

  it('rejects levels outside the range', () => {
    expect(hintLevelSchema.safeParse(4).success).toBe(false);
  });
});

describe('severitySchema', () => {
  it('accepts every severity level', () => {
    expect(severitySchema.options).toEqual(['info', 'low', 'medium', 'high', 'critical']);
  });
});

describe('reportSchema', () => {
  const validReport = {
    id: 'report-1',
    sessionId: 'session-1',
    status: 'completed',
    summary: 'The learner deployed the app successfully.',
    score: { overall: 85, perStep: { 'step-1': 90 } },
    rootCause: null,
    suggestedFix: [],
    completedSteps: ['step-1'],
    failedSteps: [],
    generatedAt: '2025-01-01T02:00:00.000Z',
  };

  it('accepts a complete report', () => {
    const parsed = reportSchema.parse(validReport);
    expect(parsed.score.overall).toBe(85);
  });

  it('defaults perStep to an empty record', () => {
    const parsed = reportSchema.parse({ ...validReport, score: { overall: 50 } });
    expect(parsed.score.perStep).toEqual({});
  });

  it('rejects an overall score above 100', () => {
    const result = reportSchema.safeParse({
      ...validReport,
      score: { overall: 101, perStep: {} },
    });
    expect(result.success).toBe(false);
  });

  it('rejects a negative overall score', () => {
    const result = reportSchema.safeParse({
      ...validReport,
      score: { overall: -1, perStep: {} },
    });
    expect(result.success).toBe(false);
  });

  it('rejects an unknown status', () => {
    expect(reportSchema.safeParse({ ...validReport, status: 'unknown' }).success).toBe(false);
  });

  it('rejects a report with no sessionId', () => {
    const { sessionId: _sessionId, ...withoutSession } = validReport;
    expect(reportSchema.safeParse(withoutSession).success).toBe(false);
  });
});
