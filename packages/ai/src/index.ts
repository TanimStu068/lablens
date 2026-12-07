/**
 * `@lablens/ai` — the Puku AI integration for LabLens.
 *
 * The package is layered, and each layer is usable on its own:
 *
 *  - `config`    — configuration, the model registry, and task routing
 *  - `client`    — the HTTP client: streaming, timeouts, retries, cancellation
 *  - `structured`— schema-validated JSON output with one repair round-trip
 *  - `router`    — task type -> model, with a fallback chain and usage logging
 *  - `usage`     — token, latency, and cost accounting
 *  - `prompts`   — the versioned prompt library
 *  - `mock`      — a scriptable client for tests
 *
 * The layering keeps the pieces honest: the client knows nothing about
 * tasks, and the router knows nothing about HTTP.
 */

export {
  DEFAULT_BASE_URL,
  DEFAULT_TASK_ROUTING,
  MODEL_REGISTRY,
  TASK_TYPES,
  aiConfigSchema,
  loadAiConfig,
  modelLabelSchema,
  modelOverrideSchema,
  modelPricingSchema,
  resolveFallbackChain,
  resolveModelCode,
  resolveRouting,
  resolveTimeoutMs,
  retryConfigSchema,
  taskTypeSchema,
  type AiConfig,
  type ModelLabel,
  type ModelOverride,
  type ModelPricing,
  type RetryConfig,
  type TaskType,
} from './config.js';

export {
  PukuClient,
  chatResultSchema,
  toMessages,
  type ChatOptions,
  type PukuClientDeps,
  type StreamDelta,
} from './client.js';

export {
  PukuCancelledError,
  PukuError,
  PukuInvalidResponseError,
  PukuTimeoutError,
  errorForResponse,
  kindForStatus,
  type PukuErrorKind,
} from './errors.js';

export {
  JSON_OUTPUT_INSTRUCTION,
  JSON_REPAIR_INSTRUCTION,
  StructuredOutputError,
  extractJson,
  generateStructured,
  type StructuredCall,
  type StructuredOptions,
  type StructuredResult,
} from './structured.js';

export {
  ModelRouter,
  type ModelRouterDeps,
  type RoutedResult,
  type RunOptions,
  type RunTextOptions,
} from './router.js';

export {
  InMemoryUsageStore,
  NoopUsageStore,
  buildUsageRecord,
  summarizeRecords,
  usageRecordSchema,
  type UsageInput,
  type UsageRecord,
  type UsageStore,
  type UsageSummary,
} from './usage.js';

export {
  PricingTable,
  estimateCost,
  listModelsResponseSchema,
  pricingForLabels,
  remoteModelSchema,
  type ListModelsResponse,
  type RemoteModel,
  type ResolvedPricing,
} from './pricing.js';

export {
  PROMPTS_DIR,
  PromptLibrary,
  defaultPromptLibrary,
  parsePromptFileName,
  promptFileNameSchema,
  promptRefSchema,
  type Prompt,
  type PromptRef,
} from './prompts.js';

export {
  DEFAULT_MOCK_USAGE,
  MockPukuClient,
  anyObjectSchema,
  createMockClient,
  type MockCall,
  type MockPukuClientOptions,
  type MockResponse,
  type MockResponseSequence,
} from './mock.js';

export {
  chatCompletionChunkSchema,
  chatCompletionSchema,
  chatMessageSchema,
  chatRoleSchema,
  usageSchema,
  type ChatCompletion,
  type ChatCompletionChunk,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  type ChatRole,
  type OutputSchema,
  type Usage,
} from './types.js';

export { createHello, helloSchema, modelRoleSchema, type Hello } from './legacy.js';
