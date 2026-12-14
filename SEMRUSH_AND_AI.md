# Semrush snapshots and AI routing

The dashboard reads live GSC data from `/api/gsc`. Semrush is manual and snapshot based; the dashboard never calls Semrush during startup, filtering, chart changes, or exports. Valid snapshots belong in `data/fortinet/semrush/` and are server-only.

Run `npm run semrush:plan` to inspect the configured domain, database, requested months, cached periods and estimated units. `npm run semrush:status` lists validated local snapshots. `npm run semrush:prepare-env` regenerates the ignored Vercel snapshot bundle. The coverage retrieval command is metered and must not be rerun without explicit review.

AI uses `AI_PRIMARY_PROVIDER=gemini` and `AI_FALLBACK_PROVIDER=groq`. Gemini is attempted first. Quota, timeout, temporary HTTP failures and invalid structured output can invoke Groq. Safety refusals do not trigger fallback. Groq uses the OpenAI-compatible API and `GROQ_MODEL`; no provider selection is exposed in the browser.

Local commands:

```powershell
npm run dev
npm run semrush:plan
npm run semrush:status
npx tsc --noEmit --incremental false --pretty false
npm run build
```

Authenticated MCP discovery is verified. The account exposes organic research, domain overview, competitor, backlink, projects and Site Audit catalogs. AI Visibility/AIO-specific reports were not exposed by the authenticated account, and Position Tracking requires a configured campaign. Traffic Trends reports are unavailable for this account. The November snapshot contains the genuine aggregate and limited keyword data plus recovered aggregate coverage datasets for competitors, subdomains and organic landing pages.

The previous authorized request used `display_limit: 2`, `display_offset: 1`, `display_sort: date_desc` and returned no locally parseable rows. It was not repeated. The corrected request is a one-line November-oriented page using `display_limit: 1`, `display_offset: 1`, `display_sort: date_desc`, the same `target`/`database`, and export columns `rank`, `organic_keywords`, `organic_traffic`, `organic_traffic_cost`, and `date`; expected cost is 10 units if one line is returned. Retrieval now writes a sanitized diagnostic exchange under `data/fortinet/semrush/diagnostics/` and records request parameters, response shape, returned dates, row count and errors without credentials. No snapshot is written unless the returned date validates against the requested month.

Coverage retrieval was attempted once after schema discovery. Three reports returned valid data and were recovered from sanitized diagnostics: `domain_organic_organic` (20 rows, 4000 units), `domain_organic_subdomains` (20 rows, 1000 units), and `resource_organic_unique` (20 rows, 1000 units). The subsequent `domain_domains` request failed with an internal parameter error and no usage field; it was not retried. Starting confirmed balance was 14910; confirmed remaining balance after successful requests is 8910. The failed request's consumption is unknown.

The current demonstration supports live GSC, the AI fallback, November Semrush Keywords, Keyword Ranking Insights and Semrush Organic Traffic with aggregate KPI cards and recovered landing-page/subdomain/competitor tables. Snapshot files must be bundled through `SEMRUSH_SNAPSHOT_JSON` or loaded from durable server-side storage before a Vercel deployment; Vercel writable storage is not persistent.
