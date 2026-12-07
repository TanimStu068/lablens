import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { aiConfigSchema, InMemoryUsageStore, MockPukuClient, type AiConfig } from '@lablens/ai';
import { createAiService, aiHintSchema, buildHintPrompt } from './service.js';

/**
 * Tests for the AI service.
 *
 * The service is the server's view of the AI package, so these tests assert
 * the two things the server relies on: that a call reaches a model and
 * returns validated data, and that a server without a key degrades instead
 * of failing.
 */

const config: AiConfig = aiConfigSchema.parse({
  apiKey: 'test-key',
  routing: { generate_hint: 'puku-2.8' },
});

/** Builds a service backed by a mock client. */
function buildService(
  mock: MockPukuClient,
  usageStore = new InMemoryUsageStore(),
): ReturnType<typeof createAiService> {
  const client = {
    chat: (request: Parameters<MockPukuClient['chat']>[0]) => mock.chat(request),
    modelCode: (label: string) => (label === 'puku-2.8' ? 'puq/puku-ai-2.8' : label),
    timeoutFor: () => config.timeoutMs,
    pricing: { get: () => null },
    config,
  };

  return createAiService({
    config,
    usageStore,
    client: client as never,
  });
}

describe('buildHintPrompt', () => {
  it('includes the question and the session id', () => {
    const prompt = buildHintPrompt('docker build fails', 'session-1');
    expect(prompt).toContain('docker build fails');
    expect(prompt).toContain('session-1');
  });
});

describe('createAiService', () => {
  it('is enabled when a configuration is supplied', () => {
    const service = createAiService({ config });
    expect(service.enabled).toBe(true);
  });

  it('is disabled when no API key is configured', () => {
    // The environment in the test runner has no Puku AI key.
    const service = createAiService();
    expect(service.enabled).toBe(false);
  });

  it('throws a clear error when a disabled service is called', async () => {
    const service = createAiService();
    await expect(
      service.run({ task: 'generate_hint', schema: aiHintSchema, user: 'help' }),
    ).rejects.toThrow(/not configured/);
  });

  it('returns validated data from the model', async () => {
    const mock = new MockPukuClient({
      responses: {
        'puq/puku-ai-2.8': {
          content:
            '{"hintLevel":2,"message":"Check the tag.","suggestedCommand":"docker build -t app ."}',
        },
      },
    });
    const service = buildService(mock);

    const result = await service.run({
      task: 'generate_hint',
      schema: aiHintSchema,
      user: 'help',
    });

    expect(result.data.hintLevel).toBe(2);
    expect(result.modelLabel).toBe('puku-2.8');
    expect(result.usedFallback).toBe(false);
  });

  it('records usage for the call', async () => {
    const mock = new MockPukuClient({
      responses: {
        'puq/puku-ai-2.8': {
          content: '{"hintLevel":1,"message":"Try again.","suggestedCommand":""}',
        },
      },
    });
    const store = new InMemoryUsageStore();
    const service = buildService(mock, store);

    await service.run({ task: 'generate_hint', schema: aiHintSchema, user: 'help' });

    const records = store.list();
    expect(records).toHaveLength(1);
    expect(records[0]?.taskType).toBe('generate_hint');
    expect(records[0]?.success).toBe(true);
  });

  it('returns plain text for a text task', async () => {
    const mock = new MockPukuClient({
      responses: { 'puq/puku-ai-2.8': { content: 'a plain answer' } },
    });
    const service = buildService(mock);

    const result = await service.runText({ task: 'generate_hint', user: 'explain' });

    expect(result.content).toBe('a plain answer');
    expect(result.modelLabel).toBe('puku-2.8');
  });

  it('exposes the prompt library', () => {
    const service = createAiService({ config });
    expect(service.prompts.system({ task: 'generate_hint' })).toContain('JSON');
  });
});

describe('aiHintSchema', () => {
  it('rejects a hint level outside the allowed range', () => {
    expect(
      aiHintSchema.safeParse({ hintLevel: 0, message: 'x', suggestedCommand: '' }).success,
    ).toBe(false);
    expect(
      aiHintSchema.safeParse({ hintLevel: 4, message: 'x', suggestedCommand: '' }).success,
    ).toBe(false);
  });

  it('accepts a valid hint', () => {
    expect(
      aiHintSchema.safeParse({ hintLevel: 3, message: 'Run the build', suggestedCommand: 'make' })
        .success,
    ).toBe(true);
  });
});

describe('service signal handling', () => {
  it('passes an abort signal through to the client', async () => {
    const mock = new MockPukuClient({
      responses: { 'puq/puku-ai-2.8': { content: '{"answer":"ok"}' } },
    });
    const spy = vi.spyOn(mock, 'chat');
    const service = buildService(mock);

    const controller = new AbortController();
    await service.run({
      task: 'generate_hint',
      schema: z.object({ answer: z.string() }),
      user: 'help',
      signal: controller.signal,
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0].signal).toBe(controller.signal);
  });
});

describe('redaction before every AI call', () => {
  it('replaces a credential in the user prompt', async () => {
    const mock = new MockPukuClient({
      responses: { 'puq/puku-ai-2.8': { content: '{"answer":"ok"}' } },
    });
    const service = buildService(mock);

    await service.run({
      task: 'generate_hint',
      schema: z.object({ answer: z.string() }),
      user: 'the key was AKIAIOSFODNN7EXAMPLE, what now?',
    });

    const sent = mock.calls[0]?.messages ?? [];
    const prompt = sent.map((message) => message.content).join('\n');

    expect(prompt).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(prompt).toContain('[REDACTED:aws-access-key-1]');
  });

  it('replaces a credential in the system prompt', async () => {
    const mock = new MockPukuClient({
      responses: { 'puq/puku-ai-2.8': { content: '{"answer":"ok"}' } },
    });
    const service = buildService(mock);

    await service.run({
      task: 'generate_hint',
      schema: z.object({ answer: z.string() }),
      user: 'help',
      system: 'the deploy key is ghp_16C7e42F292c6912E7710c838347Ae178B4a',
    });

    const sent = mock.calls[0]?.messages ?? [];
    const prompt = sent.map((message) => message.content).join('\n');

    expect(prompt).not.toContain('ghp_16C7e42F292c6912E7710c838347Ae178B4a');
    expect(prompt).toContain('[REDACTED:github-token-1]');
  });

  it('redacts a text call as well as a structured one', async () => {
    const mock = new MockPukuClient({
      responses: { 'puq/puku-ai-2.8': { content: 'a hint' } },
    });
    const service = buildService(mock);

    await service.runText({
      task: 'generate_hint',
      user: 'the token was AKIAIOSFODNN7EXAMPLE',
    });

    const sent = mock.calls[0]?.messages ?? [];
    const prompt = sent.map((message) => message.content).join('\n');

    expect(prompt).not.toContain('AKIAIOSFODNN7EXAMPLE');
  });

  it('gives the same secret the same placeholder across calls', async () => {
    const mock = new MockPukuClient({
      responses: { 'puq/puku-ai-2.8': { content: '{"answer":"ok"}' } },
    });
    const service = buildService(mock);

    const schema = z.object({ answer: z.string() });
    await service.run({
      task: 'generate_hint',
      schema,
      user: 'key AKIAIOSFODNN7EXAMPLE',
    });
    await service.run({
      task: 'generate_hint',
      schema,
      user: 'again AKIAIOSFODNN7EXAMPLE',
    });

    const first = mock.calls[0]?.messages ?? [];
    const second = mock.calls[1]?.messages ?? [];

    expect(first.map((m) => m.content).join('')).toContain('[REDACTED:aws-access-key-1]');
    expect(second.map((m) => m.content).join('')).toContain('[REDACTED:aws-access-key-1]');
  });

  it('records the mapping without exposing the secret to the caller', async () => {
    const mock = new MockPukuClient({
      responses: { 'puq/puku-ai-2.8': { content: '{"answer":"ok"}' } },
    });
    const service = buildService(mock);

    await service.run({
      task: 'generate_hint',
      schema: z.object({ answer: z.string() }),
      user: 'key AKIAIOSFODNN7EXAMPLE',
    });

    expect(service.redactor.map().entries['AKIAIOSFODNN7EXAMPLE']).toBe(
      '[REDACTED:aws-access-key-1]',
    );
    expect(service.redactor.secretCount).toBe(1);
  });

  it('leaves a prompt without credentials untouched', async () => {
    const mock = new MockPukuClient({
      responses: { 'puq/puku-ai-2.8': { content: '{"answer":"ok"}' } },
    });
    const service = buildService(mock);

    await service.run({
      task: 'generate_hint',
      schema: z.object({ answer: z.string() }),
      user: 'run docker compose up -d and then check the logs',
    });

    const sent = mock.calls[0]?.messages ?? [];
    const prompt = sent.map((message) => message.content).join('\n');

    expect(prompt).toContain('run docker compose up -d and then check the logs');
  });
});
