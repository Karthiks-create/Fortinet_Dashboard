import type { AhrefsData, Device, Purchased, RankRow } from './datasets';

/** Invented data for testing the Ahrefs reports. Nothing here comes from Ahrefs or describes a real website. */
const SITE = 'https://www.example.com'; const TOPICS = ['sase', 'sd-wan', 'ztna', 'firewall', 'siem', 'vpn', 'casb', 'cloud-security'];
const DATES = ['2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-22'];
const MONTHS = Array.from({ length: 24 }, (_, index) => new Date(Date.UTC(2025, index, 1)).toISOString().slice(0, 10));
const mix = (a: number, b: number) => ((a * 73 + b * 151 + a * b * 7) % 97) / 97;

function rows(step: number, device: Device): RankRow[] {
  return Array.from({ length: 120 }, (_, index) => {
    const topic = TOPICS[index % TOPICS.length]; const keyword = `sample ${topic.replace('-', ' ')} keyword ${index + 1}`; const start = mix(index, 3); const shift = Math.round((mix(index, step) - 0.55) * 5) + (device === 'mobile' ? 1 : 0);
    const volume = 100 + Math.round(mix(index, 9) * 5000); const base = { keyword, volume, tags: index % 10 === 0 ? ['Primary'] : [], aiOverview: start < 0.8, measured: step ? new Date(Date.parse(DATES[step]) - 2 * 86_400_000).toISOString().slice(0, 10) : null };
    if (step === 0 || start > 0.93 || (index % 29 === 5 && step === DATES.length - 1)) return { ...base, position: null, kind: null, url: null, traffic: 0 };
    const limit = 0.3 + step * 0.025; const answer = start < limit; const position = Math.max(1, Math.round(answer ? start * 6 : (start - limit) * 45) - shift);
    return { ...base, position, kind: answer ? 'ai_overview' : index % 37 === 0 ? 'image' : 'organic', url: `${SITE}/${index % 3 === 0 ? 'products' : 'resources/cyberglossary'}/${topic}-${index + 1}`, traffic: Math.round(volume / (position + 2)) };
  });
}
const paid = (endpoint: string, country: string, date: string | null, data: Record<string, unknown>, dateCompared: string | null = null): Purchased => ({ endpoint, params: {}, country, date, dateCompared, retrievedAt: '2026-12-23T00:00:00Z', data });

let built: AhrefsData | null = null;
export function syntheticData(): AhrefsData {
  return built ??= {
    synthetic: true,
    snapshots: DATES.flatMap((date, step) => (['desktop', 'mobile'] as const).map(device => ({ date, device, rows: rows(step, device) }))),
    shares: DATES.flatMap((date, step) => (['desktop', 'mobile'] as const).map(device => {
      const own = { competitor: 'www.example.com', aiOverviews: step && 40 + step * 4, snippets: step && 3, top3: step && 58, top10: step && 80, notRanked: 9, shareOfVoice: step && 4 + step / 2, shareOfValue: step && 5, averagePosition: step ? 4.2 : null, visits: step && 9000 + step * 100 };
      const rival = { competitor: 'competitor.example', aiOverviews: step && 34, snippets: step && 5, top3: step && 30, top10: step && 52, notRanked: 31, shareOfVoice: step && 2.5, shareOfValue: step && 2, averagePosition: step ? 9.1 : null, visits: step && 5000 };
      return { date, device, rows: [own, rival], retrievedAt: '2026-12-23T00:00:00Z', domains: [['encyclopedia.example', 15.5], ['example.com', own.shareOfVoice], ['competitor.example', 2.5]].map(([domain, shareOfVoice]) => ({ domain: String(domain), shareOfVoice: Number(shareOfVoice), visits: Number(shareOfVoice) * 2000, keywords: 60 })), keywords: [['sample sase keyword 1', 'ai_overview', 2, 5], ['sample ztna keyword 3', 'organic', 8, 3], ['sample vpn keyword 6', 'ai_overview', 3, null]].map(([keyword, kind, position, own]) => ({ keyword: String(keyword), volume: 900, own: { position: own as number | null, kind: own === null ? null : 'organic', url: own === null ? null : `${SITE}/products/sample` }, rival: { name: 'competitor.example', position: Number(position), kind: String(kind), url: 'https://competitor.example/page' } })) };
    })),
    purchased: [
      paid('/site-explorer/metrics-history', 'United States', null, { metrics: MONTHS.map((date, index) => ({ date, org_traffic: 90_000 + index * 1500 + Math.round(mix(index, 2) * 9000) })) }),
      paid('/site-explorer/keywords-history', 'United States', null, { keywords: MONTHS.map((date, index) => ({ date, top3: 900 + index * 6, top4_10: 1500 + index * 9, top11_20: 2100, top21_50: index < 9 ? 6200 : 2400, top51_plus: index < 9 ? 5200 : 900 })) }),
      paid('/site-explorer/refdomains-history', 'Worldwide', null, { refdomains: MONTHS.map((date, index) => ({ date, refdomains: 4000 + index * 35 })) }),
      paid('/site-explorer/domain-rating-history', 'Worldwide', null, { domain_ratings: MONTHS.map((date, index) => ({ date, domain_rating: 70 + Math.floor(index / 6) })) }),
      paid('/site-explorer/backlinks-stats', 'Worldwide', '2026-12-22', { metrics: { live: 152_000, all_time: 410_000, live_refdomains: 4810, all_time_refdomains: 9100 } }),
      paid('/site-explorer/organic-keywords', 'United States', '2026-11-30', { keywords: Array.from({ length: 10 }, (_, index) => ({ keyword: `sample discovered keyword ${index + 1}`, best_position: index + 1, best_position_prev: index === 4 ? null : index + 2, best_position_url: `${SITE}/products/sample-${index + 1}`, volume: 9000 - index * 700, sum_traffic: 3000 - index * 250 })) }, '2026-10-31'),
      paid('/site-explorer/top-pages', 'United States', '2026-11-30', { pages: Array.from({ length: 10 }, (_, index) => ({ url: `${SITE}/products/sample-${index + 1}`, sum_traffic: 8000 - index * 600, sum_traffic_prev: 7600 - index * 500, keywords: 420 - index * 20, top_keyword: `sample discovered keyword ${index + 1}`, top_keyword_best_position: index + 1 })) }, '2026-10-31'),
      paid('/site-explorer/organic-competitors', 'United States', '2026-11-30', { competitors: ['competitor.example', 'rival.example'].map((competitor_domain, index) => ({ competitor_domain, keywords_common: 900 - index * 300, keywords_competitor: 5200 - index * 900, share: 0.12, domain_rating: 80 - index })) }),
      paid('/site-explorer/metrics-by-country', 'Worldwide', '2026-11-30', { metrics: [['US', 120_000], ['GB', 31_000], ['IN', 28_000]].map(([country, org_traffic]) => ({ country, org_traffic, org_keywords: Number(org_traffic) / 10, org_keywords_1_3: Number(org_traffic) / 100 })) }),
      paid('/site-explorer/refdomains', 'Worldwide', null, { refdomains: Array.from({ length: 10 }, (_, index) => ({ domain: `site-${index + 1}.example`, domain_rating: 95 - index, links_to_target: 40 - index, dofollow_links: 20 - index, first_seen: '2024-03-01T00:00:00Z' })) }),
      paid('/site-explorer/all-backlinks', 'Worldwide', null, { backlinks: Array.from({ length: 10 }, (_, index) => ({ url_from: `https://site-${index + 1}.example/post`, url_to: `${SITE}/products/sample-${index + 1}`, anchor: `sample anchor ${index + 1}`, domain_rating_source: 80 - index, is_dofollow: index % 2 === 0, is_new: index % 3 !== 0, is_lost: index % 3 === 0, first_seen_link: '2026-11-05T00:00:00Z' })) }),
      paid('/site-explorer/broken-backlinks', 'Worldwide', null, { backlinks: Array.from({ length: 10 }, (_, index) => ({ url_from: `https://site-${index + 1}.example/old`, url_to: `${SITE}/gone-${index + 1}`, domain_rating_source: 85 - index, http_code_target: 404 })) }),
      paid('/site-explorer/anchors', 'Worldwide', null, { anchors: Array.from({ length: 10 }, (_, index) => ({ anchor: `sample anchor ${index + 1}`, links_to_target: 900 - index * 60, refdomains: 210 - index * 15 })) }),
      paid('/site-explorer/crawled-pages', 'Worldwide', null, { pages: Array.from({ length: 12 }, (_, index) => ({ url: `${SITE}/resources/articles/sample-${index + 1}`, title: `Sample article ${index + 1}`, first_seen: `2026-${index < 6 ? '11' : '12'}-${String(index + 5).padStart(2, '0')}T00:00:00Z`, publish_date: index % 2 ? null : '2026-10-28T00:00:00Z', page_type: 'article' })) }),
      paid('/site-explorer/ai-responses-count', 'Worldwide', '2026-12-22', { ai_responses_count: Object.fromEntries([['google_ai_overviews', 5200, 700], ['google_ai_mode', 3100, 520], ['chatgpt', 1400, 330], ['gemini', 900, 210], ['perplexity', 1100, 280], ['copilot', 600, 150], ['grok', 90, 40]].map(([name, citations, pages]) => [name, { citations, pages }])) }),
    ],
  };
}
