import fs from 'node:fs';
import path from 'node:path';
import embeddedFortinet from '../config/clients/fortinet.json';

/**
 * Client profiles (config/clients/<id>.json): name, aliases, brand classification
 * rules and source availability. Maintained as data, re-read when the file changes,
 * so brand rules can be updated without a code change or rebuild.
 */

export type SourceStatus = 'connected' | 'stored_snapshots' | 'not_connected';
export type BrandRules = {
  version: string; note: string;
  brandNames: string[]; productNames: string[]; aliases: string[]; misspellings: string[];
  inferredPatterns: { pattern: string; label: string }[]; exclusions: string[];
};
/** A topic (matched by words) or a website section (matched by path). See lib/categories.ts. */
export type Category = { id: string; name: string; kind: 'topic' | 'section'; aliases: string[]; keywords: string[]; excludeKeywords: string[]; related: string[]; urls: string[]; excludeUrls: string[]; paths: string[]; note: string };
/** The keywords the client has approved as primary. Counts only with who approved it and when. */
export type PrimaryKeywords = { approvedBy: string; approvedOn: string; keywords: string[] };
export type ClientConfig = {
  id: string; name: string; domain: string; aliases: string[]; brand: BrandRules; categories: Category[]; primaryKeywords: PrimaryKeywords | null;
  sources: Record<string, { status: SourceStatus; label: string; note?: string; property?: string }>;
};

export const DEFAULT_CLIENT_ID = 'fortinet';
const directory = () => process.env.CLIENT_CONFIG_DIR || path.join(process.cwd(), 'config', 'clients');
const cache = new Map<string, { mtimeMs: number; config: ClientConfig; matcher: BrandMatcher }>();

function list(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim().toLowerCase()))] : [];
}

/** Validates a parsed profile; unknown or malformed fields fall back to safe empty values. */
export function parseClientConfig(raw: unknown): ClientConfig {
  if (!raw || typeof raw !== 'object') throw new Error('Client configuration must be an object.');
  const value = raw as Record<string, unknown>;
  const brand = (value.brand ?? {}) as Record<string, unknown>;
  if (typeof value.id !== 'string' || typeof value.name !== 'string') throw new Error('Client configuration needs id and name.');
  const patterns = Array.isArray(brand.inferredPatterns) ? brand.inferredPatterns.filter((item): item is { pattern: string; label: string } => Boolean(item) && typeof (item as { pattern?: unknown }).pattern === 'string').map(item => ({ pattern: item.pattern, label: typeof item.label === 'string' ? item.label : 'Inferred brand pattern' })) : [];
  for (const item of patterns) new RegExp(item.pattern, 'i'); // invalid patterns fail loudly at load time
  return {
    id: value.id, name: value.name, domain: typeof value.domain === 'string' ? value.domain : '', aliases: list(value.aliases),
    brand: { version: typeof brand.version === 'string' ? brand.version : 'unversioned', note: typeof brand.note === 'string' ? brand.note : '', brandNames: list(brand.brandNames), productNames: list(brand.productNames), aliases: list(brand.aliases), misspellings: list(brand.misspellings), inferredPatterns: patterns, exclusions: list(brand.exclusions) },
    categories: parseCategories((value.categories as { items?: unknown } | undefined)?.items),
    primaryKeywords: parsePrimaryKeywords(value.primaryKeywords),
    sources: (value.sources && typeof value.sources === 'object' ? value.sources : {}) as ClientConfig['sources'],
  };
}

/** An empty list means that none was approved. A list without its approval is not used, and says so in the server log. */
function parsePrimaryKeywords(raw: unknown): PrimaryKeywords | null {
  const value = (raw ?? {}) as Record<string, unknown>; const keywords = list(Array.isArray(value.keywords) ? value.keywords.map(item => (typeof item === 'string' ? item.replace(/\s+/g, ' ') : item)) : []);
  if (!keywords.length) return null;
  if (typeof value.approvedBy !== 'string' || !value.approvedBy.trim() || typeof value.approvedOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.approvedOn)) { console.error('[client profile] the primary keyword list is not used: it needs approvedBy and approvedOn (YYYY-MM-DD)'); return null; }
  return { approvedBy: value.approvedBy.trim(), approvedOn: value.approvedOn, keywords };
}

function parseCategories(raw: unknown): Category[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(item => {
    const value = (item ?? {}) as Record<string, unknown>;
    if (typeof value.id !== 'string' || typeof value.name !== 'string' || (value.kind !== 'topic' && value.kind !== 'section')) throw new Error('Each category needs id, name and kind (topic or section).');
    const category: Category = { id: value.id, name: value.name, kind: value.kind, aliases: list(value.aliases), keywords: list(value.keywords), excludeKeywords: list(value.excludeKeywords), related: list(value.related), urls: list(value.urls), excludeUrls: list(value.excludeUrls), paths: list(value.paths), note: typeof value.note === 'string' ? value.note : '' };
    if (category.kind === 'section' ? !category.paths.length : !category.keywords.length || !category.urls.length) throw new Error(`Category ${category.id} has no matching rules.`);
    return category;
  });
}

export function loadClientConfig(id = DEFAULT_CLIENT_ID): ClientConfig {
  return loadEntry(id).config;
}

export const approvedPrimaryKeywords = (id = DEFAULT_CLIENT_ID) => loadClientConfig(id).primaryKeywords;

export function brandMatcherFor(id = DEFAULT_CLIENT_ID): BrandMatcher {
  return loadEntry(id).matcher;
}

function loadEntry(id: string) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Invalid client id.');
  const file = path.join(directory(), `${id}.json`);
  let stat: fs.Stats;
  try { stat = fs.statSync(file); }
  catch (error) {
    const hit = cache.get(file);
    if (hit) return hit;
    // Worker bundles include the profile as a module, but do not expose traced files
    // through Node's filesystem. Keep filesystem hot reloads where the host supports them.
    if (id !== DEFAULT_CLIENT_ID) throw error;
    const config = parseClientConfig(embeddedFortinet);
    const entry = { mtimeMs: -1, config, matcher: new BrandMatcher(config.brand) };
    cache.set(file, entry);
    return entry;
  }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs) return hit;
  const config = parseClientConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
  const entry = { mtimeMs: stat.mtimeMs, config, matcher: new BrandMatcher(config.brand) };
  cache.set(file, entry);
  return entry;
}

export function knownClientIds(): string[] {
  try { return fs.readdirSync(directory()).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)); } catch { return [DEFAULT_CLIENT_ID]; }
}

// ---------------------------------------------------------------- brand classification

export type BrandBasis = 'configured' | 'inferred' | 'none';
export type BrandClassification = { branded: boolean; basis: BrandBasis; term: string | null; rule: string | null };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
// Word boundaries that also work next to non-Latin scripts and punctuation.
const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';

/**
 * Classifies a search query as branded or non-branded:
 * 1. configured: a brand name, product name, alias or known misspelling from the client profile;
 * 2. inferred: no configured term, but a configured inferred pattern matches (reported separately);
 * 3. none: non-branded.
 * Exclusions (e.g. "fortnite") stop misspelling/pattern matches but never override a configured brand or product name.
 */
export class BrandMatcher {
  private readonly prefixTerms: { term: string; re: RegExp }[];
  private readonly exactTerms: { term: string; re: RegExp; rule: string }[];
  private readonly patterns: { re: RegExp; label: string }[];
  private readonly exclusions: RegExp[];
  /** Matches whatever any rule below could match, so one test settles most of the tens of thousands of keywords of a report. */
  private readonly possible: RegExp;
  constructor(readonly rules: BrandRules) {
    // Brand and product names also match with suffixes ("fortigate60f", "fortinet's"); very short names match whole words only.
    this.prefixTerms = [...rules.brandNames, ...rules.productNames].filter(term => term.length > 5).map(term => ({ term, re: new RegExp(`${START}${escape(term)}`, 'iu') }));
    this.exactTerms = [
      ...[...rules.brandNames, ...rules.productNames].filter(term => term.length <= 5).map(term => ({ term, rule: 'brand or product name' })),
      ...rules.aliases.map(term => ({ term, rule: 'configured alias' })),
      ...rules.misspellings.map(term => ({ term, rule: 'configured misspelling' })),
    ].map(item => ({ ...item, re: new RegExp(`${START}${escape(item.term)}${END}`, 'iu') }));
    this.patterns = rules.inferredPatterns.map(item => ({ re: new RegExp(item.pattern, 'iu'), label: item.label }));
    // Whole words only, so an exclusion such as "fortune" never hides the misspelling "fortunet".
    this.possible = new RegExp([...rules.brandNames, ...rules.productNames, ...rules.aliases, ...rules.misspellings].map(escape).concat(rules.inferredPatterns.map(item => `(?:${item.pattern})`)).join('|') || '(?!)', 'iu');
    this.exclusions = rules.exclusions.map(term => new RegExp(`${START}${escape(term)}s?${END}`, 'iu'));
  }

  classify(query: string): BrandClassification {
    const text = query.normalize('NFKC').toLowerCase();
    if (!this.possible.test(text)) return { branded: false, basis: 'none', term: null, rule: null };
    const named = this.prefixTerms.find(item => item.re.test(text));
    if (named) return { branded: true, basis: 'configured', term: named.term, rule: 'brand or product name' };
    const excluded = this.exclusions.some(re => re.test(text));
    const exact = this.exactTerms.find(item => item.re.test(text));
    if (exact && (exact.rule === 'brand or product name' || !excluded)) return { branded: true, basis: 'configured', term: exact.term, rule: exact.rule };
    if (!excluded) for (const pattern of this.patterns) { const match = text.match(pattern.re); if (match) return { branded: true, basis: 'inferred', term: match[0], rule: pattern.label }; }
    return { branded: false, basis: 'none', term: null, rule: null };
  }
}
