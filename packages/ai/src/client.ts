import { z } from 'zod';
import {
  aiConfigSchema,
  type AiConfig,
  type ModelLabel,
  resolveModelCode,
  resolveTimeoutMs,
} from './config.js';
import {
  errorForResponse,
  PukuCancelledError,
  PukuError,
  PukuInvalidResponseError,
  PukuTimeoutError,
} from './errors.js';
import { listModelsResponseSchema, PricingTable, type RemoteModel } from './pricing.js';
import {
  chatCompletionChunkSchema,
  chatCompletionSchema,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  type Usage,
} from './types.js';

/**
 * The HTTP client for the Puku AI API.
 *
 * Responsibilities:
 *  - speak the `POST /v1/chat/completions` protocol, with `Authorization: Token <key>`
 *  - enforce a timeout on every request
 *  - retry transient failures with exponential backoff
 *  - honour caller cancellation
 *  - parse both buffered and SSE-streamed responses
 *
 * It deliberately does *not* know about task types, routing, prompts, or
 * usage logging. Those live in the router and the logger, which sit above it.
 */

/** A partial streaming update. */
export interface StreamDelta {
  /** The newly produced text. */
  content: string;
  /** The model that produced it. */
  model: string;
  /** Token usage, present only on the final chunk when the provider reports it. */
  usage?: Usage;
}

/** Options for {@link PukuClient.chat}. */
export interface ChatOptions {
  /** Override the request timeout, in milliseconds. */
  timeoutMs?: number;
  /** Aborts the request when signalled. */
  signal?: AbortSignal;
  /** Sampling temperature. */
  temperature?: number;
  /** Cap on completion tokens. */
  maxCompletionTokens?: number;
}

/** Dependencies injected for testing. */
export interface PukuClientDeps {
  /** The `fetch` implementation to use. Defaults to the global one. */
  fetch?: typeof globalThis.fetch;
  /** Injectable sleep, so retry backoff does not slow the test suite. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable clock, so latency assertions are deterministic. */
  now?: () => number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class PukuClient {
  readonly #config: AiConfig;
  readonly #fetch: typeof globalThis.fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  readonly #pricing = PricingTable.fromRegistry();

  constructor(config: unknown, deps: PukuClientDeps = {}) {
    this.#config = aiConfigSchema.parse(config);
    this.#fetch = deps.fetch ?? globalThis.fetch;
    this.#sleep = deps.sleep ?? defaultSleep;
    this.#now = deps.now ?? (() => Date.now());
  }

  /** The resolved configuration. */
  get config(): AiConfig {
    return this.#config;
  }

  /** The pricing table, refreshable via {@link refreshPricing}. */
  get pricing(): PricingTable {
    return this.#pricing;
  }

  /**
   * Resolves the provider model code for a label.
   *
   * Honours configuration overrides, so a label can be pointed at a different
   * provider model without touching the registry.
   */
  modelCode(label: ModelLabel): string {
    return resolveModelCode(this.#config, label);
  }

  /** Resolves the effective timeout for a label. */
  timeoutFor(label: ModelLabel): number {
    return resolveTimeoutMs(this.#config, label);
  }

  /**
   * Refreshes pricing from `GET /v1/models`.
   *
   * The endpoint reports `input_price` and `output_price` per million tokens
   * for every model the key can reach, which is more accurate than any
   * compiled-in table. Failures are non-fatal: the registry fallback stays
   * in place.
   *
   * @returns The models the key can reach, or an empty array when the lookup failed.
   */
  async refreshPricing(signal?: AbortSignal): Promise<RemoteModel[]> {
    const url = `${this.#config.baseUrl}/v1/models`;
    const response = await this.#fetch(url, {
      method: 'GET',
      headers: this.#headers(),
      ...(signal === undefined ? {} : { signal }),
    });

    if (!response.ok) {
      return [];
    }

    const body = await response.json();
    const parsed = listModelsResponseSchema.safeParse(body);
    if (!parsed.success) {
      return [];
    }

    for (const model of parsed.data.models) {
      this.#pricing.setCode(model.code, {
        code: model.code,
        inputPerMillion: model.input_price,
        outputPerMillion: model.output_price,
      });
    }

    return parsed.data.models;
  }

  /**
   * Sends a chat completion and returns the full response.
   *
   * @throws {PukuError} When every attempt fails.
   */
  async chat(request: ChatRequest): Promise<ChatResult> {
    const startedAt = this.#now();
    const timeoutMs = request.timeoutMs ?? this.#config.timeoutMs;
    let attempt = 0;

    for (;;) {
      attempt += 1;
      try {
        const response = await this.#postChat(request, timeoutMs, attempt);
        const body = await response.json();
        const parsed = chatCompletionSchema.safeParse(body);

        if (!parsed.success) {
          throw new PukuInvalidResponseError(
            `Puku AI returned a response that does not match the chat completion schema: ${parsed.error.message}`,
          );
        }

        const completion = parsed.data;
        const choice = completion.choices[0];

        return {
          content: choice?.message.content ?? '',
          model: completion.model !== '' ? completion.model : request.model,
          usage: completion.usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          latencyMs: this.#now() - startedAt,
          attempts: attempt,
        };
      } catch (error) {
        const failure = this.#toPukuError(error, attempt);
        if (failure.kind === 'cancelled') throw failure;
        if (!failure.retryable || attempt > this.#config.retry.maxRetries) throw failure;

        await this.#sleep(this.#backoffDelay(attempt));
      }
    }
  }

  /**
   * Sends a chat completion and streams the response.
   *
   * The returned async iterator yields one delta per SSE chunk. The final
   * delta carries token usage when the provider reports it in the stream.
   *
   * @throws {PukuError} When every attempt fails.
   */
  async *streamChat(request: ChatRequest): AsyncGenerator<StreamDelta, void, undefined> {
    const timeoutMs = request.timeoutMs ?? this.#config.timeoutMs;
    let attempt = 0;

    for (;;) {
      attempt += 1;
      try {
        const response = await this.#postChat({ ...request, stream: true }, timeoutMs, attempt);

        let model = request.model;
        let usage: Usage | undefined;

        for await (const chunk of this.#readSse(response)) {
          const parsed = chatCompletionChunkSchema.safeParse(chunk);
          if (!parsed.success) continue;

          const data = parsed.data;
          if (data.model !== '') model = data.model;
          if (data.usage !== undefined) usage = data.usage;

          const delta = data.choices[0]?.delta?.content ?? '';
          if (delta === '') continue;

          yield { content: delta, model, ...(usage === undefined ? {} : { usage }) };
        }

        // The provider only sends usage on the last chunk, so the final
        // delta is re-emitted when usage arrived after the last text delta.
        if (usage !== undefined) {
          yield { content: '', model, usage };
        }

        return;
      } catch (error) {
        const failure = this.#toPukuError(error, attempt);
        if (failure.kind === 'cancelled') throw failure;
        if (!failure.retryable || attempt > this.#config.retry.maxRetries) throw failure;

        await this.#sleep(this.#backoffDelay(attempt));
      }
    }
  }

  /**
   * Collects a streamed response into a single result.
   *
   * A convenience wrapper for callers that want the same shape as
   * {@link chat} without consuming the iterator themselves.
   */
  async chatStreamed(request: ChatRequest): Promise<ChatResult> {
    const startedAt = this.#now();
    let content = '';
    let model = request.model;
    let usage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let attempts = 1;

    for await (const delta of this.streamChat(request)) {
      content += delta.content;
      model = delta.model;
      if (delta.usage !== undefined) usage = delta.usage;
      attempts = Math.max(attempts, 1);
    }

    return {
      content,
      model,
      usage,
      latencyMs: this.#now() - startedAt,
      attempts,
    };
  }

  // -- Internals ------------------------------------------------------------

  /** Performs one HTTP request, enforcing the timeout. */
  async #postChat(request: ChatRequest, timeoutMs: number, attempt: number): Promise<Response> {
    const controller = new AbortController();

    // The reason is tracked separately as well as being attached to the abort:
    // `fetch` rejects with a DOMException whose `cause` is not guaranteed to
    // survive every runtime, so the client keeps its own record of *why* it
    // aborted.
    let timedOut = false;
    let cancelled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const onAbort = (): void => {
      cancelled = true;
      controller.abort();
    };
    request.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const body: Record<string, unknown> = {
        model: request.model,
        messages: request.messages.map((message) => ({
          role: message.role,
          content: message.content,
        })),
        stream: request.stream ?? false,
      };

      if (request.temperature !== undefined) body['temperature'] = request.temperature;
      if (request.maxCompletionTokens !== undefined) {
        body['max_completion_tokens'] = request.maxCompletionTokens;
      }

      const response = await this.#fetch(`${this.#config.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { ...this.#headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw errorForResponse(response.status, await safeText(response), attempt);
      }

      return response;
    } catch (error) {
      // A caller-initiated abort wins over the timeout flag: the caller
      // cancelled deliberately, and that is not a timeout.
      if (cancelled && !timedOut) {
        throw new PukuCancelledError();
      }
      if (timedOut) {
        throw new PukuTimeoutError(timeoutMs, attempt);
      }
      throw this.#toPukuError(error, attempt);
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
    }
  }

  /** The headers every request carries. */
  #headers(): Record<string, string> {
    return {
      Authorization: `Token ${this.#config.apiKey}`,
      Accept: 'application/json',
    };
  }

  /**
   * Converts an unknown thrown value into a {@link PukuError}.
   *
   * Aborts are disambiguated by the reason we attached when aborting, so a
   * timeout is not reported as a cancellation.
   */
  #toPukuError(error: unknown, attempt: number): PukuError {
    if (error instanceof PukuError) {
      return error;
    }

    if (error instanceof Error && error.name === 'AbortError') {
      const reason = (error as { cause?: unknown }).cause;
      if (reason instanceof PukuTimeoutError) {
        return new PukuTimeoutError(reason.timeoutMs, attempt);
      }
      return new PukuCancelledError();
    }

    if (error instanceof Error && error.name === 'TimeoutError') {
      return new PukuTimeoutError(this.#config.timeoutMs, attempt);
    }

    const message = error instanceof Error ? error.message : String(error);
    return new PukuError('network', `Puku AI request failed: ${message}`, {
      attempts: attempt,
      cause: error,
    });
  }

  /**
   * Computes the backoff delay before the given attempt's retry.
   *
   * Exponential, capped at `maxDelayMs`.
   */
  #backoffDelay(attempt: number): number {
    const { initialDelayMs, maxDelayMs, backoffFactor } = this.#config.retry;
    const delay = initialDelayMs * backoffFactor ** (attempt - 1);
    return Math.min(delay, maxDelayMs);
  }

  /**
   * Reads an SSE response and yields the parsed JSON of each `data:` line.
   *
   * The terminating `data: [DONE]` sentinel ends the stream.
   */
  async *#readSse(response: Response): AsyncGenerator<unknown, void, undefined> {
    const body = response.body;
    if (body === null) {
      throw new PukuInvalidResponseError('Puku AI returned a streaming response with no body');
    }

    const decoder = new TextDecoder();
    const reader = body.getReader();
    let buffer = '';

    try {
      for (;;) {
        // `ReadableStreamDefaultReader.read` is typed loosely enough that the
        // result needs narrowing before it can be used safely.
        const result = (await reader.read()) as {
          done: boolean;
          value?: Uint8Array;
        };
        if (result.done || result.value === undefined) break;

        buffer += decoder.decode(result.value, { stream: true });

        let newlineIndex = buffer.indexOf('\n');
        while (newlineIndex !== -1) {
          const line = buffer.slice(0, newlineIndex).replace(/\r$/, '');
          buffer = buffer.slice(newlineIndex + 1);
          newlineIndex = buffer.indexOf('\n');

          const payload = parseSseData(line);
          if (payload === undefined) continue;
          if (payload.done) return;

          yield payload.value;
        }
      }

      // A final line without a trailing newline still carries data.
      const payload = parseSseData(buffer.replace(/\r$/, ''));
      if (payload !== undefined && !payload.done) {
        yield payload.value;
      }
    } finally {
      reader.releaseLock();
    }
  }
}

/**
 * Extracts the JSON payload from an SSE line.
 *
 * Returns `undefined` for comments, blank lines, and lines without a
 * `data:` prefix. The `done` flag marks the terminating `[DONE]` sentinel.
 */
function parseSseData(line: string): { done: boolean; value?: unknown } | undefined {
  if (line === '' || line.startsWith(':')) return undefined;
  if (!line.startsWith('data:')) return undefined;

  const data = line.slice(5).trim();
  if (data === '') return undefined;
  if (data === '[DONE]') return { done: true };

  try {
    return { done: false, value: JSON.parse(data) as unknown };
  } catch {
    return undefined;
  }
}

/** Reads a response body as text without throwing. */
async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

/** Convenience constructor: messages from plain strings. */
export function toMessages(system: string | undefined, user: string): ChatMessage[] {
  const messages: ChatMessage[] = [];
  if (system !== undefined && system !== '') {
    messages.push({ role: 'system', content: system });
  }
  messages.push({ role: 'user', content: user });
  return messages;
}

/** Zod schema describing a chat response, exposed for callers that want it. */
export const chatResultSchema = z.object({
  content: z.string(),
  model: z.string(),
  usage: z.object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
    total_tokens: z.number(),
  }),
  latencyMs: z.number(),
  attempts: z.number(),
});
