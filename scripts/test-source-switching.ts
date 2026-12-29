/**
 * Ask AI chooses the source of every question by its own figures, not by the source of the previous answer.
 *
 * Conversations across Search Console, GA4, Ahrefs and Semrush, in every direction, with one source and with
 * several. Only the interpretation by code is tested here: no network, no Claude, no stored client data.
 * Complete answers with the same switches are in scripts/test-provider-agent.ts.
 */
import './no-local-data';
import assert from 'node:assert/strict';
import { interpretQuestion, type QueryIntent, type SourceId } from '../lib/query-intent';
import { primaryToolCalls } from '../lib/gsc-ai-tools';

const environment = process.env as Record<string, string | undefined>;
const connected = { GA4_CLIENT_ID: 'x', GA4_CLIENT_SECRET: 'x', GA4_REFRESH_TOKEN: 'x', GA4_PROPERTY_ID: '1', GA4_REPORTS_ENABLED: 'true', GA4_AI_ACCESS_AUTHORIZED: 'true', AHREFS_SYNTHETIC_DATA: 'true', AHREFS_AI_ACCESS_AUTHORIZED: 'true' };
Object.assign(environment, connected);

let passed = 0; let failures = 0;
function test(name: string, fn: () => void) { try { fn(); passed += 1; console.log(`  ok   ${name}`); } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.message : error}`); } finally { Object.assign(environment, connected); } }

function talk(...questions: string[]): QueryIntent {
  let intent: QueryIntent | null = null;
  for (const question of questions) intent = interpretQuestion(question, { finalizedThrough: '2026-12-20', prior: intent && { range: intent.period.range, intent, pages: intent.entity === 'pages' ? ['https://www.fortinet.com/a'] : [] } });
  return intent!;
}
/** What is retrieved, as text: "ga4_report {"report":"organic",…}". */
const retrieved = (intent: QueryIntent) => primaryToolCalls(intent).map(call => `${call.name} ${JSON.stringify(call.input)}`).join('\n');
/** Expected: the sources, in the order gsc, ga4, ahrefs, semrush; then the first day of the period; then parts of the retrieval. */
type Case = [previous: string | string[], question: string, sources: string, start?: string, ...parts: string[]];
function check(cases: Case[]) {
  const wrong: string[] = [];
  for (const [previous, question, sources, start, ...parts] of cases) {
    const intent = talk(...[previous].flat(), question); const calls = intent.clarification ? `asks: ${intent.clarification}` : retrieved(intent); const got = intent.sources.selected.join('+');
    const missing = parts.filter(part => !calls.includes(part));
    if (got !== sources || intent.clarification || (start && intent.period.range.start !== start) || missing.length) wrong.push(`"${[previous].flat().join('" > "')}" > "${question}"\n         expected ${sources} ${start ?? ''} ${missing.join(' ')}\n         got      ${got} ${intent.period.range.start} ${calls.replace(/\n/g, ' + ').slice(0, 420)}`);
  }
  assert.equal(wrong.length, 0, `${wrong.length} of ${cases.length} wrong:\n       ${wrong.join('\n       ')}`);
}

const EVENTS = 'Which key events did we record in November 2026?'; const ORGANIC = 'Show organic sessions for November 2026'; const DIRECT = 'Show direct traffic for November 2026 from Germany';
const SEARCH = 'Show search performance for November 2026'; const KEYWORDS = 'Top 10 keywords by clicks in November 2026'; const GLOSSARY = 'Show November Cyberglossary clicks on mobile';
const LINKS = 'How many backlinks do we have in Ahrefs?'; const TRACKED = 'Show tracked keyword rankings from Ahrefs for November 2026'; const ESTIMATES = 'Show Ahrefs estimated organic traffic for November 2026';
const SEMRUSH = 'Show Semrush organic traffic estimate for November 2026'; const SEMRUSH_KEYWORDS = 'Show Semrush keyword rankings for November 2026'; const BOTH = 'Compare GSC clicks with GA4 organic sessions for November 2026'; const THREE = 'Compare SASE across search visibility, website traffic and rankings';
const NOV = '2026-11-01'; const OCT = '2026-10-01';

test('The reported case: search performance after a GA4 question comes from Search Console, for the month asked', () => {
  for (const before of [EVENTS, ORGANIC, 'Show direct traffic for November 2026', 'Which AI platforms drove the most sessions last month?', 'Show GA4 sessions by country']) check([[before, 'Show search performance for August 2025', 'gsc', '2025-08-01', 'gsc_search_performance']]);
});
test('Every provider named in a question is used, whatever came before', () => {
  const named: [string, SourceId][] = [['Show search performance from Search Console', 'gsc'], ['Show website sessions from GA4', 'ga4'], ['Show tracked keyword rankings from Ahrefs', 'ahrefs'], ['Show the Semrush traffic estimate', 'semrush']];
  check([EVENTS, ORGANIC, SEARCH, KEYWORDS, LINKS, TRACKED, SEMRUSH, SEMRUSH_KEYWORDS, BOTH, THREE].flatMap(before => named.map(([question, source]): Case => [before, question, source])));
});
test('The figures asked about decide, whatever came before', () => {
  const figures: [string, SourceId, string][] = [['What about clicks?', 'gsc', 'gsc_search_performance'], ['And impressions?', 'gsc', 'gsc_search_performance'], ['What is our CTR?', 'gsc', 'gsc_search_performance'], ['Show the search visibility', 'gsc', 'gsc_search_performance'], ['Show the SEO performance', 'gsc', 'gsc_search_performance'],
    ['And sessions?', 'ga4', 'ga4_report'], ['How many visitors did we get?', 'ga4', 'ga4_report'], ['How many people visited the site?', 'ga4', 'ga4_report'], ['Show the engagement rate', 'ga4', 'ga4_report'], ['Which key events did we record?', 'ga4', '"report":"events"'], ['Which backlinks did we lose?', 'ahrefs', '"report":"backlinks"'], ['What is our domain rating?', 'ahrefs', '"report":"backlinks"'], ['Show the AI Overviews', 'ahrefs', '"report":"ai_overviews"']];
  check([EVENTS, ORGANIC, SEARCH, LINKS, TRACKED, ESTIMATES, SEMRUSH, BOTH].flatMap(before => figures.map(([question, source, part]): Case => [before, question, source, undefined, part])));
});
test('GA4 to the others and back', () => check([
  [EVENTS, 'What is our average position?', 'gsc', NOV], [EVENTS, 'How did our rankings change?', 'gsc', NOV], [EVENTS, 'Top 10 queries', 'gsc', NOV, 'gsc_keyword_rankings'], [EVENTS, 'What about search?', 'gsc', NOV], [EVENTS, 'Which searches bring visitors to our site?', 'gsc', NOV], [EVENTS, 'Which keywords bring the most visitors?', 'gsc', NOV, 'gsc_keyword_rankings'], [ORGANIC, 'Show the Semrush traffic estimate', 'semrush', NOV],
  [[EVENTS, 'Show search performance for August 2025'], 'And the sessions?', 'ga4', '2025-08-01'], [[ORGANIC, 'And clicks?'], 'And sessions?', 'ga4', NOV], [[ORGANIC, 'Which backlinks did we lose?', 'And clicks?', 'What does Semrush say?'], 'And sessions?', 'ga4', NOV],
]));
test('Search Console, Ahrefs and Semrush to each other', () => check([
  [SEARCH, 'Show the tracked keywords', 'ahrefs', NOV, 'tracked_keywords'], [SEARCH, 'What does Semrush say?', 'semrush', NOV], [KEYWORDS, 'Show the same in Ahrefs', 'ahrefs', NOV], [LINKS, 'Show search performance for October 2026', 'gsc', OCT], [LINKS, 'Which pages lost clicks?', 'gsc'], [LINKS, 'And in Semrush?', 'semrush'],
  [LINKS, 'Show organic performance', 'gsc'], [TRACKED, 'Show search performance', 'gsc', NOV], [SEMRUSH, 'And in Ahrefs?', 'ahrefs', NOV], [SEMRUSH, 'Show search performance', 'gsc', NOV], [SEMRUSH_KEYWORDS, 'Show average position in Search Console', 'gsc', NOV],
]));
test('A compatible follow-up keeps the source, and only the period or the list changes', () => check([
  [EVENTS, 'What about October?', 'ga4', OCT, '"report":"events"'], [EVENTS, 'by device', 'ga4', NOV, '"report":"events"', 'devices'], [ORGANIC, 'What about traffic in October?', 'ga4', OCT, '"report":"organic"'], [ORGANIC, 'Why did it drop?', 'ga4', NOV, '"comparison":"previous_month"'], [SEARCH, 'What about October?', 'gsc', OCT],
  [TRACKED, 'Which keywords dropped?', 'ahrefs', NOV, 'declined'], [TRACKED, 'What is the average position?', 'ahrefs', NOV], [TRACKED, 'What about October?', 'ahrefs', OCT, 'tracked_keywords'], [TRACKED, 'by device', 'ahrefs', NOV, 'desktop', 'mobile'], [ESTIMATES, 'What about the traffic in October?', 'ahrefs', OCT, 'organic_estimates'], [ESTIMATES, 'Which pages get the most?', 'ahrefs', NOV, '"list":"pages"'],
  [SEMRUSH, 'What about October?', 'semrush', OCT, 'semrush_snapshot'], [SEMRUSH, 'What about the traffic?', 'semrush', NOV], [SEMRUSH, 'Show the top keywords', 'semrush', NOV, '"report":"keywords"'], [SEMRUSH_KEYWORDS, 'Which pages rank?', 'semrush', NOV, '"report":"pages"'],
]));
test('Added to the previous source: both are shown', () => check([
  [ORGANIC, 'Compare that with Search Console clicks', 'gsc+ga4', NOV, '"report":"organic"'], [ORGANIC, 'How did that compare with Search Console?', 'gsc+ga4', NOV], [ORGANIC, 'Add Semrush', 'ga4+semrush', NOV, '"report":"organic"'], [ORGANIC, 'versus clicks', 'gsc+ga4', NOV], [SEARCH, 'Compare it with GA4', 'gsc+ga4', NOV], [SEARCH, 'How does that compare with Semrush?', 'gsc+semrush', NOV],
  [SEARCH, 'combine it with GA4 sessions and Ahrefs backlinks', 'gsc+ga4+ahrefs', NOV, '"report":"backlinks"'], [GLOSSARY, 'Compare that with GA4', 'gsc+ga4', NOV, 'Cyberglossary', '"device":"mobile"'], [TRACKED, 'Compare that with Search Console', 'gsc+ahrefs', NOV, 'tracked_keywords'], [SEMRUSH, 'Compare it with Search Console', 'gsc+semrush', NOV], [BOTH, 'Add Ahrefs backlinks', 'gsc+ga4+ahrefs', NOV, '"report":"backlinks"'],
  ['Show the pages with the most clicks in November 2026', 'Compare those with GA4', 'gsc+ga4', NOV, 'page_comparison'], ['Compare Ahrefs and Semrush organic keyword counts', 'Add Search Console', 'gsc+ahrefs+semrush'],
]));
test('Several sources: kept where all can answer, reduced to those that can', () => check([
  [BOTH, 'What about October?', 'gsc+ga4', OCT, '"report":"organic"'], [BOTH, 'by device', 'gsc+ga4', NOV, '"dimension":"device"', '"list":"devices"'], [BOTH, 'Which pages declined the most?', 'gsc+ga4', NOV, 'page_comparison'], [BOTH, 'Which keywords?', 'gsc', NOV, 'gsc_keyword_rankings'], [BOTH, 'And only clicks?', 'gsc', NOV], [BOTH, 'Show search performance', 'gsc', NOV], [BOTH, 'And the sessions?', 'ga4', NOV],
  [THREE, 'What about October?', 'gsc+ga4+ahrefs', OCT, 'SASE'], [THREE, 'And ZTNA?', 'gsc+ga4+ahrefs', NOV, 'ZTNA'], [THREE, 'by country', 'gsc+ga4', NOV, '"dimension":"country"', '"list":"countries"', 'SASE'], [THREE, 'Which keywords?', 'gsc+ahrefs', NOV, 'SASE'], [[SEARCH, 'Compare it with GA4', 'What about October?'], 'And only Semrush', 'semrush', OCT],
]));
test('Several sources from one question', () => check([
  [SEARCH, 'Show clicks and sessions', 'gsc+ga4', NOV], [EVENTS, 'Show clicks and backlinks', 'gsc+ahrefs', NOV], [LINKS, 'Show clicks and search volume', 'gsc+semrush'], [SEMRUSH, 'Compare search visibility, website traffic and rankings', 'gsc+ga4+ahrefs', NOV], [LINKS, 'Which sources drive the most traffic?', 'ga4', undefined, '"list":"sources"'],
]));
test('Period, category, device, country and channel stay when the source changes', () => {
  check([[GLOSSARY, 'What about sessions?', 'ga4', NOV, 'Cyberglossary', '"device":"mobile"'], [GLOSSARY, 'And in GA4?', 'ga4', NOV, 'Cyberglossary', '"device":"mobile"'], [GLOSSARY, 'Show tracked keyword rankings', 'ahrefs', NOV, 'Cyberglossary', '"device":"mobile"'], ['Show SASE organic sessions for November 2026 on mobile', 'Show search performance', 'gsc', NOV, 'SASE', '"device":"mobile"'],
    [DIRECT, 'What about clicks?', 'gsc', NOV, '"country":"deu"'], [DIRECT, 'Show the top keywords', 'gsc', NOV, '"country":"deu"'], [DIRECT, 'And sessions in October?', 'ga4', OCT, '"report":"direct"', 'Germany'], [ORGANIC, 'And the engagement rate?', 'ga4', NOV, '"report":"organic"'], [ORGANIC, 'What about users?', 'ga4', NOV, '"report":"organic"']]);
  // Changed or given up by the user.
  check([[GLOSSARY, 'What about sessions on desktop?', 'ga4', NOV, 'Cyberglossary', '"device":"desktop"'], [DIRECT, 'Show clicks from France', 'gsc', undefined, '"country":"fra"']]);
  const whole = retrieved(talk(GLOSSARY, 'Show sessions for the whole website')); assert(!/Cyberglossary/.test(whole), whole);
});
test('A figure the named source does not have: the real source is added and the reader is told', () => {
  for (const [question, sources, note] of [['Show impressions from GA4', 'gsc+ga4', /Google Analytics 4 data does not include impressions, so they come from Google Search Console/], ['Show sessions in Search Console', 'gsc+ga4', /Search Console data does not include sessions/], ['Show Semrush backlinks', 'ahrefs+semrush', /Semrush data does not include backlinks/], ['Show clicks in Ahrefs', 'gsc+ahrefs', /Ahrefs data does not include clicks/]] as const) {
    const intent = talk(EVENTS, question); assert.equal(intent.sources.selected.join('+'), sources, question); assert.match(intent.sources.periodGaps.join(' '), note, question);
  }
  for (const question of [BOTH, 'Compare clicks in Search Console with sessions in GA4', 'Show clicks and sessions']) assert(!/does not include/.test(talk(question).sources.periodGaps.join(' ')), question);
  assert.match(talk(GLOSSARY, 'And in Semrush?').sources.periodGaps.join(' '), /cover the whole website, so they are not limited to Cyberglossary and mobile/);
  assert(!/not limited to/.test(talk(SEARCH, 'And in Semrush?').sources.periodGaps.join(' ')), 'nothing to say without a filter');
});
test('A question is only returned to the user when the source or the figure is unclear', () => {
  for (const question of ['Use the other source', 'Show it from a different tool']) assert.match(talk(SEARCH, question).clarification ?? '', /Which source would you like to see\?.*Google Analytics 4.*Semrush/, question);
  assert.match(talk(EVENTS, 'What is our authority score?').clarification ?? '', /Authority score is not part of the connected data/);
  for (const question of ['What about clicks?', 'What about October?', 'Show performance for October 2026', 'Compare it with Search Console', 'Which sources drive the most traffic?', 'Show clicks from both desktop and mobile']) assert.equal(talk(ORGANIC, question).clarification, null, question);
});
test('A source that is not available is named and never replaced by another one', () => {
  const without = (id: SourceId, ...questions: string[]) => { environment[id === 'ga4' ? 'GA4_AI_ACCESS_AUTHORIZED' : 'AHREFS_AI_ACCESS_AUTHORIZED'] = 'false'; const intent = talk(...questions); Object.assign(environment, connected); return intent; };
  for (const question of ['And sessions?', 'How many visitors did we get?', 'Show the engagement rate', 'Show website sessions from GA4', EVENTS]) { const intent = without('ga4', SEARCH, question); assert.deepEqual([intent.sources.selected, intent.sources.unavailable.map(item => item.id), intent.answerKind], [[], ['ga4'], 'unavailable'], question); }
  for (const before of [SEARCH, SEMRUSH, EVENTS]) for (const question of ['How many backlinks do we have?', 'Show tracked keyword rankings from Ahrefs']) { const intent = without('ahrefs', before, question); assert.deepEqual([intent.sources.selected, intent.sources.unavailable.map(item => item.id)], [[], ['ahrefs']], `${before} > ${question}`); }
  const joined = without('ga4', SEARCH, 'Compare it with GA4'); assert.deepEqual([joined.sources.selected, joined.sources.unavailable.map(item => item.id)], [['gsc'], ['ga4']], 'the available part, and the missing source named');
  const back = without('ga4', EVENTS, 'Show search performance for August 2025'); assert.deepEqual([back.sources.selected, back.sources.unavailable], [['gsc'], []], 'the next question is not held up by it');
});

console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1;
