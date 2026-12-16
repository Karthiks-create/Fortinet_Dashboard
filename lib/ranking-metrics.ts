export type PositionRow = { position?: unknown };

/** Counts only an unrounded numeric average position exactly equal to 1. */
export function countExactPositionOne(rows: readonly PositionRow[]) {
  return rows.reduce((count, row) => count + (typeof row.position === 'number' && Number.isFinite(row.position) && row.position === 1 ? 1 : 0), 0);
}

export function semrushPositionOne(rows: readonly PositionRow[]) {
  return rows.length ? countExactPositionOne(rows) : null;
}
