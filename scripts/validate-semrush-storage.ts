/** Reading stored Semrush data: the latest and a historical snapshot, with invented figures. Offline. */
import { OVERVIEW, snapshot } from './semrush-fixture';
import assert from 'node:assert/strict';
import { readCurrentSnapshot, readSnapshot, validateSnapshot } from '../lib/semrush-snapshots';

async function main() {
  const [latest, month] = await Promise.all([readCurrentSnapshot(), readSnapshot('2026-11')]);
  assert(latest && month); assert.equal(latest.snapshotType, 'current'); assert.equal(latest.reportingPeriod, null); assert.equal(month.reportingPeriod, '2026-11'); assert.equal(await readSnapshot('2026-10'), null);
  for (const item of [latest, month]) { assert.equal(String(item.data[0].organic_keywords), OVERVIEW.organic_keywords); assert.equal(item.data.filter(row => typeof row.keyword === 'string').length, 20); assert.deepEqual((item.datasets ?? []).map(dataset => dataset.rows.length), [20, 20, 20]); }
  assert.throws(() => validateSnapshot({ ...snapshot('2026-11'), client: 'other' })); console.log('Stored Semrush data: passed');
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
