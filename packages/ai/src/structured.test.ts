import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  extractJson,
  generateStructured,
  JSON_REPAIR_INSTRUCTION,
  StructuredOutputError,
} from './structured.js';
import type { ChatMessage } from './types.js';

const answerSchema = z.object({
  answer: z.string(),
  score: z.number(),
});

describe('extractJson', () => {
  it('parses plain JSON', () => {
    expect(extractJson('{"answer":"yes","score":1}')).toEqual({ answer: 'yes', score: 1 });
  });

  it('parses JSON wrapped in a fenced code block', () => {
    expect(extractJson('```json\n{"answer":"yes","score":1}\n```')).toEqual({
      answer: 'yes',
      score: 1,
    });
  });

  it('parses JSON embedded in surrounding prose', () => {
    expect(extractJson('Here is the result: {"answer":"yes","score":1} — hope that helps')).toEqual(
      { answer: 'yes', score: 1 },
    );
  });

  it('parses a JSON array', () => {
    expect(extractJson('[1, 2, 3]')).toEqual([1, 2, 3]);
  });

  it('ignores braces that appear inside string values', () => {
    const text = 'Here: {"answer":"a } brace","score":2}';
    expect(extractJson(text)).toEqual({ answer: 'a } brace', score: 2 });
  });

  it('handles escaped quotes inside string values', () => {
    const text = '{"answer":"say \\"hi\\"","score":1}';
    expect(extractJson(text)).toEqual({ answer: 'say "hi"', score: 1 });
  });

  it('returns null when there is no JSON at all', () => {
    expect(extractJson('I could not answer that.')).toBeNull();
  });

  it('returns null for an empty response', () => {
    expect(extractJson('   ')).toBeNull();
  });
});

describe('generateStructured', () => {
  it('returns the validated value when the output is valid JSON', async () => {
    const call = vi.fn(async (_messages: readonly ChatMessage[]) => '{"answer":"42","score":10}');

    const result = await generateStructured({
      schema: answerSchema,
      call,
      user: 'What is the answer?',
    });

    expect(result.data).toEqual({ answer: '42', score: 10 });
    expect(result.repaired).toBe(false);
    expect(result.attempts).toBe(1);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('asks for JSON output in the system prompt', async () => {
    const call = vi.fn(async (_messages: readonly ChatMessage[]) => '{"answer":"42","score":10}');

    await generateStructured({
      schema: answerSchema,
      call,
      user: 'What is the answer?',
      system: 'You are a calculator.',
    });

    const messages = call.mock.calls[0]?.[0] ?? [];
    const system = messages.find((message) => message.role === 'system');
    expect(system?.content).toContain('You are a calculator.');
    expect(system?.content).toContain('JSON');
  });

  it('repairs invalid JSON with exactly one extra call', async () => {
    const call = vi
      .fn<(messages: readonly ChatMessage[]) => Promise<string>>()
      .mockResolvedValueOnce('this is not json at all')
      .mockResolvedValueOnce('{"answer":"42","score":10}');

    const result = await generateStructured({
      schema: answerSchema,
      call,
      user: 'What is the answer?',
    });

    expect(result.data).toEqual({ answer: '42', score: 10 });
    expect(result.repaired).toBe(true);
    expect(result.attempts).toBe(2);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('tells the model what was wrong with the previous output', async () => {
    const call = vi
      .fn<(messages: readonly ChatMessage[]) => Promise<string>>()
      .mockResolvedValueOnce('{"answer":"42"}')
      .mockResolvedValueOnce('{"answer":"42","score":10}');

    await generateStructured({
      schema: answerSchema,
      call,
      user: 'What is the answer?',
    });

    const repairMessages = call.mock.calls[1]?.[0] ?? [];
    const repairPrompt = repairMessages[repairMessages.length - 1];
    expect(repairPrompt?.role).toBe('user');
    expect(repairPrompt?.content).toContain(JSON_REPAIR_INSTRUCTION);
    expect(repairPrompt?.content).toContain('score');
  });

  it('shows the broken output to the model during the repair call', async () => {
    const call = vi
      .fn<(messages: readonly ChatMessage[]) => Promise<string>>()
      .mockResolvedValueOnce('broken')
      .mockResolvedValueOnce('{"answer":"42","score":10}');

    await generateStructured({
      schema: answerSchema,
      call,
      user: 'What is the answer?',
    });

    const repairMessages = call.mock.calls[1]?.[0] ?? [];
    expect(repairMessages.some((message) => message.content === 'broken')).toBe(true);
  });

  it('throws when the repair attempt also fails', async () => {
    const call = vi.fn(async (_messages: readonly ChatMessage[]) => 'still not json');

    const error = await generateStructured({
      schema: answerSchema,
      call,
      user: 'What is the answer?',
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StructuredOutputError);
    expect((error as StructuredOutputError).issues.length).toBeGreaterThan(0);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('does not repair when repair is disabled', async () => {
    const call = vi.fn(async (_messages: readonly ChatMessage[]) => 'not json');

    await expect(
      generateStructured({ schema: answerSchema, call, user: 'q', repair: false }),
    ).rejects.toThrow(StructuredOutputError);

    expect(call).toHaveBeenCalledTimes(1);
  });

  it('reports the schema issue path when validation fails', async () => {
    const call = vi
      .fn<(messages: readonly ChatMessage[]) => Promise<string>>()
      .mockResolvedValueOnce('{"answer":"42","score":"not a number"}')
      .mockResolvedValueOnce('{"answer":"42","score":10}');

    await generateStructured({ schema: answerSchema, call, user: 'q' });

    const repairMessages = call.mock.calls[1]?.[0] ?? [];
    const repairPrompt = repairMessages[repairMessages.length - 1];
    expect(repairPrompt?.content).toContain('score');
  });
});
