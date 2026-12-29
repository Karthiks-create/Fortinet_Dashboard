import './no-local-data';
import assert from 'node:assert/strict';
import { countExactPositionOne, semrushPositionOne } from '../lib/ranking-metrics';

const rows = [{ position: 1 }, { position: 1.0 }, { position: 1.4 }, { position: 2 }, { position: undefined }];
assert.equal(countExactPositionOne(rows), 2);
assert.equal(countExactPositionOne([{ position: '1' }, { position: null }, { position: 3 }]), 0);
assert.equal(semrushPositionOne([{ position: 1 }, { position: 3 }]), 1);
assert.equal(semrushPositionOne([]), null);
assert.equal(countExactPositionOne(rows) <= rows.filter(row => typeof row.position === 'number' && row.position > 0 && row.position <= 3).length, true);

console.log(JSON.stringify({ passed: true, exactPositionOne: 2, decimalPositionExcluded: true, aggregateOnlySemrush: 'N/A', top3RemainsCumulative: true }));
