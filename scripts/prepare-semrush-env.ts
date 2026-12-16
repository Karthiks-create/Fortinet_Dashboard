import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { availableSnapshotPeriods, readCurrentSnapshot, readSnapshot, validateSnapshot, type SemrushSnapshot } from '../lib/semrush-snapshots';

async function main() {
  const periods = await availableSnapshotPeriods();
  const historical = (await Promise.all(periods.map(period => readSnapshot(period)))).filter((snapshot): snapshot is SemrushSnapshot => Boolean(snapshot));
  const current = await readCurrentSnapshot();
  const snapshots = [...historical, ...(current ? [current] : [])].map(snapshot => validateSnapshot(snapshot));
  if (!snapshots.length) throw new Error('No Semrush snapshots are available.');
  const serialized = Buffer.from(JSON.stringify(snapshots), 'utf8');
  const compressed = gzipSync(serialized);
  const target = path.join(process.cwd(), 'data', 'imports', 'semrush', 'SEMRUSH_SNAPSHOT_JSON_GZIP_B64.txt');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${compressed.toString('base64')}\n`, 'utf8');
  console.log(JSON.stringify({
    prepared: true,
    snapshots: snapshots.length,
    historicalPeriods: snapshots.filter(snapshot => snapshot.snapshotType === 'historical').map(snapshot => snapshot.reportingPeriod),
    currentSnapshots: snapshots.filter(snapshot => snapshot.snapshotType === 'current').length,
    rawBytes: serialized.byteLength,
    compressedBytes: compressed.byteLength,
    base64Chars: compressed.toString('base64').length,
    sha256: createHash('sha256').update(serialized).digest('hex'),
    target,
  }));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Unable to prepare Semrush environment value'); process.exitCode = 1; });
