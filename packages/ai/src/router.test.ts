import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { aiConfigSchema, resolveModelCode, type AiConfig } from './config.js';
import { PukuError } from './errors.js';
import { MockPukuClient } from './mock.js';
import { ModelRouter } from './router.js';
import { InMemoryUsageStore } from './usage.js';

const answerSchema = z.object({
  answer: z.string(),
});

const PRIMARY = 'puq/puku-ai-2.8';
const FALLBACK = 'anthropic/claude-opus-4.8';

/** A configuration routing root_cause to the primary model with one fallback. */
function configWithFallback(overrides: Partial<AiConfig> = {}): AiConfig {
  return aiConfigSchema.parse({
    apiKey: 'test-key',
    routing: { root_cause: 'puku-2.8' },
    fallback: { root_cause: ['opus-4.8'] },
    ...overrides,
  });
}

/** Builds a router over a mock client, with the model codes wired up. */
function buildRouter(
  mock: MockPukuClient,
  config: AiConfig,
  usageStore = new InMemoryUsageStore(),
): ModelRouter {
  // The model code for a label comes from the configuration, so an override
  // is honoured exactly as the real client would honour it.
  const modelCodes = {
    'puku-2.7': resolveModelCode(config, 'puku-2.7'),
    'puku-2.8': resolveModelCode(config, 'puku-2.8'),
    'opus-4.8': resolveModelCode(config, 'opus-4.8'),
  };

  const client = {
    chat: (request: Parameters<MockPukuClient['chat']>[0]) => mock.chat(request),
    modelCode: (label: string) => modelCodes[label as keyof typeof modelCodes] ?? label,
    timeoutFor: () => config.timeoutMs,
    pricing: { get: () => null },
    config,
  };

  return new ModelRouter({
    client: client as never,
    usageStore,
    generateId: (() => {
      let counter = 0;
      return () => {
        counter += 1;
        return `usage-${counter}`;
      };
    })(),
  });
}

describe('ModelRouter routing', () => {
  it('routes a task to the configured model', () => {
    const mock = new MockPukuClient();
    const router = buildRouter(mock, configWithFallback());

    expect(router.resolve('root_cause')).toBe('puku-2.8');
  });

  it('falls back to the default routing when the task is not configured', () => {
    const mock = new MockPukuClient();
    const router = buildRouter(mock, configWithFallback());

    expect(router.resolve('classify_event')).toBe('puku-2.7');
  });

  it('routes drift analysis to puku-2.8 by default', () => {
    const mock = new MockPukuClient();
    const router = buildRouter(mock, configWithFallback());

    expect(router.resolve('drift_analysis')).toBe('puku-2.8');
  });

  it('honours a configured drift analysis model', () => {
    const mock = new MockPukuClient();
    const router = buildRouter(
      mock,
      configWithFallback({ routing: { drift_analysis: 'opus-4.8' } }),
    );

    expect(router.resolve('drift_analysis')).toBe('opus-4.8');
  });

  it('builds a chain of the primary model followed by the fallbacks', () => {
    const mock = new MockPukuClient();
    const router = buildRouter(mock, configWithFallback());

    expect(router.chain('root_cause')).toEqual(['puku-2.8', 'opus-4.8']);
  });

  it('never includes the primary model in its own fallback chain', () => {
    const mock = new MockPukuClient();
    const router = buildRouter(
      mock,
      configWithFallback({ fallback: { root_cause: ['puku-2.8', 'opus-4.8'] } }),
    );

    expect(router.chain('root_cause')).toEqual(['puku-2.8', 'opus-4.8']);
  });

  it('honours a model code override', () => {
    const mock = new MockPukuClient();
    const config = aiConfigSchema.parse({
      apiKey: 'k',
      routing: { root_cause: 'puku-2.8' },
      modelOverrides: { 'puku-2.8': { code: 'custom/model' } },
    });
    const router = buildRouter(mock, config);

    expect(router.client.modelCode('puku-2.8')).toBe('custom/model');
  });
});

describe('ModelRouter.run', () => {
  it('returns validated data from the primary model', async () => {
    const mock = new MockPukuClient({
      responses: { [PRIMARY]: { content: '{"answer":"done"}' } },
    });
    const router = buildRouter(mock, configWithFallback());

    const result = await router.run({
      task: 'root_cause',
      schema: answerSchema,
      user: 'why did it fail?',
    });

    expect(result.data).toEqual({ answer: 'done' });
    expect(result.modelLabel).toBe('puku-2.8');
    expect(result.usedFallback).toBe(false);
    expect(mock.callCount(PRIMARY)).toBe(1);
  });

  it('falls back to the next model when the primary fails', async () => {
    const mock = new MockPukuClient({
      responses: {
        [PRIMARY]: { error: new PukuError('server_error', 'primary is down') },
        [FALLBACK]: { content: '{"answer":"recovered"}' },
      },
    });
    const router = buildRouter(mock, configWithFallback());

    const result = await router.run({
      task: 'root_cause',
      schema: answerSchema,
      user: 'why did it fail?',
    });

    expect(result.data).toEqual({ answer: 'recovered' });
    expect(result.modelLabel).toBe('opus-4.8');
    expect(result.usedFallback).toBe(true);
    expect(mock.callCount(PRIMARY)).toBe(1);
    expect(mock.callCount(FALLBACK)).toBe(1);
  });

  it('throws when every model in the chain fails', async () => {
    const mock = new MockPukuClient({
      responses: {
        [PRIMARY]: { error: new PukuError('server_error', 'primary is down') },
        [FALLBACK]: { error: new PukuError('server_error', 'fallback is down') },
      },
    });
    const router = buildRouter(mock, configWithFallback());

    await expect(
      router.run({ task: 'root_cause', schema: answerSchema, user: 'why did it fail?' }),
    ).rejects.toThrow(PukuError);
  });

  it('records the repair in the result', async () => {
    const mock = new MockPukuClient({
      sequences: {
        [PRIMARY]: [{ content: 'not json' }, { content: '{"answer":"fixed"}' }],
      },
    });
    const router = buildRouter(mock, configWithFallback());

    const result = await router.run({
      task: 'root_cause',
      schema: answerSchema,
      user: 'why did it fail?',
    });

    expect(result.hadRepair).toBe(true);
    expect(result.data).toEqual({ answer: 'fixed' });
    expect(mock.callCount(PRIMARY)).toBe(2);
  });
});

describe('ModelRouter usage logging', () => {
  it('records tokens, latency, and cost for a successful call', async () => {
    const mock = new MockPukuClient({
      responses: {
        [PRIMARY]: {
          content: '{"answer":"done"}',
          usage: { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300 },
        },
      },
    });
    const store = new InMemoryUsageStore();
    const router = buildRouter(mock, configWithFallback(), store);

    await router.run({ task: 'root_cause', schema: answerSchema, user: 'why?' });

    const records = store.list();
    expect(records).toHaveLength(1);
    expect(records[0]?.taskType).toBe('root_cause');
    expect(records[0]?.modelLabel).toBe('puku-2.8');
    expect(records[0]?.modelCode).toBe(PRIMARY);
    expect(records[0]?.inputTokens).toBe(200);
    expect(records[0]?.outputTokens).toBe(100);
    expect(records[0]?.totalTokens).toBe(300);
    expect(records[0]?.success).toBe(true);
    expect(records[0]?.usedFallback).toBe(false);
    expect(records[0]?.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('records the failed attempt as well as the successful fallback', async () => {
    const mock = new MockPukuClient({
      responses: {
        [PRIMARY]: { error: new PukuError('server_error', 'primary is down') },
        [FALLBACK]: {
          content: '{"answer":"recovered"}',
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      },
    });
    const store = new InMemoryUsageStore();
    const router = buildRouter(mock, configWithFallback(), store);

    await router.run({ task: 'root_cause', schema: answerSchema, user: 'why?' });

    const records = store.list();
    expect(records).toHaveLength(2);
    // The store returns newest first, so the successful fallback is first.
    expect(records[0]?.success).toBe(true);
    expect(records[0]?.modelLabel).toBe('opus-4.8');
    expect(records[0]?.usedFallback).toBe(true);
    expect(records[0]?.totalTokens).toBe(15);

    expect(records[1]?.success).toBe(false);
    expect(records[1]?.modelLabel).toBe('puku-2.8');
    expect(records[1]?.usedFallback).toBe(false);
    expect(records[1]?.errorMessage).toContain('primary is down');
  });

  it('sums token usage across a repair round-trip', async () => {
    const mock = new MockPukuClient({
      sequences: {
        [PRIMARY]: [{ content: 'not json' }, { content: '{"answer":"fixed"}' }],
      },
    });
    const store = new InMemoryUsageStore();
    const router = buildRouter(mock, configWithFallback(), store);

    await router.run({ task: 'root_cause', schema: answerSchema, user: 'why?' });

    const records = store.list();
    expect(records).toHaveLength(1);
    expect(records[0]?.hadRepair).toBe(true);
    // Two calls at 100 prompt + 50 completion tokens each.
    expect(records[0]?.inputTokens).toBe(200);
    expect(records[0]?.outputTokens).toBe(100);
  });

  it('summarises the recorded usage', async () => {
    const mock = new MockPukuClient({
      responses: {
        [PRIMARY]: {
          content: '{"answer":"done"}',
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        },
      },
    });
    const store = new InMemoryUsageStore();
    const router = buildRouter(mock, configWithFallback(), store);

    await router.run({ task: 'root_cause', schema: answerSchema, user: 'why?' });

    const summary = store.summarize();
    expect(summary.calls).toBe(1);
    expect(summary.inputTokens).toBe(100);
    expect(summary.outputTokens).toBe(50);
    expect(summary.totalTokens).toBe(150);
  });

  it('filters the summary by task type', async () => {
    const mock = new MockPukuClient({
      responses: { [PRIMARY]: { content: '{"answer":"done"}' } },
    });
    const store = new InMemoryUsageStore();
    const router = buildRouter(mock, configWithFallback(), store);

    await router.run({ task: 'root_cause', schema: answerSchema, user: 'why?' });

    expect(store.summarize({ taskType: 'root_cause' }).calls).toBe(1);
    expect(store.summarize({ taskType: 'write_report' }).calls).toBe(0);
  });
});

describe('ModelRouter.runText', () => {
  it('returns plain text from the primary model', async () => {
    const mock = new MockPukuClient({
      responses: { [PRIMARY]: { content: 'plain text answer' } },
    });
    const router = buildRouter(mock, configWithFallback());

    const result = await router.runText({ task: 'root_cause', user: 'explain' });

    expect(result.content).toBe('plain text answer');
    expect(result.usedFallback).toBe(false);
  });

  it('falls back when the primary model fails', async () => {
    const mock = new MockPukuClient({
      responses: {
        [PRIMARY]: { error: new PukuError('server_error', 'down') },
        [FALLBACK]: { content: 'fallback text' },
      },
    });
    const router = buildRouter(mock, configWithFallback());

    const result = await router.runText({ task: 'root_cause', user: 'explain' });

    expect(result.content).toBe('fallback text');
    expect(result.usedFallback).toBe(true);
  });
});
