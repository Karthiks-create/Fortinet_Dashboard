import { approvedPrimaryKeywords } from './client-config';

/**
 * Switches for each data provider. Everything is off unless it is turned on explicitly.
 *
 * Showing data in the dashboard and sending it to an AI provider are separate permissions:
 * neither implies the other, and AI_CLIENT_DATA_AUTHORIZED covers Search Console only.
 * Semrush: its terms do not allow its data as input for AI models. SEMRUSH_AI_ACCESS_AUTHORIZED stays off
 * until Semrush has agreed in writing; answers with Semrush figures are written by code.
 */
const on = (name: string) => process.env[name]?.trim() === 'true';
const set = (...names: string[]) => names.every(name => Boolean(process.env[name]?.trim()));

export const ga4Configured = () => set('GA4_CLIENT_ID', 'GA4_CLIENT_SECRET', 'GA4_REFRESH_TOKEN', 'GA4_PROPERTY_ID');
export const ga4ReportsEnabled = () => on('GA4_REPORTS_ENABLED') && ga4Configured();

/** Made-up figures for testing the Ahrefs reports. Never on hosted deployments. */
export const ahrefsSynthetic = () => on('AHREFS_SYNTHETIC_DATA') && !process.env.VERCEL;
/** Real Ahrefs data: only after Ahrefs has confirmed that it may be shown to the client. */
export const ahrefsDisplayAuthorized = () => on('AHREFS_REPORTS_ENABLED') && on('AHREFS_DISPLAY_AUTHORIZED');
export const ahrefsReportsEnabled = () => ahrefsSynthetic() || ahrefsDisplayAuthorized();
export const ahrefsFreeRequestsEnabled = () => on('AHREFS_LIVE_REQUESTS_ENABLED') && set('AHREFS_API_KEY');
export const ahrefsPaidRequestsEnabled = () => on('AHREFS_PAID_REQUESTS_ENABLED') && on('AHREFS_PAID_REQUESTS_AUTHORIZED') && set('AHREFS_API_KEY');

export const semrushAiAuthorized = () => on('SEMRUSH_AI_ACCESS_AUTHORIZED');
export class SemrushAiError extends Error { constructor() { super('Semrush data may not be sent to an AI provider.'); this.name = 'SemrushAiError'; } }
const NAMES_SEMRUSH = /semrush/i;
/** Earlier messages can repeat Semrush figures in any wording, so a conversation that names Semrush is not sent at all. */
export const conversationForAi = <T extends { content?: string }>(messages: readonly T[]): T[] => (!semrushAiAuthorized() && messages.some(item => NAMES_SEMRUSH.test(item.content ?? '')) ? [] : [...messages]);
/** Last check before anything leaves for an AI provider: Semrush results are recognised by their field and tool names. */
export function assertNoSemrushData(messages: unknown) { if (!semrushAiAuthorized() && /semrush_(?!snapshot\b)[a-z]|\\*"tool\\*":\\*"semrush_snapshot|Semrush \(third-party estimates\)/.test(JSON.stringify(messages))) throw new SemrushAiError(); }

export type Provider = 'ga4' | 'ahrefs';
export class ProviderAccessError extends Error {
  constructor(readonly provider: Provider) { super(`${provider === 'ga4' ? 'Google Analytics' : 'Ahrefs'} data may not be used by Ask AI.`); this.name = 'ProviderAccessError'; }
}
export const aiAccessAuthorized = (provider: Provider) => on(provider === 'ga4' ? 'GA4_AI_ACCESS_AUTHORIZED' : 'AHREFS_AI_ACCESS_AUTHORIZED');
/** Called before any query on behalf of an AI model, so that no data is even retrieved without permission. */
export function assertAiAccess(provider: Provider) { if (!aiAccessAuthorized(provider)) throw new ProviderAccessError(provider); }

const hasPrimaryKeywords = () => { try { return approvedPrimaryKeywords() !== null; } catch { return false; } };
/** What the browser needs to know: which sources have reports, and whether Ahrefs shows invented figures. No settings or values. */
export type ProviderAvailability = { ga4: boolean; ahrefs: boolean; ahrefsPreview?: boolean; /** Free Rank Tracker positions can be retrieved. */ ahrefsLive?: boolean; /** An approved list of primary keywords exists. */ primaryKeywords?: boolean };
export const providerAvailability = (): ProviderAvailability => ({ ga4: ga4ReportsEnabled(), ahrefs: ahrefsReportsEnabled(), ahrefsPreview: ahrefsSynthetic(), ahrefsLive: ahrefsDisplayAuthorized() && !ahrefsSynthetic() && ahrefsFreeRequestsEnabled(), primaryKeywords: hasPrimaryKeywords() });
