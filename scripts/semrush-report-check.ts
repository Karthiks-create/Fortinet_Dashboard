import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import { SemrushMcpClient } from '../lib/semrush-mcp';

const candidates = [
  'domain_rank', 'resource_rank_history', 'resource_organic', 'domain_organic_organic',
  'domain_organic_subdomains', 'domain_domains', 'domain_aio', 'resource_aio',
  'resource_organic_unique', 'domain_organic_organic', 'domain_rank', 'domain_ranks',
  'toppages', 'subfolders', 'subdomains', 'backlinks_comparison', 'backlinks_competitors',
  'backlinks_matrix', 'backlinks_historical', 'tracking_overview_organic', 'tracking_position_organic',
  'tracking_landing_pages_organic', 'tracking_visibility_organic', 'phrase_organic', 'phrase_fullsearch',
  'backlinks_overview', 'backlinks_refdomains', 'backlinks_pages', 'backlinks_anchors', 'backlinks_ascore_profile',
  'aio_visibility', 'ai_overview', 'ai_overview_keywords', 'llm_visibility',
  'mentions', 'citations', 'share_of_voice', 'prompt_tracking',
];

async function main() {
  const client = new SemrushMcpClient();
  const results: Record<string, unknown> = {};
  for (const report of candidates) {
    try {
      const value = await client.callReadOnlyCatalog('get_report_schema', { report });
      const schema = value as Record<string, unknown>;
      const parameters = (schema.parameters ?? {}) as Record<string, unknown>;
      results[report] = {
        available: true,
        description: schema.description,
        price: schema.price,
        required: Object.entries(parameters).filter(([, field]) => field && typeof field === 'object' && (field as Record<string, unknown>).required === true).map(([key]) => key),
        parameters: Object.fromEntries(Object.entries(parameters).map(([key, field]) => {
          const item = field && typeof field === 'object' ? field as Record<string, unknown> : {};
          return [key, { type: item.type, format: item.format, enum: Array.isArray(item.enum) ? item.enum.filter(value => /aio|ai|position|traffic|date|domain|keyword|citation|mention|visibility|share/i.test(String(value))).slice(0, 80) : undefined, default: item.default }];
        })),
      };
    } catch (error) { results[report] = { available: false, reason: error instanceof Error ? error.message : 'schema unavailable' }; }
  }
  console.log(JSON.stringify(results, null, 2));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Report schema check failed'); process.exitCode = 1; });
