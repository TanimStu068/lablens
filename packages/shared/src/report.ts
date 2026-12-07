import { z } from 'zod';
import {
  annotationSchema,
  eventSchema,
  idSchema,
  isoTimestampSchema,
  labSchema,
  sessionSchema,
} from './domain.js';

/**
 * The report model.
 *
 * A report is a *rendered artefact*: the same session produces a Markdown
 * document and a PDF, and both come from one structured source. That
 * structure is defined here so that the server, the CLI and any future
 * renderer agree on what a report contains.
 *
 * The shape of the report follows the shape of the session. Every step in
 * the lab gets a section; every command the student ran appears in the
 * section of the step it belongs to; nothing appears that is not in the
 * log.
 */

/** How a step turned out. */
export const stepOutcomeSchema = z.enum([
  /** The step's commands were run and matched. */
  'completed',
  /** The step was attempted but the commands did not match. */
  'partial',
  /** The step was never attempted. */
  'not_attempted',
  /** The step was blocked by an earlier failure. */
  'blocked',
]);
export type StepOutcome = z.infer<typeof stepOutcomeSchema>;

/** One command the student ran, with the output it produced. */
export const reportCommandSchema = z.object({
  /** The command line, exactly as recorded. */
  command: z.string(),
  /** The output, trimmed. */
  output: z.string().default(''),
  /** The exit code, when the session recorded one. */
  exitCode: z.number().int().nullable().default(null),
  /** The signal that killed the command, when one did. */
  signal: z.string().nullable().default(null),
  /** When the command ran. */
  at: isoTimestampSchema,
  /** How long the command took, when the session measured it. */
  durationMs: z.number().nonnegative().nullable().default(null),
  /** The sequence number of the command event. */
  seq: z.number().int().positive(),
});
export type ReportCommand = z.infer<typeof reportCommandSchema>;

/** A mistake the student made, and how it was resolved. */
export const reportMistakeSchema = z.object({
  /** The sequence number of the event the mistake happened at. */
  eventSeq: z.number().int().positive(),
  /** How serious it was. */
  severity: z.enum(['info', 'low', 'medium', 'high', 'critical']),
  /** What went wrong. */
  message: z.string(),
  /** How the student got past it, when the log shows they did. */
  resolution: z.string().nullable().default(null),
});
export type ReportMistake = z.infer<typeof reportMistakeSchema>;

/** One step of the lab, as it appears in the report. */
export const reportStepSchema = z.object({
  /** The step's id, from the lab. */
  id: idSchema,
  /** The step's title, from the lab. */
  title: z.string(),
  /** The step's instructions, from the lab. */
  instructions: z.string().default(''),
  /** How the step turned out. */
  outcome: stepOutcomeSchema,
  /** The commands the student ran while working on this step. */
  commands: z.array(reportCommandSchema).default([]),
  /** The mistakes made in this step, and how they were resolved. */
  mistakes: z.array(reportMistakeSchema).default([]),
  /** How long the student spent on this step, in milliseconds. */
  durationMs: z.number().nonnegative().nullable().default(null),
  /** The step's own outcome, in the learner's words, when the AI wrote one. */
  narrative: z.string().nullable().default(null),
});
export type ReportStep = z.infer<typeof reportStepSchema>;

/** One entry in the timeline. */
export const reportTimelineEntrySchema = z.object({
  /** The sequence number of the event. */
  seq: z.number().int().positive(),
  /** When it happened. */
  at: isoTimestampSchema,
  /** The command that was run, when the entry is a command. */
  command: z.string().nullable().default(null),
  /** The exit code, when there was one. */
  exitCode: z.number().int().nullable().default(null),
  /** How long it took, in milliseconds. */
  durationMs: z.number().nonnegative().nullable().default(null),
  /** A short description of what happened. */
  description: z.string(),
  /** The step this entry belongs to, when it belongs to one. */
  stepId: idSchema.nullable().default(null),
});
export type ReportTimelineEntry = z.infer<typeof reportTimelineEntrySchema>;

/** How the session ended. */
export const reportResultSchema = z.object({
  /** The overall verdict. */
  status: z.enum(['completed', 'failed', 'pending']),
  /** How far through the lab the student got, from 0 to 100. */
  progressPercent: z.number().min(0).max(100),
  /** The score, from 0 to 100. */
  score: z.number().min(0).max(100),
  /** The step ids the student completed. */
  completedSteps: z.array(idSchema).default([]),
  /** The step ids the student did not complete. */
  failedSteps: z.array(idSchema).default([]),
  /** The first place the student left the reference path. */
  firstDivergence: z.string().nullable().default(null),
  /** The commands that satisfied no step of the lab. */
  detours: z.array(z.string()).default([]),
  /**
   * The mistakes that could not be attributed to a step.
   *
   * A mistake normally belongs to the step whose command caused it. When
   * the log does not show which step that was, the mistake is reported
   * here rather than dropped: an unattributed mistake is still a mistake.
   */
  unattributedMistakes: z.array(reportMistakeSchema).default([]),
});
export type ReportResult = z.infer<typeof reportResultSchema>;

/** Why a claim in the report was removed. */
export const verificationIssueSchema = z.object({
  /** The kind of problem. */
  kind: z.enum(['unknown-command', 'unknown-number', 'unknown-output']),
  /** The text that was removed. */
  text: z.string(),
  /** Where in the report it was found. */
  location: z.string(),
  /** What to do about it. */
  action: z.enum(['dropped', 'flagged']),
  /** Why it was a problem. */
  reason: z.string(),
});
export type VerificationIssue = z.infer<typeof verificationIssueSchema>;

/** The result of checking the report against the session. */
export const verificationResultSchema = z.object({
  /** Whether the report passed. */
  passed: z.boolean(),
  /** Everything that was found wrong. */
  issues: z.array(verificationIssueSchema).default([]),
  /** How many commands the report claims. */
  commandCount: z.number().int().nonnegative().default(0),
  /** How many of those commands appear in the session. */
  verifiedCommandCount: z.number().int().nonnegative().default(0),
  /** How many numbers the report claims. */
  numberCount: z.number().int().nonnegative().default(0),
  /** How many of those numbers appear in the session. */
  verifiedNumberCount: z.number().int().nonnegative().default(0),
});
export type VerificationResult = z.infer<typeof verificationResultSchema>;

/** The section the AI writes in the student's voice. */
export const learnedSectionSchema = z.object({
  /** The reflection, in the student's voice. */
  text: z.string().default(''),
  /** Whether the AI produced this section. */
  writtenByAi: z.boolean().default(false),
  /**
   * Whether the AI's text was checked against the session.
   *
   * The section is verified like everything else. A claim the log does not
   * support is removed.
   */
  verified: z.boolean().default(true),
  /** Why the section is empty, when it is. */
  reason: z.string().nullable().default(null),
});
export type LearnedSection = z.infer<typeof learnedSectionSchema>;

/** The complete report. */
export const reportDocumentSchema = z.object({
  /** The session the report is about. */
  session: sessionSchema,
  /** The lab the session was working through. */
  lab: labSchema,
  /** The title of the report. */
  title: z.string(),
  /** The objective of the lab. */
  objective: z.string(),
  /** The name to show for the student. */
  studentName: z.string().default(''),
  /** When the session started. */
  startedAt: isoTimestampSchema,
  /** When the session ended. */
  endedAt: isoTimestampSchema.nullable(),
  /** How long the whole session took, in milliseconds. */
  totalDurationMs: z.number().nonnegative().nullable().default(null),
  /** The per-step sections, in lab order. */
  steps: z.array(reportStepSchema).default([]),
  /** The timeline, in the order things happened. */
  timeline: z.array(reportTimelineEntrySchema).default([]),
  /** How the session ended. */
  result: reportResultSchema,
  /** The AI-written reflection. */
  learned: learnedSectionSchema,
  /** The result of checking the report against the session. */
  verification: verificationResultSchema,
  /** When the report was generated. */
  generatedAt: isoTimestampSchema,
});
export type ReportDocument = z.infer<typeof reportDocumentSchema>;

/**
 * The drift findings a report draws on.
 *
 * Only the parts the report actually shows are modelled. The drift
 * analysis produces more — a similarity score, unsafe actions — but a
 * report that showed them all would be a transcript again.
 */
export const reportDriftSchema = z.object({
  /** How far through the lab the student got, from 0 to 100. */
  progressPercent: z.number().min(0).max(100).optional(),
  /** Where the session first left the reference path. */
  firstDivergence: z
    .object({
      expectedCommand: z.string().nullable().optional(),
      actualCommand: z.string().nullable().optional(),
      stepTitle: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  /** The commands that matched nothing the lab asked for. */
  detours: z.array(z.string()).default([]),
  /** How closely the session matched the reference, from 0 to 1. */
  alignmentScore: z.number().min(0).max(1).optional(),
});
export type ReportDrift = z.infer<typeof reportDriftSchema>;

/**
 * The inputs a report is built from.
 *
 * The annotations and the drift analysis are optional because a report
 * should still be possible when the AI was never involved — a session
 * recorded with `--no-ai` has no annotations and no model explanation.
 */
export const reportSourceSchema = z.object({
  session: sessionSchema,
  lab: labSchema,
  events: z.array(eventSchema).default([]),
  annotations: z.array(annotationSchema).default([]),
  /** The drift analysis, when one has been run. */
  drift: reportDriftSchema.optional(),
  /** The AI's own summary of the session, when there is one. */
  aiSummary: z.string().nullable().default(null),
  /** The step outcomes, keyed by step id, from the mechanical analysis. */
  stepOutcomes: z.record(idSchema, stepOutcomeSchema).default({}),
  /** How long each step took, keyed by step id. */
  stepDurations: z.record(idSchema, z.number().nonnegative()).default({}),
  /** The commands that belong to each step, keyed by step id. */
  stepCommands: z.record(idSchema, z.array(z.number().int().positive())).default({}),
});
export type ReportSource = z.infer<typeof reportSourceSchema>;

/**
 * A stored report.
 *
 * The document is the structured report, the Markdown is its rendered form,
 * and the PDF is optional — a PDF needs a browser, and a server without one
 * still produces a report.
 */
export const reportDocumentRecordSchema = z.object({
  /** The session the report is about. */
  sessionId: idSchema,
  /** The structured report. */
  document: reportDocumentSchema,
  /** The rendered Markdown. */
  markdown: z.string(),
  /** The rendered PDF, when one was produced. */
  pdf: z
    .custom<Uint8Array>((value) => value instanceof Uint8Array, 'Expected PDF bytes')
    .nullable()
    .default(null),
  /** Whether the verification pass found nothing unsupported. */
  verificationPassed: z.boolean().default(true),
  /** When the report was generated. */
  generatedAt: isoTimestampSchema,
});
export type ReportDocumentRecord = z.infer<typeof reportDocumentRecordSchema>;
