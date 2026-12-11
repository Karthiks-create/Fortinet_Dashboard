import type { ResolvedDeck, ResolvedSlide } from '@/lib/report-types';

export type { ResolvedDeck, ResolvedSlide };

export const CHART_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-6)',
  'var(--chart-7)',
  'var(--chart-8)',
];

/** Hex equivalents, for PPTX export where CSS variables don't exist. */
export const CHART_HEX = [
  '1AA179', '3366E8', 'D6453D', '8A57CF',
  'B87D0E', '0F93B8', 'C0407A', '6F8B35',
];
