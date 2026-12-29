import { ahrefsFree, AhrefsError } from './client';
import { toShareRow, type Competition, type Device, type RivalKeyword } from './datasets';
import { ahrefsProject, keywordRows, reuseMeasurement } from './rankings';

/**
 * Competitors for the tracked keywords, from Rank Tracker (free): the competitors set up in the Ahrefs
 * project, the websites with the largest share of voice, and the keywords for which a competitor is placed.
 * Share of voice here is a share of estimated Google visits. It says nothing about answers of AI assistants.
 */
const STATS = 'competitor,share_of_voice,share_of_traffic_value,average_position,traffic,pos_1_3,pos_4_10,pos_no_rank,ai_overview_count,featured_snippet_count';
const text = (value: unknown) => typeof value === 'string' && value ? value : null; const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const host = (value: unknown) => String(value ?? '').replace(/^(?:https?:\/\/)?(?:www\.)?/, '').replace(/\/.*$/, '').toLowerCase();

export async function retrieveCompetition(device: Device, date: string): Promise<Competition> {
  const common = { project_id: ahrefsProject(), device, date };
  const stats = (await ahrefsFree('/rank-tracker/competitors-stats', { ...common, select: STATS }) as Record<string, Record<string, unknown>[]> | null)?.['competitors-metrics'];
  if (!Array.isArray(stats) || !stats.length) throw new AhrefsError('incomplete', 'Ahrefs returned an unexpected answer.', 'no competitor figures');
  const domains = (await ahrefsFree('/rank-tracker/competitors-domains', { ...common, select: 'domain,share_of_voice,traffic,keywords', order_by: 'share_of_voice:desc', limit: 20 }) as Record<string, Record<string, unknown>[]> | null)?.['competitors-domains'];
  if (!Array.isArray(domains)) throw new AhrefsError('incomplete', 'Ahrefs returned an unexpected answer.', 'no list of websites');
  const rows = stats.map(toShareRow); const [own, ...rivals] = rows.map(row => host(row.competitor)); const keywords: RivalKeyword[] = [];
  if (rivals.length) for (const raw of await keywordRows('/rank-tracker/competitors-overview', 'keyword,volume,competitors_list', device, date)) {
    // The list of a keyword has the website first and then the competitors, in the order of the project.
    const places = Array.isArray(raw.competitors_list) ? raw.competitors_list as Record<string, unknown>[] : []; if (places.length !== rows.length) throw new AhrefsError('incomplete', 'Ahrefs returned an unexpected answer.', 'competitors per keyword');
    if (places.some((place, index) => place.url && !host(place.url).endsWith([own, ...rivals][index]))) throw new AhrefsError('incomplete', 'Ahrefs returned an unexpected answer.', 'order of competitors');
    const mine = places[0]; const ownPlace = { position: num(mine.position), kind: text(mine.best_position_kind), url: text(mine.url) };
    places.slice(1).forEach((place, index) => { const position = num(place.position); if (position !== null) keywords.push({ keyword: String(raw.keyword), volume: num(raw.volume), own: ownPlace, rival: { name: rows[index + 1].competitor, position, kind: text(place.best_position_kind) ?? 'organic', url: text(place.url) } }); });
  }
  return { date, device, rows, domains: domains.map(row => ({ domain: String(row.domain), shareOfVoice: num(row.share_of_voice), visits: num(row.traffic), keywords: num(row.keywords) })), keywords, retrievedAt: new Date().toISOString(), live: true };
}
export const liveCompetition = (device: Device, date: string, refresh = false): Promise<Competition> => reuseMeasurement('competition', device, date, refresh, () => retrieveCompetition(device, date));
