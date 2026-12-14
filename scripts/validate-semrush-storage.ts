import { readCurrentSnapshot, readSnapshot, validateSnapshot } from '../lib/semrush-snapshots';

async function main() {
  const local = await readCurrentSnapshot();
  if (!local) throw new Error('Current local snapshot was not loaded.');
  const envValue = JSON.stringify([local]);
  const envSnapshot = validateSnapshot(JSON.parse(envValue)[0]);
  const historical = await readSnapshot('2026-11');
  if (!historical) throw new Error('November historical snapshot was not loaded.');
  const datasetCounts = Object.fromEntries((historical.datasets ?? []).map(dataset => [dataset.report, dataset.rows.length]));
  console.log(JSON.stringify({
    localSnapshotLoaded: true,
    localType: local.snapshotType,
    localReportingPeriod: local.reportingPeriod,
    envValueValid: envSnapshot.snapshotType === 'current' && envSnapshot.reportingPeriod === null,
    metricsPreserved: local.data[0].organic_keywords === 202985 && local.data[0].distribution_total === 177199,
    historicalReportingPeriod: historical.reportingPeriod,
    historicalMetricsPreserved: historical.data[0].organic_keywords === '219447' || historical.data[0].organic_keywords === 219447,
    keywordRecords: historical.data.filter(row => typeof row.keyword === 'string').length,
    datasetCounts,
  }));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Snapshot validation failed'); process.exitCode = 1; });
