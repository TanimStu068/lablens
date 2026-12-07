import { z } from 'zod';
import {
  MODEL_REGISTRY,
  modelLabelSchema,
  type AiConfig,
  type ModelLabel,
  type ModelPricing,
} from './config.js';

/**
 * Token pricing.
 *
 * The authoritative source is the Puku `GET /v1/models` endpoint, which
 * reports `input_price` and `output_price` per one million tokens for every
 * model the key can reach. That is preferred whenever it is reachable, because
 * published prices change without notice.
 *
 * The registry in `config.ts` is the fallback for when discovery is disabled
 * or the endpoint is unreachable. A model with no known price is reported as
 * `null` cost rather than zero, so an unknown price is never mistaken for a
 * free call.
 */

/** The provider a model belongs to, as returned by `GET /v1/models`. */
export const modelProviderSchema = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().default(''),
  code: z.string(),
  status: z.number(),
});
export type ModelProvider = z.infer<typeof modelProviderSchema>;

/** A model entry as returned by `GET /v1/models`. */
export const remoteModelSchema = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().default(''),
  code: z.string(),
  status: z.number(),
  input_price: z.number().nullable(),
  output_price: z.number().nullable(),
  provider: modelProviderSchema.optional(),
});
export type RemoteModel = z.infer<typeof remoteModelSchema>;

export const listModelsResponseSchema = z.object({
  models: z.array(remoteModelSchema),
});
export type ListModelsResponse = z.infer<typeof listModelsResponseSchema>;

/**
 * A resolved price for one model code.
 *
 * `null` in either field means the provider did not publish a price for that
 * side of the call.
 */
export const resolvedPricingSchema = z.object({
  code: z.string(),
  inputPerMillion: z.number().nullable(),
  outputPerMillion: z.number().nullable(),
});
export type ResolvedPricing = z.infer<typeof resolvedPricingSchema>;

/**
 * Estimates the dollar cost of a call.
 *
 * @param pricing Price per million tokens; `null` when unknown.
 * @param inputTokens Prompt tokens consumed.
 * @param outputTokens Completion tokens produced.
 * @returns The estimated cost in US dollars, or `null` when the price is unknown.
 */
export function estimateCost(
  pricing: ResolvedPricing | null,
  inputTokens: number,
  outputTokens: number,
): number | null {
  if (pricing === null) return null;

  const inputCost =
    pricing.inputPerMillion === null ? 0 : (inputTokens / 1_000_000) * pricing.inputPerMillion;
  const outputCost =
    pricing.outputPerMillion === null ? 0 : (outputTokens / 1_000_000) * pricing.outputPerMillion;

  return roundCurrency(inputCost + outputCost);
}

/**
 * Rounds a currency amount to a sane number of decimal places.
 *
 * Token costs are fractions of a cent, so rounding at six places keeps
 * meaningful precision for high-volume aggregation while avoiding float noise
 * like `0.30000000000000004`.
 */
function roundCurrency(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * A pricing lookup that can be refreshed from the remote model list.
 *
 * Lookups are served from an in-memory map so that hot paths never make a
 * network call. `refresh` replaces the map wholesale.
 */
export class PricingTable {
  #byCode = new Map<string, ResolvedPricing>();

  /** Builds a table from the built-in registry, used before a refresh. */
  static fromRegistry(): PricingTable {
    const table = new PricingTable();
    for (const entry of Object.values(MODEL_REGISTRY)) {
      table.set(entry.code, entry.pricing);
    }
    return table;
  }

  /** Builds a table from a `GET /v1/models` response. */
  static fromRemote(models: readonly RemoteModel[]): PricingTable {
    const table = new PricingTable();
    for (const model of models) {
      table.setCode(model.code, {
        code: model.code,
        inputPerMillion: model.input_price,
        outputPerMillion: model.output_price,
      });
    }
    return table;
  }

  /** Records the price for a model code. */
  set(code: string, pricing: ModelPricing): void {
    this.#byCode.set(code, {
      code,
      inputPerMillion: pricing.inputPerMillion,
      outputPerMillion: pricing.outputPerMillion,
    });
  }

  /** Records the price for a provider model code. */
  setCode(code: string, pricing: ResolvedPricing): void {
    this.#byCode.set(code, pricing);
  }

  /** Looks up the price for a provider model code. */
  get(code: string): ResolvedPricing | null {
    return this.#byCode.get(code) ?? null;
  }

  /** Number of models with a known price. */
  get size(): number {
    return this.#byCode.size;
  }

  /** All known model codes. */
  codes(): string[] {
    return [...this.#byCode.keys()];
  }
}

/**
 * Extracts a pricing table for the labels LabLens uses from a model list.
 *
 * The remote list is keyed by provider model code, so a label is matched by
 * the code it resolves to — which honours configuration overrides.
 */
export function pricingForLabels(
  models: readonly RemoteModel[],
  config: AiConfig,
): Map<ModelLabel, ResolvedPricing> {
  const byCode = new Map(models.map((model) => [model.code, model]));
  const result = new Map<ModelLabel, ResolvedPricing>();

  for (const label of modelLabelSchema.options) {
    const code = config.modelOverrides[label]?.code ?? MODEL_REGISTRY[label].code;
    const remote = byCode.get(code);
    if (remote === undefined) continue;

    result.set(label, {
      code,
      inputPerMillion: remote.input_price,
      outputPerMillion: remote.output_price,
    });
  }

  return result;
}
