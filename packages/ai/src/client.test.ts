import { describe, expect, it, vi } from 'vitest';
import { PukuClient, toMessages } from './client.js';
import { aiConfigSchema, type AiConfig } from './config.js';
import { PukuCancelledError, PukuError, PukuTimeoutError } from './errors.js';

/**
 * Tests for the HTTP client.
 *
 * Every test drives a stub `fetch`, so no network is involved and the
 * assertions are about the client's own behaviour: the headers it sends, the
 * number of attempts it makes, the way it parses responses, and how it
 * handles cancellation.
 */

const baseConfig: AiConfig = aiConfigSchema.parse({
  apiKey: 'test-key',
  baseUrl: 'https://api.test',
  retry: { maxRetries: 2, initialDelayMs: 1, maxDelayMs: 10, backoffFactor: 2 },
});

/** Builds a Response-like object for the stub fetch. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Builds an SSE Response from a list of payload strings. */
function sseResponse(payloads: readonly string[]): Response {
  const body = payloads.map((payload) => `data: ${payload}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

/** A complete non-streaming chat completion. */
const completionBody = {
  id: 'chatcmpl-1',
  model: 'anthropic/claude-opus-4.8',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: 'hello there' },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
};

describe('PukuClient.chat', () => {
  it('posts to the chat completions endpoint with a Token auth header', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(completionBody));
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    await client.chat({
      model: 'anthropic/claude-opus-4.8',
      messages: toMessages('be brief', 'hi'),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.test/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Token test-key');

    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body['model']).toBe('anthropic/claude-opus-4.8');
    expect(body['stream']).toBe(false);
    expect(body['messages']).toEqual([
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'hi' },
    ]);
  });

  it('returns the assistant content and reported usage', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(completionBody));
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    const result = await client.chat({
      model: 'anthropic/claude-opus-4.8',
      messages: toMessages(undefined, 'hi'),
    });

    expect(result.content).toBe('hello there');
    expect(result.model).toBe('anthropic/claude-opus-4.8');
    expect(result.usage.prompt_tokens).toBe(12);
    expect(result.usage.completion_tokens).toBe(8);
    expect(result.attempts).toBe(1);
  });

  it('omits the system message when no system prompt is given', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(completionBody));
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    await client.chat({ model: 'm', messages: toMessages(undefined, 'hi') });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { messages: unknown[] };
    expect(body.messages).toHaveLength(1);
  });

  it('passes temperature and max completion tokens when provided', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(completionBody));
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    await client.chat({
      model: 'm',
      messages: toMessages(undefined, 'hi'),
      temperature: 0.2,
      maxCompletionTokens: 512,
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body['temperature']).toBe(0.2);
    expect(body['max_completion_tokens']).toBe(512);
  });

  it('throws a classified error for a 401 response', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'Unauthorized' }, 401));
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    const error = await client
      .chat({ model: 'm', messages: toMessages(undefined, 'hi') })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PukuError);
    expect((error as PukuError).kind).toBe('unauthorized');
    expect((error as PukuError).status).toBe(401);
    expect((error as PukuError).retryable).toBe(false);
  });

  it('does not retry a 400 response', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'bad request' }, 400));
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    await expect(
      client.chat({ model: 'm', messages: toMessages(undefined, 'hi') }),
    ).rejects.toThrow(PukuError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a 429 response and succeeds on the second attempt', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? jsonResponse({ error: 'rate limited' }, 429)
        : jsonResponse(completionBody);
    });
    const client = new PukuClient(baseConfig, {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
    });

    const result = await client.chat({
      model: 'm',
      messages: toMessages(undefined, 'hi'),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.content).toBe('hello there');
    expect(result.attempts).toBe(2);
  });

  it('retries a 500 response up to the configured limit', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'server error' }, 500));
    const client = new PukuClient(baseConfig, {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
    });

    await expect(
      client.chat({ model: 'm', messages: toMessages(undefined, 'hi') }),
    ).rejects.toThrow(PukuError);

    // One initial attempt plus maxRetries retries.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('applies exponential backoff between retries', async () => {
    const delays: number[] = [];
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'server error' }, 500));
    const client = new PukuClient(baseConfig, {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async (ms: number) => {
        delays.push(ms);
      },
    });

    await expect(
      client.chat({ model: 'm', messages: toMessages(undefined, 'hi') }),
    ).rejects.toThrow(PukuError);

    expect(delays).toEqual([1, 2]);
  });

  it('caps the backoff delay at maxDelayMs', async () => {
    const delays: number[] = [];
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'server error' }, 500));
    const client = new PukuClient(
      aiConfigSchema.parse({
        apiKey: 'k',
        retry: { maxRetries: 3, initialDelayMs: 100, maxDelayMs: 150, backoffFactor: 10 },
      }),
      {
        fetch: fetchMock as unknown as typeof fetch,
        sleep: async (ms: number) => {
          delays.push(ms);
        },
      },
    );

    await expect(
      client.chat({ model: 'm', messages: toMessages(undefined, 'hi') }),
    ).rejects.toThrow(PukuError);

    expect(delays).toEqual([100, 150, 150]);
  });

  it('rejects a response that does not match the completion schema', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ unexpected: true }));
    const client = new PukuClient(baseConfig, {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
    });

    const error = await client
      .chat({ model: 'm', messages: toMessages(undefined, 'hi') })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PukuError);
    expect((error as PukuError).kind).toBe('invalid_response');
  });
});

describe('PukuClient cancellation', () => {
  it('reports a cancellation when the caller aborts', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      controller.abort();
      const error = new Error('aborted');
      error.name = 'AbortError';
      void init;
      throw error;
    });
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    const error = await client
      .chat({ model: 'm', messages: toMessages(undefined, 'hi'), signal: controller.signal })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PukuCancelledError);
    expect((error as PukuError).kind).toBe('cancelled');
  });

  it('does not retry after a cancellation', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      controller.abort();
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    });
    const client = new PukuClient(baseConfig, {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
    });

    await expect(
      client.chat({ model: 'm', messages: toMessages(undefined, 'hi'), signal: controller.signal }),
    ).rejects.toThrow(PukuCancelledError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('PukuClient timeouts', () => {
  it('fails with a timeout error when the request exceeds its budget', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      // Wait for the abort signal the client installs.
      await new Promise((resolve) => {
        init.signal?.addEventListener('abort', () => resolve(undefined));
      });
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    });
    const client = new PukuClient(baseConfig, {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => undefined,
    });

    const error = await client
      .chat({ model: 'm', messages: toMessages(undefined, 'hi'), timeoutMs: 20 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PukuTimeoutError);
    expect((error as PukuTimeoutError).timeoutMs).toBe(20);
  });
});

describe('PukuClient streaming', () => {
  it('yields one delta per SSE chunk', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        JSON.stringify({
          model: 'anthropic/claude-opus-4.8',
          choices: [{ index: 0, delta: { content: 'Hello' } }],
        }),
        JSON.stringify({
          model: 'anthropic/claude-opus-4.8',
          choices: [{ index: 0, delta: { content: ' world' } }],
        }),
      ]),
    );
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    const deltas: string[] = [];
    for await (const delta of client.streamChat({
      model: 'anthropic/claude-opus-4.8',
      messages: toMessages(undefined, 'hi'),
    })) {
      deltas.push(delta.content);
    }

    expect(deltas).toEqual(['Hello', ' world']);
  });

  it('requests a stream and sends the stream flag', async () => {
    const fetchMock = vi.fn(async () => sseResponse([]));
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    for await (const _ of client.streamChat({
      model: 'm',
      messages: toMessages(undefined, 'hi'),
    })) {
      // Consume the stream.
    }

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body['stream']).toBe(true);
  });

  it('stops at the [DONE] sentinel', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        JSON.stringify({ choices: [{ index: 0, delta: { content: 'one' } }] }),
        '[DONE]',
        JSON.stringify({ choices: [{ index: 0, delta: { content: 'never' } }] }),
      ]),
    );
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    const deltas: string[] = [];
    for await (const delta of client.streamChat({
      model: 'm',
      messages: toMessages(undefined, 'hi'),
    })) {
      deltas.push(delta.content);
    }

    expect(deltas).toEqual(['one']);
  });

  it('surfaces usage reported in the stream', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        JSON.stringify({ choices: [{ index: 0, delta: { content: 'hi' } }] }),
        JSON.stringify({
          choices: [{ index: 0, delta: {} }],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        }),
      ]),
    );
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    let usage;
    for await (const delta of client.streamChat({
      model: 'm',
      messages: toMessages(undefined, 'hi'),
    })) {
      if (delta.usage !== undefined) usage = delta.usage;
    }

    expect(usage?.total_tokens).toBe(8);
  });

  it('collects a stream into a single result', async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        JSON.stringify({
          model: 'm',
          choices: [{ index: 0, delta: { content: 'Hello' } }],
        }),
        JSON.stringify({
          model: 'm',
          choices: [{ index: 0, delta: { content: ' world' } }],
        }),
      ]),
    );
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    const result = await client.chatStreamed({
      model: 'm',
      messages: toMessages(undefined, 'hi'),
    });

    expect(result.content).toBe('Hello world');
  });
});

describe('PukuClient pricing', () => {
  it('refreshes prices from the models endpoint', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        models: [
          {
            id: 1,
            name: 'Claude Opus 4.8',
            description: '',
            code: 'anthropic/claude-opus-4.8',
            status: 1,
            input_price: 6.25,
            output_price: 31.25,
            provider: { id: 1, name: 'Anthropic', description: '', code: 'anthropic', status: 1 },
          },
        ],
      }),
    );
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    const models = await client.refreshPricing();

    expect(models).toHaveLength(1);
    expect(client.pricing.get('anthropic/claude-opus-4.8')).toEqual({
      code: 'anthropic/claude-opus-4.8',
      inputPerMillion: 6.25,
      outputPerMillion: 31.25,
    });
  });

  it('keeps the registry fallback when the models endpoint fails', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'nope' }, 500));
    const client = new PukuClient(baseConfig, { fetch: fetchMock as unknown as typeof fetch });

    const models = await client.refreshPricing();

    expect(models).toEqual([]);
    expect(client.pricing.get('anthropic/claude-opus-4.8')?.inputPerMillion).toBe(6.25);
  });
});
