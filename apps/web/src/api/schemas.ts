import { z } from 'zod';
import {
  annotationSchema,
  classOverviewSchema,
  commonMistakesReportSchema,
  eventSchema,
  helpRequestSchema,
  idSchema,
  labAnalyticsSchema,
  labSchema,
  reportDocumentSchema,
  sessionSchema,
  studentDetailSchema,
} from '@lablens/shared';

/**
 * Wire schemas for the dashboard's API client.
 *
 * Everything the server returns is validated here before it reaches a
 * component. The domain objects come straight from `@lablens/shared`, so the
 * dashboard and the server agree on the contract by construction rather than
 * by a hand-written copy that can drift.
 */

/** The `{ error }` body every failing route returns. */
export const apiErrorSchema = z.object({
  error: z.string(),
});
export type ApiError = z.output<typeof apiErrorSchema>;

/** `GET /api/labs` */
export const labListResponseSchema = z.object({
  labs: z.array(labSchema),
});
export type LabListResponse = z.output<typeof labListResponseSchema>;

/** `GET /api/labs/:id` */
export const labResponseSchema = labSchema;
export type LabResponse = z.output<typeof labResponseSchema>;

/** `GET /api/sessions` */
export const sessionListResponseSchema = z.object({
  sessions: z.array(sessionSchema),
});
export type SessionListResponse = z.output<typeof sessionListResponseSchema>;

/** `GET /api/sessions/:id` */
export const sessionResponseSchema = sessionSchema;
export type SessionResponse = z.output<typeof sessionResponseSchema>;

/** `GET /api/sessions/:id/events` */
export const eventListResponseSchema = z.object({
  events: z.array(eventSchema),
});
export type EventListResponse = z.output<typeof eventListResponseSchema>;

/** `GET /api/sessions/:id/annotations` */
export const annotationListResponseSchema = z.object({
  annotations: z.array(annotationSchema),
});
export type AnnotationListResponse = z.output<typeof annotationListResponseSchema>;

/** `GET /api/sessions/:id/report` — the legacy AI summary. */
export const legacyReportSchema = z.object({
  id: idSchema,
  sessionId: idSchema,
  status: z.enum(['pending', 'completed', 'failed']),
  summary: z.string().default(''),
  score: z.object({
    overall: z.number().min(0).max(100),
    perStep: z.record(z.string(), z.number().min(0).max(100)).default({}),
  }),
  rootCause: z.string().nullable().default(null),
  suggestedFix: z.array(z.string()).default([]),
  completedSteps: z.array(z.string()).default([]),
  failedSteps: z.array(z.string()).default([]),
  generatedAt: z.string(),
});
export type LegacyReport = z.output<typeof legacyReportSchema>;

/** `POST /api/sessions/:id/report/generate` */
export const generateReportResponseSchema = z.object({
  document: reportDocumentSchema,
  markdown: z.string(),
  verificationPassed: z.boolean(),
});
export type GenerateReportResponse = z.output<typeof generateReportResponseSchema>;

/** `GET /api/sessions/:id/report/document?format=json` */
export const reportDocumentResponseSchema = reportDocumentSchema;
export type ReportDocumentResponse = z.output<typeof reportDocumentResponseSchema>;

/** `GET /api/ai/status` */
export const aiStatusSchema = z.object({
  enabled: z.boolean(),
  models: z.array(z.string()),
});
export type AiStatus = z.output<typeof aiStatusSchema>;

/** `POST /api/sessions/:id/mentor` */
export const mentorHintResponseSchema = z.object({
  sessionId: idSchema,
  hint: z.object({
    level: z.enum(['nudge', 'pointer', 'explanation', 'solution']),
    message: z.string(),
    suggestedCommand: z.string(),
  }),
  hintLevel: z.number().int().min(0).max(3).nullable().default(null),
  level: z.enum(['nudge', 'pointer', 'explanation', 'solution']).nullable().default(null),
  escalationReason: z
    .enum(['first_occurrence', 'repeat_threshold', 'time_threshold', 'explicit_request'])
    .nullable()
    .default(null),
  rootCause: z.string().nullable().default(null),
  annotationId: idSchema.nullable().default(null),
});
export type MentorHintResponse = z.output<typeof mentorHintResponseSchema>;

/** How a step of the lab turned out relative to the reference solution. */
export const driftStepStatusSchema = z.enum(['completed', 'skipped', 'out_of_order', 'diverged']);
export type DriftStepStatus = z.output<typeof driftStepStatusSchema>;

/** `POST /api/sessions/:id/drift` */
export const driftAnalysisResponseSchema = z.object({
  sessionId: idSchema,
  analysis: z.object({
    sessionId: idSchema,
    labId: idSchema,
    steps: z.array(
      z.object({
        stepId: idSchema,
        stepTitle: z.string(),
        stepIndex: z.number().int(),
        status: driftStepStatusSchema,
        score: z.number().min(0).max(1),
        referenceCommands: z.array(z.string()),
        matchedCommands: z.array(z.string()),
        explanation: z.string(),
      }),
    ),
    firstDivergence: z
      .object({
        expectedCommand: z.string().nullable(),
        actualCommand: z.string().nullable(),
        stepId: idSchema.nullable(),
        stepTitle: z.string().nullable(),
        explanation: z.string(),
      })
      .nullable(),
    progressPercent: z.number().min(0).max(100),
    explanation: z.string(),
    unsafeActions: z.array(
      z.object({
        ruleId: z.string(),
        command: z.string(),
        message: z.string(),
        recommendation: z.string(),
        severity: z.enum(['low', 'medium', 'high', 'critical']),
      }),
    ),
    safetySeverity: z.enum(['low', 'medium', 'high', 'critical']).nullable().default(null),
    alignmentScore: z.number().min(0).max(1),
    studentCommands: z.array(z.string()),
    detours: z.array(z.string()),
  }),
  annotationIds: z.array(z.string()),
  modelUsed: z.boolean(),
});
export type DriftAnalysisResponse = z.output<typeof driftAnalysisResponseSchema>;

// ---------------------------------------------------------------------------
// Instructor analytics
// ---------------------------------------------------------------------------

/**
 * The filters the instructor views accept.
 *
 * The dates are sent as ISO instants. The server treats `from` as inclusive
 * and `to` as exclusive, so consecutive windows do not double-count.
 */
export const analyticsFilterSchema = z.object({
  labId: idSchema.optional(),
  studentId: idSchema.optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});
export type AnalyticsFilter = z.output<typeof analyticsFilterSchema>;

/** `GET /api/instructor/overview` */
export const classOverviewResponseSchema = classOverviewSchema;
export type ClassOverviewResponse = z.output<typeof classOverviewResponseSchema>;

/** `GET /api/instructor/labs/:id/analytics` */
export const labAnalyticsResponseSchema = labAnalyticsSchema;
export type LabAnalyticsResponse = z.output<typeof labAnalyticsResponseSchema>;

/** `GET /api/instructor/students/:studentId` */
export const studentDetailResponseSchema = studentDetailSchema;
export type StudentDetailResponse = z.output<typeof studentDetailResponseSchema>;

/** `GET /api/instructor/labs/:id/mistakes` */
export const commonMistakesResponseSchema = commonMistakesReportSchema;
export type CommonMistakesResponse = z.output<typeof commonMistakesResponseSchema>;

/** `POST /api/sessions/:id/help-request` */
export const helpRequestResponseSchema = helpRequestSchema;
export type HelpRequestResponse = z.output<typeof helpRequestResponseSchema>;

/** `GET /api/instructor/help-requests` */
export const helpRequestListResponseSchema = z.object({
  requests: z.array(helpRequestSchema),
});
export type HelpRequestListResponse = z.output<typeof helpRequestListResponseSchema>;
