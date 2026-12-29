import type { ClientConfig } from './client-config';
import { aiAccessAuthorized, ahrefsReportsEnabled, ga4ReportsEnabled } from './provider-access';
import type { AhrefsList, Ga4List, ProviderToolName, SemrushList } from './provider-ai-tools';
import type { Entity, QueryIntent, SourceId } from './query-intent';

/**
 * Decides by code which GA4, Ahrefs and Semrush reports a question needs, so that the user never has
 * to name a source. Only the report, its list, its order and its conditions are chosen here; period,
 * comparison, topics, pages, device and country come from the interpreted question (providerCallInput).
 */
export type ProviderCall = { name: ProviderToolName; input: Record<string, unknown> };
export type ProviderPlan = {
  calls: ProviderCall[];
  /** Search Console rows are part of one of the calls (pages compared across sources). */
  gscIncluded?: boolean;
  semrush?: SemrushReport;
  /** A second Semrush list the question names ("new and lost keywords"). */
  semrushAlso?: SemrushList;
  /** The GA4 figures the question names, stated before sessions. */
  lead?: string[];
  /** Limits of the data, told to the user. */
  notes: string[];
  description: string;
};

export type SemrushReport = 'overview' | 'keywords' | SemrushList;
export type SourceState = 'connected' | 'stored_snapshots' | 'not_connected';
/** GA4 and Ahrefs count as connected for Ask AI only when their reports and their use by the AI are both switched on. */
export function sourceState(client: ClientConfig, id: SourceId): SourceState {
  if (id === 'ga4') return ga4ReportsEnabled() && aiAccessAuthorized('ga4') ? 'connected' : 'not_connected';
  if (id === 'ahrefs') return ahrefsReportsEnabled() && aiAccessAuthorized('ahrefs') ? 'connected' : 'not_connected';
  return client.sources[id]?.status ?? 'not_connected';
}
export const SOURCE_LABEL: Record<SourceId, string> = { gsc: 'Google Search Console', semrush: 'Semrush', ga4: 'Google Analytics 4', ahrefs: 'Ahrefs', bing: 'Bing Webmaster Tools' };
export const sourceLabel = (client: ClientConfig, id: SourceId) => client.sources[id]?.label ?? SOURCE_LABEL[id];
export const connectedSources = (client: ClientConfig) => (['gsc', 'ga4', 'ahrefs', 'semrush', 'bing'] as SourceId[]).filter(id => sourceState(client, id) !== 'not_connected');

// ---------------------------------------------------------------- what a question mentions

const AI_NAMES = '(?:chat ?gpt|openai|perplexity|gemini|copilot|claude)'; const VISIT_WORDS = '(?:sessions?|traffic|visits?|visitors?|users?|referrals?|engagement)';
const SIGNAL = {
  gsc: /\b(?:gsc|search console|google search|clicks?|impressions?|ctr|click[- ]through)\b/,
  ga4Named: /\b(?:ga4|google analytics)\b/,
  ga4Metric: /\b(?:sessions?|conversions?|engagement(?: rate)?|engaged|bounce rate|page views?|(?:active |new |total |website )?users)\b/,
  /** People on the website, counted by website analytics unless an estimate is asked for. */
  visitors: /\bvisitors?\b|\bvisits\b|\b(?:people|users|times)\b[^.?!]*\bvisit(?:ed|s)?\b/,
  ahrefsNamed: /\bahrefs\b/,
  semrush: /\bsemrush\b/,
  backlinks: /\b(?:backlinks?|referring domains?|domain rating|anchor texts?|anchors|broken links?|(?:new|lost) links?|link profile)\b/,
  aiOverviews: /\bai overviews?\b|\baios?\b|\bgoogle aio\b/,
  aiAnswers: /\bai (?:answers?|search engines?|engines?|url visibility|visibility|citations?|mentions?)\b|\bvisib\w+ in (?:ai|chat ?gpt|perplexity|gemini|copilot)\b|\b(?:cited|citations?)\b/,
  aiTraffic: new RegExp(`\\bai[ -](?:assistants?|platforms?|referrals?|referral traffic|traffic|sessions|visits|channels?|sources?|tools?)\\b|\\b${AI_NAMES}\\b[^.?!]*\\b${VISIT_WORDS}\\b|\\b${VISIT_WORDS}\\b[^.?!]*\\b${AI_NAMES}\\b`),
  shareOfVoice: /\bshare of voice\b/,
  /** Pages Ahrefs found for the first time. */
  newPages: /\b(?:new|newly|recently)(?: (?:detected|found|discovered|crawled|published|added|indexed|created))? (?:(?:web|website|site) )?(?:pages?|content|urls?)\b|\bpages? (?:newly|recently|that were) (?:detected|found|discovered|published|added)\b/,
  tracked: /\b(?:tracked|rank tracker|keyword tracking)\b/,
  events: /\b(?:events?|key events?|conversions?|file downloads?|(?:pdf|document|datasheet|data sheet|brochure) downloads?|downloads? (?:count|per|by|from|of (?:files|documents))|chats? started|chats)\b/,
  direct: /\bdirect (?:(?:web ?site|site|web) )?(?:traffic|sessions?|visits?|visitors?|users|channel)\b/,
  channels: /\b(?:traffic |marketing |acquisition )?channels?\b/,
  sources: /\bsource ?\/ ?medium\b|\b(?:traffic|referral|session) sources?\b|\breferr(?:al traffic|ers?)\b|\b(?:which|what|top) sources?\b(?=[^.?!]*\b(?:traffic|visit\w*|sessions?|users)\b)/,
  organicTraffic: /\borganic (?:(?:search|web ?site|site|web) )?(?:traffic|sessions?|visits?|visitors?|users)\b/,
  siteTraffic: /\b(?:website|site|web|total|overall) (?:traffic|visits?|visitors?)\b/,
  marketing: /\b(?:overall|whole|all|total|combined)\b.*\b(?:marketing|digital|channel)s?\b.*\bperformance\b|\bmarketing performance\b|\b(?:all|every) (?:(?:of|the|our|available|connected|four|4|data) )*sources?\b/,
  searchOnly: /\b(?:search|seo|google) (?:performance|visibility|traffic|results?)\b/,
  /** Performance in Google Search itself. Website analytics and link data cannot answer it. */
  searchSide: /\b(?:search|seo|serps?|google)(?: engine)? (?:performance|visibility|results?|presence)\b|\b(?:in|on) (?:google|search|the serps?)\b(?! (?:analytics|ads|console|ai|aio))|^(?:(?:and|now|then|ok|okay|what about|how about|show|show me|the) )+(?:(?:google|organic) )?(?:search|seo|google)[ .?!]*$/,
  competitors: /\bcompetitors?\b/,
  estimates: /\b(?:organic keywords?|discovered (?:organic )?keywords?|keyword counts?|estimated|domain overview|top pages?|(?:number|count) of (?:organic )?keywords)\b/,
  rankings: /\b(?:rank(?:s|ed|ings?)?|positions?)\b/,
  traffic: /\b(?:traffic|sessions?|visits)\b/,
  visibility: /\b(?:search )?visibility\b|\bsearch performance\b/,
} as const;
const hits = (text: string, name: keyof typeof SIGNAL) => SIGNAL[name].test(text);
const DOWN = /\b(?:declin\w*|lost|los(?:e|es|ing|ers?)|drop\w*|fell|fall\w*|down|decreas\w*|worse\w*|shr[aiu]nk\w*)\b/; const UP = /\b(?:gain\w*|gr[eo]w\w*|improv\w*|increas\w*|rose|rising|up|climb\w*)\b/;
const LOW_CTR = /\b(?:low|lower|poor|weak|bad)[- ](?:ctrs?|click[- ]through(?: rates?)?)\b/;
/** Whether the wording is about change over time. */
export const asksForChange = (text: string) => DOWN.test(text) || UP.test(text) || /\b(?:chang\w*|growth|evol\w*|trend\w*)\b/.test(text);

/** Words that only say which of these reports is meant, taken out before code looks for words it does not know. */
const PROVIDER_WORDS = /\b(?:ahrefs|discovered|newly|recently|detected|crawled|texts|rank tracker|tracked|tracking|chat ?gpt|openai|perplexity|gemini|copilot|claude|ai|aios?|overviews?|assistants?|platforms?|referrals?|referring|referrers?|domains?|subdomains?|anchors?|broken|links?|cited|citations?|citation|answers?|answer|engines?|mentions?|visible|source ?\/ ?medium|medium|direct|events?|file|files|downloads?|chats?|started|engaged|engagement|visits?|views?|view|voice|counts?|rating|placements?|high[- ]impression|low[- ]ctr|declining|side)\b/g;
export const withoutProviderWords = (text: string) => text.replace(PROVIDER_WORDS, ' ');

// ---------------------------------------------------------------- what each source can answer

/** What a question needs, as far as it decides who can answer it. */
type Facet = 'search' | 'rankings' | 'keywords' | 'pages' | 'traffic' | 'device' | 'country';
function askedFacets(text: string, asked: Entity): Set<Facet> {
  const facets = new Set<Facet>();
  if (hits(text, 'searchSide') || asked === 'searchAppearance') facets.add('search');
  if (hits(text, 'rankings')) facets.add('rankings');
  if (/\b(?:searches|search terms?)\b/.test(text)) facets.add('keywords');
  if (hits(text, 'traffic')) facets.add('traffic');
  if (asked === 'keywords' || asked === 'pages' || asked === 'device' || asked === 'country') facets.add(asked);
  return facets;
}
const reportsOf = (plan: ProviderPlan | null, name: ProviderToolName) => (plan?.calls ?? []).filter(call => call.name === name).map(call => String(call.input.report ?? ''));
/** Whether a source used before can answer the new question. Ahrefs depends on the report: links say nothing about pages or visits. */
function covers(id: SourceId, plan: ProviderPlan | null, facets: ReadonlySet<Facet>): boolean {
  const ahrefs = reportsOf(plan, 'ahrefs_report'); const estimates = ahrefs.includes('organic_estimates'); const tracked = ahrefs.some(report => report === 'tracked_keywords' || report === 'movements');
  const able: Record<string, readonly Facet[]> = {
    gsc: ['search', 'rankings', 'keywords', 'pages', 'traffic', 'device', 'country'], ga4: ['traffic', 'pages', 'device', 'country'], semrush: ['rankings', 'keywords', 'pages', 'traffic'],
    ahrefs: ['rankings', 'keywords', ...(estimates ? ['traffic', 'pages', 'country'] as const : []), ...(tracked ? ['device'] as const : [])],
  };
  return [...facets].every(facet => able[id]?.includes(facet));
}
const NAMED: [SourceId, string][] = [['gsc', '(?:gsc|(?:google )?search console)'], ['ga4', '(?:ga4|google analytics(?: 4)?)'], ['ahrefs', 'ahrefs'], ['semrush', 'semrush']];
/** The providers a question names. */
export const namedSources = (text: string): SourceId[] => NAMED.filter(([, name]) => new RegExp(`\\b${name}\\b`).test(text)).map(([id]) => id);
/** Figures that a single provider supplies. */
const OWNED: [SourceId, string][] = [['gsc', '(?:clicks|impressions|ctr)'], ['ga4', '(?:sessions|users|engagement rate|bounce rate|conversions|key events)'], ['ahrefs', '(?:backlinks|referring domains|domain rating)']];
/** Not in the connected data of any provider. */
const MISSING: [RegExp, string][] = [[/\bauthority score\b/, 'authority score'], [/\bkeyword difficulty\b|\bkd\b/, 'keyword difficulty'], [/\bcpc\b|\bcost per click\b/, 'cost per click']];
/** "Impressions from GA4": the provider asked for does not have the figure, so its real source is added and the reader is told. */
export function misplacedFigures(text: string, client: ClientConfig): { add: SourceId[]; notes: string[] } {
  const add: SourceId[] = []; const notes: string[] = []; const named = namedSources(text);
  if (named.length === 1) {
    const [id] = named; const name = NAMED.find(item => item[0] === id)![1];
    for (const [owner, figure] of OWNED) {
      if (owner === id) continue;
      const found = text.match(new RegExp(`\\b(${figure})\\b(?: [\\w-]+){0,4}? (?:from|in|on|by|via|using|according to) (?:the |our )?${name}\\b`))?.[1] ?? text.match(new RegExp(`\\b${name}(?:'s)? (?:[\\w-]+ )?(${figure})\\b`))?.[1];
      if (!found) continue;
      add.push(owner); const figures = found === 'ctr' ? 'CTR' : found;
      notes.push(`${sourceLabel(client, id)} data does not include ${figures}${sourceState(client, owner) === 'not_connected' ? '.' : `, so ${/s$/.test(found) ? 'they come' : 'it comes'} from ${sourceLabel(client, owner)}.`}`);
    }
  }
  return { add, notes };
}
/** Figures no connected provider supplies, e.g. "authority score". */
export const missingMetrics = (text: string) => MISSING.filter(([re]) => re.test(text)).map(([, name]) => name);
const GA4_FIGURES: [string, RegExp][] = [['ga4_active_users', /\bactive users\b/], ['ga4_users', /\b(?:users|visitors?|people)\b/], ['ga4_engaged_sessions', /\bengaged (?:sessions?|visits)\b/], ['ga4_engagement_rate', /\bengagement(?: rate)?\b/], ['ga4_page_views', /\bpage ?views?\b/], ['ga4_sessions', /\b(?:sessions?|traffic|visits)\b/]];
/** The GA4 figures a question names, in the order of the question. "How many visitors" is about people, not sessions. Empty when only sessions, or none, are named. */
export function leadFigures(text: string): string[] {
  let rest = text; const found: { key: string; at: number }[] = [];
  for (const [key, re] of GA4_FIGURES) { const match = rest.match(re); if (!match) continue; found.push({ key, at: match.index! }); rest = rest.replace(new RegExp(re.source, 'g'), words => ' '.repeat(words.length)); }
  const keys = found.sort((a, b) => a.at - b.at).map(item => item.key);
  return keys.some(key => key !== 'ga4_sessions') ? keys : [];
}
/** The question itself settles the source, by name or by the figures it asks about. */
export const namesSearchFigures = (text: string) => hits(text, 'gsc') || hits(text, 'searchSide');
/** Visits and events, which only website analytics records. */
/** "Which searches bring visitors?" asks for search terms, which website analytics does not record. */
const SEARCH_TERMS = /\b(?:searches|search terms?|keywords?|quer(?:y|ies))\b/;
const countsVisitors = (text: string) => hits(text, 'visitors') && !SEARCH_TERMS.test(text) && !hits(text, 'ahrefsNamed') && !hits(text, 'semrush') && !/\bestimat\w*\b/.test(text);
export const namesVisitFigures = (text: string) => countsVisitors(text) || hits(text, 'ga4Named') || hits(text, 'ga4Metric') || hits(text, 'events') || hits(text, 'direct');
export const namesLinkFigures = (text: string) => hits(text, 'backlinks');

/** `open`: only "traffic" or "performance" was asked for, which several sources can answer. */
export type SourceChoice = { wanted: SourceId[]; explicit: boolean; reason: string; open?: boolean };
/**
 * Sources a question needs. `null` leaves the choice to the rules for Search Console and Semrush,
 * which also apply when neither GA4 nor Ahrefs is available.
 */
export function chooseSources(text: string, client: ClientConfig, entity: Entity, hasSubject: boolean): SourceChoice | null {
  const ga4 = sourceState(client, 'ga4') !== 'not_connected'; const ahrefs = sourceState(client, 'ahrefs') !== 'not_connected';
  if (hits(text, 'ahrefsNamed') && !ahrefs) return { wanted: ['ahrefs', ...(hits(text, 'semrush') ? ['semrush' as const] : [])], explicit: true, reason: 'named in the question' };
  if (!ga4 && !ahrefs) return null;
  const wanted = new Set<SourceId>(); const named = hits(text, 'ga4Named') || hits(text, 'ahrefsNamed') || hits(text, 'semrush') || /\b(?:gsc|search console|google search)\b/.test(text);
  if (hits(text, 'marketing')) return { wanted: ['gsc', ...(ga4 ? ['ga4' as const] : []), ...(ahrefs ? ['ahrefs' as const] : []), 'semrush'], explicit: false, reason: 'overall marketing performance uses every relevant source that is available' };
  if (hits(text, 'gsc')) wanted.add('gsc');
  if (hits(text, 'semrush')) wanted.add('semrush');
  if (/\bbing\b/.test(text)) wanted.add('bing');
  const links = hits(text, 'backlinks'); const answers = hits(text, 'aiAnswers') || hits(text, 'shareOfVoice') || (hits(text, 'newPages') && !hits(text, 'semrush') && !hits(text, 'gsc') && !hits(text, 'ga4Named')); const overviews = hits(text, 'aiOverviews');
  if (hits(text, 'ahrefsNamed') || (ahrefs && !(hits(text, 'semrush') && !hits(text, 'ahrefsNamed') && links) && (links || answers || overviews || hits(text, 'tracked')))) wanted.add('ahrefs');
  let open = false;
  const visits = countsVisitors(text) || hits(text, 'ga4Named') || hits(text, 'ga4Metric') || hits(text, 'aiTraffic') || hits(text, 'events') || hits(text, 'direct') || hits(text, 'sources') || hits(text, 'siteTraffic') || (hits(text, 'channels') && !hits(text, 'semrush')) || (hits(text, 'organicTraffic') && !hits(text, 'semrush') && !hits(text, 'ahrefsNamed'));
  if (visits) wanted.add('ga4');
  // "Search visibility, traffic and rankings": one source for each.
  const facets = [hits(text, 'visibility') || hits(text, 'gsc'), hits(text, 'traffic'), hits(text, 'rankings'), links].filter(Boolean).length;
  if (facets >= 2 && !named && hits(text, 'traffic') && !overviews && !answers) { wanted.add('gsc'); if (ga4) wanted.add('ga4'); if (ahrefs && entity !== 'pages' && hits(text, 'rankings')) wanted.add('ahrefs'); }
  if (ahrefs && !named && hits(text, 'competitors') && !overviews && !answers && !wanted.size) { wanted.add('ahrefs'); wanted.add('semrush'); }
  if (!wanted.size && !named && ga4) {
    // "Organic traffic" and the performance of a topic are both a search and a website question.
    const overview = entity === 'overview' && /\b(?:perform\w*|traffic|doing|overview|summary|report)\b/.test(text) && !hits(text, 'searchOnly') && !hits(text, 'rankings');
    if (overview && (hasSubject || /\btraffic\b/.test(text))) { wanted.add('gsc'); wanted.add('ga4'); open = !hits(text, 'searchSide'); }
  } else if (ga4 && !named && wanted.size === 1 && wanted.has('ga4') && hits(text, 'organicTraffic') && !hits(text, 'ga4Metric') && !hits(text, 'aiTraffic')) { wanted.add('gsc'); open = true; }
  if (!wanted.size || (wanted.size === 1 && wanted.has('gsc')) || [...wanted].every(id => id === 'gsc' || id === 'bing')) return null;
  if ([...wanted].every(id => id === 'semrush' || id === 'bing' || id === 'gsc')) return null;
  return { wanted: (['gsc', 'ga4', 'ahrefs', 'semrush', 'bing'] as SourceId[]).filter(id => wanted.has(id)), explicit: named, reason: named ? 'named in the question' : 'chosen from the figures the question asks about', ...(open ? { open } : {}) };
}

// ---------------------------------------------------------------- reports for these sources

export type PlanContext = { selected: SourceId[]; entity: Entity; /** The kind of list this question itself names; `entity` may come from the previous one. */ asked: Entity; /** Topics or sections are in effect. */ hasSubject: boolean; limit: number | null; compares: boolean; previous: ProviderPlan | null; previousSources: SourceId[]; /** The question continues the previous one without naming a source of its own. */ carries: boolean; /** The question continues the previous one, whatever it names. */ follows: boolean; /** The question adds a source to the previous answer ("compare that with GA4"). */ joins: boolean; /** "Show the top 20": a number of rows, without saying of what. */ bareTop?: boolean };
const down = (text: string) => DOWN.test(text) && !UP.test(text);

function ga4Call(text: string, ctx: PlanContext): ProviderCall {
  const organic = hits(text, 'organicTraffic') || /\b(?:organic|seo)\b/.test(text) || (!hits(text, 'siteTraffic') && !hits(text, 'channels') && !hits(text, 'sources') && ctx.selected.includes('gsc'));
  const report = hits(text, 'marketing') ? 'overall' : hits(text, 'aiTraffic') ? 'ai_assistant' : hits(text, 'events') ? 'events' : hits(text, 'direct') ? 'direct' : organic && !(hits(text, 'channels') || /\bper channel\b/.test(text)) ? 'organic' : 'overall';
  const wantsList = ctx.limit !== null || /\b(?:top|which|list|most|best|worst|by|per|breakdown|split)\b/.test(text);
  const pages = /\blanding pages?\b/.test(text) ? 'landing_pages' : 'session_start_pages';
  const list: Ga4List | undefined = report === 'events' ? (hits(text, 'channels') ? 'events_by_channel' : 'events') : ctx.entity === 'device' || /\bdevices?\b|\bdesktop (?:and|vs\.?|versus) mobile\b/.test(text) ? 'devices' : ctx.entity === 'country' ? 'countries' : ctx.entity === 'pages' && !(report === 'ai_assistant' && !/\bpages?\b/.test(text)) ? pages : report === 'ai_assistant' ? 'ai_platforms' : hits(text, 'channels') ? 'channels' : hits(text, 'sources') && report !== 'organic' ? 'sources' : wantsList && hits(text, 'sources') ? 'sources' : undefined;
  const metric = /\busers\b/.test(text) && !/\bsessions?\b/.test(text) ? 'users' : /\bengage\w*\s*rate\b/.test(text) ? 'engagement_rate' : /\bengaged\b/.test(text) ? 'engaged_sessions' : null; const moving = list && list !== 'events' && list !== 'events_by_channel' && (DOWN.test(text) || /\b(?:gain\w*|gr[eo]w\w*|biggest (?:change|increase))\b/.test(text));
  const channel = report === 'overall' && !list ? (text.match(/\b(paid search|organic social|paid social|referral|email|display)\b/)?.[1] ?? null) : null;
  // "And the engagement rate?" stays with the channel under discussion.
  const before = ctx.follows ? ctx.previous?.calls.find(item => item.name === 'ga4_report')?.input : undefined;
  if (before && !channel && report !== 'events' && !(['aiTraffic', 'direct', 'channels', 'sources', 'siteTraffic', 'organicTraffic', 'marketing'] as const).some(name => hits(text, name)) && !/\b(?:organic|seo|all|total|overall|website)\b/.test(text) && (['organic', 'direct', 'ai_assistant'].includes(String(before.report)) || before.channel))
    return { name: 'ga4_report', input: { report: before.report, ...(before.channel ? { channel: before.channel } : {}), ...(list ? { list, limit: ctx.limit ?? 10, ...(moving ? { sort_by: 'change', sort_direction: down(text) ? 'asc' : 'desc' } : metric ? { sort_by: metric } : {}) } : {}) } };
  return { name: 'ga4_report', input: { report, ...(list ? { list, limit: ctx.limit ?? 10 } : {}), ...(moving ? { sort_by: 'change', sort_direction: down(text) ? 'asc' : 'desc' } : metric && list ? { sort_by: metric } : {}), ...(channel ? { channel: channel.replace(/\b[a-z]/g, letter => letter.toUpperCase()) } : {}) } };
}

/** Share of voice in answers of AI assistants is another measure than the one in Google Search, and is not available. */
const aiShare = (text: string) => hits(text, 'shareOfVoice') && (hits(text, 'aiAnswers') || /\b(?:ai|llms?|chat ?gpt|gemini|perplexity|copilot|claude|grok|assistants?|mentions?)\b/.test(text));
function ahrefsCalls(text: string, ctx: PlanContext): ProviderCall[] {
  const call = (report: string, list?: AhrefsList, extra: Record<string, unknown> = {}): ProviderCall => ({ name: 'ahrefs_report', input: { report, ...(list ? { list, limit: ctx.limit ?? 10 } : {}), ...extra } }); const calls: ProviderCall[] = [];
  if (hits(text, 'backlinks')) {
    const list: AhrefsList | undefined = /\banchors?\b/.test(text) ? 'anchors' : /\bbroken\b/.test(text) ? 'broken' : /\b(?:new|lost|lose|losing)\b/.test(text) ? 'new_and_lost' : /\breferring domains?\b/.test(text) && !/\bhow many\b|\bnumber of\b|\b(?:growth|trend|over time|histor\w*)\b/.test(text) ? 'referring_domains' : undefined;
    calls.push(call('backlinks', list));
  }
  if (hits(text, 'aiOverviews')) calls.push(hits(text, 'competitors') ? call('ai_overview_competitors', 'competitors') : call('ai_overviews', ctx.entity === 'keywords' && (ctx.limit || /\b(?:which|top|list)\b/.test(text)) ? (/\bnot\b|\bwithout\b|\bmissing\b/.test(text) ? 'not_in_ai_overview' : 'in_ai_overview') : undefined));
  else if (hits(text, 'shareOfVoice') && !aiShare(text)) calls.push(call('search_share_of_voice', /\b(?:leading|largest|top|which) (?:web)?sites?\b|\bdomains?\b/.test(text) ? 'leading_websites' : 'competitors'));
  else if (hits(text, 'aiAnswers') || hits(text, 'shareOfVoice')) calls.push(call('ai_answers', 'ai_platforms'));
  else if (hits(text, 'newPages') && !calls.length) calls.push(call('new_pages', 'detected_pages'));
  const estimates = hits(text, 'estimates') || (hits(text, 'ahrefsNamed') && (hits(text, 'traffic') || ctx.entity === 'pages' || ctx.entity === 'country')); const rankings = hits(text, 'tracked') || hits(text, 'rankings') || ctx.entity === 'keywords';
  if (hits(text, 'competitors') && !hits(text, 'aiOverviews') && !hits(text, 'shareOfVoice')) calls.push(call('organic_estimates', 'competitors'));
  else if (!calls.length && !hits(text, 'tracked') && estimates && !(ctx.hasSubject || rankings && !hits(text, 'estimates'))) calls.push(call('organic_estimates', ctx.entity === 'pages' ? 'pages' : ctx.entity === 'country' ? 'countries' : ctx.entity === 'keywords' && (ctx.limit || (ctx.selected.length < 2 && !/\bhow many\b|\b(?:number|count)s?\b|\b(?:growth|trend|over time|histor\w*)\b/.test(text))) ? 'discovered_keywords' : undefined));
  else if (!calls.length && (rankings || ctx.hasSubject || hits(text, 'tracked'))) {
    const placement = /\b(?:standard|organic|blue links?)\b/.test(text) && /\brank/.test(text) && !/\borganic keywords?\b/.test(text) ? 'organic' : undefined; const range = text.match(/\btop\s+(3|10|20|50)\s+(?:positions?|results?|rankings?)\b/);
    const moved = /\b(?:mov(?:ed|ements?|ers)|changes?|changed|improv\w*|declin\w*|gain\w*|lost|dropp\w*|slipp\w*|entered|left)\b/.test(text);
    const list: AhrefsList | undefined = ctx.selected.length > 1 && ctx.asked !== 'keywords' ? undefined : 'keywords'; const both = /\bdesktop\b/.test(text) && /\bmobile\b/.test(text);
    const extra = { ...(placement ? { placement } : {}), ...(range ? { position_min: 1, position_max: Number(range[1]) } : {}) };
    if (moved) calls.push(call('movements', /\b(?:entered|newly|new)\b/.test(text) ? 'newly_found' : /\b(?:left|disappeared|no longer)\b/.test(text) ? 'no_longer_found' : UP.test(text) && !DOWN.test(text) ? 'improved' : 'declined', extra));
    else if (both) for (const device of ['desktop', 'mobile']) calls.push(call('tracked_keywords', undefined, { ...extra, device }));
    else calls.push(call('tracked_keywords', list, extra));
  }
  if (!calls.length) calls.push(call('organic_estimates'), call('backlinks'));
  return calls;
}

function pageCall(text: string, ctx: PlanContext, wantsTracked: boolean): ProviderCall {
  const falling = DOWN.test(text); const rising = !falling && UP.test(text); const require: string[] = []; const lowCtr = LOW_CTR.test(text);
  if (lowCtr) require.push('low_ctr');
  if (falling || rising) {
    if (!lowCtr && hits(text, 'rankings')) require.push(falling ? 'position_down' : 'position_up');
    if (/\bengage\w*/.test(text)) { if (falling) require.push('engagement_down'); }
    else if (hits(text, 'traffic')) require.push(falling ? 'sessions_down' : 'sessions_up');
    if (!lowCtr && (/\bclicks?\b/.test(text) || !require.length)) require.push(falling ? 'clicks_down' : 'clicks_up');
  }
  const sort = lowCtr ? 'impressions' : require.includes('sessions_down') || require.includes('sessions_up') ? 'session_change' : require.includes('engagement_down') && !require.includes('clicks_down') ? 'engagement_change' : falling || rising ? 'click_change' : /\bsessions?\b/.test(text) ? 'sessions' : 'clicks';
  return { name: 'page_comparison', input: { require, sort_by: sort, sort_direction: falling && !lowCtr ? 'asc' : 'desc', limit: ctx.limit ?? 10, ...(wantsTracked ? { tracked_keywords: true } : {}) } };
}

/** Name of each report in answers, tables and charts. */
export const REPORT_TITLE: Record<string, string> = {
  'ga4_report:overall': 'Website sessions', 'ga4_report:organic': 'Organic sessions', 'ga4_report:direct': 'Direct sessions', 'ga4_report:ai_assistant': 'Traffic from AI assistants', 'ga4_report:events': 'Events and conversions',
  'ahrefs_report:tracked_keywords': 'Tracked keyword rankings', 'ahrefs_report:movements': 'Tracked keyword movements', 'ahrefs_report:ai_overviews': 'Google AI Overviews', 'ahrefs_report:ai_overview_competitors': 'AI Overview competitors', 'ahrefs_report:search_share_of_voice': 'Share of voice in Google Search', 'ahrefs_report:ai_answers': 'AI answers with pages of the website', 'ahrefs_report:organic_estimates': 'Estimated organic traffic and keywords', 'ahrefs_report:backlinks': 'Backlinks', 'ahrefs_report:cyberglossary_categories': 'Cyberglossary categories', 'ahrefs_report:new_pages': 'Newly detected pages',
  'page_comparison:': 'Pages in search and on the website',
};
export const callTitle = (call: ProviderCall) => REPORT_TITLE[`${call.name}:${call.input.report ?? ''}`] ?? 'Performance';

/** The retrievals for the chosen sources, or null when Search Console and Semrush answer alone. */
export function planProviders(text: string, ctx: PlanContext): ProviderPlan | null {
  const has = (id: SourceId) => ctx.selected.includes(id);
  if (!has('ga4') && !has('ahrefs')) { const lists = has('semrush') ? semrushLists(text, ctx) : []; return lists.length ? { calls: [], ...semrushPart(lists), notes: [], description: semrushTitle(lists) } : null; }
  const notes: string[] = []; const calls: ProviderCall[] = [];
  // Pages with figures of several sources are joined by address in one table.
  const joins = ctx.entity === 'pages' && has('ga4') && (has('gsc') || hits(text, 'rankings') || LOW_CTR.test(text));
  if (joins) calls.push(pageCall(text, ctx, has('ahrefs') || hits(text, 'rankings')));
  else {
    if (has('ga4')) {
      if (ctx.entity === 'keywords' && !has('ahrefs')) notes.push('Google Analytics does not record the search keyword of a visit, so sessions cannot be shown per keyword.');
      else calls.push(ga4Call(text, ctx));
    }
    if (has('ahrefs')) calls.push(...ahrefsCalls(text, ctx));
  }
  if (aiShare(text) && !hits(text, 'aiOverviews') && has('ahrefs')) notes.push('AI share of voice and brand mentions are not part of the connected Ahrefs data, so they are not shown. The figures count AI answers that contain a page of the website.');
  return { calls, ...(joins ? { gscIncluded: true } : {}), ...(has('semrush') ? semrushPart(semrushLists(text, ctx), ctx.asked === 'keywords' ? 'keywords' : 'overview') : {}), notes, description: [...new Set(calls.map(callTitle))].join(' and ') || 'Performance' };
}
/** The Semrush lists a question names; none when it is about the whole website or its keywords as they rank now. */
export function semrushLists(text: string, ctx: Pick<PlanContext, 'entity'>): SemrushList[] {
  if (hits(text, 'competitors')) return ['competitors']; if (/\bsub-?domains?\b/.test(text)) return ['subdomains'];
  const changes: SemrushList[] = [];
  if (ctx.entity === 'keywords' || /\b(?:keywords?|rankings?|positions?)\b/.test(text)) {
    if (/\b(?:new|newly|entered|appeared)\b/.test(text)) changes.push('new');
    if (/\b(?:lost|losing|loses?|left|disappeared|no longer)\b/.test(text)) changes.push('lost');
    if (/\b(?:improv\w*|gain\w*|climb\w*|rose|ris(?:e|en|ing)|grew|grow\w*|increas\w*|winners?|moved up)\b/.test(text)) changes.push('improved');
    if (/\b(?:declin\w*|dropp\w*|drops?|fell|fall\w*|worse\w*|decreas\w*|losers?|moved down)\b/.test(text)) changes.push('declined');
    if (!changes.length && /\b(?:mov(?:ed|ements?|ers)|position changes|ranking changes|changed)\b/.test(text)) changes.push('improved', 'declined');
  }
  return changes.length ? changes.slice(0, 2) : ctx.entity === 'country' || /\bcountr(?:y|ies)\b/.test(text) ? ['countries'] : ctx.entity === 'pages' ? ['pages'] : [];
}
const semrushPart = (lists: SemrushList[], otherwise: SemrushReport = 'overview') => ({ semrush: lists[0] ?? otherwise, ...(lists[1] ? { semrushAlso: lists[1] } : {}) });
const SEMRUSH_TITLE: Record<SemrushList, string> = { competitors: 'competitors', pages: 'top pages', subdomains: 'subdomains', countries: 'estimates by country', new: 'new keywords', lost: 'lost keywords', improved: 'improved keywords', declined: 'declined keywords' };
const semrushTitle = (lists: SemrushList[]) => `Semrush ${lists.map(list => SEMRUSH_TITLE[list]).join(' and ')}`;

/** "Show the top 20" after an answer: more rows of its list, or the usual list of the source just discussed. */
function moreRows(ctx: PlanContext): { plan: ProviderPlan | null; sources: SourceId[] } | null {
  const { previous, previousSources, limit } = ctx; if (previousSources.length !== 1 || previousSources[0] === 'gsc') return null;
  const LIST: Record<string, string> = { events: 'events', ai_assistant: 'ai_platforms', overall: 'session_start_pages', organic: 'session_start_pages', direct: 'session_start_pages', backlinks: 'referring_domains', organic_estimates: 'pages', tracked_keywords: 'keywords', movements: 'declined', ai_overviews: 'in_ai_overview', ai_overview_competitors: 'competitors', search_share_of_voice: 'competitors', ai_answers: 'ai_platforms', cyberglossary_categories: 'categories', new_pages: 'detected_pages' };
  if (previousSources[0] === 'semrush') return { plan: !previous || previous.semrush === 'overview' || previous.semrush === 'keywords' ? null : { ...previous, notes: [] }, sources: ['semrush'] };
  if (!previous?.calls.length) return null;
  const calls = previous.calls.slice(0, 1).map(call => ({ ...call, input: { ...call.input, list: call.input.list ?? LIST[String(call.input.report)], limit: limit ?? 10 } }));
  return { plan: { ...previous, calls, notes: [] }, sources: previousSources };
}

const bothDevices = (): ProviderCall[] => ['desktop', 'mobile'].map(device => ({ name: 'ahrefs_report', input: { report: 'tracked_keywords', device } }));

/**
 * The sources and reports of the previous question for a follow-up such as "compare it with October" or
 * "which pages declined the most?". Only sources that can answer the new question are kept; when none can,
 * the question is answered on its own. `plan` is null when Search Console or Semrush needs no provider report.
 */
export function carryPlan(text: string, ctx: PlanContext): { plan: ProviderPlan | null; sources: SourceId[] } | null {
  const { previous, previousSources } = ctx; if (ctx.bareTop) { const more = moreRows(ctx); if (more) return more; } if (!ctx.carries) return null;
  const facets = askedFacets(text, ctx.asked); const general = /\bperform\w*\b|\bdoing\b/.test(text);
  // Links and AI answers say nothing about how the website performs.
  const partial = ctx.previous !== null && reportsOf(previous, 'ahrefs_report').every(report => ['backlinks', 'ai_answers', 'ai_overviews', 'ai_overview_competitors', 'search_share_of_voice'].includes(report));
  const sources = previousSources.filter(id => id !== 'bing' && covers(id, previous, facets) && !(id === 'ahrefs' && general && partial));
  if (!sources.length || sources.join() === 'gsc') return null;
  const moving = asksForChange(text); const changed = moving ? { sort_by: 'change', ...(DOWN.test(text) || UP.test(text) ? { sort_direction: down(text) ? 'asc' : 'desc' } : {}) } : {};
  // Another period, comparison or number of rows: the same reports.
  if (!facets.size) return { plan: previous && { ...previous, calls: previous.calls.map(call => (call.input.list && ctx.limit !== null ? { ...call, input: { ...call.input, limit: ctx.limit } } : call)), notes: [] }, sources };
  const has = (id: SourceId) => sources.includes(id);
  if (facets.has('pages') && has('gsc') && has('ga4')) return { plan: { calls: [pageCall(text, ctx, false)], gscIncluded: true, notes: [], description: 'Pages in search and on the website' }, sources: ['gsc', 'ga4'] };
  const calls: ProviderCall[] = []; const next = { ...ctx, selected: sources };
  if (has('ga4')) {
    const before = previous?.calls.find(call => call.name === 'ga4_report'); const list = ({ device: 'devices', country: 'countries', pages: 'session_start_pages' } as Partial<Record<Entity, Ga4List>>)[ctx.asked];
    const { sort_by: _sort, sort_direction: _direction, list: _list, limit: _limit, ...kept } = before?.input ?? {};
    if (!before || (kept.report === 'events' && !list)) calls.push(ga4Call(text, next));
    else calls.push(list ? { name: 'ga4_report', input: { ...kept, list, limit: ctx.limit ?? 10, ...changed } } : before);
  }
  if (has('ahrefs')) {
    if (facets.has('pages') || facets.has('country')) calls.push({ name: 'ahrefs_report', input: { report: 'organic_estimates', list: facets.has('pages') ? 'pages' : 'countries', limit: ctx.limit ?? 10 } });
    else if (facets.has('device')) calls.push(...bothDevices());
    else if (facets.has('traffic') && !facets.has('rankings') && !facets.has('keywords')) calls.push({ name: 'ahrefs_report', input: { report: 'organic_estimates' } });
    else calls.push(...ahrefsCalls(text, next));
  }
  const lists = has('semrush') ? semrushLists(text, next) : []; const semrush = !has('semrush') ? undefined : lists.length ? lists[0] : ((facets.has('keywords') || facets.has('rankings')) && sources.length === 1 ? 'keywords' : 'overview');
  if (!calls.length && (!semrush || semrush === 'overview' || (semrush === 'keywords' && ctx.entity === 'keywords'))) return { plan: null, sources };
  return { plan: { calls, ...(semrush ? { ...semrushPart(lists, semrush) } : {}), notes: [], description: [...new Set(calls.map(callTitle))].join(' and ') || (lists.length ? semrushTitle(lists) : semrush ? `Semrush ${semrush}` : 'Performance') }, sources };
}

/** "Compare that with GA4", "add Semrush": the reports of the previous answer, and those of the source that is added. */
export function joinPlan(text: string, ctx: PlanContext): ProviderPlan | null {
  if (!ctx.joins) return null;
  const { previous, previousSources, selected } = ctx; const added = (id: SourceId) => selected.includes(id) && !previousSources.includes(id);
  if (ctx.entity === 'pages' && selected.includes('gsc') && selected.includes('ga4')) return planProviders(text, ctx);
  const calls = previous?.gscIncluded ? [] : [...(previous?.calls ?? [])]; const notes: string[] = [];
  if (added('ga4')) calls.push(ga4Call(text, ctx));
  if (added('ahrefs')) calls.push(...(ctx.entity === 'overview' && !askedFacets(text, ctx.asked).size && !hits(text, 'backlinks') && !hits(text, 'aiOverviews') && !hits(text, 'aiAnswers') && !hits(text, 'tracked') ? [{ name: 'ahrefs_report' as const, input: { report: 'organic_estimates' } }] : ahrefsCalls(text, ctx)));
  return calls.length ? { calls, ...(selected.includes('semrush') ? semrushPart(semrushLists(text, ctx), previous?.semrush ?? 'overview') : {}), notes, description: [...new Set(calls.map(callTitle))].join(' and ') } : null;
}

// ---------------------------------------------------------------- input from the interpreted question

const FILTERED_AHREFS = new Set(['tracked_keywords', 'movements', 'ai_overviews']);
/** Adds period, comparison, subject and filters of the question. `planned`: Claude chose the call, so only what it left out is added. */
export function providerCallInput(name: ProviderToolName, raw: Record<string, unknown>, intent: QueryIntent, planned: boolean): Record<string, unknown> {
  const input: Record<string, unknown> = Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined)); const { filters, comparison, period } = intent;
  const set = (key: string, value: unknown) => { if (value !== undefined && value !== null && (input[key] === undefined || !planned)) input[key] = value; };
  if (!planned || (input.start === undefined && input.end === undefined)) { input.start = period.range.start; input.end = period.range.end; }
  if (comparison.kind && (!planned || input.comparison === undefined)) { input.comparison = comparison.kind; if (comparison.kind === 'custom' && comparison.custom) { input.comparison_start = comparison.custom.start; input.comparison_end = comparison.custom.end; } }
  const ahrefs = name === 'ahrefs_report'; const report = String(input.report ?? 'tracked_keywords');
  if (!ahrefs || FILTERED_AHREFS.has(report)) {
    const chosen = ['topics', 'sections', 'pages', 'path_contains'].some(key => input[key] !== undefined);
    if (!chosen) {
      const names = filters.topics?.length ? filters.topics : intent.compareTopics; if (names.length) set('topics', names); if (filters.sections?.length) set('sections', filters.sections);
      if (filters.pages?.length) set('pages', filters.pages); if (filters.pageContains) set('path_contains', filters.pageContains);
      if (ahrefs && names.length && filters.matchOn === 'pages' && intent.entity === 'pages') set('match_topics_on', 'pages');
    }
    if (ahrefs && filters.queryContains.length) set('keyword_contains', filters.queryContains[0]);
    if (ahrefs && filters.positionMin !== null) set('position_min', filters.positionMin); if (ahrefs && filters.positionMax !== null) set('position_max', filters.positionMax);
  }
  if (name === 'ga4_report') { if (filters.country) set('country', filters.country.name); if (filters.countries?.length && input.country === undefined) { if (!planned || !input.list) input.list = 'countries'; if (input.list === 'countries') set('countries', filters.countries.map(item => item.name)); } if (filters.device && input.list !== 'devices') set('device', filters.device); }
  if (ahrefs) {
    if (input.device === undefined && filters.device && filters.device !== 'tablet') input.device = filters.device;
    // Positions and links "now": without a named period, a question about Ahrefs alone gets the newest measurement.
    if (period.basis === 'default' && !comparison.requested && intent.sources.selected.join() === 'ahrefs') set('latest', true);
  }
  return input;
}
/** Parts of a question that a source cannot apply, stated with the answer. */
export function providerLimits(plan: ProviderPlan, intent: Pick<QueryIntent, 'filters'>): string[] {
  const { filters } = intent; const notes: string[] = []; const ga4 = plan.calls.some(call => call.name !== 'ahrefs_report'); const ahrefs = plan.calls.filter(call => call.name === 'ahrefs_report');
  if (filters.brand && ga4) notes.push('Google Analytics cannot separate branded and non-branded searches, so its figures include both.');
  if (filters.brand && ahrefs.length) notes.push('The Ahrefs figures are not separated into branded and non-branded keywords.');
  if (filters.country && filters.country.code !== 'usa' && ahrefs.some(call => call.input.report !== 'backlinks' && call.input.report !== 'ai_answers')) notes.push(`Ahrefs measures this project in the United States only, so its figures are not for ${filters.country.name}.`);
  if ((filters.topics?.length || filters.sections?.length) && ahrefs.some(call => !FILTERED_AHREFS.has(String(call.input.report)))) notes.push('Ahrefs backlinks, AI answers and estimated visits cover the whole website, not a single topic.');
  return notes;
}
