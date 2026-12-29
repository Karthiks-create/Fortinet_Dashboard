import './semrush-fixture';
import assert from 'node:assert/strict';
import { assistantSources, chartableMetrics, trendStatus } from '../lib/assistant';
import { loadSemrushAiContext } from '../lib/semrush-ai-context';
import { buildSemrushDeck } from '../lib/source-aware-deck';

async function main() {
  assert.deepEqual(assistantSources(['GSC'], 'Compare GSC and Semrush traffic'), ['GSC', 'Semrush']);
  assert.deepEqual(assistantSources(['Semrush'], 'show ranking keywords'), ['Semrush']);
  assert.deepEqual(assistantSources([], 'show search performance'), ['GSC']);

  const single = [{ period: 'latest', metric: 42 }];
  assert.equal(trendStatus(['metric'], single), 'single-snapshot');
  assert.equal(trendStatus(['metric'], []), 'empty');
  assert.deepEqual(chartableMetrics(['missing', 'metric'], single), ['metric']);
  assert.equal(trendStatus(['metric'], [{ period: '2026-11-01', metric: 10 }, { period: '2026-11-02', metric: 12 }]), 'ready');

  const context = await loadSemrushAiContext('current');
  if (!context) throw new Error('Current Semrush snapshot was not loaded.');
  const current = await buildSemrushDeck('Show current organic traffic and keywords', context, false, undefined, false);
  assert.equal(current.slides.some(slide => slide.type === 'trend_chart'), false, 'Current snapshots must not become artificial trends.');
  assert.match(current.notice ?? '', /No trend is shown/);

  const combined = await buildSemrushDeck('Compare GSC and Semrush traffic', context, true, {
    report: {
      totals: { clicks: 10, impressions: 100, ctr: 0.1, position: 5 },
      trend: [
        { date: '2026-11-01', clicks: 10, impressions: 100, ctr: 0.1, position: 5 },
        { date: '2026-11-02', clicks: 12, impressions: 120, ctr: 0.1, position: 4 },
      ],
      fetchedAt: '2026-12-12T00:00:00.000Z',
    },
    previous: null,
  }, false);
  const trend = combined.slides.find(slide => slide.type === 'trend_chart');
  assert.ok(trend && trend.type === 'trend_chart');
  assert.deepEqual(trend.metrics, ['gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position']);

  console.log(JSON.stringify({ passed: true, currentSnapshotHasNoArtificialTrend: true, combinedTrendUsesGscOnly: true }));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Assistant experience test failed'); process.exitCode = 1; });
