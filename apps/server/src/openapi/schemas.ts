import { z } from 'zod';

/**
 * JSON Schema fragments used by the OpenAPI document.
 *
 * Fastify's Swagger plugin accepts raw JSON Schema for request bodies and
 * responses. Keeping those definitions here — separate from the zod schemas
 * that actually validate at runtime — lets the documented contract and the
 * enforced contract stay side by side and be compared in tests.
 */

const errorResponse = {
  type: 'object',
  properties: {
    error: { type: 'string' },
  },
  required: ['error'],
} as const;

export const errorSchema = errorResponse;

export const healthResponseSchema = {
  type: 'object',
  properties: { status: { type: 'string', examples: ['ok'] } },
  required: ['status'],
} as const;

export const labSchemaJson = {
  type: 'object',
  properties: {
    id: { type: 'string', examples: ['deploy-container-behind-nginx'] },
    title: { type: 'string' },
    description: { type: 'string' },
    steps: { type: 'array', items: { type: 'object', additionalProperties: true } },
    referenceSolution: { type: 'object', additionalProperties: true },
  },
  required: ['id', 'title', 'description', 'steps', 'referenceSolution'],
} as const;

export const sessionSchemaJson = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    studentId: { type: 'string' },
    labId: { type: 'string' },
    startedAt: { type: 'string', format: 'date-time' },
    endedAt: { type: 'string', format: 'date-time', nullable: true },
    os: { type: 'string', enum: ['linux', 'darwin', 'win32', 'other'] },
    shell: {
      type: 'string',
      enum: ['bash', 'zsh', 'fish', 'sh', 'powershell', 'cmd', 'other'],
    },
  },
  required: ['id', 'studentId', 'labId', 'startedAt', 'endedAt', 'os', 'shell'],
} as const;

export const eventSchemaJson = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    sessionId: { type: 'string' },
    seq: { type: 'integer', minimum: 1 },
    timestamp: { type: 'string', format: 'date-time' },
    type: {
      type: 'string',
      enum: ['command', 'output', 'exit', 'fileChange', 'note'],
    },
    payload: { type: 'object', additionalProperties: true },
  },
  required: ['id', 'sessionId', 'seq', 'timestamp', 'type', 'payload'],
} as const;

export const annotationSchemaJson = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    sessionId: { type: 'string' },
    eventSeq: { type: 'integer', minimum: 1 },
    kind: { type: 'string', enum: ['mistake', 'hint', 'milestone', 'drift'] },
    severity: {
      type: 'string',
      enum: ['info', 'low', 'medium', 'high', 'critical'],
    },
    message: { type: 'string' },
    hintLevel: { type: 'integer', minimum: 0, maximum: 3 },
  },
  required: ['id', 'sessionId', 'eventSeq', 'kind', 'severity', 'message', 'hintLevel'],
} as const;

export const createSessionBodySchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 128 },
    studentId: { type: 'string', minLength: 1, maxLength: 128 },
    labId: { type: 'string', minLength: 1, maxLength: 128 },
    startedAt: { type: 'string', format: 'date-time' },
    endedAt: { type: 'string', format: 'date-time', nullable: true },
    os: { type: 'string', enum: ['linux', 'darwin', 'win32', 'other'] },
    shell: {
      type: 'string',
      enum: ['bash', 'zsh', 'fish', 'sh', 'powershell', 'cmd', 'other'],
    },
  },
  required: ['id', 'studentId', 'labId', 'startedAt', 'os', 'shell'],
} as const;

export const createLabBodySchema = labSchemaJson;

export const appendEventsBodySchema = {
  type: 'object',
  properties: {
    events: {
      type: 'array',
      items: eventSchemaJson,
      minItems: 1,
      maxItems: 500,
    },
    annotations: {
      type: 'array',
      items: annotationSchemaJson,
      maxItems: 500,
    },
    aiAllowed: {
      type: 'boolean',
      description:
        'Whether this session may be sent to an AI provider. The recorder decides ' +
        'this — the student consented, or they passed --no-ai — and the server ' +
        'honours it: a session recorded with --no-ai never reaches a model.',
    },
  },
  required: ['events'],
} as const;

export const sessionListResponseSchema = {
  type: 'object',
  properties: { sessions: { type: 'array', items: sessionSchemaJson } },
  required: ['sessions'],
} as const;

export const labListResponseSchema = {
  type: 'object',
  properties: { labs: { type: 'array', items: labSchemaJson } },
  required: ['labs'],
} as const;

export const eventListResponseSchema = {
  type: 'object',
  properties: { events: { type: 'array', items: eventSchemaJson } },
  required: ['events'],
} as const;

/**
 * A window of a session's events.
 *
 * `nextAfterSeq` is the sequence number to pass as `afterSeq` to fetch the
 * following page; it is `null` when the page is the last one. The
 * unpaginated response carries neither field, so they are not required.
 */
export const eventPageResponseSchema = {
  type: 'object',
  properties: {
    events: { type: 'array', items: eventSchemaJson },
    nextAfterSeq: {
      type: ['integer', 'null'],
      description: 'Sequence number to pass as afterSeq for the next page, or null at the end',
    },
    total: { type: 'integer', description: 'Total number of events in the session' },
  },
  required: ['events'],
} as const;

export const appendEventsResponseSchema = {
  type: 'object',
  properties: {
    accepted: { type: 'integer', description: 'Number of newly inserted events' },
    duplicates: { type: 'integer', description: 'Number of events skipped as duplicates' },
    eventIds: { type: 'array', items: { type: 'string' } },
    annotationIds: { type: 'array', items: { type: 'string' } },
  },
  required: ['accepted', 'duplicates', 'eventIds', 'annotationIds'],
} as const;

/** The zod schema for the events batch body, enforcing the documented shape. */
export const appendEventsBodyZod = z.object({
  events: z.array(z.unknown()).min(1).max(500),
  annotations: z.array(z.unknown()).max(500).optional(),
});

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

/** The hint the AI produces for a stuck student. */
export const aiHintSchema = z.object({
  hintLevel: z.number().int().min(1).max(3),
  message: z.string().min(1).max(4000),
  suggestedCommand: z.string().max(4096),
});
export type AiHint = z.infer<typeof aiHintSchema>;

export const aiHintJson = {
  type: 'object',
  properties: {
    hintLevel: { type: 'integer', minimum: 1, maximum: 3 },
    message: { type: 'string' },
    suggestedCommand: { type: 'string' },
  },
  required: ['hintLevel', 'message', 'suggestedCommand'],
} as const;

export const aiHintResponseSchema = {
  type: 'object',
  properties: {
    sessionId: { type: 'string' },
    hint: aiHintJson,
    model: { type: 'string', description: 'The model label that served the request' },
    usedFallback: {
      type: 'boolean',
      description: 'True when a fallback model served the request',
    },
  },
  required: ['sessionId', 'hint', 'model', 'usedFallback'],
} as const;

export const aiUsageRecordJson = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    timestamp: { type: 'string' },
    taskType: { type: 'string' },
    modelLabel: { type: 'string' },
    modelCode: { type: 'string' },
    inputTokens: { type: 'integer' },
    outputTokens: { type: 'integer' },
    totalTokens: { type: 'integer' },
    latencyMs: { type: 'number' },
    estimatedCostUsd: {
      type: 'number',
      nullable: true,
      description: 'Null when the model price is unknown',
    },
    attempts: { type: 'integer' },
    usedFallback: { type: 'boolean' },
    hadRepair: { type: 'boolean' },
    success: { type: 'boolean' },
    errorMessage: { type: 'string', nullable: true },
  },
  required: ['id', 'timestamp', 'taskType', 'modelLabel', 'modelCode'],
} as const;

export const aiUsageResponseSchema = {
  type: 'object',
  properties: {
    records: { type: 'array', items: aiUsageRecordJson },
    summary: {
      type: 'object',
      properties: {
        calls: { type: 'integer' },
        inputTokens: { type: 'integer' },
        outputTokens: { type: 'integer' },
        totalTokens: { type: 'integer' },
        estimatedCostUsd: { type: 'number', nullable: true },
        averageLatencyMs: { type: 'number' },
      },
      required: ['calls', 'inputTokens', 'outputTokens', 'totalTokens'],
    },
  },
  required: ['records', 'summary'],
} as const;

export const mentorHintJson = {
  type: 'object',
  properties: {
    level: {
      type: 'string',
      enum: ['nudge', 'pointer', 'explanation', 'solution'],
      description: 'The rung of the hint ladder this hint sits on',
    },
    message: { type: 'string', description: 'What the mentor said' },
    suggestedCommand: {
      type: 'string',
      description: 'A command to try, when the level allows one',
    },
  },
  required: ['level', 'message', 'suggestedCommand'],
} as const;

/**
 * A mistake recorded in a report.
 *
 * The same shape is used for a mistake attributed to a step and for one
 * that could not be attributed, so it is defined once.
 */
export const reportMistakeJson = {
  type: 'object',
  properties: {
    eventSeq: { type: 'integer', description: 'The event the mistake happened at' },
    severity: {
      type: 'string',
      enum: ['info', 'low', 'medium', 'high', 'critical'],
    },
    message: { type: 'string', description: 'What went wrong' },
    resolution: {
      type: ['string', 'null'],
      description: 'The command that resolved it, when one did',
    },
  },
  required: ['eventSeq', 'severity', 'message'],
} as const;

/** The report document, as it is returned by the API. */
export const reportDocumentJson = {
  type: 'object',
  properties: {
    // The session and the lab travel with the document. The shared schema
    // requires them, and a response serializer that omits them would strip
    // them from the body — leaving a document that no longer matches the
    // contract it was built from.
    session: { ...sessionSchemaJson, description: 'The session the report is about' },
    lab: { ...labSchemaJson, description: 'The lab the session was working through' },
    title: { type: 'string', description: 'The title of the report' },
    objective: { type: 'string', description: 'The goal of the lab' },
    studentName: { type: 'string', description: 'The name shown for the student' },
    startedAt: { type: 'string', description: 'When the session started' },
    endedAt: {
      type: ['string', 'null'],
      description: 'When the session ended, or null while it is running',
    },
    totalDurationMs: {
      type: ['number', 'null'],
      description: 'How long the session took, in milliseconds',
    },
    steps: {
      type: 'array',
      description: 'One section per step of the lab',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          instructions: { type: 'string' },
          outcome: {
            type: 'string',
            enum: ['completed', 'partial', 'not_attempted', 'blocked'],
          },
          durationMs: { type: ['number', 'null'] },
          narrative: {
            type: ['string', 'null'],
            description: "The step's outcome in the learner's words, when the AI wrote one",
          },
          commands: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                command: { type: 'string', description: 'The command that was run' },
                output: { type: 'string', description: 'The output it produced' },
                exitCode: { type: ['number', 'null'] },
                signal: { type: ['string', 'null'] },
                at: { type: 'string' },
                durationMs: { type: ['number', 'null'] },
                seq: { type: 'integer', description: 'The sequence number of the command' },
              },
              required: ['command', 'output', 'seq'],
            },
          },
          mistakes: {
            type: 'array',
            items: reportMistakeJson,
          },
        },
        required: ['id', 'title', 'outcome', 'commands', 'mistakes'],
      },
    },
    timeline: {
      type: 'array',
      description: 'Everything that happened, in order',
      items: {
        type: 'object',
        properties: {
          seq: { type: 'number' },
          at: { type: 'string' },
          description: { type: 'string' },
          command: { type: ['string', 'null'] },
          exitCode: { type: ['number', 'null'] },
          durationMs: { type: ['number', 'null'] },
          stepId: { type: ['string', 'null'] },
        },
        required: ['seq', 'at', 'description'],
      },
    },
    result: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['completed', 'failed', 'pending'] },
        progressPercent: { type: 'number' },
        score: { type: 'number' },
        completedSteps: { type: 'array', items: { type: 'string' } },
        failedSteps: { type: 'array', items: { type: 'string' } },
        firstDivergence: { type: ['string', 'null'] },
        detours: { type: 'array', items: { type: 'string' } },
        unattributedMistakes: {
          type: 'array',
          description: 'The mistakes that could not be attributed to a step',
          items: reportMistakeJson,
        },
      },
      required: ['status', 'progressPercent', 'score'],
    },
    learned: {
      type: 'object',
      description: 'The AI-written reflection, when there is one',
      properties: {
        text: { type: 'string' },
        writtenByAi: { type: 'boolean' },
        verified: { type: 'boolean' },
        reason: {
          type: ['string', 'null'],
          description: 'Why the reflection is missing, when it is',
        },
      },
      required: ['text', 'writtenByAi', 'verified'],
    },
    verification: {
      type: 'object',
      description: 'The result of checking the report against the session log',
      properties: {
        passed: { type: 'boolean' },
        issues: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: ['unknown-command', 'unknown-number', 'unknown-output'],
              },
              text: { type: 'string' },
              location: { type: 'string' },
              action: { type: 'string', enum: ['dropped', 'flagged'] },
              reason: { type: 'string' },
            },
            required: ['kind', 'text', 'action'],
          },
        },
        commandCount: { type: 'number' },
        verifiedCommandCount: { type: 'number' },
        numberCount: { type: 'number' },
        verifiedNumberCount: { type: 'number' },
      },
      required: ['passed', 'issues'],
    },
    generatedAt: { type: 'string' },
  },
  required: [
    'session',
    'lab',
    'title',
    'objective',
    'studentName',
    'startedAt',
    'endedAt',
    'totalDurationMs',
    'steps',
    'timeline',
    'result',
    'learned',
    'verification',
    'generatedAt',
  ],
} as const;

/** The response from generating a report. */
export const generateReportResponseSchema = {
  type: 'object',
  properties: {
    document: reportDocumentJson,
    markdown: { type: 'string', description: 'The rendered Markdown report' },
    verificationPassed: {
      type: 'boolean',
      description: 'Whether every claim in the report is supported by the log',
    },
  },
  required: ['document', 'markdown', 'verificationPassed'],
} as const;

/** The body of a report generation request. */
export const generateReportBodySchema = {
  type: 'object',
  properties: {
    includePdf: {
      type: 'boolean',
      description: 'Whether to render a PDF as well',
      default: false,
    },
    aiAllowed: {
      type: 'boolean',
      description:
        'Whether a model may write the reflection. A session recorded with --no-ai is never sent to a model, whatever this says.',
    },
  },
  additionalProperties: false,
} as const;

export const mentorRootCauseJson = {
  type: 'object',
  properties: {
    rootCause: { type: 'string' },
    category: { type: 'string' },
    evidence: { type: 'array', items: { type: 'string' } },
    suggestedFix: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'number' },
  },
  required: ['rootCause', 'category', 'confidence'],
} as const;

export const mentorHintResponseSchema = {
  type: 'object',
  properties: {
    sessionId: { type: 'string' },
    hint: mentorHintJson,
    hintLevel: {
      type: 'integer',
      minimum: 0,
      maximum: 3,
      description: 'The numeric level, 0 (nudge) through 3 (solution)',
    },
    level: {
      type: 'string',
      enum: ['nudge', 'pointer', 'explanation', 'solution'],
      description: 'The name of the level that was released',
    },
    escalationReason: {
      type: 'string',
      nullable: true,
      enum: ['first_occurrence', 'repeat_threshold', 'time_threshold', 'explicit_request', null],
      description: 'Why this level was released rather than a gentler one',
    },
    rootCause: {
      ...mentorRootCauseJson,
      nullable: true,
      description: 'Present only when the expensive root-cause model ran',
    },
    annotationId: {
      type: 'string',
      nullable: true,
      description: 'The annotation that was persisted for this hint',
    },
  },
  required: ['sessionId', 'hint', 'hintLevel', 'level', 'annotationId'],
} as const;

// ---------------------------------------------------------------------------
// Drift
// ---------------------------------------------------------------------------

export const driftStepJson = {
  type: 'object',
  properties: {
    stepId: { type: 'string' },
    stepTitle: { type: 'string' },
    stepIndex: { type: 'integer', minimum: 0 },
    status: {
      type: 'string',
      enum: ['completed', 'skipped', 'out_of_order', 'diverged'],
      description: 'How the student handled this step relative to the reference solution',
    },
    score: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      description: 'The fraction of the step’s reference commands the student matched',
    },
    referenceCommands: { type: 'array', items: { type: 'string' } },
    matchedCommands: { type: 'array', items: { type: 'string' } },
    explanation: { type: 'string' },
  },
  required: ['stepId', 'stepTitle', 'stepIndex', 'status', 'score', 'explanation'],
} as const;

export const driftUnsafeActionJson = {
  type: 'object',
  properties: {
    ruleId: { type: 'string', description: 'The safety rule that fired' },
    severity: {
      type: 'string',
      enum: ['info', 'low', 'medium', 'high', 'critical'],
    },
    command: { type: 'string' },
    message: { type: 'string' },
    recommendation: {
      type: 'string',
      description: 'What the student should do instead',
    },
  },
  required: ['ruleId', 'severity', 'command', 'message', 'recommendation'],
} as const;

export const driftDivergenceJson = {
  type: 'object',
  nullable: true,
  properties: {
    expectedCommand: { type: 'string', nullable: true },
    actualCommand: { type: 'string', nullable: true },
    stepId: { type: 'string', nullable: true },
    stepTitle: { type: 'string', nullable: true },
    explanation: { type: 'string' },
  },
  required: ['expectedCommand', 'actualCommand', 'stepId', 'stepTitle', 'explanation'],
} as const;

export const driftAnalysisJson = {
  type: 'object',
  properties: {
    sessionId: { type: 'string' },
    labId: { type: 'string' },
    steps: { type: 'array', items: driftStepJson },
    firstDivergence: driftDivergenceJson,
    progressPercent: {
      type: 'number',
      minimum: 0,
      maximum: 100,
      description: 'How far through the lab the session got',
    },
    explanation: {
      type: 'string',
      description: 'The plain-English explanation of the drift',
    },
    unsafeActions: { type: 'array', items: driftUnsafeActionJson },
    safetySeverity: {
      type: 'string',
      enum: ['info', 'low', 'medium', 'high', 'critical', null],
      nullable: true,
    },
    alignmentScore: { type: 'number', minimum: 0, maximum: 1 },
    studentCommands: { type: 'array', items: { type: 'string' } },
    detours: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'sessionId',
    'labId',
    'steps',
    'firstDivergence',
    'progressPercent',
    'explanation',
    'unsafeActions',
    'safetySeverity',
    'alignmentScore',
    'studentCommands',
    'detours',
  ],
} as const;

export const driftAnalysisResponseSchema = {
  type: 'object',
  properties: {
    sessionId: { type: 'string' },
    analysis: driftAnalysisJson,
    annotationIds: {
      type: 'array',
      items: { type: 'string' },
      description: 'The annotations persisted for this analysis',
    },
    modelUsed: {
      type: 'boolean',
      description: 'Whether the explanation came from the model',
    },
  },
  required: ['sessionId', 'analysis', 'annotationIds', 'modelUsed'],
} as const;

// ---------------------------------------------------------------------------
// Instructor analytics
// ---------------------------------------------------------------------------

/** The query string every analytics route accepts. */
export const analyticsFilterJson = {
  type: 'object',
  properties: {
    labId: { type: 'string', description: 'Only sessions for this lab' },
    studentId: { type: 'string', description: 'Only sessions for this student' },
    from: {
      type: 'string',
      format: 'date-time',
      description: 'Only sessions that started at or after this instant',
    },
    to: {
      type: 'string',
      format: 'date-time',
      description: 'Only sessions that started before this instant',
    },
  },
} as const;

export const needsHelpJson = {
  type: 'object',
  properties: {
    sessionId: { type: 'string' },
    studentId: { type: 'string' },
    labId: { type: 'string' },
    score: { type: 'number', minimum: 0, maximum: 100 },
    level: { type: 'string', enum: ['ok', 'watch', 'stuck', 'critical'] },
    stuckOnStepId: { type: 'string', nullable: true },
    stuckOnStepTitle: { type: 'string', nullable: true },
    errorCount: { type: 'integer', minimum: 0 },
    distinctErrorCount: { type: 'integer', minimum: 0 },
    durationMs: { type: 'number', minimum: 0 },
    timeOnStepMs: { type: 'number', minimum: 0 },
    maxHintLevel: { type: 'integer', minimum: 0, maximum: 3 },
    hintCount: { type: 'integer', minimum: 0 },
    helpRequested: { type: 'boolean' },
    reasons: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'sessionId',
    'studentId',
    'labId',
    'score',
    'level',
    'stuckOnStepId',
    'stuckOnStepTitle',
    'errorCount',
    'distinctErrorCount',
    'durationMs',
    'timeOnStepMs',
    'maxHintLevel',
    'hintCount',
    'helpRequested',
    'reasons',
  ],
} as const;

export const classOverviewJson = {
  type: 'object',
  properties: {
    summary: {
      type: 'object',
      properties: {
        sessionCount: { type: 'integer', minimum: 0 },
        studentCount: { type: 'integer', minimum: 0 },
        activeSessionCount: { type: 'integer', minimum: 0 },
        needsHelpCount: { type: 'integer', minimum: 0 },
        averageNeedsHelpScore: { type: 'number', minimum: 0, maximum: 100 },
        completedSessionCount: { type: 'integer', minimum: 0 },
      },
      required: [
        'sessionCount',
        'studentCount',
        'activeSessionCount',
        'needsHelpCount',
        'averageNeedsHelpScore',
        'completedSessionCount',
      ],
    },
    sessions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          session: { ...sessionSchemaJson },
          labTitle: { type: 'string' },
          needsHelp: { ...needsHelpJson },
          eventCount: { type: 'integer', minimum: 0 },
        },
        required: ['session', 'labTitle', 'needsHelp', 'eventCount'],
      },
    },
    filters: { ...analyticsFilterJson },
  },
  required: ['summary', 'sessions', 'filters'],
} as const;

export const stepFunnelEntryJson = {
  type: 'object',
  properties: {
    stepId: { type: 'string' },
    stepTitle: { type: 'string' },
    stepIndex: { type: 'integer', minimum: 0 },
    started: { type: 'integer', minimum: 0 },
    completed: { type: 'integer', minimum: 0 },
    inProgress: { type: 'integer', minimum: 0 },
    dropOffRate: { type: 'number', minimum: 0, maximum: 1 },
    averageDurationMs: { type: 'number', nullable: true },
    medianDurationMs: { type: 'number', nullable: true },
    maxDurationMs: { type: 'number', nullable: true },
  },
  required: [
    'stepId',
    'stepTitle',
    'stepIndex',
    'started',
    'completed',
    'inProgress',
    'dropOffRate',
    'averageDurationMs',
    'medianDurationMs',
    'maxDurationMs',
  ],
} as const;

export const errorPatternJson = {
  type: 'object',
  properties: {
    patternId: { type: 'string' },
    label: { type: 'string' },
    exampleCommand: { type: 'string', nullable: true },
    exampleOutput: { type: 'string', nullable: true },
    occurrences: { type: 'integer', minimum: 0 },
    affectedStudents: { type: 'integer', minimum: 0 },
    stepId: { type: 'string', nullable: true },
    severity: {
      type: 'string',
      enum: ['info', 'low', 'medium', 'high', 'critical'],
    },
  },
  required: [
    'patternId',
    'label',
    'exampleCommand',
    'exampleOutput',
    'occurrences',
    'affectedStudents',
    'stepId',
    'severity',
  ],
} as const;

export const hintLevelUsageJson = {
  type: 'object',
  properties: {
    level: { type: 'integer', minimum: 0, maximum: 3 },
    name: { type: 'string' },
    count: { type: 'integer', minimum: 0 },
    studentCount: { type: 'integer', minimum: 0 },
  },
  required: ['level', 'name', 'count', 'studentCount'],
} as const;

export const labAnalyticsJson = {
  type: 'object',
  properties: {
    lab: { ...labSchemaJson },
    funnel: { type: 'array', items: stepFunnelEntryJson },
    errorPatterns: { type: 'array', items: errorPatternJson },
    hintUsage: { type: 'array', items: hintLevelUsageJson },
    summary: {
      type: 'object',
      properties: {
        sessionCount: { type: 'integer', minimum: 0 },
        studentCount: { type: 'integer', minimum: 0 },
        completedCount: { type: 'integer', minimum: 0 },
        averageScore: { type: 'number', minimum: 0, maximum: 100 },
        averageDurationMs: { type: 'number', minimum: 0 },
        failedCount: { type: 'integer', minimum: 0 },
      },
      required: [
        'sessionCount',
        'studentCount',
        'completedCount',
        'averageScore',
        'averageDurationMs',
        'failedCount',
      ],
    },
    filters: { ...analyticsFilterJson },
  },
  required: ['lab', 'funnel', 'errorPatterns', 'hintUsage', 'summary', 'filters'],
} as const;

export const studentStepRowJson = {
  type: 'object',
  properties: {
    stepId: { type: 'string' },
    stepTitle: { type: 'string' },
    completed: { type: 'boolean' },
    durationMs: { type: 'number', nullable: true },
    errorCount: { type: 'integer', minimum: 0 },
    commands: { type: 'array', items: { type: 'string' } },
  },
  required: ['stepId', 'stepTitle', 'completed', 'durationMs', 'errorCount', 'commands'],
} as const;

export const studentSessionRowJson = {
  type: 'object',
  properties: {
    session: { ...sessionSchemaJson },
    labTitle: { type: 'string' },
    needsHelp: { ...needsHelpJson },
    eventCount: { type: 'integer', minimum: 0 },
    errorCount: { type: 'integer', minimum: 0 },
    durationMs: { type: 'number', minimum: 0 },
  },
  required: ['session', 'labTitle', 'needsHelp', 'eventCount', 'errorCount', 'durationMs'],
} as const;

export const studentDetailJson = {
  type: 'object',
  properties: {
    studentId: { type: 'string' },
    sessions: { type: 'array', items: studentSessionRowJson },
    steps: { type: 'array', items: studentStepRowJson },
    summary: {
      type: 'object',
      properties: {
        sessionCount: { type: 'integer', minimum: 0 },
        labCount: { type: 'integer', minimum: 0 },
        averageDurationMs: { type: 'number', minimum: 0 },
        totalErrorCount: { type: 'integer', minimum: 0 },
        distinctMistakeCount: { type: 'integer', minimum: 0 },
        averageNeedsHelpScore: { type: 'number', minimum: 0, maximum: 100 },
        worstNeedsHelpScore: { type: 'number', minimum: 0, maximum: 100 },
      },
      required: [
        'sessionCount',
        'labCount',
        'averageDurationMs',
        'totalErrorCount',
        'distinctMistakeCount',
        'averageNeedsHelpScore',
        'worstNeedsHelpScore',
      ],
    },
  },
  required: ['studentId', 'sessions', 'steps', 'summary'],
} as const;

export const mistakeClusterJson = {
  type: 'object',
  properties: {
    clusterId: { type: 'string' },
    title: { type: 'string' },
    description: { type: 'string' },
    occurrences: { type: 'integer', minimum: 0 },
    affectedStudents: { type: 'integer', minimum: 0 },
    stepId: { type: 'string', nullable: true },
    stepTitle: { type: 'string', nullable: true },
    exampleCommands: { type: 'array', items: { type: 'string' } },
    exampleOutputs: { type: 'array', items: { type: 'string' } },
    suggestion: { type: 'string' },
    suggestionWrittenByAi: { type: 'boolean' },
  },
  required: [
    'clusterId',
    'title',
    'description',
    'occurrences',
    'affectedStudents',
    'stepId',
    'stepTitle',
    'exampleCommands',
    'exampleOutputs',
    'suggestion',
    'suggestionWrittenByAi',
  ],
} as const;

export const commonMistakesJson = {
  type: 'object',
  properties: {
    lab: { ...labSchemaJson },
    clusters: { type: 'array', items: mistakeClusterJson },
    sessionCount: { type: 'integer', minimum: 0 },
    studentCount: { type: 'integer', minimum: 0 },
    clusterCount: { type: 'integer', minimum: 0 },
    modelUsed: { type: 'boolean' },
    modelReason: { type: 'string', nullable: true },
    filters: { ...analyticsFilterJson },
  },
  required: [
    'lab',
    'clusters',
    'sessionCount',
    'studentCount',
    'clusterCount',
    'modelUsed',
    'modelReason',
    'filters',
  ],
} as const;

export const helpRequestJson = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    sessionId: { type: 'string' },
    studentId: { type: 'string' },
    labId: { type: 'string' },
    note: { type: 'string' },
    createdAt: { type: 'string', format: 'date-time' },
    acknowledgedAt: { type: 'string', format: 'date-time', nullable: true },
  },
  required: ['id', 'sessionId', 'studentId', 'labId', 'note', 'createdAt', 'acknowledgedAt'],
} as const;

export const helpRequestListJson = {
  type: 'object',
  properties: {
    requests: { type: 'array', items: helpRequestJson },
  },
  required: ['requests'],
} as const;

export const createHelpRequestBodySchema = {
  type: 'object',
  properties: {
    note: {
      type: 'string',
      maxLength: 4000,
      description: 'What the student is stuck on',
    },
  },
} as const;
