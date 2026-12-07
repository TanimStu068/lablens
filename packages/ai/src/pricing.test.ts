import { describe, expect, it } from 'vitest';
import { MODEL_REGISTRY } from './config.js';
import { estimateCost, PricingTable, pricingForLabels } from './pricing.js';
import { aiConfigSchema } from './config.js';

describe('estimateCost', () => {
  it('computes the cost from the per-million prices', () => {
    const cost = estimateCost(
      { code: 'm', inputPerMillion: 6.25, outputPerMillion: 31.25 },
      1_000_000,
      1_000_000,
    );
    expect(cost).toBeCloseTo(37.5, 6);
  });

  it('scales linearly with token counts', () => {
    const cost = estimateCost(
      { code: 'm', inputPerMillion: 10, outputPerMillion: 20 },
      500_000,
      250_000,
    );
    expect(cost).toBeCloseTo(10, 6);
  });

  it('returns zero for zero tokens', () => {
    const cost = estimateCost({ code: 'm', inputPerMillion: 10, outputPerMillion: 20 }, 0, 0);
    expect(cost).toBe(0);
  });

  it('returns null when the price is unknown', () => {
    expect(estimateCost(null, 1000, 1000)).toBeNull();
  });

  it('treats an unpublished side as free rather than unknown', () => {
    const cost = estimateCost(
      { code: 'm', inputPerMillion: null, outputPerMillion: 31.25 },
      1_000_000,
      1_000_000,
    );
    expect(cost).toBeCloseTo(31.25, 6);
  });
});

describe('PricingTable', () => {
  it('builds a table from the registry', () => {
    const table = PricingTable.fromRegistry();
    expect(table.get(MODEL_REGISTRY['opus-4.8'].code)?.inputPerMillion).toBe(6.25);
    expect(table.get(MODEL_REGISTRY['opus-4.8'].code)?.outputPerMillion).toBe(31.25);
  });

  it('returns null for an unknown code', () => {
    expect(PricingTable.fromRegistry().get('nope/model')).toBeNull();
  });

  it('records a price for a model code', () => {
    const table = new PricingTable();
    table.set('custom/model', { inputPerMillion: 1, outputPerMillion: 2 });
    expect(table.get('custom/model')?.outputPerMillion).toBe(2);
  });
});

describe('pricingForLabels', () => {
  it('matches remote models to labels by their provider code', () => {
    const config = aiConfigSchema.parse({ apiKey: 'k' });
    const prices = pricingForLabels(
      [
        {
          id: 1,
          name: 'Claude Opus 4.8',
          description: '',
          code: 'anthropic/claude-opus-4.8',
          status: 1,
          input_price: 6.25,
          output_price: 31.25,
          provider: { id: 1, name: 'Anthropic', description: '', code: 'anthropic', status: 1 },
        },
      ],
      config,
    );

    expect(prices.get('opus-4.8')?.inputPerMillion).toBe(6.25);
    expect(prices.get('puku-2.7')).toBeUndefined();
  });

  it('follows a configuration override when matching', () => {
    const config = aiConfigSchema.parse({
      apiKey: 'k',
      modelOverrides: { 'puku-2.7': { code: 'custom/cheap' } },
    });
    const prices = pricingForLabels(
      [
        {
          id: 2,
          name: 'Custom',
          description: '',
          code: 'custom/cheap',
          status: 1,
          input_price: 0.5,
          output_price: 1.5,
          provider: { id: 2, name: 'Custom', description: '', code: 'custom', status: 1 },
        },
      ],
      config,
    );

    expect(prices.get('puku-2.7')?.outputPerMillion).toBe(1.5);
  });
});
