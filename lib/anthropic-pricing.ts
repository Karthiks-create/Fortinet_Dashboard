/**
 * Anthropic list prices in USD per million tokens.
 *
 * Verified 2026-12-22 against https://platform.claude.com/docs/en/about-claude/pricing:
 * Claude Haiku 5.5 is priced by prompt length. A request whose prompt (all input
 * tokens, including cache reads and writes) exceeds 100,000 tokens pays the
 * long-context rates for both input and output. Each request is priced on its own.
 * Thinking tokens are generated output and are billed as output tokens.
 *
 * Unknown models are refused rather than estimated, so a model change cannot
 * silently bypass the budget.
 */
export type TokenRates = { input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number };
export type ModelPricing = { base: TokenRates; longContext: TokenRates | null; longContextThreshold: number | null };

export const PRICING_SOURCE = 'https://platform.claude.com/docs/en/about-claude/pricing (verified 2026-12-22)';

export const MODEL_PRICING: Record<string, ModelPricing> = {
  'claude-haiku-5-5': {
    base: { input: 0.10, output: 0.50, cacheWrite5m: 0.125, cacheWrite1h: 0.20, cacheRead: 0.01 },
    longContext: { input: 0.50, output: 2.50, cacheWrite5m: 0.625, cacheWrite1h: 1.00, cacheRead: 0.05 },
    longContextThreshold: 100_000,
  },
};

export function pricingFor(model: string): ModelPricing {
  const pricing = MODEL_PRICING[model];
  if (!pricing) throw new Error(`No verified pricing for model ${model}; refusing to call it.`);
  return pricing;
}

export function ratesForPrompt(pricing: ModelPricing, promptTokens: number): TokenRates {
  return pricing.longContext && pricing.longContextThreshold !== null && promptTokens > pricing.longContextThreshold ? pricing.longContext : pricing.base;
}

export type ProviderUsage = { input_tokens?: number | null; output_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null };

/** Actual cost from provider-reported usage. */
export function actualCostUsd(model: string, usage: ProviderUsage) {
  const pricing = pricingFor(model);
  const input = Number(usage.input_tokens ?? 0);
  const output = Number(usage.output_tokens ?? 0);
  const cacheRead = Number(usage.cache_read_input_tokens ?? 0);
  const cacheWriteTotal = Number(usage.cache_creation_input_tokens ?? 0);
  const write1h = Number(usage.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  const write5m = Math.max(cacheWriteTotal - write1h, 0);
  const promptTokens = input + cacheRead + cacheWriteTotal;
  const rates = ratesForPrompt(pricing, promptTokens);
  const costUsd = (input * rates.input + output * rates.output + cacheRead * rates.cacheRead + write5m * rates.cacheWrite5m + write1h * rates.cacheWrite1h) / 1_000_000;
  return { costUsd, promptTokens, input, output, cacheRead, cacheWrite: cacheWriteTotal, longContext: rates === pricing.longContext };
}

/**
 * Upper-bound cost of a request before it is sent. The token-counting endpoint
 * returns an estimate, so a safety margin is added to the counted input; the
 * full max_tokens is assumed for output (thinking included).
 */
export function upperBoundCostUsd(model: string, countedInputTokens: number, maxOutputTokens: number) {
  const pricing = pricingFor(model);
  const margin = Number(process.env.ANTHROPIC_TOKEN_COUNT_MARGIN ?? 0.05);
  const inputBound = Math.ceil(countedInputTokens * (1 + (Number.isFinite(margin) && margin >= 0 ? margin : 0.05))) + 64;
  const rates = ratesForPrompt(pricing, inputBound);
  return { costUsd: (inputBound * rates.input + maxOutputTokens * rates.output) / 1_000_000, inputBound, longContext: rates === pricing.longContext };
}
