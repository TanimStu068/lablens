import { z } from 'zod';

/**
 * Configuration for the Puku AI integration.
 *
 * Everything the client needs comes from here: the endpoint, the credential,
 * per-task model routing, and the tuning knobs for timeouts and retries. The
 * API key is read from the environment and is never logged, echoed, or
 * returned by any accessor.
 *
 * The model identifiers are *labels* from a small registry, not raw provider
 * codes. Each label maps to a real Puku model code (`provider/model_name`),
 * and any label can be overridden from configuration — that is what makes the
 * router configurable without a code change.
 */

/** The default Puku AI endpoint. */
export const DEFAULT_BASE_URL = 'https://api.puq.ai';

/** The three model labels LabLens routes to. */
export const modelLabelSchema = z.enum(['puku-2.7', 'puku-2.8', 'opus-4.8']);
export type ModelLabel = z.infer<typeof modelLabelSchema>;

/**
 * The task types the router understands.
 *
 * These are the jobs LabLens asks the AI to do; each maps to a model label.
 */
export const taskTypeSchema = z.enum([
  'classify_event',
  'generate_hint',
  'root_cause',
  'write_report',
  'summarize_step',
  'drift_analysis',
  'learned_reflection',
  'mistake_clustering',
]);
export type TaskType = z.infer<typeof taskTypeSchema>;

/** All task types, in declaration order. */
export const TASK_TYPES: readonly TaskType[] = taskTypeSchema.options;

/**
 * Pricing for a model, expressed per one million tokens.
 *
 * These values are a *fallback*. The authoritative source is `GET /v1/models`,
 * which the client can query at runtime; see `pricing.ts`.
 */
export const modelPricingSchema = z.object({
  /** Price per 1M input tokens, in US dollars. */
  inputPerMillion: z.number().nonnegative(),
  /** Price per 1M output tokens, in US dollars. */
  outputPerMillion: z.number().nonnegative(),
});
export type ModelPricing = z.infer<typeof modelPricingSchema>;

/**
 * The model registry: label -> provider model code and fallback pricing.
 *
 * The codes follow the Puku `provider/model_name` convention. Only
 * `claude-opus-4.8` has a publicly documented price; the Puku-native models
 * are priced from the live `/v1/models` endpoint at runtime, with these
 * entries acting as the documented fallback.
 */
export const MODEL_REGISTRY: Readonly<Record<ModelLabel, { code: string; pricing: ModelPricing }>> =
  Object.freeze({
    'puku-2.7': {
      code: 'puq/puku-ai-2.7',
      pricing: { inputPerMillion: 0, outputPerMillion: 0 },
    },
    'puku-2.8': {
      code: 'puq/puku-ai-2.8',
      pricing: { inputPerMillion: 0, outputPerMillion: 0 },
    },
    'opus-4.8': {
      code: 'anthropic/claude-opus-4.8',
      pricing: { inputPerMillion: 6.25, outputPerMillion: 31.25 },
    },
  });

/**
 * Default task routing.
 *
 * Cheap and fast for classification and summarisation; the expensive model
 * only earns its cost on root-cause analysis and final report writing.
 */
export const DEFAULT_TASK_ROUTING: Readonly<Record<TaskType, ModelLabel>> = Object.freeze({
  classify_event: 'puku-2.7',
  generate_hint: 'puku-2.8',
  root_cause: 'opus-4.8',
  write_report: 'opus-4.8',
  summarize_step: 'puku-2.7',
  drift_analysis: 'puku-2.8',
  learned_reflection: 'puku-2.8',
  mistake_clustering: 'puku-2.8',
});

/** Retry tuning for a single request. */
export const retryConfigSchema = z.object({
  /** Number of *additional* attempts after the first one. */
  maxRetries: z.number().int().nonnegative().default(2),
  /** Delay before the first retry, in milliseconds. */
  initialDelayMs: z.number().int().nonnegative().default(500),
  /** Upper bound on any single backoff delay, in milliseconds. */
  maxDelayMs: z.number().int().nonnegative().default(30_000),
  /** Multiplier applied to the delay after each failed attempt. */
  backoffFactor: z.number().min(1).default(2),
});
export type RetryConfig = z.infer<typeof retryConfigSchema>;

/** Per-model overrides that replace the registry entry for one label. */
export const modelOverrideSchema = z.object({
  /** Provider model code, e.g. `anthropic/claude-opus-4.8`. */
  code: z.string().min(1),
  /** Fallback pricing when the live price lookup is unavailable. */
  pricing: modelPricingSchema.optional(),
  /** Per-model request timeout, in milliseconds. */
  timeoutMs: z.number().int().positive().optional(),
});
export type ModelOverride = z.infer<typeof modelOverrideSchema>;

/**
 * A partial mapping from task types to model labels.
 *
 * `z.record` with an enum key requires *every* key to be present, which is
 * wrong for a routing table: a configuration that overrides one task should
 * leave the rest at their defaults. An explicit object with optional keys
 * gives both key validation and partial semantics.
 */
const taskRoutingSchema = z
  .object({
    classify_event: modelLabelSchema.optional(),
    generate_hint: modelLabelSchema.optional(),
    root_cause: modelLabelSchema.optional(),
    write_report: modelLabelSchema.optional(),
    summarize_step: modelLabelSchema.optional(),
    drift_analysis: modelLabelSchema.optional(),
    learned_reflection: modelLabelSchema.optional(),
    mistake_clustering: modelLabelSchema.optional(),
  })
  .strict();
export type TaskRouting = z.infer<typeof taskRoutingSchema>;

/** A partial mapping from task types to fallback chains. */
const taskFallbackSchema = z
  .object({
    classify_event: z.array(modelLabelSchema).optional(),
    generate_hint: z.array(modelLabelSchema).optional(),
    root_cause: z.array(modelLabelSchema).optional(),
    write_report: z.array(modelLabelSchema).optional(),
    summarize_step: z.array(modelLabelSchema).optional(),
    drift_analysis: z.array(modelLabelSchema).optional(),
    learned_reflection: z.array(modelLabelSchema).optional(),
    mistake_clustering: z.array(modelLabelSchema).optional(),
  })
  .strict();

/** A partial mapping from model labels to overrides. */
const modelOverrideMapSchema = z
  .object({
    'puku-2.7': modelOverrideSchema.optional(),
    'puku-2.8': modelOverrideSchema.optional(),
    'opus-4.8': modelOverrideSchema.optional(),
  })
  .strict();

/** The full AI configuration. */
export const aiConfigSchema = z.object({
  /** Root URL of the Puku AI API, without a trailing slash. */
  baseUrl: z.string().url().default(DEFAULT_BASE_URL),
  /** API key sent as `Authorization: Token <key>`. */
  apiKey: z.string().min(1),
  /** Request timeout for calls that do not specify their own. */
  timeoutMs: z.number().int().positive().default(60_000),
  /** Retry behaviour for transient failures. */
  retry: retryConfigSchema.default({}),
  /** Task type -> model label routing. */
  routing: taskRoutingSchema.default({}),
  /**
   * Fallback chain per task type: when the primary model fails, these labels
   * are tried in order.
   */
  fallback: taskFallbackSchema.default({}),
  /** Per-label overrides of the model code, pricing, and timeout. */
  modelOverrides: modelOverrideMapSchema.default({}),
  /** Whether to look prices up from `GET /v1/models` at runtime. */
  discoverPricing: z.boolean().default(true),
});
export type AiConfig = z.infer<typeof aiConfigSchema>;

/**
 * Reads AI configuration from an environment map.
 *
 * @throws When the API key is missing — the client refuses to run unauthenticated.
 */
export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig {
  return aiConfigSchema.parse({
    baseUrl: env['PUKU_AI_BASE_URL'] ?? undefined,
    apiKey: env['PUKU_AI_API_KEY'] ?? undefined,
    timeoutMs:
      env['PUKU_AI_TIMEOUT_MS'] === undefined ? undefined : Number(env['PUKU_AI_TIMEOUT_MS']),
    retry: {
      maxRetries:
        env['PUKU_AI_MAX_RETRIES'] === undefined ? undefined : Number(env['PUKU_AI_MAX_RETRIES']),
      initialDelayMs:
        env['PUKU_AI_RETRY_INITIAL_DELAY_MS'] === undefined
          ? undefined
          : Number(env['PUKU_AI_RETRY_INITIAL_DELAY_MS']),
      maxDelayMs:
        env['PUKU_AI_RETRY_MAX_DELAY_MS'] === undefined
          ? undefined
          : Number(env['PUKU_AI_RETRY_MAX_DELAY_MS']),
      backoffFactor:
        env['PUKU_AI_RETRY_BACKOFF_FACTOR'] === undefined
          ? undefined
          : Number(env['PUKU_AI_RETRY_BACKOFF_FACTOR']),
    },
    routing: parseRoutingEnv(env),
    fallback: parseFallbackEnv(env),
    modelOverrides: parseOverridesEnv(env),
    discoverPricing:
      env['PUKU_AI_DISCOVER_PRICING'] === undefined
        ? undefined
        : env['PUKU_AI_DISCOVER_PRICING'] !== 'false',
  });
}

/**
 * Reads the per-task model routing from the environment.
 *
 * Only the tasks that have an environment variable set are returned; the rest
 * fall back to the default routing table.
 */
function parseRoutingEnv(env: NodeJS.ProcessEnv): Record<string, string> | undefined {
  const variables: Record<string, string | undefined> = {
    classify_event: env['PUKU_AI_MODEL_CLASSIFY_EVENT'],
    generate_hint: env['PUKU_AI_MODEL_GENERATE_HINT'],
    root_cause: env['PUKU_AI_MODEL_ROOT_CAUSE'],
    write_report: env['PUKU_AI_MODEL_WRITE_REPORT'],
    learned_reflection: env['PUKU_AI_MODEL_LEARNED_REFLECTION'],
    summarize_step: env['PUKU_AI_MODEL_SUMMARIZE_STEP'],
    drift_analysis: env['PUKU_AI_MODEL_DRIFT_ANALYSIS'],
    mistake_clustering: env['PUKU_AI_MODEL_MISTAKE_CLUSTERING'],
  };

  const parsed: Record<string, string> = {};
  for (const [task, value] of Object.entries(variables)) {
    if (value !== undefined && value.trim() !== '') parsed[task] = value.trim();
  }

  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

/**
 * Parses the fallback chain from the environment.
 *
 * The format is `task=label,label;task=label` — a compact way to express
 * per-task fallback chains in a single variable.
 */
function parseFallbackEnv(env: NodeJS.ProcessEnv): Record<string, string[]> | undefined {
  const raw = env['PUKU_AI_FALLBACK'];
  if (raw === undefined || raw.trim() === '') return undefined;

  const parsed: Record<string, string[]> = {};
  for (const entry of raw.split(';')) {
    const [task, chain] = entry.split('=');
    if (task === undefined || chain === undefined) continue;
    const labels = chain
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value !== '');
    if (labels.length > 0) parsed[task.trim()] = labels;
  }

  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

/**
 * Parses per-model overrides from the environment.
 *
 * The format is `label=code;label=code:timeoutMs` — the timeout is optional.
 * A pricing override is not expressible here; use the programmatic API for
 * that.
 */
function parseOverridesEnv(env: NodeJS.ProcessEnv): Record<string, ModelOverride> | undefined {
  const raw = env['PUKU_AI_MODEL_OVERRIDES'];
  if (raw === undefined || raw.trim() === '') return undefined;

  const parsed: Record<string, ModelOverride> = {};
  for (const entry of raw.split(';')) {
    const [label, spec] = entry.split('=');
    if (label === undefined || spec === undefined) continue;

    const trimmedLabel = label.trim();
    if (trimmedLabel === '') continue;

    // The timeout, when present, is separated from the code by a colon.
    const [code, timeout] = spec.split(':');
    if (code === undefined || code.trim() === '') continue;

    const override: ModelOverride = { code: code.trim() };
    if (timeout !== undefined && timeout.trim() !== '') {
      const parsedTimeout = Number(timeout.trim());
      if (Number.isFinite(parsedTimeout) && parsedTimeout > 0) {
        override.timeoutMs = parsedTimeout;
      }
    }

    parsed[trimmedLabel] = override;
  }

  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

/**
 * Resolves the provider model code for a label.
 *
 * A configuration override always wins over the built-in registry, so an
 * operator can point a label at a different provider model without a code
 * change.
 */
export function resolveModelCode(config: AiConfig, label: ModelLabel): string {
  return config.modelOverrides[label]?.code ?? MODEL_REGISTRY[label].code;
}

/**
 * Resolves the request timeout for a label.
 *
 * Per-model override first, then the global default.
 */
export function resolveTimeoutMs(config: AiConfig, label: ModelLabel): number {
  return config.modelOverrides[label]?.timeoutMs ?? config.timeoutMs;
}

/**
 * Resolves the model label for a task type, falling back to the default
 * routing table when configuration does not mention it.
 */
export function resolveRouting(config: AiConfig, task: TaskType): ModelLabel {
  return config.routing[task] ?? DEFAULT_TASK_ROUTING[task];
}

/**
 * Resolves the fallback chain for a task type.
 *
 * The chain never contains the primary model: retrying the model that just
 * failed would be a wasted call, not a fallback.
 */
export function resolveFallbackChain(config: AiConfig, task: TaskType): ModelLabel[] {
  const primary = resolveRouting(config, task);
  const configured = config.fallback[task] ?? [];
  return configured.filter((label) => label !== primary);
}
