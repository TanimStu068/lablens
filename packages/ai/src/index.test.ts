import { describe, expect, it } from 'vitest';
import { createHello, helloSchema, modelRoleSchema } from './legacy.js';
import { aiConfigSchema, loadAiConfig } from './config.js';

describe('@lablens/ai hello', () => {
  it('produces a payload that satisfies the hello schema', () => {
    expect(helloSchema.parse(createHello('0.1.0'))).toEqual({
      package: '@lablens/ai',
      message: 'Hello from @lablens/ai',
      version: '0.1.0',
    });
  });
});

describe('modelRoleSchema', () => {
  it('accepts the three known tiers', () => {
    expect(modelRoleSchema.parse('classification')).toBe('classification');
    expect(modelRoleSchema.parse('hints')).toBe('hints');
    expect(modelRoleSchema.parse('deep-analysis')).toBe('deep-analysis');
  });

  it('rejects an unknown tier', () => {
    expect(modelRoleSchema.safeParse('embedding').success).toBe(false);
  });
});

describe('aiConfigSchema', () => {
  const valid = {
    apiKey: 'test-key',
  };

  it('accepts a minimal configuration', () => {
    const parsed = aiConfigSchema.parse(valid);
    expect(parsed.baseUrl).toBe('https://api.puq.ai');
    expect(parsed.timeoutMs).toBe(60_000);
  });

  it('applies default retry values', () => {
    const parsed = aiConfigSchema.parse(valid);
    expect(parsed.retry.maxRetries).toBe(2);
    expect(parsed.retry.initialDelayMs).toBe(500);
    expect(parsed.retry.maxDelayMs).toBe(30_000);
    expect(parsed.retry.backoffFactor).toBe(2);
  });

  it('rejects a missing api key', () => {
    expect(aiConfigSchema.safeParse({}).success).toBe(false);
  });

  it('rejects a non-url base url', () => {
    expect(aiConfigSchema.safeParse({ ...valid, baseUrl: 'not-a-url' }).success).toBe(false);
  });

  it('rejects an unknown routing task', () => {
    expect(
      aiConfigSchema.safeParse({ ...valid, routing: { not_a_task: 'puku-2.7' } }).success,
    ).toBe(false);
  });

  it('rejects an unknown model label', () => {
    expect(aiConfigSchema.safeParse({ ...valid, routing: { root_cause: 'gpt-9' } }).success).toBe(
      false,
    );
  });
});

describe('loadAiConfig', () => {
  it('reads the base url and key from the environment', () => {
    const config = loadAiConfig({
      PUKU_AI_BASE_URL: 'https://example.test/v1',
      PUKU_AI_API_KEY: 'secret',
    });

    expect(config.baseUrl).toBe('https://example.test/v1');
    expect(config.apiKey).toBe('secret');
  });

  it('reads the timeout and retry count', () => {
    const config = loadAiConfig({
      PUKU_AI_API_KEY: 'secret',
      PUKU_AI_TIMEOUT_MS: '1234',
      PUKU_AI_MAX_RETRIES: '5',
    });

    expect(config.timeoutMs).toBe(1234);
    expect(config.retry.maxRetries).toBe(5);
  });

  it('reads per-task model routing', () => {
    const config = loadAiConfig({
      PUKU_AI_API_KEY: 'secret',
      PUKU_AI_MODEL_ROOT_CAUSE: 'opus-4.8',
      PUKU_AI_MODEL_CLASSIFY_EVENT: 'puku-2.7',
    });

    expect(config.routing.root_cause).toBe('opus-4.8');
    expect(config.routing.classify_event).toBe('puku-2.7');
  });

  it('reads the drift analysis model routing', () => {
    const config = loadAiConfig({
      PUKU_AI_API_KEY: 'test-key',
      PUKU_AI_MODEL_DRIFT_ANALYSIS: 'puku-2.8',
    });

    expect(config.routing.drift_analysis).toBe('puku-2.8');
  });

  it('parses the fallback chain', () => {
    const config = loadAiConfig({
      PUKU_AI_API_KEY: 'secret',
      PUKU_AI_FALLBACK: 'root_cause=puku-2.8,opus-4.8;write_report=puku-2.8',
    });

    expect(config.fallback.root_cause).toEqual(['puku-2.8', 'opus-4.8']);
    expect(config.fallback.write_report).toEqual(['puku-2.8']);
  });

  it('throws when the api key is missing', () => {
    expect(() => loadAiConfig({})).toThrow();
  });
});
