import type { DatasetDescriptor, DatasetRow } from './ai-dataset-store';
import { BrandMatcher } from './brand-matcher';
import { completeList, toRow, type GscRawRow } from './gsc-list';
import { collectPages } from './gsc-report';
import type { ListPlan } from './gsc-rows';

/**
 * All rows of an answer's table in the browser, as far as they can be had without the server preparing them:
 * short tables came with the answer, and complete lists of keywords are put together here from Google's own
 * answers, which the server passes on for the session that asked. Null: the server has to supply the rows.
 */
export type RowSource = Pick<DatasetDescriptor, 'id' | 'totalRows' | 'preview' | 'onDemand'>;
const KEPT = 2; const RETRY_MS = 800;
const lists = new Map<string, Promise<DatasetRow[]>>();

export function rowsInBrowser(dataset: RowSource): Promise<DatasetRow[]> | null {
  if (dataset.preview.length >= dataset.totalRows) return Promise.resolve(dataset.preview);
  if (!dataset.onDemand) return null;
  const known = lists.get(dataset.id); if (known) return known;
  const loading = loadList(dataset.id); lists.set(dataset.id, loading);
  loading.catch(() => { if (lists.get(dataset.id) === loading) lists.delete(dataset.id); });
  // A list can hold a hundred thousand rows, so only the last ones are kept.
  for (const id of lists.keys()) { if (lists.size <= KEPT) break; lists.delete(id); }
  return loading;
}
/** At sign-out nothing of an answer stays in the page. */
export const forgetRows = () => lists.clear();

async function ask<T>(id: string, more: Record<string, string>): Promise<T> {
  const once = async () => { const response = await fetch(`/api/claude/dataset?${new URLSearchParams({ id, ...more })}`); if (!response.ok) throw new Error(`List ${response.status}`); return await response.json() as T; };
  // One interrupted part would lose the whole list, so it is asked for once more.
  return once().catch(async () => { await new Promise(resolve => setTimeout(resolve, RETRY_MS)); return once(); });
}
async function loadList(id: string): Promise<DatasetRow[]> {
  const plan = await ask<ListPlan>(id, { rows: 'plan' });
  const all = async (period: 'current' | 'previous') => (await collectPages(async page => (await ask<{ rows?: GscRawRow[] }>(id, { rows: period, page: String(page) })).rows ?? [], plan.rowLimit, plan.maxPages)).rows.map(toRow);
  const [current, before] = await Promise.all([all('current'), plan.shape.compared ? all('previous') : null]);
  const matcher = new BrandMatcher(plan.brand);
  return completeList(plan.shape, current, before, query => matcher.classify(query));
}
