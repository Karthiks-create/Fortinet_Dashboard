/**
 * Limits and gaps found while a report is prepared: lists cut at the request limit, sampling, privacy
 * thresholds, sessions without a landing page, a provider that did not answer. They are written to the
 * server log for whoever maintains the dashboard. A reader gets a short neutral note, and only where a
 * figure or a table is affected.
 *
 * Only names, counts and percentages belong here: never keywords, addresses or credentials.
 */
export function logDataQuality(report: string, findings: readonly string[]) {
  if (findings.length) console.info(`[data-quality] ${report}: ${findings.join('; ')}`);
}
