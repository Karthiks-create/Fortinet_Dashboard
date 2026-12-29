/** Which month's Semrush estimates answer a question, and how their list is described. Offline, invented data. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const snapshot = (id: string) => ({ client: 'fortinet', domain: 'fortinet.com', database: 'us', snapshotType: id === 'current' ? 'current' : 'historical', reportingPeriod: id === 'current' ? null : id, period: id === 'current' ? null : id, retrievedAt: new Date(Date.now() - 86_400_000).toISOString(), reportType: 'x', sourceReport: 'x', coverage: 'limited', rowCount: 3, apiUnits: 0,
  data: [{ organic_keywords: '1000', organic_traffic: '500', rank: '9' }, { keyword: 'zeta firewall', position: '1', search_volume: '10', traffic: '1', url: 'https://x.test/a' }, { keyword: 'alpha firewall', position: '2', search_volume: '90', traffic: '4', url: 'https://x.test/b' }] })

async function main() {
  const root = process.cwd(); const empty = mkdtempSync(path.join(tmpdir(), 'semrush-period-')); process.chdir(empty)
  try {
    Object.assign(process.env, { SHARED_STORAGE: 'off', SEMRUSH_SNAPSHOT_JSON: JSON.stringify([snapshot('2026-09'), snapshot('2026-11')]), AI_PRIMARY_PROVIDER: '' })
    globalThis.fetch = (async () => { throw new Error('No request may be made.') }) as typeof fetch
    const { storedSemrushMonth } = await import('../lib/gsc-ai-tools'); const { answerWithClaude } = await import('../lib/anthropic-ask'); const { interpretQuestion } = await import('../lib/query-intent'); const { saveContext } = await import('../lib/ai-context-store')
    const month = async (start: string, end: string) => (await storedSemrushMonth({ start, end }))?.range.start
    assert.equal(await month('2026-10-01', '2026-10-31'), '2026-11-01', 'the latest stored month')
    assert.equal(await month('2026-08-01', '2026-10-31'), '2026-09-01', 'the latest stored month within the period')
    assert.equal(await month('2026-07-01', '2026-11-30'), '2026-11-01')

    const intentOf = (prompt: string) => interpretQuestion(prompt, { finalizedThrough: '2026-12-20', prior: null })
    const after = (prompt: string) => { const intent = intentOf(prompt); return saveContext({ owner: 'o', prompt, intent, range: intent.period.range, outcomes: [], summaries: [], evidence: [], deck: null, primaryKey: '' } as never) }
    const ask = (prompt: string, previous?: string) => answerWithClaude({ owner: 'o', prompt, contextId: previous ? after(previous) : undefined })

    const carried = await ask('Show Semrush keyword rankings', 'Show the top 10 Cyberglossary keywords for October 2026')
    assert.deepEqual(carried.deck.range, { from: '2026-11-01', to: '2026-11-30' }); assert.match(carried.deck.assumption ?? '', /not available for October 2026, so these are for November 2026, the latest month available/)
    assert.deepEqual(carried.deck.context?.filters, [], 'a topic that does not apply is not named as a filter'); assert.equal(JSON.stringify([carried.deck.notice, carried.deck.assumption]).split('cover the whole website').length, 2, 'said once')
    const named = await ask('Show Semrush keyword rankings for October 2026', 'Show the top 10 Cyberglossary keywords for November 2026')
    assert.equal(named.deck.answerKind, 'clarification'); assert.match(named.deck.answer ?? '', /No Semrush estimates are available for October 2026/, 'a month asked for is never replaced')
    const same = await ask('Show Semrush keyword rankings', 'Show the top 10 keywords for November 2026'); assert.doesNotMatch(same.deck.assumption ?? '', /not available/)

    for (const answer of [carried, same]) {
      const text = JSON.stringify([answer.deck.assumption, answer.deck.answer, answer.deck.notice]); assert.doesNotMatch(text, /[Rr]anked by clicks|ranking by impressions|CTR/); assert.match(text, /in the order Semrush supplied them/)
    }
    process.env.SEMRUSH_SNAPSHOT_JSON = JSON.stringify([snapshot('2026-09'), snapshot('2026-11'), snapshot('current')]); const newest = await ask('Show Semrush keyword rankings', 'Show the top 10 keywords for October 2026'); assert.match(newest.deck.assumption ?? '', /not available for October 2026, so these are the latest estimates/, 'the latest data comes before another month')
    const kept = await ask('Show Semrush keyword rankings', 'Show the top 10 keywords for November 2026'); assert.deepEqual(kept.deck.range, { from: '2026-11-01', to: '2026-11-30' }, 'the month under discussion, when it is stored')
    process.env.SEMRUSH_SNAPSHOT_JSON = JSON.stringify([snapshot('current')]); const latest = await ask('Show Semrush keyword rankings', 'Show the top 10 keywords for October 2026')
    assert.match(latest.deck.assumption ?? '', /not available for October 2026, so these are the latest estimates/); assert.equal(latest.deck.answerKind, 'ranking')
    assert.match(intentOf('Show the top 10 keywords').assumption ?? '', /Ranked by clicks/, 'Search Console lists are still described by their order')
    console.log('Semrush period: all checks passed')
  } finally { process.chdir(root); rmSync(empty, { recursive: true, force: true }) }
}
void main().catch(error => { console.error(error); process.exitCode = 1 })
