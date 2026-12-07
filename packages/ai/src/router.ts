import type { PukuClient } from './client.js';
import {
  resolveFallbackChain,
  resolveRouting,
  type AiConfig,
  type ModelLabel,
  type TaskType,
} from './config.js';
import { PukuError } from './errors.js';
import { generateStructured, type StructuredOptions } from './structured.js';
import type { ChatMessage, OutputSchema, Usage } from './types.js';
import { buildUsageRecord, NoopUsageStore, type UsageStore } from './usage.js';

/**
 * Task routing.
 *
 * The router decides *which* model serves a task, tries it, and — when it
 * fails — walks the fallback chain until a model succeeds. Every attempt is
 * recorded through the {@link UsageStore}, so cost is attributable to the
 * task that caused it even when the call was served by a different model
 * than the one originally selected.
 */

/** The outcome of a routed call. */
export interface RoutedResult<T> {
  /** The validated value. */
  data: T;
  /** The model that actually served the request. */
  modelLabel: ModelLabel;
  /** The provider model code that was called. */
  modelCode: string;
  /** Whether a fallback model was used. */
  usedFallback: boolean;
  /** Whether the output needed a repair round-trip. */
  hadRepair: boolean;
  /** Total attempts made across all models tried. */
  attempts: number;
  /** Token usage of the successful call. */
  usage: Usage;
  /** The usage records written for this call. */
  records: number;
}

/** Options for {@link ModelRouter.run}. */
export interface RunOptions<T> {
  /** The task being performed. */
  task: TaskType;
  /** The schema the output must satisfy. */
  schema: OutputSchema<T>;
  /** The user prompt. */
  user: string;
  /** The system prompt. */
  system?: string;
  /** Override the request timeout, in milliseconds. */
  timeoutMs?: number;
  /** Aborts the request when signalled. */
  signal?: AbortSignal;
  /** Whether to attempt a repair round-trip on invalid JSON. Defaults to true. */
  repair?: boolean;
  /** Sampling temperature. */
  temperature?: number;
}

/** Options for {@link ModelRouter.runText}. */
export interface RunTextOptions {
  /** The task being performed. */
  task: TaskType;
  /** The user prompt. */
  user: string;
  /** The system prompt. */
  system?: string;
  /** Override the request timeout, in milliseconds. */
  timeoutMs?: number;
  /** Aborts the request when signalled. */
  signal?: AbortSignal;
  /** Sampling temperature. */
  temperature?: number;
}

/** Dependencies for {@link ModelRouter}. */
export interface ModelRouterDeps {
  /** The client used to reach the provider. */
  client: PukuClient;
  /** Where usage records are written. */
  usageStore?: UsageStore;
  /** Injectable clock, so latency assertions are deterministic. */
  now?: () => number;
  /** Injectable id generator, so usage records are predictable in tests. */
  generateId?: () => string;
}

export class ModelRouter {
  readonly #client: PukuClient;
  readonly #usageStore: UsageStore;
  readonly #now: () => number;
  readonly #generateId: () => string;
  #counter = 0;

  constructor(deps: ModelRouterDeps) {
    this.#client = deps.client;
    this.#usageStore = deps.usageStore ?? new NoopUsageStore();
    this.#now = deps.now ?? (() => Date.now());
    this.#generateId =
      deps.generateId ??
      (() => {
        this.#counter += 1;
        return `ai-${Date.now().toString(36)}-${this.#counter.toString(36)}`;
      });
  }

  /** The client this router drives. */
  get client(): PukuClient {
    return this.#client;
  }

  /** The usage store records are written to. */
  get usageStore(): UsageStore {
    return this.#usageStore;
  }

  /** The configuration in force. */
  get config(): AiConfig {
    return this.#client.config;
  }

  /**
   * The model label that would serve a task, without calling anything.
   */
  resolve(task: TaskType): ModelLabel {
    return resolveRouting(this.#client.config, task);
  }

  /**
   * The full ordered list of models to try for a task.
   *
   * The primary model first, then the configured fallback chain.
   */
  chain(task: TaskType): ModelLabel[] {
    const primary = this.resolve(task);
    return [primary, ...resolveFallbackChain(this.#client.config, task)];
  }

  /**
   * Runs a task and returns output that satisfies a schema.
   *
   * The primary model is tried first. If it fails — for any reason, including
   * a provider error, a timeout, or output that cannot be validated even
   * after a repair — the next model in the fallback chain is tried with the
   * same prompt.
   *
   * @throws {PukuError} When every model in the chain fails.
   */
  async run<T>(options: RunOptions<T>): Promise<RoutedResult<T>> {
    const chain = this.chain(options.task);
    let recordsWritten = 0;
    let lastError: unknown;

    for (const [index, label] of chain.entries()) {
      const usedFallback = index > 0;
      const modelCode = this.#client.modelCode(label);
      const startedAt = this.#now();

      // Scoped to this attempt: the client may be called more than once when
      // the output needs a repair round-trip, and the totals must reflect the
      // attempt that actually produced the accepted output.
      let usage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
      let attempts = 1;

      try {
        const structuredOptions: StructuredOptions<T> = {
          schema: options.schema,
          user: options.user,
          ...(options.system === undefined ? {} : { system: options.system }),
          ...(options.repair === undefined ? {} : { repair: options.repair }),
          call: async (messages: readonly ChatMessage[]): Promise<string> => {
            const result = await this.#client.chat({
              model: modelCode,
              messages,
              timeoutMs: options.timeoutMs ?? this.#client.timeoutFor(label),
              ...(options.signal === undefined ? {} : { signal: options.signal }),
              ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
            });
            usage = addUsage(usage, result.usage);
            attempts += result.attempts - 1;
            return result.content;
          },
        };

        const result = await generateStructured(structuredOptions);
        const latencyMs = this.#now() - startedAt;

        const record = buildUsageRecord(
          {
            id: this.#generateId(),
            taskType: options.task,
            modelLabel: label,
            modelCode,
            inputTokens: usage.prompt_tokens,
            outputTokens: usage.completion_tokens,
            latencyMs,
            attempts,
            usedFallback,
            hadRepair: result.repaired,
            success: true,
            errorMessage: null,
          },
          this.#client.pricing.get(modelCode),
        );
        this.#usageStore.record(record);
        recordsWritten += 1;

        return {
          data: result.data,
          modelLabel: label,
          modelCode,
          usedFallback,
          hadRepair: result.repaired,
          attempts,
          usage,
          records: recordsWritten,
        };
      } catch (error) {
        const latencyMs = this.#now() - startedAt;

        const record = buildUsageRecord(
          {
            id: this.#generateId(),
            taskType: options.task,
            modelLabel: label,
            modelCode,
            inputTokens: usage.prompt_tokens,
            outputTokens: usage.completion_tokens,
            latencyMs,
            attempts,
            usedFallback,
            hadRepair: false,
            success: false,
            errorMessage: error instanceof Error ? error.message : String(error),
          },
          this.#client.pricing.get(modelCode),
        );
        this.#usageStore.record(record);
        recordsWritten += 1;

        lastError = error;

        // A cancellation is the caller's decision, not a model failure:
        // failing over to another model would ignore it.
        if (error instanceof PukuError && error.kind === 'cancelled') {
          throw error;
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new PukuError('server_error', `No model could serve task "${options.task}"`);
  }

  /**
   * Runs a task that expects plain text rather than JSON.
   *
   * The fallback chain works the same way: if the primary model fails, the
   * next one is tried.
   */
  async runText(options: RunTextOptions): Promise<{
    content: string;
    modelLabel: ModelLabel;
    modelCode: string;
    usedFallback: boolean;
    usage: Usage;
  }> {
    const chain = this.chain(options.task);
    let lastError: unknown;

    for (const [index, label] of chain.entries()) {
      const usedFallback = index > 0;
      const modelCode = this.#client.modelCode(label);

      try {
        const messages: ChatMessage[] = [];
        if (options.system !== undefined && options.system !== '') {
          messages.push({ role: 'system', content: options.system });
        }
        messages.push({ role: 'user', content: options.user });

        const result = await this.#client.chat({
          model: modelCode,
          messages,
          timeoutMs: options.timeoutMs ?? this.#client.timeoutFor(label),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        });

        const record = buildUsageRecord(
          {
            id: this.#generateId(),
            taskType: options.task,
            modelLabel: label,
            modelCode,
            inputTokens: result.usage.prompt_tokens,
            outputTokens: result.usage.completion_tokens,
            latencyMs: result.latencyMs,
            attempts: result.attempts,
            usedFallback,
            hadRepair: false,
            success: true,
            errorMessage: null,
          },
          this.#client.pricing.get(modelCode),
        );
        this.#usageStore.record(record);

        return {
          content: result.content,
          modelLabel: label,
          modelCode,
          usedFallback,
          usage: result.usage,
        };
      } catch (error) {
        const record = buildUsageRecord(
          {
            id: this.#generateId(),
            taskType: options.task,
            modelLabel: label,
            modelCode,
            inputTokens: 0,
            outputTokens: 0,
            latencyMs: 0,
            attempts: 1,
            usedFallback,
            hadRepair: false,
            success: false,
            errorMessage: error instanceof Error ? error.message : String(error),
          },
          this.#client.pricing.get(modelCode),
        );
        this.#usageStore.record(record);

        lastError = error;
        if (error instanceof PukuError && error.kind === 'cancelled') {
          throw error;
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new PukuError('server_error', `No model could serve task "${options.task}"`);
  }
}

/**
 * Adds one call's token usage to a running total.
 *
 * A repair round-trip makes two calls, and both are billed, so the totals
 * must accumulate rather than overwrite.
 */
function addUsage(total: Usage, next: Usage): Usage {
  return {
    prompt_tokens: total.prompt_tokens + next.prompt_tokens,
    completion_tokens: total.completion_tokens + next.completion_tokens,
    total_tokens: total.total_tokens + next.total_tokens,
  };
}
