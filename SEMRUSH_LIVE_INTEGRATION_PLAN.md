# Semrush Live Integration Plan

Status: discovery and controlled-retrieval infrastructure prepared. Read-only MCP discovery and documented zero-unit Projects/Position Tracking management checks were completed on 16 December 2026. No billable Semrush report was executed in this phase.

Project: `fortinet.com`  
Database: `us`  
Branch: `feature/semrush-live-reporting`

## 1. Existing implementation assessment

The repository already has one Semrush integration path. It should be reused rather than replaced:

- `lib/semrush-mcp.ts` is the MCP client for `https://mcp.semrush.com/v2/mcp`.
- It uses `Authorization: Apikey [server-side key]`, MCP initialization, `tools/list`, and `tools/call`.
- `execute_report` is the only report execution path and is protected by `lib/semrush-budget.ts`.
- `get_report_schema` and catalog tools are treated as read-only discovery calls.
- Responses support JSON, `structuredContent`, MCP `content` text, and delimited data parsing.
- Chargeable responses and errors are retained as sanitized diagnostics under `data/fortinet/semrush/diagnostics/`.
- Snapshots are validated by `lib/semrush-snapshots.ts`, written locally under `data/fortinet/semrush/`, and can be loaded from compressed server-only `SEMRUSH_SNAPSHOT_JSON_GZIP_B64`.
- Normal dashboard startup, source changes, chart changes, timeline changes and exports read snapshots only. They do not execute Semrush requests.
- `app/api/semrush/snapshot` exposes validated snapshot data to the authenticated dashboard.
- `app/api/ask` loads the selected historical or current snapshot server-side and passes only that context to the source-aware report builder.

The current budget guard is a local safety control, not a provider-side spending cap. It requires both explicit metered-request flags, a bounded expected cost and a request below the configured additional budget. A live implementation should also preflight the cumulative ledger before every request and stop when actual provider usage is unknown or exceeds the authorization.

## 1A. Controlled live-retrieval implementation (prepared, not executed)

The following local infrastructure is now implemented without changing the approved dashboard design or making a Semrush request:

- `lib/semrush-live-service.ts` accepts only the verified current `domain_rank` and `resource_organic` reports, omits `display_date` for current data, enforces limits of 1 and 5 rows, normalizes MCP JSON/structured/MCP-text/delimited responses, preserves diagnostics through the existing client, and optionally persists a limited current snapshot.
- `scripts/semrush-live-test.ts` provides `plan`, `authorize`, `domain-rank` and `resource-organic` commands. Execution requires `--confirm`, both live and metered flags, an enabled ledger, and a server-side API key. No command was run with `--confirm`.
- `app/api/semrush/live/route.ts` is authenticated and manual-only. Dashboard load, chart changes, source changes, tab changes and table pagination do not call it.
- `components/approved/ApprovedDashboard.tsx` exposes a compact manual control only when Semrush Keywords or Organic Traffic is selected. It requires an explicit per-request unit confirmation and shows the last retrieved timestamp/status.
- `lib/semrush-budget.ts` preserves prior usage records and authorization history, checks the cumulative ledger, and reserves estimated units for concurrent requests within one Node process. This is a local guard, not a provider-side hard cap; persistent multi-instance coordination is intentionally not introduced.
- `scripts/test-semrush-live-service.ts` uses synthetic responses only and verifies the 60-unit plan, current-date parameter restrictions, cache behavior, authorization/permission failures and concurrent budget reservation.

The ledger now records 6,000 confirmed historical units plus one 10-unit domain-rank authorization; the failed attempt did not return billing information. Its current status is enabled for that narrow authorization, while the `resource_organic` request remains unauthorized. The plan command reports the exact proposed sequence: `domain_rank` one row (10 units), followed separately by `resource_organic` five rows (50 units), for a conservative total of 60 units. The current verified account balance shown in the UI is not treated as authorization.

## 1B. Failed domain-rank attempt diagnosis — 16 December 2026

The failed command was not a network or authentication failure. The retained diagnostic `data/fortinet/semrush/diagnostics/2026-12-16T06-52-41-300Z-domain_rank.json` contains an MCP `isError` response with code `validation_failed` and the provider message that `export_columns[16]` must be one of the schema's allowed values. The invalid value was `date`; the request otherwise used `target=fortinet.com` and `database=us`. The previously successful domain-rank diagnostic omitted `date`.

The provider response did not include `api_units` or `api_units_left`, so consumption for that attempt is **unknown**, not zero. The local ledger record is retained with `actualUnits: null`, `remainingBalance: null` and `status: error`; no ledger reset or bypass was performed.

The implementation now removes `date` from the current `domain_rank` request, preserves sanitized MCP code/message/parameters/billing status in errors, marks MCP `isError` responses as failed usage records, and prints detailed diagnostics only from the CLI. The dashboard API continues to return a user-friendly error and does not expose provider payloads or credentials.

## 1C. Successful controlled retrieval — 16 December 2026

The corrected current-only requests subsequently succeeded; no further request is authorized or pending:

| Report | Stored response | Rows | Actual units | Provider balance after response |
|---|---|---:|---:|---:|
| `domain_rank` | `2026-12-16T07-02-33-884Z-domain_rank.json` | 1 | 10 | 1,160 |
| `resource_organic` | `2026-12-16T07-08-02-632Z-resource_organic.json` | 5 | 50 | 1,110 |

The combined current snapshot is `data/fortinet/semrush/current.json`: six data rows, `domain_rank+resource_organic`, `snapshotType=current`, `reportingPeriod=null`, `coverage=limited`, and total recorded snapshot units of 60. The November file remains `2026-11.json` with `reportingPeriod=2026-11` and its original retrieval timestamp.

The domain response metadata URL explicitly requested the eleven ranking fields after the aggregate fields. Its CSV headers are `X0` through `XA`; the verified aliases are `X0→positions_1_3`, `X1→positions_4_10`, `X2→positions_11_20`, `X3→positions_21_30`, `X4→positions_31_40`, `X5→positions_41_50`, `X6→positions_51_60`, `X7→positions_61_70`, `X8→positions_71_80`, `X9→positions_81_90`, and `XA→positions_91_100`. The current bucket sum is 172,246 versus 198,099 organic keywords; the gap of 25,853 is preserved and no bucket is normalized.

The five keyword rows preserve Semrush's returned fields: keyword, position, previous position, position difference, search volume, CPC, URL, traffic percentage, traffic-cost percentage, competition, number of results and trends. `trends` remains raw metadata and is not rendered as a ranking history. URL paths identify only the retrieved content type (`Cyberglossary` or `Articles`); primary/category keyword mappings remain unavailable.

The provider-reported remaining balance is 1,110, but the local ledger is fully consumed for this authorization (`authorizedAdditionalUnits=6060`, `confirmedConsumedUnits=6060`). Live flags are disabled, so normal dashboard interactions cannot make another paid request.

## 2. Actual non-metered account discovery — 16 December 2026

The discovery used the existing server-side credential without printing or changing it. The latest local diagnostic is retained at `data/fortinet/semrush/diagnostics/2026-12-16T05-53-47-277Z-account-discovery.json`; that directory is Git-ignored.

### MCP authentication, tools and schemas

- MCP initialization and `tools/list` succeeded with the configured credential.
- 19 MCP tools were exposed: `aio_prompt_tracking`, `audience_research`, `backlinks_research`, `competitors_research`, `domain_overview`, `execute_action`, `execute_report`, `get_action_schema`, `get_context`, `get_report_schema`, `keyword_research`, `local_presence`, `organic_research`, `paid_search_research`, `position_tracking`, `projects`, `shopping_research`, `site_audit` and `traffic_overview`.
- The read-only `projects` and `position_tracking` MCP catalogs responded with catalog metadata. Their presence is not evidence that an account project or campaign is accessible.
- Read-only report schemas were retrieved for `domain_rank`, `resource_rank_history`, `resource_organic`, `domain_organic_organic`, `domain_organic_subdomains` and `resource_organic_unique`. All require `target` and `database`.
- Schema prices were returned as 10 API units per line for `domain_rank`, `resource_rank_history`, `resource_organic`, `domain_organic_subdomains` and `resource_organic_unique`; `domain_organic_organic` returned 40 API units per line. These are report-schema prices, not authorization to run them.
- `resource_organic` is the schema that can return keyword, position and ranking URL fields. `domain_rank` and `resource_rank_history` expose aggregate keyword, traffic, rank, position-distribution and SERP-feature fields. SERP AI Overview fields, where returned, are SERP-feature counts and are not Enterprise LLM visibility metrics.

The MCP catalog itself is read-only, but its project/campaign report entries are not non-metered: `projects.list_projects` and `projects.get_project` advertise 100 units per request; `position_tracking.campaigns`, `position_tracking.locations` and `position_tracking.tracking_campaign_dates` also advertise 100 units per request. Position Tracking report entries advertise additional per-request or per-keyword/per-competitor costs. No MCP project, campaign or tracking-point operation was executed. The catalog also exposes create/add/remove actions, which were not called.

### Direct v4 Projects and Position Tracking checks

The documented v4 authentication header was used: `Authorization: Apikey [server-side key]`. Both checks returned a structured HTTP 403 `Forbidden` response with a request ID and no data:

| Check | Endpoint | Documented cost | Result |
|---|---|---:|---|
| Accessible projects | `GET /apis/v4/projects/v1/projects?scope=ALL&limit=1000&offset=0` | 0 units | HTTP 403 Forbidden |
| Position Tracking campaigns | `GET /apis/v4/position-tracking/v1/seo/campaigns` | 0 units | HTTP 403 Forbidden |

Because the same credential authenticated to MCP but was denied by both direct v4 management endpoints, direct Projects/Position Tracking access is not verified. The evidence does not distinguish between a credential that is MCP-authorized but not a v4 Projects key and an account/user without Projects API permission. A Semrush administrator must confirm the v4 API-key entitlement or provide an approved v4 key before these checks can continue.

No Fortinet project, campaign ID, tracking point, configured search engine, device, location, keyword group or tracked-keyword count was returned. Therefore no Position Tracking campaign can currently support the requested Fortinet keyword groups or daily/weekly/monthly tracking trends. The existing MCP organic reports describe the broader organic database; they must not be described as tracked campaign data.

### API-unit balance

No balance endpoint was called. The current official API-unit documentation directs users to the Semrush profile/subscription UI and query log rather than documenting a non-metered balance API. The local ledger is historical and does not establish a fresh provider balance. No balance value is used as authorization.

### Discovery conclusion

The account is authenticated for the existing MCP catalog and report-schema path, but no non-metered MCP project/campaign operation was confirmed. Direct v4 project/campaign discovery is also denied with HTTP 403. There is no evidence of a usable Fortinet Position Tracking campaign. The next live retrieval must therefore use the already verified MCP organic reports unless v4 Projects access is separately enabled.

## 3. Retained retrieval evidence

The retained sanitized diagnostics show the following authenticated MCP results. Values below are metadata only; no credentials are included.

| Report | Request result | Rows/coverage | Observed units | Interpretation |
|---|---|---:|---:|---|
| `domain_rank` | Successful | 1 current domain row | 10 | Current aggregate/domain-rank snapshot verified |
| `resource_rank_history` | First request failed | No parsed record | Unknown | Used `display_offset`; retained error envelope |
| `resource_rank_history` | Corrected request succeeded | 1 historical record | 20 | November aggregate snapshot verified |
| `resource_organic` | Successful | 20 keyword rows | 1,000 | Limited keyword-position sample verified |
| `domain_organic_organic` | Successful | 20 competitors | 4,000 | Limited competitor sample verified |
| `domain_organic_subdomains` | Successful | 20 subdomains | 1,000 | Limited subdomain sample verified |
| `resource_organic_unique` | Successful | 20 landing pages | 1,000 | Limited landing-page sample verified |
| `domain_domains` | Failed | No usable rows | Unknown | Retained error envelope; not treated as data |

The current local ledger is stopped and records 6,000 confirmed units across its retained records. The last remaining-balance field in the ledger is unavailable; the separate availability report records the last observed account balance as 2,480 units on 14 December 2026. This is not a fresh balance check and must not be used as authorization for another request.

The stored snapshot is limited coverage. It preserves the actual November aggregate values, the current snapshot, the ranking distribution discrepancy, and the limited keyword, competitor, subdomain and landing-page datasets. It does not prove that the full domain keyword universe or a complete ranking history was retrieved.

## 4. Available tools, endpoints and permissions

### MCP

The prior authenticated discovery exposed MCP catalog areas for organic research, domain overview, competitors, backlinks, projects, Site Audit and related Semrush catalogs. The retained successful reports verify that `execute_report` works for the reports listed above.

The following are verified from the retained project evidence:

| Capability | Status |
|---|---|
| MCP endpoint and API-key authentication | Verified by successful prior reports |
| MCP initialization and tool discovery | Verified by the existing client and prior discovery |
| `execute_report` | Verified for the successful reports above |
| `get_report_schema` | Verified by fresh read-only schema discovery in this phase |
| Organic Research/domain overview catalogs | Previously exposed by authenticated discovery |
| Enterprise AIO workspace access | Not verified; a prior workspace request returned HTTP 403 |
| Fortinet Position Tracking campaign ID | Unknown; no campaign was established in the retained project evidence |
| Direct v4 Projects/Position Tracking entitlement | Tested through documented management endpoints; both returned HTTP 403 |
| Traffic & Market entitlement | Not verified; prior project findings classify it as unavailable for the configured account |

### Direct v4 API alternatives

Semrush’s current documentation separates its APIs into SEO, Projects/Position Tracking, Traffic & Market and Enterprise APIs. v4 requests use `Authorization: Apikey YOUR_API_KEY`.

Useful documented endpoints are:

- Domain summary: `GET /apis/v4/domain-analytics/v1/domain-summaries/monthly`
- Domain summary trend: `GET /apis/v4/domain-analytics/v1/domain-summaries/trend/monthly`
- Organic keyword positions: `GET /apis/v4/domain-analytics/v1/organic-search/keywords/monthly`
- Organic keyword total: `GET /apis/v4/domain-analytics/v1/organic-search/keywords/monthly/total`
- Organic position changes: `GET /apis/v4/domain-analytics/v1/organic-search/keywords/changes/monthly`
- Ranked pages: `GET /apis/v4/domain-analytics/v1/organic-search/pages/monthly`
- Organic competitors: `GET /apis/v4/domain-analytics/v1/organic-search/competitors/monthly`
- Organic subdomains: `GET /apis/v4/domain-analytics/v1/organic-search/subdomains/monthly`
- Organic rankings trend: `GET /apis/v4/domain-analytics/v1/organic-search/rankings/trend/monthly`
- Position Tracking campaigns: `GET /apis/v4/position-tracking/v1/seo/campaigns`
- Position Tracking tracking dates: `GET /apis/v4/position-tracking/v1/seo/campaigns/:campaign_id/tracking-points`
- Position Tracking SEO overview: `GET /apis/v4/position-tracking/v1/seo/campaigns/:campaign_id/reports/overview`
- Position Tracking ranking distribution trend: `GET /apis/v4/position-tracking/v1/seo/campaigns/:campaign_id/reports/rankings-distribution/trend`

Direct endpoints are documented alternatives, not verified account access. The existing MCP path remains the safer integration path for the next approved test because it has already authenticated and returned valid Fortinet records.

## 5. Metric-by-metric availability matrix

Costs are official v4 reference prices where documented. MCP and legacy report costs shown as “observed” come from this project’s retained responses and must not be generalized beyond the same report/schema/account. A column list does not automatically reduce a row-based price.

| Dashboard area / metric | Recommended Semrush report | Required fields | Live status | Historical status / limitations | Cost and access |
|---|---|---|---|---|---|
| Overall Keywords | Domain summary or organic keyword total; organic positions for rows | `organic_positions`, `rank`, `organic_traffic`, `organic_traffic_cost`, `month`; keyword endpoint adds keyword/position/url fields | Current aggregate verified through MCP `domain_rank` | November aggregate and 20-row keyword sample verified; full keyword universe not verified | v4 summary 10/request; v4 organic positions 10/line; retained MCP sample was 1,000 units for 20 rows |
| Ranking distribution | Domain summary/trend fields or organic rankings trend | Position buckets, `organic_positions_*`, `organic_traffic` | Current and November distribution supplied in stored data | Distribution is partial where its total differs from organic keyword count; no normalization is allowed | v4 trend documented at 10/line; retained domain report cost is account/report-specific |
| Keyword position changes | Organic keyword changes monthly | `change_type`, keyword, position, URL and comparison fields | Not live in dashboard | Documented, but not tested for this account; full rows are expensive | 20/line; total endpoint 10/request |
| Ranking pages / landing pages | Monthly ranked pages | `url`, `organic_positions`, `organic_traffic`, traffic-share fields where available | 20-row limited sample verified through MCP | Not a complete page export | v4 10/line; retained MCP sample was 1,000 units |
| Organic competitors | Monthly competitors | domain, common keywords, organic keywords, traffic and cost | 20-row limited sample verified through MCP | Not a complete competitor universe | v4 40/line; retained MCP sample was 4,000 units |
| Subdomains | Monthly subdomains | URL/subdomain, keyword count, traffic and share | 20-row limited sample verified through MCP | Not a complete subdomain export | v4 10/line; retained MCP sample was 1,000 units |
| Organic Traffic | Domain summary/trend | `organic_traffic`, `organic_traffic_cost`, `organic_positions`, `rank`, `month` | Stored current and November aggregate data verified | Estimated Semrush traffic; it is not GSC clicks or GA4 sessions | v4 summary 10/request; trend 10/line |
| Direct Traffic | Traffic & Market or GA4 | Traffic & Market domain visits/referrals or GA4 events | Not verified | Semrush organic traffic cannot substitute for direct traffic or conversions | Requires Traffic & Market entitlement; cost not safely bounded without the selected report schema |
| Google AIO / AI Overview | Enterprise Prompt Tracking; alternatively Position Tracking SERP features | Enterprise visibility/mentions/citations or tracked SERP feature fields | Not verified; prior workspace access returned 403 | Requires Enterprise plus an AIO project with `aio_data_ready`; Google AI Overview SERP features are not the same as AIO Prompt Tracking | Enterprise currently no standard API units; Position Tracking reports have separate unit costs |
| AIO competition / Share of Voice | Enterprise brand visibility and competitors | `visibility`, `mention_count`, response totals, competitor brands | Not verified | Requires workspace/project/brand configuration; no competitor values may be inferred from organic competitors | Enterprise no standard units; account entitlement unknown |
| Mentions / citations / sources | Enterprise mentions, brand citations and sources | prompt, brand, cited domain/source, date and response metadata | Not verified | Requires AIO project and tracking dates; no standalone MCP access was established | Enterprise no standard units; account entitlement unknown |
| Bing AI Citations | Position Tracking SERP features or a Bing-specific source | `AI_CITATIONS`/related feature fields, campaign/search engine | Not verified | Must not be presented as Enterprise Google AIO data | Requires Position Tracking campaign and supported search engine |
| LLM Traffic | Traffic & Market or GA4 referral attribution | AI referral visits/sessions and dates | Not verified | Requires traffic attribution; no Semrush organic estimate can be relabeled as LLM traffic | Traffic & Market plan or GA4; cost/entitlement unknown |
| Conversion | GA4 or internal conversion source | Events, conversions, revenue and attribution | Not available through the retained standalone Semrush data | Do not display zeros or estimates | Requires an approved conversion source |
| New content / content refresh / internal linking | Internal CMS, crawler or content records | publication, update, link graph and recommendations | Not available from retained Semrush data | No reliable client classification exists in the snapshot | Requires client-specific data |
| Backlinks | Backlink Analytics/API | backlink, referring domain, page and authority fields | Backlinks catalog was exposed; no successful retained report was validated for this task | Not connected to the approved dashboard source | Official price varies by report; Backlinks Overview is documented at 45/request |

“Not verified” means the endpoint is documented but account access, project configuration or response compatibility was not proven. It does not mean the endpoint is impossible.

## 6. Position Tracking efficiency assessment

Position Tracking could be more efficient for a recurring fixed keyword set, but only if an existing Fortinet campaign already contains the required keywords and configuration. It does not recover arbitrary domain-wide historical rankings that were never tracked.

The direct v4 documentation describes project/campaign management endpoints as zero-unit, but this account returned HTTP 403. The authenticated MCP catalog exposes similarly named project/campaign reports at 100 units per request, so they are not safe to treat as non-metered for this account. The report calls are separate:

- SEO overview: 100 API units per keyword.
- Rankings distribution trend: 20 API units per request.
- Multi-campaign overview: 10 API units per campaign occurrence.
- Creating or adding campaign keywords: 100 API units per keyword; not authorized and not recommended for this investigation.

The next safe step, after separate approval for a metered MCP operation or separately enabled direct v4 access, is to identify accessible projects and campaigns, inspect the campaign configuration and tracking dates, and stop if there is no suitable Fortinet campaign. Do not create a campaign or add keywords without separate authorization.

## 7. Cost comparison and optimization

For the newly proposed current-only test, the fresh MCP schemas support `domain_rank` at 10 units for one row and `resource_organic` at 10 units per returned line. The conservative schema-based estimate for one aggregate row plus five current keyword rows is therefore 60 units. The prior retained 20-row response was observed at 1,000 units, so the first approved response must be checked for actual provider billing before any follow-up request.

| Retrieval size | Retained MCP `resource_organic` observation | Official v4 monthly organic positions reference | Recommendation |
|---:|---:|---:|---|
| 20 rows | 1,000 units observed, equivalent to 50/row | 200 units at 10/line | Use only after schema/account confirmation |
| 100 rows | 5,000 units if the retained 50/row behavior holds; estimate only | 1,000 units | Prefer v4 if entitlement is confirmed |
| 500 rows | 25,000 units at the retained rate; estimate only | 5,000 units | Too large for the current safety posture |
| 1,000 rows | 50,000 units at the retained rate; estimate only | 10,000 units | Not appropriate for an unbounded demonstration request |

Other important costs:

- Domain summary: 10 units per request.
- Domain summary trend: 10 units per returned monthly line.
- Organic keyword changes: 20 units per line, or 10 units for the total endpoint.
- Ranked pages and subdomains: 10 units per line.
- Organic competitors: 40 units per line.
- Position Tracking distribution trend: 20 units per request.

Cost controls:

1. Use aggregate summary/trend data for dashboard KPIs and cache it as a validated snapshot.
2. Request keyword rows only for an explicit user-approved export or drill-down.
3. Retrieve only the smallest necessary row limit and fields, but never assume fewer fields reduce row-based pricing.
4. Deduplicate requests by report, target, database, date, sort and limit.
5. Store successful responses and never call Semrush when switching charts, tabs or report pages.
6. Record provider usage after every response; unknown usage must stop the batch.
7. Require explicit authorization for every metered run and enforce both per-request and cumulative ledger limits.

Semrush’s MCP documentation states that MCP uses the same API units as direct API requests. Reusing already retrieved results or local files does not create a new unit charge when no new Semrush request is made. Retention and redistribution of client data must still follow the account and Semrush contractual terms; this repository therefore keeps snapshots server-side and Git-ignored.

## 8. Recommended live architecture

Keep the current snapshot-first dashboard and add a separately controlled server-side retrieval service only after approval:

```text
Dashboard page load / filters / charts
        │
        └── validated snapshot reader (zero Semrush requests)

Explicit server-side refresh request
        │
        ├── schema check and conservative cost estimate
        ├── deduplication/cache lookup
        ├── cumulative budget ledger preflight
        ├── one bounded MCP or v4 request
        ├── sanitized diagnostic + provider usage record
        └── validated compressed snapshot
```

Required safeguards:

- Keep the API key server-only; never use a `NEXT_PUBLIC_` variable.
- Keep metered retrieval disabled by default.
- Show the proposed report, fields, date and maximum units before execution.
- Reject requests when the schema does not provide a conservative upper bound.
- Stop immediately if the provider reports greater usage than estimated or does not report usage.
- Use server-side cache/snapshot reads for normal dashboard interaction.
- Display source, actual reporting period, retrieval time and limited coverage.
- Never turn estimated Semrush traffic into GSC clicks, GA4 sessions or conversions.
- Preserve source-specific errors and do not replace missing values with zeroes.

## 9. Minimal test plan for a future approved run

No item below was executed. The estimates are planning values, not authorization.

### Test A — current aggregate overview

- MCP tool: `execute_report`
- Report: `domain_rank` or the verified v4 equivalent `domain-summaries/monthly`
- Parameters: target `fortinet.com`, database `us` for MCP; v4 `url=fortinet.com`, `scope=ROOT_DOMAIN`, `country=US`, `device_type=DESKTOP`, latest month, aggregate fields only.
- Fields: rank, organic keywords/positions, organic traffic, organic traffic cost, position buckets where supported.
- Expected: one current aggregate row and a validated current snapshot.
- Maximum estimate: 10 units based on the retained MCP result and official v4 summary pricing.
- Reason: confirms the minimum live KPI payload. Existing retained current data means this can be skipped unless freshness must be rechecked.

### Test B — limited current keyword rows

- MCP tool: `execute_report`
- Report: `resource_organic`
- Parameters: target `fortinet.com`, database `us`, current data with no `display_date`, `display_limit=5`, omit `display_offset`, position ascending, keyword/position/volume/traffic/URL/timestamp fields. The MCP schema has no desktop/device parameter.
- Expected: up to 5 keyword-position rows with actual date and ranking URL.
- Maximum estimate: 50 units from the fresh MCP schema price of 10 units per returned line. The prior retained 20-row request was observed at 1,000 units, so actual provider billing must be confirmed by the first approved response and any mismatch must stop subsequent retrieval.
- Reason: verifies drill-down coverage without attempting a full domain export.

### Test C — Position Tracking availability

- First perform only access discovery; no MCP project/campaign report is assumed to be zero-unit, and direct v4 discovery is currently denied.
- If a suitable existing campaign is found, propose a separate report request with the exact campaign ID and dates.
- Candidate report: `GET /apis/v4/position-tracking/v1/seo/campaigns/:campaign_id/reports/rankings-distribution/trend`.
- Expected: tracked campaign buckets over available tracking points.
- Maximum estimate: 20 units per request according to the official reference.
- Reason: determines whether campaign data is a cheaper, repeatable source for tracked keywords. Do not create a campaign or add keywords.

### Test D — Enterprise AI Visibility access

- Perform only access discovery first: `GET /apis/v4/enterprise/v1/workspaces`, then accessible AIO projects and project readiness.
- If authorized access exists, use tracking dates before selecting brand visibility, mentions, citations, competitors or sources.
- Expected: workspace/project IDs, `aio_data_ready`, available tracking dates and supported brands.
- Maximum estimate: no standard API units according to the current Enterprise documentation, but subscription entitlement and provider rate limits still apply.
- Reason: distinguishes missing entitlement/project access from unavailable metrics without consuming standard SEO units.
- Current blocker: prior workspace access returned HTTP 403; no direct Enterprise request was made in this phase.

## 10. Remaining blockers

- No verified Position Tracking campaign ID or tracking configuration is retained; both direct zero-unit management checks returned HTTP 403.
- Direct v4 Projects/Position Tracking entitlement is not established separately from the authenticated MCP path.
- Enterprise AIO workspace/project access is not established; the prior workspace check returned 403.
- Traffic & Market entitlement is not established.
- The current local ledger has no fresh balance confirmation and must not authorize another request.
- Historical and detailed row costs must be confirmed against the exact selected report schema before any execution.

## 11. Proposed first billable test — not executed

The lowest-cost test that covers the requested current aggregate and a five-row keyword/URL sample through the currently authenticated MCP path is:

| Step | MCP report | Parameters | Expected fields | Conservative maximum |
|---|---|---|---|---:|
| A | `domain_rank` | `target=fortinet.com`, `database=us`, one latest row, aggregate export columns | Semrush Rank, organic keywords, estimated organic traffic, traffic cost, position buckets and optional SERP AI Overview feature fields | 10 units |
| B | `resource_organic` | Same target/database, current data with no `display_date`, `display_limit=5`, smallest approved row sample | keyword, position, ranking URL, volume/traffic fields and reporting date | 50 units from the fresh schema price of 10 units/line; prior 20-row billing was observed at 1,000 units and must be checked before follow-up |

**Total proposed maximum: 60 API units by the fresh MCP schema.** This is a proposal only. No request is authorized or queued. It would support current aggregate KPIs plus a clearly limited keyword-position/URL table. It would not provide a full keyword universe, a historical trend, Position Tracking data or Enterprise LLM visibility. The existing current snapshot already contains the aggregate result, so Step A can be skipped if freshness is not required.

## 12. Live retrieval infrastructure implemented but disabled

- `lib/semrush-live-service.ts` validates current versus historical parameters, builds only the approved MCP request fields, estimates 10 units per returned line, requires `SEMRUSH_LIVE_RETRIEVAL_ENABLED=true`, `SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED=true`, explicit per-request confirmation and the existing metered-request flags, and checks the cumulative ledger before execution.
- The service deduplicates identical request bundles in memory for 15 minutes, retains in-flight requests, normalizes JSON/structured-content/CSV-like MCP responses, optionally writes a validated limited snapshot, and classifies disabled, budget, permission and provider failures without exposing credentials.
- Dashboard reads, chart changes, tab changes and table pagination do not import or invoke this service. No automatic paid request path was added.
- `scripts/test-semrush-live-service.ts` uses synthetic MCP responses to test the 60-unit plan, current-date parameter rules, caching, disabled execution, stopped-budget handling and HTTP 403 classification.
- Live retrieval remains disabled by default in `.env.example`; no local secret values were changed.

## Official references

- [Semrush API overview](https://developer.semrush.com/api/v4/introduction/semrush-api-overview/)
- [Semrush API access](https://developer.semrush.com/api/v4/get-started/api-access/)
- [Semrush MCP overview](https://developer.semrush.com/api/v4/semrush-mcp/overview/)
- [Semrush MCP access](https://developer.semrush.com/api/v4/semrush-mcp/access/)
- [Semrush MCP setup and authentication](https://developer.semrush.com/api/v4/semrush-mcp/server-setup/)
- [MCP and API units](https://developer.semrush.com/api/v4/semrush-mcp/api-units/)
- [Domain Analytics API](https://developer.semrush.com/api/v4/seo/domain-analytics/)
- [Projects and Position Tracking overview](https://developer.semrush.com/api/v4/projects/position-tracking/overview/)
- [Projects API and List Projects](https://developer.semrush.com/api/v4/projects/projects/)
- [Position Tracking API reference](https://developer.semrush.com/api/v4/projects/position-tracking/api-reference/)
- [API-unit balance and query log](https://developer.semrush.com/api/v4/get-started/api-units-balance/)
- [Enterprise API overview](https://developer.semrush.com/api/v4/enterprise/overview/)
- [Enterprise API reference](https://developer.semrush.com/api/v4/enterprise/api-reference/)
