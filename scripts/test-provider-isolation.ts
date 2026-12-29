/** GA4 and Ahrefs data reach Ask AI only with permission, and credentials stay on the server. Reads source files and calls the guards; offline. */
import './no-local-data';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const environment = process.env as Record<string, string | undefined>;
let passed = 0; let failures = 0;
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); passed += 1; console.log(`  ok   ${name}`); } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`); } }

const root = process.cwd();
function resolveImport(from: string, name: string): string | null {
  const base = name.startsWith('@/') ? path.join(root, name.slice(2)) : name.startsWith('.') ? path.resolve(path.dirname(from), name) : null; if (!base) return null;
  return [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find(file => fs.existsSync(file) && fs.statSync(file).isFile()) ?? null;
}
/** Every project file a module reaches at run time. Type-only imports disappear in the build. */
function reach(entry: string): Set<string> {
  const seen = new Set<string>(); const queue = [path.join(root, entry)];
  while (queue.length) { const file = queue.pop()!; if (seen.has(file)) continue; seen.add(file); const source = fs.readFileSync(file, 'utf8').replace(/^import type .*$/gm, ''); for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) { const next = resolveImport(file, match[1]); if (next) queue.push(next); } }
  return new Set([...seen].map(file => path.relative(root, file).replaceAll('\\', '/')));
}
const provider = (file: string) => /^lib\/(?:ga4|ahrefs)\/|^lib\/provider-report\.ts$/.test(file);
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

async function main() {
  await test('Ask AI reaches GA4 and Ahrefs only through its tools and the price lookup', () => {
    const files = [...reach('app/api/claude/ask/route.ts')].filter(file => !provider(file)); const doors = files.filter(file => /(?:from|import)\s*\(?\s*['"](?:\.\/|@\/lib\/)(?:ga4|ahrefs)\//.test(read(file).replace(/^import type .*$/gm, '')));
    assert.deepEqual(doors.sort(), ['lib/paid-request.ts', 'lib/provider-ai-tools.ts']); assert(!/ahrefsPaid|refreshDataset\(|retrieveSemrush/.test(doors.map(read).join('\n') + read('lib/anthropic-ask.ts')), 'no answer can buy data');
    const run = read('lib/provider-ai-tools.ts').split('export async function runProviderTool')[1]; assert(run.indexOf('assertAiAccess(') > 0 && run.indexOf('assertAiAccess(') < run.indexOf('ga4Tool('), 'permission before any data is read');
  });
  await test('Other AI entries reach no GA4 or Ahrefs module', () => { for (const entry of ['app/api/claude/dataset/route.ts', 'app/api/export/xlsx/route.ts', 'components/approved/AskAiPage.tsx', 'lib/llm.ts']) if (fs.existsSync(entry)) assert.deepEqual([...reach(entry)].filter(provider), [], entry); });
  await test('Provider modules reach no AI module and no AI key', () => {
    for (const entry of ['app/api/ga4/report/route.ts', 'app/api/ahrefs/report/route.ts', 'app/api/ahrefs/refresh/route.ts']) { const files = [...reach(entry)]; // api-errors.ts names one error class of the dataset store; nothing is written there.
      assert.deepEqual(files.filter(file => /anthropic|claude|llm\.ts|ai-(?:context|dataset|evidence)|shared-answers/.test(file)), ['lib/ai-dataset-store.ts'], entry); for (const file of files.filter(provider)) assert(!/ai-dataset-store/.test(fs.readFileSync(path.join(root, file), 'utf8')), file); for (const file of files) assert(!/ANTHROPIC_|GEMINI_|GROQ_/.test(fs.readFileSync(file, 'utf8')), file); }
  });
  await test('Browser code contains no provider client or credential name', () => {
    const files = [...reach('components/approved/ApprovedDashboard.tsx')]; assert(files.includes('components/approved/providerBindings.tsx')); assert.deepEqual(files.filter(file => /^lib\/(?:ga4|ahrefs)\//.test(file)), []);
    for (const file of files) assert(!/GA4_(?:CLIENT|REFRESH)|AHREFS_API_KEY|googleapis\.com\/token/.test(fs.readFileSync(file, 'utf8')), file);
  });
  await test('Without its permission a provider is refused before any data is read, each on its own', async () => {
    for (const name of Object.keys(environment)) if (/^(?:GA4_|AHREFS_)/.test(name)) delete environment[name]; environment.AI_CLIENT_DATA_AUTHORIZED = 'true';
    const { assertAiAccess, ProviderAccessError } = await import('../lib/provider-access'); const refused = (error: unknown) => error instanceof ProviderAccessError;
    environment.AHREFS_REPORTS_ENABLED = environment.AHREFS_DISPLAY_AUTHORIZED = environment.GA4_REPORTS_ENABLED = 'true'; for (const name of ['ga4', 'ahrefs'] as const) assert.throws(() => assertAiAccess(name), refused, 'permission to show is not permission for AI');
    environment.GA4_AI_ACCESS_AUTHORIZED = 'true'; assertAiAccess('ga4'); assert.throws(() => assertAiAccess('ahrefs'), refused);
    for (const name of Object.keys(environment)) if (/^(?:GA4_|AHREFS_)/.test(name)) delete environment[name];
  });
  await test('Personal details are removed from everything an AI provider reads', async () => {
    const { cleanForAi } = await import('../lib/private-text'); const clean = cleanForAi({ rows: [{ page: '/form?email=ann%40example.com&step=2&token=abc123#x', query: 'mail ann.lee@example.co.uk', count: 12, phone: 'call +1 (408) 555-0199 now' }, 'zero\u200bwidth\u202e', '/products/sase?lang=en', '2026-11-01 to 2026-11-30', null] });
    assert.deepEqual(clean, { rows: [{ page: '/form?email=removed&step=2&token=removed#x', query: 'mail [email removed]', count: 12, phone: 'call [number removed] now' }, 'zerowidth', '/products/sase?lang=en', '2026-11-01 to 2026-11-30', null] });
  });
  await test('Every provider route checks the session first, then its switch', () => {
    for (const file of ['app/api/ga4/report/route.ts', 'app/api/ahrefs/report/route.ts', 'app/api/ahrefs/refresh/route.ts', 'app/api/semrush/live/route.ts', 'app/api/export/xlsx/route.ts']) for (const handler of fs.readFileSync(file, 'utf8').split(/export async function (?=GET|POST)/).slice(1)) { const auth = handler.indexOf('await requireAuth()'); const flag = handler.search(/ReportsEnabled\(\)/); assert(auth > 0 && auth < 120 && (flag > auth || /semrush|export/.test(file)), file); }
  });
  await test('No client data, credentials or secrets in files Git would add', () => {
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).split('\n').filter(Boolean); const files = [...new Set([...git('ls-files'), ...git('ls-files', '--others', '--exclude-standard')])].filter(file => fs.existsSync(file));
    assert(!files.some(file => /^data\/fortinet\/ahrefs|^\.env(?!\.example)|fortinet_GA4_reader/.test(file))); git('check-ignore', '.env.local', 'data/fortinet/ahrefs/inventory.json');
    const text = fs.existsSync('.env.local') ? fs.readFileSync('.env.local', 'utf8') : ''; const secrets = [...text.matchAll(/^(\w*(?:KEY|SECRET|TOKEN|PASSWORD)\w*)=(.+)$/gm)].map(match => ({ name: match[1], value: match[2].trim().replace(/^["']|["']$/g, '') })).filter(item => item.value.length >= 12 && !/^(?:true|false|\d+)$/.test(item.value));
    for (const file of files.filter(name => /\.(?:tsx?|m?js|cjs|json|md|example|ps1|txt)$/.test(name))) { const body = fs.readFileSync(file, 'utf8'); for (const { name, value } of secrets) assert(!body.includes(value), `${name} appears in ${file}`); }
  });
  await test('The privacy page names every connected source and the use of AI', () => { const page = read('app/privacy/page.tsx'); for (const text of [/Google Analytics 4/, /Search Console/, /Ahrefs/, /Semrush/, /Limited Use/, /Anthropic/]) assert(text.test(page), String(text)); assert(!/This connection is not active yet/.test(page)); });
  console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1;
}
void main();
