import { categoryRule } from '../categories';
import type { Ga4PageRule } from './reports';

/** The page rule of topics or sections for GA4, which records the path without the host. Used by the Organic Traffic report and by Ask AI, so both count the same sessions. */
export function ga4PageRule(categories: Parameters<typeof categoryRule>[0], label: string): Ga4PageRule {
  const onPath = (pattern: string) => pattern.replace(/^\(\?i\)/, '').replaceAll('^https?://[^/?#]+/', '^/');
  const rule = categoryRule(categories, 'pages'); return { label, include: onPath(rule.include), ...(rule.exclude ? { exclude: onPath(rule.exclude) } : {}) };
}
