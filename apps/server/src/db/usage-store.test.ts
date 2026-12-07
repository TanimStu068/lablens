import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { buildUsageRecord, type UsageRecord } from '@lablens/ai';
import { runMigrations } from './migrator.js';
import { SqliteUsageStore } from './usage-store.js';

/**
 * Tests for the SQLite usage store.
 *
 * The store is the durable half of the AI package's usage accounting, so
 * these tests assert that what the AI package produces is what actually
 * lands in the database — including the parts that are easy to lose in
 * translation, such as a null cost and the boolean flags.
 */

/** Builds a usage record for the tests. */
function makeRecord(overrides: Partial<Parameters<typeof buildUsageRecord>[0]> = {}): UsageRecord {
  return buildUsageRecord(
    {
      id: 'usage-1',
      taskType: 'root_cause',
      modelLabel: 'opus-4.8',
      modelCode: 'anthropic/claude-opus-4.8',
      inputTokens: 1000,
      outputTokens: 500,
      latencyMs: 250,
      attempts: 1,
      usedFallback: false,
      hadRepair: false,
      success: true,
      ...overrides,
    },
    { code: 'anthropic/claude-opus-4.8', inputPerMillion: 6.25, outputPerMillion: 31.25 },
  );
}

/** Creates a migrated in-memory database with a usage store. */
function setup(): { db: Database.Database; store: SqliteUsageStore } {
  const db = new Database(':memory:');
  runMigrations(db);
  return { db, store: new SqliteUsageStore(db) };
}

describe('SqliteUsageStore', () => {
  it('persists a usage record', () => {
    const { db, store } = setup();

    store.record(makeRecord());

    const row = db.prepare('SELECT COUNT(*) AS count FROM ai_usage').get() as { count: number };
    expect(row.count).toBe(1);
    db.close();
  });

  it('round-trips every field', () => {
    const { db, store } = setup();

    store.record(makeRecord());

    const [record] = store.list();
    expect(record).toBeDefined();
    expect(record?.id).toBe('usage-1');
    expect(record?.taskType).toBe('root_cause');
    expect(record?.modelLabel).toBe('opus-4.8');
    expect(record?.modelCode).toBe('anthropic/claude-opus-4.8');
    expect(record?.inputTokens).toBe(1000);
    expect(record?.outputTokens).toBe(500);
    expect(record?.totalTokens).toBe(1500);
    expect(record?.latencyMs).toBe(250);
    expect(record?.attempts).toBe(1);
    expect(record?.usedFallback).toBe(false);
    expect(record?.hadRepair).toBe(false);
    expect(record?.success).toBe(true);
    expect(record?.errorMessage).toBeNull();
    db.close();
  });

  it('stores the estimated cost', () => {
    const { db, store } = setup();

    store.record(makeRecord());

    const [record] = store.list();
    // 1000 input tokens at $6.25/1M plus 500 output tokens at $31.25/1M.
    expect(record?.estimatedCostUsd).toBeCloseTo(0.00625 + 0.015625, 6);
    db.close();
  });

  it('preserves a null cost when the model price is unknown', () => {
    const { db, store } = setup();

    store.record(
      buildUsageRecord(
        {
          id: 'usage-2',
          taskType: 'classify_event',
          modelLabel: 'puku-2.7',
          modelCode: 'puq/puku-ai-2.7',
          inputTokens: 100,
          outputTokens: 50,
          latencyMs: 10,
          attempts: 1,
          usedFallback: false,
          hadRepair: false,
          success: true,
        },
        null,
      ),
    );

    const [record] = store.list();
    expect(record?.estimatedCostUsd).toBeNull();
    db.close();
  });

  it('stores a failure with its error message', () => {
    const { db, store } = setup();

    store.record(
      makeRecord({
        id: 'usage-3',
        success: false,
        usedFallback: true,
        hadRepair: true,
        attempts: 2,
        errorMessage: 'primary is down',
      }),
    );

    const [record] = store.list();
    expect(record?.success).toBe(false);
    expect(record?.usedFallback).toBe(true);
    expect(record?.hadRepair).toBe(true);
    expect(record?.attempts).toBe(2);
    expect(record?.errorMessage).toBe('primary is down');
    db.close();
  });

  it('ignores a duplicate id rather than failing', () => {
    const { db, store } = setup();

    store.record(makeRecord());
    store.record(makeRecord());

    const row = db.prepare('SELECT COUNT(*) AS count FROM ai_usage').get() as { count: number };
    expect(row.count).toBe(1);
    db.close();
  });

  it('filters by task type', () => {
    const { db, store } = setup();

    store.record(makeRecord({ id: 'usage-1', taskType: 'root_cause' }));
    store.record(makeRecord({ id: 'usage-2', taskType: 'write_report' }));

    expect(store.list({ taskType: 'root_cause' })).toHaveLength(1);
    expect(store.list({ taskType: 'write_report' })).toHaveLength(1);
    expect(store.list({ taskType: 'summarize_step' })).toHaveLength(0);
    db.close();
  });

  it('summarises the stored usage', () => {
    const { db, store } = setup();

    store.record(makeRecord({ id: 'usage-1', inputTokens: 100, outputTokens: 50 }));
    store.record(makeRecord({ id: 'usage-2', inputTokens: 300, outputTokens: 150 }));

    const summary = store.summarize();
    expect(summary.calls).toBe(2);
    expect(summary.inputTokens).toBe(400);
    expect(summary.outputTokens).toBe(200);
    expect(summary.totalTokens).toBe(600);
    db.close();
  });

  it('returns records newest first', () => {
    const { db, store } = setup();

    // The timestamp is derived by the record builder, so the rows are written
    // directly to control the ordering the query relies on.
    const insert = db.prepare(
      `INSERT INTO ai_usage (
         id, timestamp, task_type, model_label, model_code,
         input_tokens, output_tokens, total_tokens, latency_ms,
         estimated_cost_usd, attempts, used_fallback, had_repair,
         success, error_message
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(
      'usage-1',
      '2024-01-01T00:00:00.000Z',
      'root_cause',
      'opus-4.8',
      'm',
      1,
      1,
      2,
      1,
      null,
      1,
      0,
      0,
      1,
      null,
    );
    insert.run(
      'usage-2',
      '2024-01-02T00:00:00.000Z',
      'root_cause',
      'opus-4.8',
      'm',
      1,
      1,
      2,
      1,
      null,
      1,
      0,
      0,
      1,
      null,
    );

    expect(store.list().map((record) => record.id)).toEqual(['usage-2', 'usage-1']);
    db.close();
  });

  it('honours the limit', () => {
    const { db, store } = setup();

    store.record(makeRecord({ id: 'usage-1' }));
    store.record(makeRecord({ id: 'usage-2' }));

    expect(store.list({ limit: 1 })).toHaveLength(1);
    db.close();
  });
});
