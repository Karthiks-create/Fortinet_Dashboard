/**
 * The one place where keywords are counted by position, for Standard Reports and Ask AI.
 *
 * Groups are exclusive: a keyword belongs to exactly one of them, so the groups of a scope add up to
 * its keywords. Search Console gives an average position with decimals: only exactly 1 is Position 1, and
 * 1.4 belongs to positions 2–3. These are classes of average positions, not tracked rankings.
 */
export type RankGroupId = 'p1' | 'p2_3' | 'p4_10' | 'p11_20' | 'p21_50' | 'p51_100' | 'above100';
export type RankGroup = { id: RankGroupId; /** "Positions 4–10" */ label: string; /** "4-10", as used in Ask AI. */ range: string; /** Upper limit; the lower one is the limit of the group before. */ max: number; color: string };
export const RANK_GROUPS: readonly RankGroup[] = [
  { id: 'p1', label: 'Position 1', range: '1', max: 1, color: '#e52b25' },
  { id: 'p2_3', label: 'Positions 2–3', range: '2-3', max: 3, color: '#17796a' },
  { id: 'p4_10', label: 'Positions 4–10', range: '4-10', max: 10, color: '#20cbb9' },
  { id: 'p11_20', label: 'Positions 11–20', range: '11-20', max: 20, color: '#8dd7b9' },
  { id: 'p21_50', label: 'Positions 21–50', range: '21-50', max: 50, color: '#e9b359' },
  { id: 'p51_100', label: 'Positions 51–100', range: '51-100', max: 100, color: '#d39a2c' },
  { id: 'above100', label: 'Positions above 100', range: '>100', max: Infinity, color: '#a0640b' },
];
/** The groups of the key metrics. Rankings beyond position 100 are shown apart, in the distribution only. */
export const TOP_100_GROUPS = RANK_GROUPS.slice(0, 6);
/** For providers that give positions 1 to 3 together. */
export const FIRST_THREE = { label: 'Positions 1–3', color: '#17796a' };
export const POSITION_NOTE = 'Groups of average positions in Search Console, not exact tracked rankings. Position 1 is an average of exactly 1; 1.4, for example, belongs to positions 2–3. Each keyword is counted in one group only.';

/** Index in RANK_GROUPS, or -1 for a ranking that is not available. */
export function rankGroupOf(position: unknown): number {
  if (typeof position !== 'number' || !Number.isFinite(position) || position < 1) return -1;
  return RANK_GROUPS.findIndex(group => position <= group.max);
}

/** `rows` counts every keyword, `groups` those with a position, in the order of RANK_GROUPS. */
export type PositionCounts = { rows: number; groups: number[] };
export const noCounts = (): PositionCounts => ({ rows: 0, groups: RANK_GROUPS.map(() => 0) });
export function addPosition(counts: PositionCounts, position: unknown) { counts.rows += 1; const group = rankGroupOf(position); if (group >= 0) counts.groups[group] += 1; }
export function countPositions(positions: Iterable<unknown>): PositionCounts { const counts = noCounts(); for (const position of positions) addPosition(counts, position); return counts; }

/** Keywords inside a threshold such as "top 10". Overlaps with every smaller threshold, so it is only for questions that name one. */
export const cumulativeCount = (groups: readonly number[], limit: 1 | 3 | 10 | 20 | 50 | 100) => groups.slice(0, RANK_GROUPS.findIndex(group => group.max === limit) + 1).reduce((sum, value) => sum + value, 0);

/**
 * Whether a position lies in a range of whole positions, with the limits of the groups: "4 to 10" is
 * greater than 3 and at most 10, and "1 to 1" is exactly 1. A limit with decimals is taken as it is.
 */
export function withinPositions(position: number | null | undefined, from: number | null | undefined, to: number | null | undefined): boolean {
  if (from == null && to == null) return true;
  if (typeof position !== 'number' || !Number.isFinite(position) || position < 1) return false;
  if (from != null && from > 1 && !(Number.isInteger(from) ? position > from - 1 : position >= from)) return false;
  return to == null || position <= to;
}

/** "4–10", "1", or "1–10 (cumulative)" for a threshold that takes in several groups. */
export function positionRangeText(from: number | null | undefined, to: number | null | undefined): string {
  const start = from == null || from < 1 ? 1 : from; if (to == null) return `${start} and lower`;
  return start === to ? `${to}` : `${start}\u2013${to}${start === 1 ? ' (cumulative)' : ''}`;
}

export type Cumulative = Partial<Record<'top1' | 'top3' | 'top10' | 'top20' | 'top50' | 'top100', number | null>>;
/**
 * Exclusive groups from cumulative counts of the same scope, date and filters. A group needs both of its
 * limits: without one, or when the counts contradict each other, it is null and never guessed.
 */
export function exclusiveFromCumulative(counts: Cumulative): Record<'p1' | 'p1_3' | 'p2_3' | 'p4_10' | 'p11_20' | 'p21_50' | 'p51_100', number | null> {
  const known = (value: number | null | undefined) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
  const between = (inner: number | null | undefined, outer: number | null | undefined) => { const a = known(inner); const b = known(outer); return a === null || b === null || b < a ? null : b - a; };
  return { p1: known(counts.top1), p1_3: known(counts.top3), p2_3: between(counts.top1, counts.top3), p4_10: between(counts.top3, counts.top10), p11_20: between(counts.top10, counts.top20), p21_50: between(counts.top20, counts.top50), p51_100: between(counts.top50, counts.top100) };
}

/**
 * The website-wide groups Semrush states for a domain. Null when one of the parts is missing: the keyword
 * list is a sample, so nothing is calculated from it.
 */
const SEMRUSH_PARTS: [string, string, string[]][] = [
  [FIRST_THREE.label, FIRST_THREE.color, ['1_3']], ['Positions 4–10', '#20cbb9', ['4_10']], ['Positions 11–20', '#8dd7b9', ['11_20']],
  ['Positions 21–50', '#e9b359', ['21_30', '31_40', '41_50']], ['Positions 51–100', '#a0640b', ['51_60', '61_70', '71_80', '81_90', '91_100']],
];
export function semrushGroups(row: Record<string, unknown> | null | undefined): { id: string; label: string; color: string; value: number | null }[] {
  return SEMRUSH_PARTS.map(([label, color, parts]) => {
    const values = parts.map(part => row?.[`positions_${part}`]).map(value => (value === undefined || value === null || value === '' ? NaN : Number(value)));
    return { id: `semrush-positions-${label.match(/\d.*/)![0].replace('–', '-')}`, label, color, value: values.every(Number.isFinite) ? values.reduce((sum, value) => sum + value, 0) : null };
  });
}
