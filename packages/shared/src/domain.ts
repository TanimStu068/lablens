import { z } from 'zod';

/**
 * LabLens domain model.
 *
 * These schemas are the contract between the recorder, the server, the AI
 * client and the dashboard. Every value that enters the system from outside
 * is validated here first.
 *
 * Vocabulary:
 *  - A **Lab** is the authored exercise: a title, ordered steps, and a
 *    reference solution.
 *  - A **Step** is one stage of a lab, with instructions and checks that
 *    decide whether the learner did it correctly.
 *  - A **Session** is one student's attempt at a lab on one machine.
 *  - An **Event** is a single thing that happened during a session.
 *  - An **Annotation** is the AI's judgement about one event.
 *  - A **Report** is the end-of-session summary.
 */

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

/**
 * Opaque identifier.
 *
 * Identifiers are opaque values that the system generates, not free text. They
 * are also used to build file paths (report PDFs) and to address rows in the
 * database, so the character set is restricted to something that cannot carry
 * a path separator, a parent-directory segment, or any other shell
 * metacharacter.
 *
 * The allowed set is URL-safe and unambiguous: letters, digits, `-`, `_` and
 * `.`. A leading dot is rejected so an identifier can never be a relative
 * path segment such as `.` or `..`.
 */
export const idSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    'Identifiers may contain only letters, digits, dots, dashes and underscores, and must not start with a dot',
  );

/**
 * Whether a value is safe to use as a single path segment.
 *
 * Used by the places that turn an identifier into a file name. It is stricter
 * than {@link idSchema} because it also rejects `.` and `..` exactly, and
 * rejects anything containing a separator.
 */
export function isSafePathSegment(value: string): boolean {
  if (value.length === 0 || value.length > 128) return false;
  if (value === '.' || value === '..') return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

/** ISO-8601 timestamp. */
export const isoTimestampSchema = z.string().datetime();

/** Severity level attached to an annotation. */
export const severitySchema = z.enum(['info', 'low', 'medium', 'high', 'critical']);
export type Severity = z.infer<typeof severitySchema>;

// ---------------------------------------------------------------------------
// Step
// ---------------------------------------------------------------------------

/**
 * A single command or pattern the learner is expected to run.
 *
 * `pattern` is a regular-expression source string; it is matched against
 * command text and is never executed.
 */
export const expectedCommandSchema = z.object({
  /** Human-readable label, e.g. "Build the image". */
  description: z.string().min(1).max(500),
  /** Regular-expression source matched against the executed command. */
  pattern: z.string().min(1).max(2000),
  /** When true, the check passes if the pattern matches at least once. */
  required: z.boolean().default(true),
});
export type ExpectedCommand = z.infer<typeof expectedCommandSchema>;

/**
 * An automated verification of step completion.
 *
 * `kind` selects the strategy; the optional fields are validated by the
 * discriminated union so a check can never carry fields it does not use.
 */
export const checkSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('commandRan'),
      /** Pattern the executed command must match. */
      pattern: z.string().min(1).max(2000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('exitCode'),
      /** Expected exit code of the matched command. */
      expected: z.number().int(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('fileExists'),
      /** Path that must exist after the step. */
      path: z.string().min(1).max(1024),
    })
    .strict(),
  z
    .object({
      kind: z.literal('fileContains'),
      /** Path of the file to inspect. */
      path: z.string().min(1).max(1024),
      /** Substring the file must contain. */
      contains: z.string().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      kind: z.literal('manual'),
      /** Description of what a human reviewer should confirm. */
      description: z.string().min(1).max(2000),
    })
    .strict(),
]);
export type Check = z.infer<typeof checkSchema>;

/** One stage of a lab. */
export const stepSchema = z.object({
  id: idSchema,
  title: z.string().min(1).max(200),
  /** Narrative instructions shown to the learner. */
  instructions: z.string().min(1).max(20_000),
  /** Commands or command patterns this step expects. */
  expectedCommands: z.array(expectedCommandSchema).default([]),
  /** Verifications that decide whether the step was completed. */
  checks: z.array(checkSchema).default([]),
});
export type Step = z.infer<typeof stepSchema>;

// ---------------------------------------------------------------------------
// Lab
// ---------------------------------------------------------------------------

/**
 * The reference solution for a lab.
 *
 * `commands` is the canonical, working sequence; `notes` explains the intent
 * of each part.
 */
export const referenceSolutionSchema = z.object({
  /** Ordered commands that solve the lab. */
  commands: z.array(z.string().min(1).max(4096)).default([]),
  /** Files the solution creates or modifies, with their contents. */
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        content: z.string().max(1_000_000),
      }),
    )
    .default([]),
  /** Free-form explanation of the approach. */
  notes: z.string().max(50_000).default(''),
});
export type ReferenceSolution = z.infer<typeof referenceSolutionSchema>;

/** An authored lab exercise. */
export const labSchema = z.object({
  id: idSchema,
  title: z.string().min(1).max(200),
  /** Short description of the goal. */
  description: z.string().min(1).max(10_000),
  /** Ordered steps the learner works through. */
  steps: z.array(stepSchema),
  /** The canonical solution used for comparison and hints. */
  referenceSolution: referenceSolutionSchema,
});
export type Lab = z.infer<typeof labSchema>;

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/** Operating system the session ran on. */
export const osSchema = z.enum(['linux', 'darwin', 'win32', 'other']);

/** Shell the session ran in. */
export const shellSchema = z.enum(['bash', 'zsh', 'fish', 'sh', 'powershell', 'cmd', 'other']);

/** One student's attempt at a lab. */
export const sessionSchema = z.object({
  id: idSchema,
  /** Identifier of the student running the lab. */
  studentId: idSchema,
  /** Identifier of the lab being attempted. */
  labId: idSchema,
  startedAt: isoTimestampSchema,
  /** Null while the session is still running. */
  endedAt: isoTimestampSchema.nullable(),
  os: osSchema,
  shell: shellSchema,
});
export type Session = z.infer<typeof sessionSchema>;

// ---------------------------------------------------------------------------
// Event
// ---------------------------------------------------------------------------

/** The kinds of things that can happen during a session. */
export const eventTypeSchema = z.enum(['command', 'output', 'exit', 'fileChange', 'note']);
export type EventType = z.infer<typeof eventTypeSchema>;

/**
 * Payload shapes per event type.
 *
 * A `command` event carries the command text; an `exit` event carries the
 * status code; a `fileChange` event describes a path change; `output` and
 * `note` carry free text.
 */
export const eventPayloadSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('command'),
      command: z.string().min(1).max(4096),
      cwd: z.string().max(1024).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('output'),
      text: z.string().max(1_000_000),
      stream: z.enum(['stdout', 'stderr']).default('stdout'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('exit'),
      exitCode: z.number().int(),
      signal: z.string().max(64).nullable().default(null),
    })
    .strict(),
  z
    .object({
      kind: z.literal('fileChange'),
      path: z.string().min(1).max(1024),
      change: z.enum(['created', 'modified', 'deleted', 'renamed']),
    })
    .strict(),
  z
    .object({
      kind: z.literal('note'),
      text: z.string().max(100_000),
    })
    .strict(),
]);
export type EventPayload = z.infer<typeof eventPayloadSchema>;

/** A single thing that happened during a session. */
export const eventSchema = z
  .object({
    id: idSchema,
    sessionId: idSchema,
    /** Monotonic sequence number within the session, starting at 1. */
    seq: z.number().int().positive(),
    timestamp: isoTimestampSchema,
    type: eventTypeSchema,
    payload: eventPayloadSchema,
  })
  .refine((event) => event.type === event.payload.kind, {
    message: 'Event type must match the payload kind',
    path: ['type'],
  });
export type Event = z.infer<typeof eventSchema>;

// ---------------------------------------------------------------------------
// Annotation
// ---------------------------------------------------------------------------

/** What kind of observation the AI made. */
export const annotationKindSchema = z.enum(['mistake', 'hint', 'milestone', 'drift']);
export type AnnotationKind = z.infer<typeof annotationKindSchema>;

/**
 * How much help the learner should be given.
 *
 * 0 = no hint, 1 = nudge, 2 = directional hint, 3 = full guidance.
 */
export const hintLevelSchema = z.number().int().min(0).max(3);

/** The AI's judgement about one event. */
export const annotationSchema = z.object({
  id: idSchema,
  sessionId: idSchema,
  /** Sequence number of the event this annotation refers to. */
  eventSeq: z.number().int().positive(),
  kind: annotationKindSchema,
  severity: severitySchema,
  message: z.string().min(1).max(20_000),
  hintLevel: hintLevelSchema,
});
export type Annotation = z.infer<typeof annotationSchema>;

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

/** Outcome of a completed session. */
export const reportStatusSchema = z.enum(['pending', 'completed', 'failed']);
export type ReportStatus = z.infer<typeof reportStatusSchema>;

/** How closely the learner matched the reference solution. */
export const scoreSchema = z.object({
  /** Overall score from 0 to 100. */
  overall: z.number().min(0).max(100),
  /** Per-step completion, keyed by step id. */
  perStep: z.record(idSchema, z.number().min(0).max(100)).default({}),
});
export type Score = z.infer<typeof scoreSchema>;

/**
 * The end-of-session summary produced by the AI.
 *
 * `rootCause` and `suggestedFix` are only meaningful when the session
 * contained a mistake; both are optional for that reason.
 */
export const reportSchema = z.object({
  id: idSchema,
  sessionId: idSchema,
  status: reportStatusSchema,
  summary: z.string().max(50_000).default(''),
  score: scoreSchema,
  /** Root cause of the primary failure, if any. */
  rootCause: z.string().max(50_000).nullable().default(null),
  /** Concrete remediation steps, if any. */
  suggestedFix: z.array(z.string().min(1).max(4096)).default([]),
  /** Step ids the learner completed successfully. */
  completedSteps: z.array(idSchema).default([]),
  /** Step ids the learner did not complete. */
  failedSteps: z.array(idSchema).default([]),
  generatedAt: isoTimestampSchema,
});
export type Report = z.infer<typeof reportSchema>;
