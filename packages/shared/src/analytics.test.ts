import { describe, expect, it } from 'vitest';
import {
  annotationSchema,
  eventSchema,
  labSchema,
  sessionSchema,
  type Annotation,
  type Event,
  type Lab,
  type Session,
} from './index.js';
import {
  NEEDS_HELP_WEIGHTS,
  buildCsv,
  collectFailures,
  errorShapeKey,
  escapeCsvValue,
  groupErrorPatterns,
  levelForScore,
  measureStepTiming,
  median,
  mean,
  scoreNeedsHelp,
} from './analytics.js';

/**
 * The needs-help scoring.
 *
 * The score is the thing an instructor acts on, so it has to be explicable:
 * every contribution to it is listed in the reasons, and the weights are
 * exported so the arithmetic can be checked rather than trusted.
 */

const lab: Lab = labSchema.parse({
  id: 'lab-1',
  title: 'Deploy a containerized app behind nginx',
  description: 'Build an image, run it, and proxy it.',
  steps: [
    {
      id: 'step-1',
      title: 'Write a Dockerfile',
      instructions: 'Write a Dockerfile.',
      expectedCommands: [],
      checks: [],
    },
    {
      id: 'step-2',
      title: 'Build the image',
      instructions: 'Build it.',
      expectedCommands: [],
      checks: [],
    },
  ],
  referenceSolution: { commands: [], files: [], notes: '' },
});

const START = Date.parse('2025-01-01T00:00:00.000Z');

/** Builds an event at a given offset from the start. */
function event(
  seq: number,
  offsetMs: number,
  type: 'command' | 'output' | 'exit',
  payload: Record<string, unknown>,
): Event {
  return eventSchema.parse({
    id: `evt-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: new Date(START + offsetMs).toISOString(),
    type,
    payload,
  });
}

/** A command event. */
function command(seq: number, offsetMs: number, text: string): Event {
  return event(seq, offsetMs, 'command', { kind: 'command', command: text });
}

/** An output event. */
function output(seq: number, offsetMs: number, text: string): Event {
  return event(seq, offsetMs, 'output', { kind: 'output', text, stream: 'stderr' });
}

/** An exit event. */
function exit(seq: number, offsetMs: number, exitCode: number): Event {
  return event(seq, offsetMs, 'exit', { kind: 'exit', exitCode, signal: null });
}

/** Builds a session. */
function makeSession(overrides: Partial<Session> = {}): Session {
  return sessionSchema.parse({
    id: 'session-1',
    studentId: 'ada',
    labId: lab.id,
    startedAt: new Date(START).toISOString(),
    endedAt: new Date(START + 60_000).toISOString(),
    os: 'linux',
    shell: 'bash',
    ...overrides,
  });
}

/** Builds an annotation. */
function makeAnnotation(overrides: Partial<Annotation> = {}): Annotation {
  return annotationSchema.parse({
    id: 'ann-1',
    sessionId: 'session-1',
    eventSeq: 3,
    kind: 'hint',
    severity: 'medium',
    message: 'Try checking the lockfile.',
    hintLevel: 2,
    ...overrides,
  });
}

describe('collectFailures', () => {
  it('finds a command that exited non-zero', () => {
    const failures = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 100, 'ERROR: failed to solve'),
      exit(3, 200, 1),
    ]);

    expect(failures).toHaveLength(1);
    expect(failures[0]?.command).toBe('docker build .');
    expect(failures[0]?.exitCode).toBe(1);
    expect(failures[0]?.output).toBe('ERROR: failed to solve');
  });

  it('ignores a command that succeeded', () => {
    const failures = collectFailures([command(1, 0, 'docker build .'), exit(2, 100, 0)]);

    expect(failures).toHaveLength(0);
  });

  it('attaches the output that followed the command', () => {
    const failures = collectFailures([
      command(1, 0, 'nginx -t'),
      output(2, 10, 'first line'),
      output(3, 20, 'second line'),
      exit(4, 30, 1),
    ]);

    expect(failures[0]?.output).toBe('first line\nsecond line');
  });

  it('does not carry an output across to the next command', () => {
    const failures = collectFailures([
      command(1, 0, 'first'),
      output(2, 10, 'output of first'),
      command(3, 20, 'second'),
      exit(4, 30, 1),
    ]);

    // The output belonged to the first command, which had no exit event of
    // its own — so the failing command has no output of its own.
    expect(failures[0]?.command).toBe('second');
    expect(failures[0]?.output).toBeNull();
  });

  it('handles a session with no events', () => {
    expect(collectFailures([])).toHaveLength(0);
  });
});

describe('levelForScore', () => {
  it('bands a score', () => {
    expect(levelForScore(0)).toBe('ok');
    expect(levelForScore(NEEDS_HELP_WEIGHTS.watchThreshold - 1)).toBe('ok');
    expect(levelForScore(NEEDS_HELP_WEIGHTS.watchThreshold)).toBe('watch');
    expect(levelForScore(NEEDS_HELP_WEIGHTS.stuckThreshold)).toBe('stuck');
    expect(levelForScore(NEEDS_HELP_WEIGHTS.criticalThreshold)).toBe('critical');
  });
});

describe('scoreNeedsHelp', () => {
  it('gives a clean session no score', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [command(1, 0, 'docker build .'), exit(2, 100, 0)],
      annotations: [],
    });

    expect(result.score).toBe(0);
    expect(result.level).toBe('ok');
    expect(result.reasons).toHaveLength(0);
    expect(result.reasons).toHaveLength(0);
  });

  it('measures a running session to its last event, not to the wall clock', () => {
    // A session recorded last week that was never closed. The wall clock is
    // years past the session, but the student only ever worked for a minute.
    const result = scoreNeedsHelp({
      session: makeSession({ endedAt: null }),
      lab,
      events: [command(1, 0, 'docker build .'), exit(2, 60_000, 1)],
      annotations: [],
      now: START + 400 * 86_400_000,
    });

    expect(result.durationMs).toBe(60_000);
  });

  it('measures an empty running session to the wall clock', () => {
    // With no events there is nothing to measure to, so the fallback is the
    // current time — but never less than zero.
    const result = scoreNeedsHelp({
      session: makeSession({ endedAt: null }),
      lab,
      events: [],
      annotations: [],
      now: START,
    });

    expect(result.durationMs).toBe(0);
  });

  it('counts a distinct mistake', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [command(1, 0, 'docker build .'), exit(2, 100, 1)],
      annotations: [],
    });

    expect(result.errorCount).toBe(1);
    expect(result.distinctErrorCount).toBe(1);
    // One distinct mistake, plus the penalty for a minute-long session that
    // ended with a failure.
    expect(result.score).toBe(
      NEEDS_HELP_WEIGHTS.perDistinctError + NEEDS_HELP_WEIGHTS.perSessionMinute,
    );
    expect(result.reasons).toContain('1 distinct mistake');
  });

  it('counts one mistake when the same command fails repeatedly', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [
        command(1, 0, 'docker build .'),
        exit(2, 100, 1),
        command(3, 200, 'docker build .'),
        exit(4, 300, 1),
        command(5, 400, 'docker build .'),
        exit(6, 500, 1),
      ],
      annotations: [],
    });

    // Three failures, but only one distinct mistake.
    expect(result.errorCount).toBe(3);
    expect(result.distinctErrorCount).toBe(1);
  });

  it('charges for failures beyond the free allowance', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [
        command(1, 0, 'a'),
        exit(2, 100, 1),
        command(3, 200, 'b'),
        exit(4, 300, 1),
        command(5, 400, 'c'),
        exit(6, 500, 1),
      ],
      annotations: [],
    });

    const expected =
      3 * NEEDS_HELP_WEIGHTS.perDistinctError +
      1 * NEEDS_HELP_WEIGHTS.perRepeatedError +
      // One minute long, with failures.
      1 * NEEDS_HELP_WEIGHTS.perSessionMinute;

    expect(result.score).toBe(Math.round(expected));
  });

  it('names the step a student is stuck on', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [command(1, 0, 'docker build .'), exit(2, 100, 1)],
      annotations: [],
      stepByEventSeq: new Map([[1, 'step-2']]),
    });

    expect(result.stuckOnStepId).toBe('step-2');
    expect(result.stuckOnStepTitle).toBe('Build the image');
  });

  it('does not mark a clean session as stuck on a step', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [command(1, 0, 'docker build .'), exit(2, 100, 0)],
      annotations: [],
      stepByEventSeq: new Map([[1, 'step-2']]),
    });

    expect(result.stuckOnStepId).toBeNull();
    expect(result.stuckOnStepTitle).toBeNull();
  });

  it('charges for time spent on a step once the grace period passes', () => {
    const stepByEventSeq = new Map([[1, 'step-2']]);
    const long = NEEDS_HELP_WEIGHTS.stepTimeGraceMs + 60_000;

    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [command(1, 0, 'docker build .'), exit(2, long, 1)],
      annotations: [],
      stepByEventSeq,
    });

    expect(result.timeOnStepMs).toBeGreaterThanOrEqual(long);
    expect(result.reasons).toContain('1 minute on one step');
  });

  it('does not charge for a short stay on a step', () => {
    // The session ends five seconds in, so the student was never on the
    // step for longer than the grace period.
    const result = scoreNeedsHelp({
      session: makeSession({ endedAt: new Date(START + 5_000).toISOString() }),
      lab,
      events: [command(1, 0, 'docker build .'), exit(2, 5_000, 1)],
      annotations: [],
      stepByEventSeq: new Map([[1, 'step-2']]),
    });

    expect(result.reasons.some((reason) => reason.includes('on one step'))).toBe(false);
  });

  it('charges for the deepest hint the mentor had to give', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [command(1, 0, 'docker build .'), exit(2, 100, 1)],
      annotations: [makeAnnotation({ hintLevel: 3 })],
    });

    expect(result.maxHintLevel).toBe(3);
    expect(result.hintCount).toBe(1);
    expect(result.reasons).toContain('needed a level 3 hint');
  });

  it('charges for an explicit help request', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [],
      annotations: [],
      helpRequested: true,
    });

    expect(result.helpRequested).toBe(true);
    expect(result.reasons).toContain('asked for help');
    expect(result.score).toBe(NEEDS_HELP_WEIGHTS.forHelpRequest);
  });

  it('caps the score at 100', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: Array.from({ length: 20 }, (_unused, index) => [
        command(index * 2 + 1, index * 1000, `command-${index}`),
        exit(index * 2 + 2, index * 1000 + 100, 1),
      ]).flat(),
      annotations: [makeAnnotation({ hintLevel: 3 })],
      helpRequested: true,
    });

    expect(result.score).toBe(100);
    expect(result.level).toBe('critical');
  });

  it('never scores below zero', () => {
    const result = scoreNeedsHelp({
      session: makeSession(),
      lab,
      events: [],
      annotations: [],
    });

    expect(result.score).toBe(0);
  });
});

describe('measureStepTiming', () => {
  it('measures the span of a step', () => {
    const timing = measureStepTiming({
      events: [command(1, 0, 'a'), command(2, 30_000, 'b'), command(3, 60_000, 'c')],
      lab,
      stepByEventSeq: new Map([
        [1, 'step-1'],
        [2, 'step-1'],
        [3, 'step-2'],
      ]),
    });

    // Step 1 ran from its first command until step 2 began.
    expect(timing.byStep.get('step-1')).toBe(60_000);
    expect(timing.byStep.get('step-2')).toBe(0);
  });

  it('measures a step that ran until the session ended', () => {
    const timing = measureStepTiming({
      events: [command(1, 0, 'a')],
      lab,
      stepByEventSeq: new Map([[1, 'step-1']]),
      sessionEndedAt: new Date(START + 90_000).toISOString(),
    });

    expect(timing.byStep.get('step-1')).toBe(90_000);
  });

  it('maps each command to its step', () => {
    const timing = measureStepTiming({
      events: [command(1, 0, 'a')],
      lab,
      stepByEventSeq: new Map([[1, 'step-1']]),
    });

    expect(timing.stepByCommandSeq.get(1)).toBe('step-1');
  });

  it('does nothing without a step mapping', () => {
    const timing = measureStepTiming({ events: [command(1, 0, 'a')], lab });

    expect(timing.byStep.size).toBe(0);
  });
});

describe('median and mean', () => {
  it('takes the middle value of an odd list', () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it('averages the middle values of an even list', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('has no median for an empty list', () => {
    expect(median([])).toBeNull();
  });

  it('averages a list', () => {
    expect(mean([2, 4, 6])).toBe(4);
    expect(mean([])).toBeNull();
  });
});

describe('errorShapeKey', () => {
  it('groups two instances of the same error together', () => {
    const left = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 10, 'ERROR: failed to solve: process "npm ci" did not complete'),
      exit(3, 20, 1),
    ])[0];
    const right = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 10, 'ERROR: failed to solve: process "npm ci" did not complete'),
      exit(3, 20, 1),
    ])[0];

    expect(left).toBeDefined();
    expect(right).toBeDefined();
    expect(errorShapeKey(left!)).toBe(errorShapeKey(right!));
  });

  it('keeps genuinely different errors apart', () => {
    const left = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 10, 'ERROR: failed to solve: process "npm ci" did not complete'),
      exit(3, 20, 1),
    ])[0];
    const right = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 10, 'ERROR: failed to solve: process "npm install" did not complete'),
      exit(3, 20, 1),
    ])[0];

    expect(left).toBeDefined();
    expect(right).toBeDefined();
    expect(errorShapeKey(left!)).not.toBe(errorShapeKey(right!));
  });

  it('separates errors from different programs', () => {
    const docker = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 10, 'address already in use'),
      exit(3, 20, 1),
    ])[0];
    const nginx = collectFailures([
      command(1, 0, 'nginx -t'),
      output(2, 10, 'address already in use'),
      exit(3, 20, 1),
    ])[0];

    expect(docker).toBeDefined();
    expect(nginx).toBeDefined();
    expect(errorShapeKey(docker!)).not.toBe(errorShapeKey(nginx!));
  });

  it('replaces hex ids so that two runs group together', () => {
    const left = collectFailures([
      command(1, 0, 'docker run x'),
      output(2, 10, 'container 3f2a91c4be08e0d7a6f5c2b1d9e8a7f6 failed'),
      exit(3, 20, 1),
    ])[0];
    const right = collectFailures([
      command(1, 0, 'docker run x'),
      output(2, 10, 'container 9911bb22cc33dd44ee55ff66aa77bb88 failed'),
      exit(3, 20, 1),
    ])[0];

    expect(left).toBeDefined();
    expect(right).toBeDefined();
    expect(errorShapeKey(left!)).toBe(errorShapeKey(right!));
  });
});

describe('groupErrorPatterns', () => {
  it('groups the same error across sessions', () => {
    const first = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 10, 'ERROR: failed to solve'),
      exit(3, 20, 1),
    ]);
    const second = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 10, 'ERROR: failed to solve'),
      exit(3, 20, 1),
    ]);

    const patterns = groupErrorPatterns({ failures: [...first, ...second] });

    expect(patterns).toHaveLength(1);
    expect(patterns[0]?.occurrences).toBe(2);
  });

  it('orders the patterns by how often they happened', () => {
    const rare = collectFailures([
      command(1, 0, 'nginx -t'),
      output(2, 10, 'nginx: [emerg] bad config'),
      exit(3, 20, 1),
    ]);
    const common = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 10, 'ERROR: failed to solve'),
      exit(3, 20, 1),
    ]);

    const patterns = groupErrorPatterns({
      failures: [...rare, ...common, ...common, ...common],
    });

    expect(patterns[0]?.occurrences).toBe(3);
    expect(patterns[1]?.occurrences).toBe(1);
  });

  it('attributes a pattern to a step', () => {
    const failures = collectFailures([
      command(1, 0, 'docker build .'),
      output(2, 10, 'ERROR: failed to solve'),
      exit(3, 20, 1),
    ]);

    const patterns = groupErrorPatterns({
      failures,
      stepByCommandSeq: new Map([[1, 'step-2']]),
    });

    expect(patterns[0]?.stepId).toBe('step-2');
  });
});

describe('escapeCsvValue', () => {
  it('leaves a plain value alone', () => {
    expect(escapeCsvValue('hello')).toBe('hello');
  });

  it('quotes a value with a comma', () => {
    expect(escapeCsvValue('a,b')).toBe('"a,b"');
  });

  it('doubles a quote inside a value', () => {
    expect(escapeCsvValue('say "hi"')).toBe('"say ""hi"""');
  });

  it('quotes a value with a newline', () => {
    expect(escapeCsvValue('a\nb')).toBe('"a\nb"');
  });

  it('renders nothing for null and undefined', () => {
    expect(escapeCsvValue(null)).toBe('');
    expect(escapeCsvValue(undefined)).toBe('');
  });

  it('renders a number', () => {
    expect(escapeCsvValue(42)).toBe('42');
  });
});

describe('buildCsv', () => {
  it('joins the headers and the rows', () => {
    const csv = buildCsv(
      ['name', 'score'],
      [
        ['ada', 90],
        ['bob', 80],
      ],
    );

    expect(csv).toBe('name,score\r\nada,90\r\nbob,80\r\n');
  });

  it('escapes the values that need it', () => {
    const csv = buildCsv(['command'], [['docker build, .']]);

    expect(csv).toBe('command\r\n"docker build, ."\r\n');
  });

  it('writes only the header for no rows', () => {
    expect(buildCsv(['a', 'b'], [])).toBe('a,b\r\n');
  });
});
