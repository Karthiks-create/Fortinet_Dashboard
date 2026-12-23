import { DEFAULT_CLIENT_ID, loadClientConfig, type Category } from './client-config';

/**
 * Topics and website sections (config/clients/<id>.json, "categories").
 *
 * Four things a question can mean are kept apart:
 *  - keywords containing a term          → query filter with exactly that term
 *  - keywords about a topic              → query filter with the topic's configured terms
 *  - pages of a topic or website section → page filter on the URL
 *  - keywords that lead to those pages   → keyword rows with the page filter
 *
 * Rules become RE2 expressions that Search Console applies itself, so totals are calculated by
 * Google for exactly the matching searches. The same expressions run here to check returned rows.
 */
export type MatchOn = 'queries' | 'pages';
/** A category by name, or a term nobody configured (matched literally and always disclosed as such). */
export type ResolvedCategory = Category & { configured: boolean };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "sd-wan" also matches "sd wan" and "sdwan". */
const flexible = (term: string, separator: string) => term.split(/[\s-]+/).map(escape).join(separator);
const latin = (term: string) => /^[\x20-\x7f]+$/.test(term);
const any = (parts: string[]) => (parts.length === 1 ? parts[0] : `(?:${parts.join('|')})`);

/** Whole words in a query. Only ASCII letters and digits continue a word, so "saseとは" still matches. */
function queryPattern(terms: string[]) {
  const words = terms.filter(latin).map(term => flexible(term, '[\\s-]?')); const other = terms.filter(term => !latin(term)).map(term => flexible(term, '\\s?'));
  return any([...(words.length ? [`(?:^|[^a-z0-9])${any(words)}s?(?:$|[^a-z0-9])`] : []), ...other]);
}
/** Whole words in the page path; the query string is ignored. */
const urlPattern = (terms: string[]) => `^[^?#]*[/_-]${any(terms.map(term => flexible(term, '[-_]?')))}s?(?:[/_.?#-]|$)`;
/** Pages under a path, in every language version of the site. */
const pathPattern = (paths: string[]) => `^https?://[^/?#]+/(?:[a-z]{2,5}/)?${any(paths.map(path => escape(path.replace(/^\/|\/$/g, ''))))}(?:[/?#]|$)`;

const tidy = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, ' ').trim();

export function categoriesOf(clientId = DEFAULT_CLIENT_ID): Category[] { return loadClientConfig(clientId).categories; }

export function findCategory(name: string, clientId = DEFAULT_CLIENT_ID): Category | null {
  const wanted = tidy(name); const bare = wanted.replace(/ (?:pages?|section|category)$/, '');
  return categoriesOf(clientId).find(item => [item.id, item.name, ...item.aliases].some(alias => [wanted, bare].includes(tidy(alias)))) ?? null;
}

export function resolveCategory(name: string, clientId = DEFAULT_CLIENT_ID): ResolvedCategory {
  const known = findCategory(name, clientId);
  if (known) return { ...known, configured: true };
  const term = name.toLowerCase().replace(/\s+/g, ' ').trim();
  return { id: `term:${term}`, name: name.trim(), kind: 'topic', aliases: [], keywords: [term], excludeKeywords: [], related: [], urls: [term.replace(/\s+/g, '-')], excludeUrls: [], paths: [], note: '', configured: false };
}

/** Whether a category is matched on keywords or on pages. A website section has pages only. */
export const matchedOn = (category: Category, wanted: MatchOn): MatchOn => (category.kind === 'section' ? 'pages' : wanted);

export type CategoryRule = { on: MatchOn; include: string; exclude: string | null };
/** One rule for any of the categories (all matched on the same thing). */
export function categoryRule(categories: readonly Category[], on: MatchOn, related = false): CategoryRule {
  const flag = '(?i)';
  if (on === 'queries') {
    const excluded = categories.length === 1 ? categories[0].excludeKeywords : [];
    return { on, include: flag + queryPattern(categories.flatMap(item => [...item.keywords, ...(related ? item.related : [])])), exclude: excluded.length ? flag + queryPattern(excluded) : null };
  }
  const excluded = categories.length === 1 ? categories[0].excludeUrls : [];
  const urls = categories.flatMap(item => (item.kind === 'topic' ? item.urls : [])); const paths = categories.flatMap(item => item.paths);
  return { on, include: flag + any([...(urls.length ? [urlPattern(urls)] : []), ...(paths.length ? [pathPattern(paths)] : [])]), exclude: excluded.length ? flag + urlPattern(excluded) : null };
}

/** The same rule in JavaScript. */
export function ruleMatcher(rule: CategoryRule): (text: string) => boolean {
  const compile = (source: string) => new RegExp(source.replace(/^\(\?i\)/, ''), 'i');
  const include = compile(rule.include); const exclude = rule.exclude ? compile(rule.exclude) : null;
  return text => include.test(text) && !exclude?.test(text);
}

const quoted = (terms: string[]) => { const items = terms.map(term => `“${term}”`); return items.length > 1 ? `${items.slice(0, -1).join(', ')} or ${items.at(-1)}` : items[0]; };
/** The rule in plain words, shown in the report details. */
export function explainRule(category: ResolvedCategory, on: MatchOn, related = false): string {
  const where = matchedOn(category, on);
  const rule = where === 'queries'
    ? `keywords containing ${quoted([...category.keywords, ...(related ? category.related : [])])}${category.excludeKeywords.length ? `, except ${quoted(category.excludeKeywords)}` : ''}`
    : category.kind === 'section' ? `pages under ${category.paths.join(' or ')}, in every language version` : `pages with ${quoted(category.urls)} in the URL${category.excludeUrls.length ? `, except ${quoted(category.excludeUrls)}` : ''}`;
  return `${category.name}: ${rule}.${category.configured ? '' : ' This is not a configured category, so the term is matched literally.'}${category.kind === 'topic' ? ' Matching is by words, so content about the topic that uses other words is not included.' : ''}${category.note ? ` ${category.note}` : ''}`;
}

/** Categories named in a question. Longer names win ("zero trust network access" is ZTNA, not Zero Trust). */
export function detectCategories(text: string, clientId = DEFAULT_CLIENT_ID): { found: { category: Category; index: number; text: string }[]; rest: string } {
  const names = categoriesOf(clientId).flatMap(category => [category.name, ...category.aliases, ...(category.kind === 'topic' ? [category.id] : [])].map(alias => ({ category, alias: tidy(alias) }))).sort((a, b) => b.alias.length - a.alias.length);
  const found: { category: Category; index: number; text: string }[] = []; let rest = text;
  for (const { category, alias } of names) {
    const pattern = new RegExp(`(?<![a-z0-9/_])${flexible(alias, '[\\s-]?')}s?(?![a-z0-9_/])`, 'gi');
    rest = rest.replace(pattern, (match, offset: number) => { if (!found.some(item => item.category.id === category.id)) found.push({ category, index: offset, text: match }); return ' '.repeat(match.length); });
  }
  return { found: found.sort((a, b) => a.index - b.index), rest };
}

/** "SASE", "SASE and SD-WAN". */
export const joinNames = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '');
/** "Cyberglossary pages", "Product pages", "SASE pages". */
export const pagesOf = (names: readonly string[]) => { const joined = joinNames(names); return /(?:pages|articles|sheets)$/i.test(joined) ? joined.replace(/^./, c => c.toUpperCase()) : `${joined} pages`; };

/**
 * What a filtered result is about, e.g. "SASE keywords", "keywords for Cyberglossary pages",
 * "SASE keywords for Product pages", "SASE pages".
 */
export type Subject = { topics?: string[]; sections?: string[]; matchOn?: MatchOn | null };
export function subjectNoun(kind: 'keywords' | 'pages' | 'performance', subject: Subject, clientId = DEFAULT_CLIENT_ID): string {
  const topics = (subject.topics ?? []).map(name => resolveCategory(name, clientId)); const sections = (subject.sections ?? []).map(name => resolveCategory(name, clientId));
  const wanted = subject.matchOn ?? (kind === 'keywords' ? 'queries' : 'pages');
  const byQuery = topics.filter(item => matchedOn(item, wanted) === 'queries').map(item => item.name); const byPage = topics.filter(item => matchedOn(item, wanted) === 'pages').map(item => item.name);
  const pages = byPage.length && sections.length ? `${joinNames(byPage)} pages in ${joinNames(sections.map(item => item.name))}` : byPage.length || sections.length ? pagesOf(byPage.length ? byPage : sections.map(item => item.name)) : '';
  if (kind === 'pages') return `${pages || 'pages'}${byQuery.length ? ` found with ${joinNames(byQuery)} keywords` : ''}`;
  if (kind === 'keywords' || byQuery.length) return `${byQuery.length ? `${joinNames(byQuery)} ` : ''}keywords${pages ? ` for ${pages}` : ''}`;
  return pages;
}
