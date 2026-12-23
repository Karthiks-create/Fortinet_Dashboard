import { categoriesOf, categoryRule, findCategory, ruleMatcher, type CategoryRule } from './categories';
import { approvedPrimaryKeywords, type Category } from './client-config';

/**
 * Parts of the website, or of the keywords, that have their own Search Console report.
 *
 * Search Console applies the filter itself, so totals, positions and lists are Google's own figures for
 * exactly these pages or keywords. The page rules are those of the client profile, which Ask AI and the
 * Ahrefs reports use too. "Primary" means the approved list in the profile and nothing else: without
 * one these reports have no data.
 */
export const GSC_SCOPES = ['cyber', 'cyber-category', 'primary', 'cyber-primary', 'articles-primary'] as const;
export type GscScopeId = (typeof GSC_SCOPES)[number];
export type GscFilter = { dimension: 'query' | 'page'; operator: 'includingRegex' | 'excludingRegex'; expression: string };
export type GscCategoryRow = { id: string; name: string; keywords: number; top10: number; clicks: number; impressions: number };
/** What the answer says about its scope. */
export type GscScopeInfo = { id: GscScopeId; category?: { id: string; name: string }; topics?: { id: string; name: string }[]; categories?: GscCategoryRow[]; approved?: { count: number; approvedOn: string } };
export type GscScope = { info: GscScopeInfo; topics: Category[]; /** Any of these groups; all filters of a group. Groups never overlap. */ groups: GscFilter[][] };
export class GscScopeError extends Error { constructor(message: string) { super(message); this.name = 'GscScopeError'; } }
export const NO_PRIMARY_LIST = 'No approved list of primary keywords has been added yet.';

const filters = (rule: CategoryRule): GscFilter[] => [{ dimension: 'page', operator: 'includingRegex', expression: rule.include }, ...(rule.exclude ? [{ dimension: 'page' as const, operator: 'excludingRegex' as const, expression: rule.exclude }] : [])];
const section = (id: string) => { const found = findCategory(id); if (!found) throw new GscScopeError('This part of the website is not configured.'); return filters(categoryRule([found], 'pages')); };
/** Exact keywords. Search Console accepts expressions of up to 4,096 characters, so long lists are asked in parts. */
export function keywordFilters(keywords: readonly string[], longest = 3800): GscFilter[] {
  const parts: string[][] = [[]]; let length = 0;
  for (const keyword of keywords) { const text = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); if (length + text.length + 1 > longest && parts.at(-1)!.length) { parts.push([]); length = 0; } parts.at(-1)!.push(text); length += text.length + 1; }
  return parts.filter(part => part.length).map(part => ({ dimension: 'query', operator: 'includingRegex', expression: `(?i)^(?:${part.join('|')})$` }));
}

export function gscScope(id: string, category?: string | null): GscScope {
  if (!(GSC_SCOPES as readonly string[]).includes(id)) throw new GscScopeError('This report selection is not valid.');
  const scope = id as GscScopeId; const pages = scope.startsWith('cyber') ? section('cyberglossary') : scope === 'articles-primary' ? section('articles') : [];
  const topics = scope === 'cyber-category' ? categoriesOf().filter(item => item.kind === 'topic') : []; const topic = category ? topics.find(item => item.id === category) : undefined;
  if (category && !topic) throw new GscScopeError('This category does not exist.');
  const info: GscScopeInfo = { id: scope, ...(topics.length ? { topics: topics.map(item => ({ id: item.id, name: item.name })) } : {}), ...(topic ? { category: { id: topic.id, name: topic.name } } : {}) };
  if (!scope.endsWith('primary')) return { info, topics, groups: [[...pages, ...(topic ? filters(categoryRule([topic], 'pages')) : [])]] };
  const approved = approvedPrimaryKeywords(); if (!approved) throw new GscScopeError(NO_PRIMARY_LIST);
  return { info: { ...info, approved: { count: approved.keywords.length, approvedOn: approved.approvedOn } }, topics, groups: keywordFilters(approved.keywords).map(item => [...pages, item]) };
}

type Row = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };
/** Rows of several groups as one list: clicks and impressions added, positions weighted by impressions. */
export function mergeRows(rows: readonly Row[]): Row[] {
  const merged = new Map<string, { keys?: string[]; clicks: number; impressions: number; weight: number; position: number }>();
  for (const row of rows) { const key = (row.keys ?? []).join('\u241f'); const impressions = row.impressions ?? 0; const item = merged.get(key) ?? { keys: row.keys, clicks: 0, impressions: 0, weight: 0, position: row.position ?? 0 }; item.clicks += row.clicks ?? 0; item.impressions += impressions; item.weight += (row.position ?? 0) * impressions; merged.set(key, item); }
  return [...merged.values()].map(item => ({ ...(item.keys ? { keys: item.keys } : {}), clicks: item.clicks, impressions: item.impressions, ctr: item.impressions ? item.clicks / item.impressions : 0, position: item.impressions ? item.weight / item.impressions : item.position })).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
}

/**
 * One line per topic. Clicks and impressions come from the page rows, which include the searches Google
 * does not name; keywords are the distinct searches it does name for those pages.
 */
export function categoryRows(topics: readonly Category[], pages: readonly Row[], queryPages: readonly Row[]): GscCategoryRow[] {
  const rules = topics.map(item => ({ item, matches: ruleMatcher(categoryRule([item], 'pages')) })); const known = new Map<string, number[]>();
  const topicsOf = (url: string) => { let found = known.get(url); if (!found) { found = rules.flatMap((rule, index) => (rule.matches(url) ? [index] : [])); if (!found.length) found = [rules.length]; known.set(url, found); } return found; };
  const totals = [...topics.map(item => ({ id: item.id, name: item.name })), { id: 'other', name: 'Other topics' }].map(item => ({ ...item, clicks: 0, impressions: 0, queries: new Map<string, { impressions: number; weight: number; position: number }>() }));
  for (const row of pages) for (const index of topicsOf(row.keys?.[0] ?? '')) { totals[index].clicks += row.clicks ?? 0; totals[index].impressions += row.impressions ?? 0; }
  for (const row of queryPages) for (const index of topicsOf(row.keys?.[1] ?? '')) { const query = row.keys?.[0] ?? ''; const seen = totals[index].queries.get(query) ?? { impressions: 0, weight: 0, position: row.position ?? 0 }; seen.impressions += row.impressions ?? 0; seen.weight += (row.position ?? 0) * (row.impressions ?? 0); totals[index].queries.set(query, seen); }
  return totals.filter(item => item.impressions || item.queries.size).map(({ queries, ...item }) => ({ ...item, keywords: queries.size, top10: [...queries.values()].filter(value => { const position = value.impressions ? value.weight / value.impressions : value.position; return position > 0 && position <= 10; }).length })).sort((a, b) => Number(a.id === 'other') - Number(b.id === 'other') || b.clicks - a.clicks);
}
