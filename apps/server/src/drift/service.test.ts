import { describe, expect, it } from 'vitest';
import { aiConfigSchema, InMemoryUsageStore, MockPukuClient } from '@lablens/ai';
import { createAiService, type AiService } from '../ai/service.js';
import { DriftService, buildDriftPrompt } from './service.js';
import { analyzeDrift, driftExplanationSchema } from './analyze.js';
import { sampleLab, skippingSession } from './fixtures.js';

/**
 * Tests for the drift service.
 *
 * The service's contract is that the mechanical analysis always survives: a
 * model failure may cost the nice wording, but it must never cost the
 * findings. That is what these tests check.
 */

const aiConfig = aiConfigSchema.parse({
  apiKey: 'test-key-for-drift-service',
  routing: { drift_analysis: 'puku-2.8' },
});

/** Builds an AI service over a mock client. */
function buildAi(mock: MockPukuClient, usageStore = new InMemoryUsageStore()): AiService {
  const client = {
    chat: (request: Parameters<MockPukuClient['chat']>[0]) => mock.chat(request),
    modelCode: (label: string) => `provider/${label}`,
    timeoutFor: () => 60_000,
    pricing: { get: () => null },
    config: aiConfig,
  };

  return createAiService({
    config: aiConfig,
    usageStore,
    client: client as never,
  });
}

describe('DriftService', () => {
  it('asks the model for an explanation and uses it', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content:
            '{"message":"You never wrote the Dockerfile.","nextStep":"Write the Dockerfile before building."}',
        },
      },
    });

    const service = new DriftService(buildAi(mock));
    const result = await service.analyze({
      sessionId: 'session-1',
      lab: sampleLab,
      events: skippingSession,
    });

    expect(result.modelUsed).toBe(true);
    expect(result.explanation?.message).toBe('You never wrote the Dockerfile.');
    expect(result.analysis.explanation).toContain('You never wrote the Dockerfile.');
    expect(result.analysis.explanation).toContain('Write the Dockerfile before building.');
  });

  it('keeps the mechanical analysis when the model fails', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': { content: 'this is not json' },
      },
    });

    const service = new DriftService(buildAi(mock));
    const result = await service.analyze({
      sessionId: 'session-1',
      lab: sampleLab,
      events: skippingSession,
    });

    // The model was consulted but its answer was unusable.
    expect(result.modelUsed).toBe(false);
    expect(result.explanation).toBeNull();

    // The analysis itself is intact.
    expect(result.analysis.steps.length).toBe(sampleLab.steps.length);
    expect(result.analysis.steps.find((step) => step.stepId === 'step-1-dockerfile')?.status).toBe(
      'skipped',
    );
    expect(result.analysis.progressPercent).toBeLessThan(100);
    expect(result.analysis.explanation.length).toBeGreaterThan(0);
  });

  it('records the model call against the drift_analysis task', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content: '{"message":"Off track.","nextStep":"Go back to the reference solution."}',
        },
      },
    });

    const usageStore = new InMemoryUsageStore();
    const service = new DriftService(buildAi(mock, usageStore));

    await service.analyze({
      sessionId: 'session-1',
      lab: sampleLab,
      events: skippingSession,
    });

    expect(mock.calls.map((call) => call.model)).toContain('provider/puku-2.8');
    expect(usageStore.summarize({ taskType: 'drift_analysis' }).calls).toBe(1);
  });
});

describe('buildDriftPrompt', () => {
  it('carries the per-step status and the first divergence', () => {
    const analysis = analyzeDrift({
      sessionId: 'session-1',
      lab: sampleLab,
      events: skippingSession,
    });

    const prompt = buildDriftPrompt(
      { sessionId: 'session-1', lab: sampleLab, events: skippingSession },
      analysis,
    );

    expect(prompt).toContain('Write a Dockerfile for the app');
    expect(prompt).toContain('skipped');
    expect(prompt).toContain('The first point where the session left the reference solution');
    expect(prompt).toContain('Progress through the lab');
  });
});

describe('the explanation schema', () => {
  it('requires a message and a next step', () => {
    expect(
      driftExplanationSchema.safeParse({ message: 'You went off track.', nextStep: 'Go back.' })
        .success,
    ).toBe(true);

    expect(driftExplanationSchema.safeParse({ message: 'You went off track.' }).success).toBe(
      false,
    );
  });
});
