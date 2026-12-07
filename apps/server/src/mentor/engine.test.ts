import { describe, expect, it } from 'vitest';
import { eventSchema, type Event, type Lab } from '@lablens/shared';
import { aiConfigSchema, InMemoryUsageStore, MockPukuClient } from '@lablens/ai';
import { createAiService, type AiService } from '../ai/service.js';
import { describeLevel, MentorEngine, severityFor } from './engine.js';
import { HINT_LEVEL_NUMBER } from './hint-ladder.js';
import { nginxContainerLab } from '../db/seed-labs.js';

/**
 * Tests for the Mentor engine.
 *
 * These assert the *pipeline*: that cheap triage short-circuits the model,
 * that the expensive model is only reached when it is warranted, and that
 * the hint level never runs ahead of what the student has earned.
 */

const lab: Lab = nginxContainerLab;
const NOW = 1_700_000_000_000;

const aiConfig = aiConfigSchema.parse({
  apiKey: 'test-key',
  routing: {
    classify_event: 'puku-2.7',
    generate_hint: 'puku-2.8',
    root_cause: 'opus-4.8',
  },
});

/** Builds an output event with the given text. */
function outputEvent(text: string, seq = 1): Event {
  return eventSchema.parse({
    id: `evt-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: '2025-01-01T00:00:00.000Z',
    type: 'output',
    payload: { kind: 'output', text, stream: 'stderr' },
  });
}

/** Builds a command event. */
function commandEvent(command: string, seq = 1): Event {
  return eventSchema.parse({
    id: `evt-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: '2025-01-01T00:00:00.000Z',
    type: 'command',
    payload: { kind: 'command', command },
  });
}

/** Builds an AI service backed by a mock client. */
function buildAi(mock: MockPukuClient): AiService {
  const client = {
    chat: (request: Parameters<MockPukuClient['chat']>[0]) => mock.chat(request),
    modelCode: (label: string) => `provider/${label}`,
    timeoutFor: () => 60_000,
    pricing: { get: () => null },
    config: aiConfig,
  };

  return createAiService({
    config: aiConfig,
    usageStore: new InMemoryUsageStore(),
    client: client as never,
  });
}

/** Builds an engine over a mock client. */
function buildEngine(mock: MockPukuClient): MentorEngine {
  let counter = 0;
  return new MentorEngine({
    ai: buildAi(mock),
    generateId: () => `ann-${(counter += 1)}`,
    now: () => NOW,
  });
}

describe('MentorEngine', () => {
  it('does nothing for a successful command', async () => {
    const mock = new MockPukuClient();
    const engine = buildEngine(mock);

    const result = await engine.consider({
      lab,
      events: [commandEvent('docker build -t lablens/app:1.0 .')],
      event: commandEvent('docker build -t lablens/app:1.0 .'),
    });

    expect(result.decision).toBe('no_failure');
    expect(result.annotation).toBeNull();
    expect(mock.calls).toHaveLength(0);
  });

  it('short-circuits the model when a rule matches with certainty', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content: '{"level":"nudge","message":"Which port did you expose?","suggestedCommand":""}',
        },
      },
    });
    const engine = buildEngine(mock);

    const result = await engine.consider({
      lab,
      events: [
        outputEvent('nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)'),
      ],
      event: outputEvent('nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)'),
    });

    expect(result.triage?.category).toBe('port_in_use');
    expect(result.classification?.category).toBe('port_in_use');
    // Only the hint call was made: no classification, no root cause.
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0]?.model).toBe('provider/puku-2.8');
  });

  it('classifies with the cheap model when the rules are not decisive', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.7': {
          content:
            '{"isMistake":true,"category":"unknown","severity":"medium","confidence":0.7,"message":"The build failed."}',
        },
        'provider/opus-4.8': {
          content:
            '{"rootCause":"Unknown root cause.","category":"unknown","evidence":[],"suggestedFix":[],"confidence":0.5}',
        },
        'provider/puku-2.8': {
          content:
            '{"level":"nudge","message":"What does the build output say?","suggestedCommand":""}',
        },
      },
    });
    const engine = buildEngine(mock);

    const result = await engine.consider({
      lab,
      events: [outputEvent('the build broke in a way nobody has seen')],
      event: outputEvent('the build broke in a way nobody has seen'),
    });

    expect(result.classification?.isMistake).toBe(true);
    // The classifier ran on the cheap model, before the expensive one.
    expect(mock.calls[0]?.model).toBe('provider/puku-2.7');
    expect(mock.calls[1]?.model).toBe('provider/opus-4.8');
    // The expensive model was used exactly once, for the root cause — the
    // classifier never ran on it.
    expect(mock.calls.filter((call) => call.model === 'provider/opus-4.8')).toHaveLength(1);
  });

  it('does not intervene when the classifier says it is not a mistake', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.7': {
          content:
            '{"isMistake":false,"category":"unknown","severity":"info","confidence":0.9,"message":"That is expected."}',
        },
      },
    });
    const engine = buildEngine(mock);

    const result = await engine.consider({
      lab,
      events: [outputEvent('the build broke in a way nobody has seen')],
      event: outputEvent('the build broke in a way nobody has seen'),
    });

    expect(result.decision).toBe('not_a_mistake');
    expect(result.annotation).toBeNull();
  });

  it('produces an annotation with the released hint level', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content: '{"level":"nudge","message":"Which port did you expose?","suggestedCommand":""}',
        },
      },
    });
    const engine = buildEngine(mock);

    const result = await engine.consider({
      lab,
      events: [outputEvent('Permission denied')],
      event: outputEvent('Permission denied'),
    });

    expect(result.decision).toBe('hint');
    expect(result.annotation).not.toBeNull();
    expect(result.annotation?.kind).toBe('hint');
    expect(result.annotation?.hintLevel).toBe(HINT_LEVEL_NUMBER.nudge);
    expect(result.annotation?.sessionId).toBe('session-1');
    expect(result.annotation?.message).toBe('Which port did you expose?');
  });

  it('uses the expensive model for an unclassified failure', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.7': {
          content:
            '{"isMistake":true,"category":"unknown","severity":"medium","confidence":0.6,"message":"Unknown failure."}',
        },
        'provider/opus-4.8': {
          content:
            '{"rootCause":"The image was never built.","category":"unknown","evidence":[],"suggestedFix":["docker build -t lablens/app:1.0 ."],"confidence":0.8}',
        },
        'provider/puku-2.8': {
          content:
            '{"level":"explanation","message":"The image does not exist yet.","suggestedCommand":"docker build -t lablens/app:1.0 ."}',
        },
      },
    });
    const engine = buildEngine(mock);

    const result = await engine.consider({
      lab,
      events: [outputEvent('something entirely unexpected happened')],
      event: outputEvent('something entirely unexpected happened'),
    });

    expect(result.decision).toBe('root_cause');
    expect(result.rootCause?.rootCause).toBe('The image was never built.');
    expect(mock.calls.some((call) => call.model === 'provider/opus-4.8')).toBe(true);
  });

  it('uses the expensive model when the same error repeats', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content: '{"level":"nudge","message":"Ask a question.","suggestedCommand":""}',
        },
        'provider/opus-4.8': {
          content:
            '{"rootCause":"Wrong directory.","category":"wrong_directory","evidence":[],"suggestedFix":["cd /app"],"confidence":0.9}',
        },
      },
    });
    const engine = buildEngine(mock);

    const failure = outputEvent('Permission denied');

    // The first two failures do not reach the expensive model.
    await engine.consider({ lab, events: [failure], event: failure });
    await engine.consider({ lab, events: [failure], event: failure });
    expect(mock.calls.some((call) => call.model === 'provider/opus-4.8')).toBe(false);

    // The third one does.
    const result = await engine.consider({ lab, events: [failure], event: failure });
    expect(mock.calls.some((call) => call.model === 'provider/opus-4.8')).toBe(true);
    expect(result.escalationReason).toBe('repeat_threshold');
  });

  it('escalates the hint level when the student explicitly asks', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content: '{"level":"pointer","message":"Look at the Dockerfile.","suggestedCommand":""}',
        },
      },
    });
    const engine = buildEngine(mock);

    const failure = outputEvent('Permission denied');

    const first = await engine.consider({ lab, events: [failure], event: failure });
    expect(first.hintLevel).toBe(HINT_LEVEL_NUMBER.nudge);

    const second = await engine.consider({
      lab,
      events: [failure],
      event: failure,
      explicitRequest: true,
    });
    expect(second.hintLevel).toBe(HINT_LEVEL_NUMBER.pointer);
    expect(second.escalationReason).toBe('explicit_request');
  });

  it('does not escalate on a repeated but different error', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content: '{"level":"nudge","message":"Ask a question.","suggestedCommand":""}',
        },
      },
    });
    const engine = buildEngine(mock);

    const first = outputEvent('Permission denied', 1);
    const second = outputEvent('Address already in use', 2);

    await engine.consider({ lab, events: [first], event: first });
    const result = await engine.consider({ lab, events: [first, second], event: second });

    expect(result.hintLevel).toBe(HINT_LEVEL_NUMBER.nudge);
  });

  it('works without an AI service, using the rules alone', async () => {
    const engine = new MentorEngine({
      ai: createAiService(),
      generateId: () => 'ann-1',
      now: () => NOW,
    });

    const result = await engine.consider({
      lab,
      events: [outputEvent('Permission denied')],
      event: outputEvent('Permission denied'),
    });

    expect(result.decision).toBe('hint');
    expect(result.annotation).not.toBeNull();
    expect(result.annotation?.hintLevel).toBe(HINT_LEVEL_NUMBER.nudge);
  });

  it('includes the lab step in the hint prompt', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content: '{"level":"nudge","message":"Ask a question.","suggestedCommand":""}',
        },
      },
    });
    const engine = buildEngine(mock);

    // A failing command, so the mentor actually engages.
    const command = commandEvent('docker build -t lablens/app:1.0 .', 1);
    const failure = outputEvent('docker: permission denied while trying to build', 2);
    await engine.consider({ lab, events: [command, failure], event: failure });

    const prompt = mock.calls[0]?.messages.map((message) => message.content).join('\n') ?? '';
    expect(prompt).toContain('Deploy a containerized app behind nginx');
    // The hint is anchored on the step the student is working through: step 1
    // is not reached because the Dockerfile command has not been run yet.
    expect(prompt).toContain('Write a Dockerfile for the app');
    // The lab's own instructions are part of the prompt.
    expect(prompt).toContain('Starts from a Node.js 20 Alpine base image');
  });
});

describe('describeLevel', () => {
  it('forbids the fix at the Nudge level', () => {
    expect(describeLevel('nudge')).toMatch(/Do NOT reveal/);
  });

  it('forbids the fix at the Pointer level', () => {
    expect(describeLevel('pointer')).toMatch(/Do NOT explain why it fails/);
  });

  it('forbids the fix at the Explanation level', () => {
    expect(describeLevel('explanation')).toMatch(/Do NOT give the exact fix/);
  });

  it('asks for the exact fix at the Solution level', () => {
    expect(describeLevel('solution')).toMatch(/exact fix/);
  });
});

describe('severityFor', () => {
  it('rates a permission denial as high', () => {
    expect(severityFor('permission_denied')).toBe('high');
  });

  it('rates a missing command as medium', () => {
    expect(severityFor('command_not_found')).toBe('medium');
  });

  it('rates a network failure as low', () => {
    expect(severityFor('network')).toBe('low');
  });

  it('rates an unknown failure as medium', () => {
    expect(severityFor('unknown')).toBe('medium');
  });
});
