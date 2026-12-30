import { addPosition, noCounts, type PositionCounts } from './ranking-metrics';

/**
 * Counts the rows of a Search Console answer by position without turning them into objects. The lists behind
 * a ranking hold up to 25,000 rows per answer, and most of them are only counted.
 *
 * Works on Google's compact JSON. Quotes inside a keyword are escaped there (\"), so the markers below cannot
 * occur in one. Anything unexpected gives null, and the caller reads the answer the usual way.
 */
const ROW = '{"keys":['; const POSITION = ',"position":';
export function scanPositions(bytes: Uint8Array): PositionCounts | null {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const counts = noCounts();
  for (let at = text.indexOf(POSITION); at >= 0; at = text.indexOf(POSITION, at)) {
    at += POSITION.length; const end = text.indexOf('}', at); const position = end < 0 ? NaN : Number(text.slice(at, end));
    if (!Number.isFinite(position)) return null;
    addPosition(counts, position);
  }
  let rows = 0; for (let at = text.indexOf(ROW); at >= 0; at = text.indexOf(ROW, at + ROW.length)) rows += 1;
  // An answer without rows says so by leaving them out.
  return rows === counts.rows && (rows > 0 || !text.includes('"rows"')) ? counts : null;
}
export function addCounts(all: readonly PositionCounts[]): PositionCounts {
  return { rows: all.reduce((sum, item) => sum + item.rows, 0), groups: noCounts().groups.map((_, group) => all.reduce((sum, item) => sum + item.groups[group], 0)) };
}
