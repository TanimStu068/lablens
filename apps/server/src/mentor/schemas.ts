import { z } from 'zod';

/**
 * The schemas for the mentor's model outputs.
 *
 * Every structured output is validated against one of these before it is
 * used, so a malformed model response is an error rather than a hint with
 * missing text.
 */

/** The classification a model produces for a failure. */
export const failureClassificationSchema = z.object({
  /** Whether this is a genuine mistake rather than an expected step. */
  isMistake: z.boolean(),
  /** The category of failure, matching the triage categories. */
  category: z.enum([
    'permission_denied',
    'port_in_use',
    'command_not_found',
    'syntax_error',
    'wrong_directory',
    'file_not_found',
    'network',
    'unknown',
  ]),
  /** How severe the mistake is. */
  severity: z.enum(['info', 'low', 'medium', 'high', 'critical']),
  /** How confident the classifier is. */
  confidence: z.number().min(0).max(1),
  /** One sentence describing what went wrong. */
  message: z.string().min(1).max(2000),
});
export type FailureClassification = z.infer<typeof failureClassificationSchema>;

/** The hint a model produces at one level of the ladder. */
export const mentorHintSchema = z.object({
  /** The level this hint is written for. */
  level: z.enum(['nudge', 'pointer', 'explanation', 'solution']),
  /** The hint text. */
  message: z.string().min(1).max(4000),
  /** A command the student could run, when one helps. */
  suggestedCommand: z.string().max(4096),
});
export type MentorHint = z.infer<typeof mentorHintSchema>;

/** The root-cause analysis produced by the expensive model. */
export const rootCauseAnalysisSchema = z.object({
  /** The specific cause of the failure. */
  rootCause: z.string().min(1).max(4000),
  /** The category of failure. */
  category: z.enum([
    'permission_denied',
    'port_in_use',
    'command_not_found',
    'syntax_error',
    'wrong_directory',
    'file_not_found',
    'network',
    'unknown',
  ]),
  /** The lines of output that support the analysis. */
  evidence: z.array(z.string().max(2000)).max(10).default([]),
  /** Concrete remediation steps, in order. */
  suggestedFix: z.array(z.string().min(1).max(2000)).max(10).default([]),
  /** How confident the analysis is. */
  confidence: z.number().min(0).max(1),
});
export type RootCauseAnalysis = z.infer<typeof rootCauseAnalysisSchema>;
