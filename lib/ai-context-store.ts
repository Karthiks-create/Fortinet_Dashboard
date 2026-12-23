import { randomUUID } from 'node:crypto';
import type { Evidence } from './ai-evidence';
import type { Range, ToolOutcome } from './gsc-ai-tools';
import type { QueryIntent } from './query-intent';
import type { ResolvedDeck } from './report-types';
import { getDataset, type StoredDataset } from './ai-dataset-store';
import { boundedStore, envNumber, estimateBytes, MB } from './memory-budget';

/**
 * Data already retrieved in an Ask AI conversation, so a follow-up question can
 * be answered from it without fetching the same GSC data again.
 *
 * - Bound to the session owner that created it; another owner gets nothing.
 * - In memory, limited by lifetime (CONTEXT_TTL_MINUTES) and size (CONTEXT_STORE_MAX_MB).
 * - Holds the compact summaries Claude already saw, the evidence registry (so
 *   cite keys stay valid) and the tool outcomes (for KPI cards, charts, tables).
 * - Refers to datasets by id: the rows exist once, in the dataset store. When a
 *   dataset has gone, the follow-up keeps the period and filters and retrieves the data again.
 */
export type ConversationContext = {
  id: string; owner: string; created: number; expires: number; prompt: string; range: Range;
  outcomes: ToolOutcome[]; evidence: Evidence[]; summaries: { tool: string; summary: Record<string, unknown> }[];
  /** How the question was interpreted, so a follow-up can keep its filters; the primary-retrieval key, so unchanged data is reused. */
  intent?: QueryIntent | null; primaryKey?: string;
  /** The answer as shown, for exports of exactly what the user saw. */
  deck?: ResolvedDeck;
};
export type StoredContext = Omit<ConversationContext, 'outcomes'> & { outcomes: (Omit<ToolOutcome, 'datasets'> & { datasetIds: string[] })[] };

export const contextTtlMs = () => envNumber('CONTEXT_TTL_MINUTES', 30, 1, 720) * 60_000;
const store = () => boundedStore<StoredContext>('contexts', { maxBytes: () => envNumber('CONTEXT_STORE_MAX_MB', 64, 1, 2048) * MB, maxEntries: 1000, ttlMs: contextTtlMs });

export function saveContext(input: Omit<ConversationContext, 'id' | 'created' | 'expires'>, now = Date.now()): string {
  const id = randomUUID();
  const context: StoredContext = { ...input, id, created: now, expires: now + contextTtlMs(), outcomes: input.outcomes.map(({ datasets, ...outcome }) => ({ ...outcome, datasetIds: datasets.map(dataset => dataset.id) })) };
  store().set(id, context, estimateBytes(context), { now });
  return id;
}

export function loadContext(id: unknown, owner: string, now = Date.now()): ConversationContext | null {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const context = store().get(id, { now });
  if (!context || context.owner !== owner) return null;
  const outcomes: ToolOutcome[] = [];
  for (const { datasetIds, ...outcome } of context.outcomes) {
    const datasets = datasetIds.map(datasetId => getDataset(datasetId, owner, { extend: true }));
    if (datasets.some(dataset => !dataset)) return { ...context, outcomes: [], primaryKey: undefined };
    outcomes.push({ ...outcome, datasets: datasets as StoredDataset[] } as ToolOutcome);
  }
  return { ...context, outcomes };
}

/** The stored form (datasets by id), for shared storage. */
export function contextRecord(id: string, owner: string): StoredContext | null {
  const context = store().get(id);
  return context && context.owner === owner ? context : null;
}
export function putContextRecord(context: StoredContext) { store().set(context.id, context, estimateBytes(context)); }

export const deleteContextsOf = (owner: string) => store().deleteWhere(context => context.owner === owner);
export function clearContextsForTests() { store().clear(); }
