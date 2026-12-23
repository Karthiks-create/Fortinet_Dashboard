import { readCurrentSnapshot, readSnapshot, type SemrushSnapshot } from './semrush-snapshots';

export type SemrushAiContext = {
  snapshot: SemrushSnapshot;
  aggregate: Record<string, unknown>;
  rankingDistribution: Record<string, number>;
  keywords: Record<string, unknown>[];
  datasets: Record<string, Record<string, unknown>[]>;
};

function numeric(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(String(value ?? '').replaceAll(',', ''));
  return Number.isFinite(parsed) ? parsed : null;
}

export async function loadSemrushAiContext(selection: 'historical' | 'current' = 'historical', period = '2026-11'): Promise<SemrushAiContext | null> {
  const snapshot = selection === 'current' ? await readCurrentSnapshot() : await readSnapshot(period);
  if (!snapshot) return null;
  const aggregate = snapshot.data[0] ?? {};
  const rankingDistribution = Object.fromEntries(
    ['positions_1_3', 'positions_4_10', 'positions_11_20', 'positions_21_30', 'positions_31_40', 'positions_41_50', 'positions_51_60', 'positions_61_70', 'positions_71_80', 'positions_81_90', 'positions_91_100']
      .map(key => [key, numeric(aggregate[key]) ?? 0])
  );
  const datasets = Object.fromEntries((snapshot.datasets ?? []).map(dataset => [dataset.report, dataset.rows]));
  return {
    snapshot,
    aggregate,
    rankingDistribution,
    keywords: snapshot.data.slice(1).filter(row => typeof row.keyword === 'string'),
    datasets,
  };
}

export function semrushContextForPrompt(context: SemrushAiContext): string {
  const { snapshot, aggregate, rankingDistribution, datasets } = context;
  return [
    `AUTHORITATIVE SEMRUSH CONTEXT: ${snapshot.snapshotType} snapshot; reporting period ${snapshot.reportingPeriod ?? 'not supplied'}; retrieved ${snapshot.retrievedAt}; coverage ${snapshot.coverage}.`,
    `Semrush metrics: organic keywords=${aggregate.organic_keywords ?? 'unavailable'}; estimated organic traffic=${aggregate.organic_traffic ?? 'unavailable'}; Semrush Rank=${aggregate.rank ?? 'unavailable'}; organic traffic cost=${aggregate.organic_cost ?? aggregate.organic_traffic_cost ?? 'unavailable'}.`,
    `Ranking distribution is explicitly partial when its distribution_total differs from organic_keywords. Bands: ${JSON.stringify(rankingDistribution)}; distribution_total=${aggregate.distribution_total ?? 'unavailable'}; distribution_gap=${aggregate.distribution_gap ?? 'unavailable'}.`,
    `Available limited datasets: ${Object.entries(datasets).map(([name, rows]) => `${name}=${rows.length} rows`).join(', ') || 'none'}. Do not invent unavailable rows or historical comparisons.`,
  ].join('\n');
}
