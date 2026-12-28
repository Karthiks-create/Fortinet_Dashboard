/**
 * Counts the rows of a Search Console answer by position without turning them into objects. The lists behind
 * a ranking hold up to 25,000 rows per answer, and most of them are only counted.
 *
 * Works on Google's compact JSON. Quotes inside a keyword are escaped there (\"), so the markers below cannot
 * occur in one. Anything unexpected gives null, and the caller reads the answer the usual way.
 */
/** Rows with a position, by group: 1–3, 4–10, 11–20, 21–50, 51–100, over 100. */
export type PositionCounts = { rows: number; groups: number[]; first: number };

const LIMITS = [3, 10, 20, 50, 100];
export function countPositions(positions: Iterable<number>): PositionCounts {
  const counts: PositionCounts = { rows: 0, groups: [0, 0, 0, 0, 0, 0], first: 0 };
  for (const position of positions) add(counts, position);
  return counts;
}
function add(counts: PositionCounts, position: number) {
  counts.rows += 1; if (!(position > 0)) return;
  let group = 0; while (group < 5 && position > LIMITS[group]) group += 1;
  counts.groups[group] += 1; if (position === 1) counts.first += 1;
}

const ROW = '{"keys":['; const POSITION = ',"position":';
export function scanPositions(bytes: Uint8Array): PositionCounts | null {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const counts: PositionCounts = { rows: 0, groups: [0, 0, 0, 0, 0, 0], first: 0 };
  for (let at = text.indexOf(POSITION); at >= 0; at = text.indexOf(POSITION, at)) {
    at += POSITION.length; const end = text.indexOf('}', at); const position = end < 0 ? NaN : Number(text.slice(at, end));
    if (!Number.isFinite(position)) return null;
    add(counts, position);
  }
  let rows = 0; for (let at = text.indexOf(ROW); at >= 0; at = text.indexOf(ROW, at + ROW.length)) rows += 1;
  // An answer without rows says so by leaving them out.
  return rows === counts.rows && (rows > 0 || !text.includes('"rows"')) ? counts : null;
}
export function addCounts(all: readonly PositionCounts[]): PositionCounts {
  return { rows: all.reduce((sum, item) => sum + item.rows, 0), groups: [0, 1, 2, 3, 4, 5].map(group => all.reduce((sum, item) => sum + item.groups[group], 0)), first: all.reduce((sum, item) => sum + item.first, 0) };
}
