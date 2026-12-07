import { z } from 'zod';
import type { StreamDelta } from './client.js';
import { PukuError } from './errors.js';
import type { ChatMessage, ChatRequest, ChatResult, Usage } from './types.js';

/**
 * A scriptable stand-in for the Puku client.
 *
 * Tests need to exercise the router's fallback chain, the repair round-trip,
 * the retry behaviour, and the usage accounting — none of which should depend
 * on a network. The mock implements the same surface as the real client and
 * lets a test script exactly what each model returns or fails with.
 */

/** A scripted response for one model code. */
export interface MockResponse {
  /**
   * The text the model returns.
   *
   * Optional so a response that only scripts a failure does not have to
   * carry a meaningless empty string.
   */
  content?: string;
  /** Token usage to report. */
  usage?: Usage;
  /** An error to raise instead of returning content. */
  error?: Error;
  /**
   * When set, the call fails this many times before succeeding.
   * Used to exercise the retry path.
   */
  failTimes?: number;
  /** When set, the failure is only raised for calls at or above this index. */
  failFromCall?: number;
}

/**
 * A sequence of responses for one model code.
 *
 * Each call consumes the next entry. Once the sequence is exhausted, the last
 * entry is reused — so a one-element sequence behaves like a fixed response,
 * and a two-element sequence models "fail first, succeed second".
 */
export type MockResponseSequence = MockResponse[];

/** Records of the calls the mock received. */
export interface MockCall {
  /** The model code that was called. */
  model: string;
  /** The messages that were sent. */
  messages: ChatMessage[];
  /** The call index for that model, starting at 1. */
  callNumber: number;
}

/** Options for {@link MockPukuClient}. */
export interface MockPukuClientOptions {
  /** Responses keyed by model code. */
  responses?: Record<string, MockResponse>;
  /** Response sequences keyed by model code. */
  sequences?: Record<string, MockResponseSequence>;
  /** The response used for any model without a specific entry. */
  defaultResponse?: MockResponse;
  /** The model code reported in results. */
  model?: string;
  /** The token usage reported when a response does not specify it. */
  usage?: Usage;
}

/** The usage reported when a test does not specify one. */
export const DEFAULT_MOCK_USAGE: Usage = {
  prompt_tokens: 100,
  completion_tokens: 50,
  total_tokens: 150,
};

/**
 * A mock client with the same public surface as {@link PukuClient}.
 *
 * It is deliberately not a subclass: the mock is a test double, and keeping
 * it independent means a change to the real client's internals cannot
 * silently change the mock's behaviour.
 */
export class MockPukuClient {
  /** Every call the mock received, in order. */
  readonly calls: MockCall[] = [];
  readonly #responses: Map<string, MockResponse>;
  readonly #sequences: Map<string, MockResponseSequence>;
  readonly #defaultResponse: MockResponse;
  readonly #model: string;
  readonly #usage: Usage;
  readonly #callCounts = new Map<string, number>();
  readonly #failures = new Map<string, number>();
  readonly #sequenceIndex = new Map<string, number>();

  constructor(options: MockPukuClientOptions = {}) {
    this.#responses = new Map(Object.entries(options.responses ?? {}));
    this.#sequences = new Map(Object.entries(options.sequences ?? {}));
    this.#defaultResponse = options.defaultResponse ?? { content: '{}' };
    this.#model = options.model ?? 'mock/model';
    this.#usage = options.usage ?? DEFAULT_MOCK_USAGE;
  }

  /**
   * Scripts the response for a model code.
   *
   * Calling this between requests lets a test change what a model returns
   * on its second call — exactly what the repair path needs.
   */
  setResponse(model: string, response: MockResponse): void {
    this.#responses.set(model, response);
  }

  /**
   * Scripts a sequence of responses for a model code.
   *
   * Each call to that model consumes the next entry; the last entry is reused
   * once the sequence runs out.
   */
  setSequence(model: string, sequence: MockResponseSequence): void {
    this.#sequences.set(model, sequence);
  }

  /** Resets the call counters and sequence positions. */
  reset(): void {
    this.#callCounts.clear();
    this.#failures.clear();
    this.#sequenceIndex.clear();
    this.calls.length = 0;
  }

  /** The number of calls made to a model code. */
  callCount(model: string): number {
    return this.#callCounts.get(model) ?? 0;
  }

  /** The messages sent on the most recent call. */
  lastMessages(): ChatMessage[] {
    return this.calls[this.calls.length - 1]?.messages ?? [];
  }

  /** Performs a chat completion. */
  chat(request: ChatRequest): Promise<ChatResult> {
    this.#assertNotAborted(request);

    const callNumber = (this.#callCounts.get(request.model) ?? 0) + 1;
    this.#callCounts.set(request.model, callNumber);
    this.calls.push({ model: request.model, messages: [...request.messages], callNumber });

    const response = this.#responseFor(request.model);
    this.#maybeFail(request.model, response, callNumber);

    const usage = response.usage ?? this.#usage;

    return Promise.resolve({
      content: response.content ?? '',
      model: this.#model,
      usage,
      latencyMs: 1,
      attempts: 1,
    });
  }

  /** Streams a chat completion as a single delta. */
  async *streamChat(request: ChatRequest): AsyncGenerator<StreamDelta, void, undefined> {
    const result = await this.chat(request);
    yield { content: result.content, model: result.model, usage: result.usage };
  }

  /** Collects a streamed response into a single result. */
  async chatStreamed(request: ChatRequest): Promise<ChatResult> {
    return this.chat(request);
  }

  /** The pricing table the mock exposes, for interface parity. */
  get pricing(): { get: (code: string) => null } {
    return { get: () => null };
  }

  /** The config the mock exposes, for interface parity. */
  get config(): never {
    throw new Error('MockPukuClient does not expose a configuration');
  }

  /** The model code the mock reports. */
  get modelCodeFor(): string {
    return this.#model;
  }

  /** Resolves a label to a code, mirroring the real client's method. */
  modelCode(label: string): string {
    return this.#responses.has(label) ? label : this.#model;
  }

  /** The timeout the mock reports, mirroring the real client's method. */
  timeoutFor(): number {
    return 1000;
  }

  /** Refreshes pricing, mirroring the real client's method. */
  refreshPricing(): Promise<[]> {
    return Promise.resolve([]);
  }

  /**
   * Picks the response for a call.
   *
   * A sequence wins over a fixed response, and the sequence advances one
   * entry per call.
   */
  #responseFor(model: string): MockResponse {
    const sequence = this.#sequences.get(model);
    if (sequence !== undefined && sequence.length > 0) {
      const index = this.#sequenceIndex.get(model) ?? 0;
      this.#sequenceIndex.set(model, index + 1);
      return sequence[Math.min(index, sequence.length - 1)] ?? sequence[0]!;
    }

    return this.#responses.get(model) ?? this.#defaultResponse;
  }

  /** Raises the scripted error when the call should fail. */
  #maybeFail(model: string, response: MockResponse, callNumber: number): void {
    if (response.error === undefined && response.failTimes === undefined) return;

    const from = response.failFromCall ?? 1;
    if (callNumber < from) return;

    if (response.failTimes !== undefined) {
      const alreadyFailed = this.#failures.get(model) ?? 0;
      if (alreadyFailed >= response.failTimes) return;
      this.#failures.set(model, alreadyFailed + 1);
    }

    throw response.error ?? new PukuError('server_error', `Mock failure for model "${model}"`);
  }

  /** Throws when the caller has already aborted. */
  #assertNotAborted(request: ChatRequest): void {
    if (request.signal?.aborted === true) {
      throw new PukuError('cancelled', 'Mock request was cancelled');
    }
  }
}

/**
 * Creates a mock client whose responses are keyed by model code.
 *
 * A convenience for the common case of one scripted response per model.
 */
export function createMockClient(
  responses: Record<string, MockResponse>,
  options: Omit<MockPukuClientOptions, 'responses'> = {},
): MockPukuClient {
  return new MockPukuClient({ ...options, responses });
}

/** A zod schema that accepts any object, for tests that do not care. */
export const anyObjectSchema = z.record(z.string(), z.unknown());
