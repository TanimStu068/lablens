import { describe, expect, it } from 'vitest';
import {
  buildUsageRecord,
  InMemoryUsageStore,
  NoopUsageStore,
  summarizeRecords,
  usageRecordSchema,
} from './usage.js';

const pricing = { code: 'm', inputPerMillion: 10, outputPerMillion: 20 };

describe('buildUsageRecord', () => {
  it('derives the total token count', () => {
    const record = buildUsageRecord(
      {
        id: 'r1',
        taskType: 'root_cause',
        modelLabel: 'opus-4.8',
        modelCode: 'anthropic/claude-opus-4.8',
        inputTokens: 100,
        outputTokens: 50,
        latencyMs: 120,
        attempts: 1,
        usedFallback: false,
        hadRepair: false,
        success: true,
      },
      pricing,
    );

    expect(record.totalTokens).toBe(150);
    expect(record.estimatedCostUsd).toBeCloseTo(0.002, 6);
  });

  it('records a null cost when the price is unknown', () => {
    const record = buildUsageRecord(
      {
        id: 'r1',
        taskType: 'root_cause',
        modelLabel: 'puku-2.7',
        modelCode: 'puq/puku-ai-2.7',
        inputTokens: 100,
        outputTokens: 50,
        latencyMs: 120,
        attempts: 1,
        usedFallback: false,
        hadRepair: false,
        success: true,
      },
      null,
    );

    expect(record.estimatedCostUsd).toBeNull();
  });

  it('records the error message on a failure', () => {
    const record = buildUsageRecord(
      {
        id: 'r1',
        taskType: 'root_cause',
        modelLabel: 'opus-4.8',
        modelCode: 'm',
        inputTokens: 0,
        outputTokens: 0,
        latencyMs: 0,
        attempts: 1,
        usedFallback: false,
        hadRepair: false,
        success: false,
        errorMessage: 'boom',
      },
      null,
    );

    expect(record.errorMessage).toBe('boom');
  });
});

describe('usageRecordSchema', () => {
  it('rejects a record with a negative token count', () => {
    expect(
      usageRecordSchema.safeParse({
        id: 'r',
        timestamp: new Date().toISOString(),
        taskType: 't',
        modelLabel: 'l',
        modelCode: 'c',
        inputTokens: -1,
        outputTokens: 0,
        totalTokens: 0,
        latencyMs: 0,
        estimatedCostUsd: null,
        attempts: 1,
        usedFallback: false,
        hadRepair: false,
        success: true,
        errorMessage: null,
      }).success,
    ).toBe(false);
  });
});

describe('InMemoryUsageStore', () => {
  it('returns records newest first', () => {
    const store = new InMemoryUsageStore();
    const base = {
      taskType: 'root_cause',
      modelLabel: 'opus-4.8',
      modelCode: 'm',
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      latencyMs: 1,
      estimatedCostUsd: null,
      attempts: 1,
      usedFallback: false,
      hadRepair: false,
      success: true,
      errorMessage: null,
    };

    store.record({ ...base, id: 'a', timestamp: '2024-01-01T00:00:00.000Z' });
    store.record({ ...base, id: 'b', timestamp: '2024-01-02T00:00:00.000Z' });

    expect(store.list().map((record) => record.id)).toEqual(['b', 'a']);
  });

  it('filters by task type', () => {
    const store = new InMemoryUsageStore();
    const base = {
      id: 'a',
      timestamp: '2024-01-01T00:00:00.000Z',
      modelLabel: 'opus-4.8',
      modelCode: 'm',
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      latencyMs: 1,
      estimatedCostUsd: null,
      attempts: 1,
      usedFallback: false,
      hadRepair: false,
      success: true,
      errorMessage: null,
    };

    store.record({ ...base, taskType: 'root_cause' });
    store.record({ ...base, id: 'b', taskType: 'write_report' });

    expect(store.list({ taskType: 'root_cause' })).toHaveLength(1);
  });

  it('honours the limit', () => {
    const store = new InMemoryUsageStore();
    const base = {
      timestamp: '2024-01-01T00:00:00.000Z',
      taskType: 'root_cause',
      modelLabel: 'opus-4.8',
      modelCode: 'm',
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      latencyMs: 1,
      estimatedCostUsd: null,
      attempts: 1,
      usedFallback: false,
      hadRepair: false,
      success: true,
      errorMessage: null,
    };

    store.record({ ...base, id: 'a' });
    store.record({ ...base, id: 'b' });

    expect(store.list({ limit: 1 })).toHaveLength(1);
  });
});

describe('summarizeRecords', () => {
  it('returns an empty summary for no records', () => {
    expect(summarizeRecords([]).calls).toBe(0);
  });

  it('sums tokens and averages latency', () => {
    const base = {
      timestamp: '2024-01-01T00:00:00.000Z',
      taskType: 'root_cause',
      modelLabel: 'opus-4.8',
      modelCode: 'm',
      outputTokens: 10,
      totalTokens: 20,
      estimatedCostUsd: 0.5,
      attempts: 1,
      usedFallback: false,
      hadRepair: false,
      success: true,
      errorMessage: null,
    };

    const summary = summarizeRecords([
      { ...base, id: 'a', inputTokens: 10, latencyMs: 100 },
      { ...base, id: 'b', inputTokens: 30, latencyMs: 300 },
    ]);

    expect(summary.calls).toBe(2);
    expect(summary.inputTokens).toBe(40);
    expect(summary.outputTokens).toBe(20);
    expect(summary.totalTokens).toBe(40);
    expect(summary.averageLatencyMs).toBe(200);
    expect(summary.estimatedCostUsd).toBe(1);
  });

  it('reports a null cost when no record had a known price', () => {
    const summary = summarizeRecords([
      {
        id: 'a',
        timestamp: '2024-01-01T00:00:00.000Z',
        taskType: 'root_cause',
        modelLabel: 'puku-2.7',
        modelCode: 'm',
        inputTokens: 10,
        outputTokens: 10,
        totalTokens: 20,
        latencyMs: 100,
        estimatedCostUsd: null,
        attempts: 1,
        usedFallback: false,
        hadRepair: false,
        success: true,
        errorMessage: null,
      },
    ]);

    expect(summary.estimatedCostUsd).toBeNull();
  });
});

describe('NoopUsageStore', () => {
  it('discards records and reports nothing', () => {
    const store = new NoopUsageStore();
    expect(() => store.record()).not.toThrow();
    expect(store.list()).toEqual([]);
    expect(store.summarize().calls).toBe(0);
  });
});
