import { z } from 'zod';
import { estimateCost, type ResolvedPricing } from './pricing.js';

/**
 * Usage and cost logging.
 *
 * Every model call is recorded with the tokens it consumed, how long it took,
 * and what it cost. The logger owns the *shape* of a usage record; where the
 * records go is decided by a {@link UsageStore}.
 *
 * The AI package ships an in-memory store for tests and a no-op store for
 * callers that do not want to persist anything. The server supplies a SQLite
 * store so usage lands in the same database as everything else.
 */

/** One recorded model call. */
export const usageRecordSchema = z.object({
  /** Identifier of the call. */
  id: z.string().min(1),
  /** When the call started. */
  timestamp: z.string().datetime(),
  /** The task the call served. */
  taskType: z.string().min(1),
  /** The model label that was used. */
  modelLabel: z.string().min(1),
  /** The provider model code that was actually called. */
  modelCode: z.string().min(1),
  /** Prompt tokens consumed. */
  inputTokens: z.number().int().nonnegative(),
  /** Completion tokens produced. */
  outputTokens: z.number().int().nonnegative(),
  /** Total tokens. */
  totalTokens: z.number().int().nonnegative(),
  /** Wall-clock duration of the call, in milliseconds. */
  latencyMs: z.number().nonnegative(),
  /** Estimated cost in US dollars, or `null` when the price is unknown. */
  estimatedCostUsd: z.number().nonnegative().nullable(),
  /** Number of attempts made, including retries and fallbacks. */
  attempts: z.number().int().positive(),
  /** Whether the call was a fallback to a secondary model. */
  usedFallback: z.boolean(),
  /** Whether the call produced output that failed schema validation. */
  hadRepair: z.boolean(),
  /** Whether the call succeeded. */
  success: z.boolean(),
  /** The error message, when the call failed. */
  errorMessage: z.string().nullable(),
});
export type UsageRecord = z.infer<typeof usageRecordSchema>;

/** Aggregate usage over a set of calls. */
export interface UsageSummary {
  /** Number of calls. */
  calls: number;
  /** Sum of prompt tokens. */
  inputTokens: number;
  /** Sum of completion tokens. */
  outputTokens: number;
  /** Sum of total tokens. */
  totalTokens: number;
  /** Total estimated cost in US dollars, or `null` if no call had a known price. */
  estimatedCostUsd: number | null;
  /** Mean latency in milliseconds. */
  averageLatencyMs: number;
}

/** A destination for usage records. */
export interface UsageStore {
  /** Persists one record. */
  record(record: UsageRecord): void;
  /** Loads records, newest first, optionally filtered by task type. */
  list(filter?: { taskType?: string; limit?: number }): UsageRecord[];
  /** Summarises the stored records. */
  summarize(filter?: { taskType?: string }): UsageSummary;
}

/** A store that discards everything. */
export class NoopUsageStore implements UsageStore {
  record(): void {
    // Intentionally empty.
  }

  list(): UsageRecord[] {
    return [];
  }

  summarize(): UsageSummary {
    return emptySummary();
  }
}

/** A store that keeps records in memory. Useful for tests and for dry runs. */
export class InMemoryUsageStore implements UsageStore {
  readonly #records: UsageRecord[] = [];

  record(record: UsageRecord): void {
    this.#records.push(usageRecordSchema.parse(record));
  }

  list(filter: { taskType?: string; limit?: number } = {}): UsageRecord[] {
    let records = [...this.#records].reverse();

    if (filter.taskType !== undefined) {
      records = records.filter((record) => record.taskType === filter.taskType);
    }

    if (filter.limit !== undefined) {
      records = records.slice(0, filter.limit);
    }

    return records;
  }

  summarize(filter: { taskType?: string } = {}): UsageSummary {
    const records =
      filter.taskType === undefined
        ? this.#records
        : this.#records.filter((record) => record.taskType === filter.taskType);

    return summarizeRecords(records);
  }
}

/** The inputs needed to build a usage record. */
export interface UsageInput {
  /** Identifier for the call. */
  id: string;
  /** The task the call served. */
  taskType: string;
  /** The model label that was used. */
  modelLabel: string;
  /** The provider model code that was actually called. */
  modelCode: string;
  /** Prompt tokens consumed. */
  inputTokens: number;
  /** Completion tokens produced. */
  outputTokens: number;
  /** Wall-clock duration in milliseconds. */
  latencyMs: number;
  /** Number of attempts made. */
  attempts: number;
  /** Whether a fallback model was used. */
  usedFallback: boolean;
  /** Whether the output needed a repair round-trip. */
  hadRepair: boolean;
  /** Whether the call succeeded. */
  success: boolean;
  /** The error message, when the call failed. */
  errorMessage?: string | null;
}

/**
 * Builds a usage record, deriving the totals and the cost.
 *
 * @param pricing The price for the model, or `null` when unknown.
 */
export function buildUsageRecord(input: UsageInput, pricing: ResolvedPricing | null): UsageRecord {
  const totalTokens = input.inputTokens + input.outputTokens;

  return usageRecordSchema.parse({
    id: input.id,
    timestamp: new Date().toISOString(),
    taskType: input.taskType,
    modelLabel: input.modelLabel,
    modelCode: input.modelCode,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    totalTokens,
    latencyMs: input.latencyMs,
    estimatedCostUsd: estimateCost(pricing, input.inputTokens, input.outputTokens),
    attempts: input.attempts,
    usedFallback: input.usedFallback,
    hadRepair: input.hadRepair,
    success: input.success,
    errorMessage: input.errorMessage ?? null,
  });
}

/** Sums a set of records into a summary. */
export function summarizeRecords(records: readonly UsageRecord[]): UsageSummary {
  if (records.length === 0) return emptySummary();

  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let latencySum = 0;
  let costSum = 0;
  let costKnown = false;

  for (const record of records) {
    inputTokens += record.inputTokens;
    outputTokens += record.outputTokens;
    totalTokens += record.totalTokens;
    latencySum += record.latencyMs;

    if (record.estimatedCostUsd !== null) {
      costKnown = true;
      costSum += record.estimatedCostUsd;
    }
  }

  return {
    calls: records.length,
    inputTokens,
    outputTokens,
    totalTokens,
    estimatedCostUsd: costKnown ? Math.round(costSum * 1_000_000) / 1_000_000 : null,
    averageLatencyMs: Math.round(latencySum / records.length),
  };
}

/** A summary with no calls. */
function emptySummary(): UsageSummary {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    averageLatencyMs: 0,
  };
}
