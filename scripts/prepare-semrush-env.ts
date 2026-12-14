import fs from 'node:fs/promises';
import path from 'node:path';
import { readCurrentSnapshot, readSnapshot, validateSnapshot } from '../lib/semrush-snapshots';

async function main() {
  const snapshots = (await Promise.all([readSnapshot('2026-11'), readCurrentSnapshot()])).filter(Boolean).map(snapshot => validateSnapshot(snapshot));
  if (!snapshots.length) throw new Error('No Semrush snapshots are available.');
  const target = path.join(process.cwd(), 'data', 'imports', 'semrush', 'SEMRUSH_SNAPSHOT_JSON.txt');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(snapshots)}\n`, 'utf8');
  console.log(JSON.stringify({ prepared: true, snapshots: snapshots.length, target }));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Unable to prepare Semrush environment value'); process.exitCode = 1; });
