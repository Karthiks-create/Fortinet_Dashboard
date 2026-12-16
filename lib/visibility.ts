export const visibilityOptions = [
  'KPI Cards',
  'Line Charts',
  'Bar Charts',
  'Area Charts',
  'Pie Charts',
  'Donut Charts',
  'Tables',
  'Insights',
] as const;

export type VisibilityOption = typeof visibilityOptions[number];
export type TimelineChart = 'Line Chart' | 'Bar Chart' | 'Area Chart';
export type DistributionChart = 'Horizontal Bar Chart' | 'Vertical Bar Chart' | 'Doughnut Chart' | 'Pie Chart';

export function isEverythingSelected(selected: readonly VisibilityOption[]) {
  return visibilityOptions.every(option => selected.includes(option));
}

export function toggleVisibility(selected: readonly VisibilityOption[], option: VisibilityOption): VisibilityOption[] {
  const next = selected.includes(option)
    ? selected.filter(item => item !== option)
    : [...selected, option];
  return visibilityOptions.filter(item => next.includes(item));
}

export function selectEverything(): VisibilityOption[] {
  return [...visibilityOptions];
}

export function selectedTimelineCharts(selected: readonly VisibilityOption[]): TimelineChart[] {
  return [
    selected.includes('Line Charts') ? 'Line Chart' : null,
    selected.includes('Bar Charts') ? 'Bar Chart' : null,
    selected.includes('Area Charts') ? 'Area Chart' : null,
  ].filter((value): value is TimelineChart => value !== null);
}

export function selectedDistributionCharts(selected: readonly VisibilityOption[], keywords: boolean): DistributionChart[] {
  if (!keywords) return [];
  return [
    selected.includes('Bar Charts') ? 'Horizontal Bar Chart' : null,
    selected.includes('Bar Charts') ? 'Vertical Bar Chart' : null,
    selected.includes('Pie Charts') ? 'Pie Chart' : null,
    selected.includes('Donut Charts') ? 'Doughnut Chart' : null,
  ].filter((value): value is DistributionChart => value !== null);
}
