import type Database from 'better-sqlite3';
import { z } from 'zod';
import {
  summarizeRecords,
  usageRecordSchema,
  type UsageRecord,
  type UsageStore,
  type UsageSummary,
} from '@lablens/ai';

/**
 * A {@link UsageStore} backed by the server's SQLite database.
 *
 * This is the bridge that makes the AI package's usage accounting durable:
 * the package decides *what* to record, and this class decides *where* it
 * goes. Every model call — successful or not, primary or fallback — lands in
 * the `ai_usage` table.
 */

/** The row shape stored in `ai_usage`. */
const usageRowSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  task_type: z.string(),
  model_label: z.string(),
  model_code: z.string(),
  input_tokens: z.number(),
  output_tokens: z.number(),
  total_tokens: z.number(),
  latency_ms: z.number(),
  estimated_cost_usd: z.number().nullable(),
  attempts: z.number(),
  used_fallback: z.number(),
  had_repair: z.number(),
  success: z.number(),
  error_message: z.string().nullable(),
});

export class SqliteUsageStore implements UsageStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  /** Persists one usage record. */
  record(record: UsageRecord): void {
    const parsed = usageRecordSchema.parse(record);

    this.#db
      .prepare(
        `INSERT INTO ai_usage (
           id, timestamp, task_type, model_label, model_code,
           input_tokens, output_tokens, total_tokens, latency_ms,
           estimated_cost_usd, attempts, used_fallback, had_repair,
           success, error_message
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        parsed.id,
        parsed.timestamp,
        parsed.taskType,
        parsed.modelLabel,
        parsed.modelCode,
        parsed.inputTokens,
        parsed.outputTokens,
        parsed.totalTokens,
        parsed.latencyMs,
        parsed.estimatedCostUsd,
        parsed.attempts,
        parsed.usedFallback ? 1 : 0,
        parsed.hadRepair ? 1 : 0,
        parsed.success ? 1 : 0,
        parsed.errorMessage,
      );
  }

  /** Loads usage records, newest first. */
  list(filter: { taskType?: string; limit?: number } = {}): UsageRecord[] {
    const conditions: string[] = [];
    const parameters: (string | number)[] = [];

    if (filter.taskType !== undefined) {
      conditions.push('task_type = ?');
      parameters.push(filter.taskType);
    }

    const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`;
    const limit = filter.limit === undefined ? 'LIMIT 500' : `LIMIT ${Math.max(1, filter.limit)}`;

    const rows = this.#db
      .prepare(`SELECT * FROM ai_usage ${where} ORDER BY timestamp DESC, rowid DESC ${limit}`)
      .all(...parameters);

    return rows.map((row) => this.#toRecord(row));
  }

  /** Summarises the recorded usage. */
  summarize(filter: { taskType?: string } = {}): UsageSummary {
    return summarizeRecords(this.list(filter));
  }

  /** Converts a database row into a usage record. */
  #toRecord(row: unknown): UsageRecord {
    const parsed = usageRowSchema.parse(row);

    return usageRecordSchema.parse({
      id: parsed.id,
      timestamp: parsed.timestamp,
      taskType: parsed.task_type,
      modelLabel: parsed.model_label,
      modelCode: parsed.model_code,
      inputTokens: parsed.input_tokens,
      outputTokens: parsed.output_tokens,
      totalTokens: parsed.total_tokens,
      latencyMs: parsed.latency_ms,
      estimatedCostUsd: parsed.estimated_cost_usd,
      attempts: parsed.attempts,
      usedFallback: parsed.used_fallback === 1,
      hadRepair: parsed.had_repair === 1,
      success: parsed.success === 1,
      errorMessage: parsed.error_message,
    });
  }
}
