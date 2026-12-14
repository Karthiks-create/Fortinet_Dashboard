export type MetricSelectionState = { selectedId: string | null; hiddenIds: string[] };

export function reconcileMetricSelection(metricIds: string[], selectedId: string | null, hiddenIds: string[], fallbackIds: string[] = []): MetricSelectionState {
  const valid = new Set(metricIds);
  const selected = selectedId && valid.has(selectedId) ? selectedId : null;
  return { selectedId: selected, hiddenIds: hiddenIds.filter(id => valid.has(id)) };
}

export function validFallbackIds(metricIds: string[], preferredIds: string[]): string[] {
  const valid = new Set(metricIds);
  return preferredIds.filter(id => valid.has(id));
}
