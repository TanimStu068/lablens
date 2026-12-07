import { eventSchema, sessionSchema, annotationSchema, type Event } from '@lablens/shared';
import type { LabRepository } from '../db/repository.js';
import { nginxContainerLab } from '../db/seed-labs.js';

/**
 * Seeds a classroom of lab attempts for the instructor views.
 *
 * The single demo session shows what one attempt looks like. The instructor
 * area needs a *class*: several students, several attempts each, a spread of
 * errors, and a spread of how long people take. This seed produces that, so
 * the funnel, the timing chart and the mistake clusters all have something to
 * show.
 *
 * The cohort is deterministic — the same students, the same attempts and the
 * same failures every time — so a screenshot taken today matches one taken
 * tomorrow.
 */

/** The step ids of the nginx lab, in order. */
const STEPS = [
  'step-1-author-dockerfile',
  'step-2-build-image',
  'step-3-run-container',
  'step-4-nginx-config',
  'step-5-verify-proxy',
  'step-6-restart-resilience',
] as const;

/** One student's attempt at the lab. */
interface Attempt {
  /** The student's id. */
  readonly studentId: string;
  /** How many attempts the student has made. */
  readonly attempt: number;
  /** The number of steps the student got through. */
  readonly stepsCompleted: number;
  /** The milliseconds the student spent on the step they got stuck on. */
  readonly stuckMs: number;
  /** The failing commands the student ran. */
  readonly failures: readonly string[];
  /** The commands that failed, repeated to make the mistake more frequent. */
  readonly repeats: number;
  /** The deepest hint the mentor had to give. */
  readonly hintLevel: number;
  /** Whether the attempt is still running. */
  readonly running: boolean;
}

/** The cohort, in the order it was seeded. */
const COHORT: readonly Attempt[] = [
  {
    studentId: 'ada',
    attempt: 2,
    stepsCompleted: 5,
    stuckMs: 240_000,
    failures: ['docker run lablens/app:1.0', 'nginx -t ./nginx.conf'],
    repeats: 1,
    hintLevel: 1,
    running: false,
  },
  {
    studentId: 'bram',
    attempt: 1,
    stepsCompleted: 2,
    stuckMs: 900_000,
    failures: ['npm ci --omit=dev', 'npm ci --omit=dev', 'docker build -t lablens/app:1.0 .'],
    repeats: 2,
    hintLevel: 2,
    running: true,
  },
  {
    studentId: 'chen',
    attempt: 1,
    stepsCompleted: 6,
    stuckMs: 30_000,
    failures: ['docker run lablens/app:1.0'],
    repeats: 1,
    hintLevel: 0,
    running: false,
  },
  {
    studentId: 'dara',
    attempt: 3,
    stepsCompleted: 1,
    stuckMs: 1_500_000,
    failures: [
      'npm ci --omit=dev',
      'npm ci --omit=dev',
      'npm ci --omit=dev',
      'docker build -t lablens/app:1.0 .',
    ],
    repeats: 3,
    hintLevel: 3,
    running: true,
  },
  {
    studentId: 'eli',
    attempt: 1,
    stepsCompleted: 4,
    stuckMs: 420_000,
    failures: ['docker run lablens/app:1.0', 'docker run lablens/app:1.0'],
    repeats: 2,
    hintLevel: 1,
    running: false,
  },
  {
    studentId: 'fern',
    attempt: 2,
    stepsCompleted: 3,
    stuckMs: 600_000,
    failures: ['npm ci --omit=dev', 'nginx -t ./nginx.conf'],
    repeats: 2,
    hintLevel: 2,
    running: false,
  },
];

/**
 * The commands that carry a student through a step.
 *
 * These are the reference solution's commands, so the drift analysis
 * attributes each one to the step it belongs to and the step funnel has
 * something to count.
 */
const STEP_COMMANDS: readonly (readonly string[])[] = [
  ['cat > Dockerfile', 'docker build -t lablens/app:1.0 .'],
  ['docker build -t lablens/app:1.0 .'],
  ['docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0', 'docker ps'],
  ['cat > /etc/nginx/conf.d/app.conf', 'nginx -t', 'nginx -s reload'],
  ['curl -I http://localhost/'],
  ['docker restart lablens-app', 'curl -I http://localhost/'],
];

/**
 * Builds the events for one attempt.
 *
 * The attempt walks the steps it completed, fails the command it was stuck on
 * as many times as the attempt records, and then stops.
 */
function buildEvents(sessionId: string, attempt: Attempt, startMs: number): Event[] {
  const events: Event[] = [];
  let seq = 0;

  /** Appends one event. */
  const push = (event: Omit<Event, 'id' | 'sessionId' | 'seq'>): void => {
    seq += 1;
    events.push(
      eventSchema.parse({
        id: `${sessionId}-evt-${seq}`,
        sessionId,
        seq,
        ...event,
      }),
    );
  };

  /** The offset of the current moment, in milliseconds from the start. */
  let offset = 0;

  for (let step = 0; step < attempt.stepsCompleted; step += 1) {
    for (const command of STEP_COMMANDS[step] ?? []) {
      offset += 20_000;
      push({
        type: 'command',
        timestamp: new Date(startMs + offset).toISOString(),
        payload: { kind: 'command', command },
      });
      offset += 5_000;
      push({
        type: 'output',
        timestamp: new Date(startMs + offset).toISOString(),
        payload: { kind: 'output', text: 'ok', stream: 'stdout' },
      });
      offset += 5_000;
      push({
        type: 'exit',
        timestamp: new Date(startMs + offset).toISOString(),
        payload: { kind: 'exit', exitCode: 0, signal: null },
      });
    }
  }

  // The failures. Each one is repeated as many times as the attempt records,
  // because a student who tries the same broken command twice is a different
  // kind of stuck from one who tries it once.
  for (const failure of attempt.failures) {
    for (let repeat = 0; repeat < attempt.repeats; repeat += 1) {
      offset += 30_000;
      push({
        type: 'command',
        timestamp: new Date(startMs + offset).toISOString(),
        payload: { kind: 'command', command: failure },
      });
      offset += 5_000;
      push({
        type: 'output',
        timestamp: new Date(startMs + offset).toISOString(),
        payload: {
          kind: 'output',
          text: `command failed: ${failure}`,
          stream: 'stderr',
        },
      });
      offset += 5_000;
      push({
        type: 'exit',
        timestamp: new Date(startMs + offset).toISOString(),
        payload: { kind: 'exit', exitCode: 1, signal: null },
      });
    }
  }

  // The time the student spent on the step they never finished.
  offset += attempt.stuckMs;

  return events;
}

/**
 * Seeds the classroom cohort.
 *
 * It is idempotent in the same way the demo seed is: the events are appended
 * by sequence number, so running it twice leaves the same state.
 */
export function seedClassroomCohort(repository: LabRepository): string[] {
  const seeded: string[] = [];
  // The cohort runs a day after the demo session, so the date-range filter
  // has something to separate.
  const cohortStart = Date.parse('2024-05-15T09:00:00.000Z');

  let index = 0;

  for (const attempt of COHORT) {
    index += 1;
    const sessionId = `session-class-${attempt.studentId}-${attempt.attempt}`;
    // Each student starts a little later than the last, so the sessions do
    // not all look simultaneous.
    const startMs = cohortStart + index * 7 * 60_000;

    const endedAtMs =
      startMs +
      attempt.stepsCompleted * 60_000 +
      attempt.failures.length * attempt.repeats * 40_000 +
      attempt.stuckMs;

    repository.upsertSession(
      sessionSchema.parse({
        id: sessionId,
        studentId: attempt.studentId,
        labId: nginxContainerLab.id,
        startedAt: new Date(startMs).toISOString(),
        // A running session has no end.
        endedAt: attempt.running ? null : new Date(endedAtMs).toISOString(),
        os: 'linux',
        shell: 'bash',
      }),
    );

    repository.appendEventsBatch(sessionId, buildEvents(sessionId, attempt, startMs));

    // The mentor's note, when the mentor had to step in.
    if (attempt.hintLevel > 0) {
      repository.appendAnnotation(
        annotationSchema.parse({
          id: `${sessionId}-ann-1`,
          sessionId,
          eventSeq: 1,
          kind: 'mistake',
          severity: attempt.hintLevel >= 2 ? 'high' : 'medium',
          message:
            attempt.hintLevel >= 2
              ? 'The student repeated a failing command and did not change the approach.'
              : 'The command failed and the student needed a nudge before moving on.',
          hintLevel: attempt.hintLevel,
        }),
      );
    }

    seeded.push(sessionId);
  }

  return seeded;
}

/** The step a student was stuck on, given how far they got. */
export function stuckStepId(stepsCompleted: number): string {
  const index = Math.min(STEPS.length - 1, stepsCompleted);
  return STEPS[index] ?? STEPS[0];
}
