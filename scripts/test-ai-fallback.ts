import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import { callTool } from '../lib/llm';
import { BUILD_DECK_TOOL_SCHEMA, validateSpec } from '../lib/deck-spec';

const originalFetch = globalThis.fetch;
let geminiCalls = 0;
let groqCalls = 0;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.includes('generativelanguage.googleapis.com')) {
    geminiCalls++;
    return new Response(JSON.stringify({ error: { message: 'synthetic quota exhausted' } }), { status: 429, headers: { 'content-type': 'application/json' } });
  }
  if (url.includes('api.groq.com')) { groqCalls++; if (process.argv.includes('--both-fail')) return new Response(JSON.stringify({ error: { message: 'synthetic Groq failure' } }), { status: 503 }); }
  return originalFetch(input, init);
};

async function main() {
  try {
    const raw = await callTool({
    system: 'Return a valid deck specification. Every metrics array must use only these exact keys: gsc_clicks, gsc_impressions, gsc_ctr, gsc_position. Never use clicks, impressions, ctr or position without the gsc_ prefix. Use granularity day and range 2026-11-01 through 2026-11-07.',
    user: 'Create a short Google Search Console report for the last 7 days using only the exact metric key gsc_clicks.',
    name: 'build_deck',
    description: 'Produce a valid deck specification.',
    schema: BUILD_DECK_TOOL_SCHEMA,
    maxTokens: 2000,
    });
    const spec = validateSpec(raw);
    if (process.argv.includes('--both-fail')) throw new Error('Both-provider test unexpectedly succeeded.');
    console.log(JSON.stringify({ passed: true, geminiCalls, groqCalls, schemaAccepted: true, slideCount: spec.slides.length }));
  } catch (error) {
    if (process.argv.includes('--both-fail') && error instanceof Error && /Groq 503/.test(error.message)) {
      console.log(JSON.stringify({ passed: true, bothProvidersFailed: true, usefulError: error.message }));
      return;
    }
    throw error;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'AI fallback test failed'); process.exitCode = 1; });
