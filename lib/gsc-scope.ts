import { categoriesOf, categoryRule, findCategory, type CategoryRule } from './categories';
import { approvedPrimaryKeywords, type Category } from './client-config';
import { mergeRows, topicRows, type GscRow, type TopicRule } from './gsc-report';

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
export type GscCategoryRow = { id: string; name: string; keywords: number; /** Keywords in each group of RANK_GROUPS (lib/ranking-metrics.ts). */ positions: number[]; clicks: number; impressions: number };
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

/** Sections with a figure of their own in the Organic Traffic report. Each is a page filter that Search Console applies. */
export const TRAFFIC_SECTIONS = [{ id: 'cyberglossary', name: 'Cyberglossary' }, { id: 'products', name: 'Products' }, { id: 'blog', name: 'Blog' }] as const;
export function sectionFilters(id: string): GscFilter[] { if (!TRAFFIC_SECTIONS.some(item => item.id === id)) throw new GscScopeError('This part of the website is not configured.'); return section(id); }

export { mergeRows };
export const topicRules = (topics: readonly Category[]): TopicRule[] => topics.map(item => { const { include, exclude } = categoryRule([item], 'pages'); return { id: item.id, name: item.name, include, exclude }; });
export const categoryRows = (topics: readonly Category[], pages: readonly GscRow[], queryPages: readonly GscRow[]) => topicRows(topicRules(topics), pages, queryPages);
