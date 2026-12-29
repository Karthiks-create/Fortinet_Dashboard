# Deploying on Vercel

Vercel runs several short-lived copies of the application, so the spend ledger, sign-outs, sign-in limits, follow-up context and complete datasets are kept in one Upstash Redis database. Without it, sign-in and paid AI requests stay off.

## Setup

1. **Create the store.** In the Vercel project `fortinet-dashboard`, open Storage, add Upstash Redis in the region closest to the functions (US East, `iad1`), leave **eviction off**, and connect it to the Production environment. This sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
2. **Set the environment variables** below for Production.
3. **Move the spend ledger**, once, from the computer that holds it. Stop the local application first. Put the two `KV_REST_API_…` values in `.env.shared.local` (ignored by Git), then use the total spend shown in the Anthropic Console:

   ```
   npm run ledger -- --shared move --confirmed-spend-usd <amount>
   npm run ledger -- --shared status
   ```

   Every record is kept. The local ledger is closed, so the budget cannot be spent twice.
4. **Deploy**: merge to `main`, the production branch. Pushing it starts the production deployment.
5. **Check** `https://<domain>/api/health`: all four parts must be `ok`.

## Environment variables

| Variable | Value |
| --- | --- |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Set by connecting the store (`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` also work) |
| `ANTHROPIC_API_KEY` | Secret |
| `ANTHROPIC_MODEL` | `claude-haiku-5-5` |
| `ANTHROPIC_BUDGET_USD` | `5` |
| `ANTHROPIC_MAX_COST_PER_INTERACTION_USD` | `0.02` |
| `ANTHROPIC_MAX_INPUT_TOKENS` | `8000` |
| `ANTHROPIC_MAX_OUTPUT_TOKENS` | `1500` |
| `ANTHROPIC_MAX_TOOL_ROUNDS` | `3` |
| `ANTHROPIC_DAILY_REQUEST_LIMIT` | `100` |
| `ANTHROPIC_TESTING_CAP_USD` | `0.50` for the demonstration; remove to use the full budget |
| `AI_PRIMARY_PROVIDER` | `anthropic` |
| `AI_FALLBACK_ENABLED` | `false` |
| `AI_CLIENT_DATA_AUTHORIZED` | `true` only with the client's approval |
| `GSC_MAX_PAGES` | `20` |
| `GSC_SITE_URL`, `GSC_REPORTING_LAG_DAYS`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY` | Already set |
| `DEMO_SHARED_PASSWORD`, `AUTH_SESSION_SECRET`, `AUTH_SESSION_TTL_SECONDS` | Already set |
| `SEMRUSH_MODE`, `SEMRUSH_DOMAIN`, `SEMRUSH_DATABASE`, `SEMRUSH_SNAPSHOT_JSON_GZIP_B64` | Already set; `npm run semrush:prepare-env` creates a new snapshot value |

Not needed: `APP_DATA_DIR`, `TRUST_PROXY`, and the ledger path settings. `SEMRUSH_API_KEY` and the other Semrush request settings are only needed for paid retrieval, see below. The Gemini and Groq settings are no longer used and can be removed.

## New settings for this release

All of them are missing in production today. Set them for **Production only**: previews would show client data. Without them the site behaves as before.

| Variable | Value | Effect |
| --- | --- | --- |
| `GA4_CLIENT_ID`, `GA4_CLIENT_SECRET`, `GA4_REFRESH_TOKEN`, `GA4_PROPERTY_ID` | Secrets, from `.env.local` | Connection to Google Analytics |
| `GA4_REPORTS_ENABLED` | `true` | Shows the GA4 reports |
| `GA4_AI_ACCESS_AUTHORIZED` | `true` | Ask AI may use GA4 data |
| `AHREFS_API_KEY` | Secret, from `.env.local` | Free Rank Tracker positions, and paid requests if switched on |
| `AHREFS_PROJECT_ID` | `4271344` | Rank Tracker project |
| `AHREFS_REPORTS_ENABLED`, `AHREFS_DISPLAY_AUTHORIZED` | Both `true` | Shows the Ahrefs reports |
| `AHREFS_LIVE_REQUESTS_ENABLED` | `true` | Current positions, free of charge |
| `AHREFS_AI_ACCESS_AUTHORIZED` | `true` | Ask AI may use Ahrefs data |
| `SEMRUSH_SNAPSHOT_JSON_GZIP_B64` | New value from `npm run semrush:prepare-env` | Replaces the old one, which names the traffic share as visits |

Optional, each after its own approval:

| Variable | Value | Effect |
| --- | --- | --- |
| `AHREFS_PAID_REQUESTS_ENABLED`, `AHREFS_PAID_REQUESTS_AUTHORIZED` | Both `true` | Paid Ahrefs requests by an administrator, after a confirmation. Needs the unit ledger and `ADMIN_REFRESH_PASSWORD` |
| `ADMIN_REFRESH_PASSWORD` | Secret, at least 16 characters, not the dashboard password | Administrator access for paid requests, 15 minutes at a time. Without it every paid request is refused |
| `AHREFS_MONTHLY_UNIT_LIMIT`, `AHREFS_MAX_UNITS_PER_REQUEST` | `10000`, `2400` | These are also the defaults |
| `SEMRUSH_API_KEY` | Secret: the read-only key "Fortinet Dashboard" that ends in `gQw4` | Paid Semrush requests. Any other key is refused |
| `SEMRUSH_LIVE_RETRIEVAL_ENABLED`, `SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED`, `SEMRUSH_METERED_REQUESTS_ENABLED`, `SEMRUSH_METERED_REQUESTS_AUTHORIZED` | All `true` | Paid Semrush requests by an administrator, after a confirmation. Needs the unit ledger, `ADMIN_REFRESH_PASSWORD` and a balance the administrator has just confirmed |
| `SEMRUSH_MINIMUM_RESERVE` | `20000` | Units that stay for other projects. This is the default, and only a higher value has an effect |
| `SEMRUSH_EXTENDED_RETENTION_DAYS`, `SEMRUSH_AI_ACCESS_AUTHORIZED` | Leave empty | Only with Semrush's written consent, see `SEMRUSH_AND_AI.md` |
| `SEMRUSH_MONTHLY_UNIT_LIMIT`, `SEMRUSH_DAILY_UNIT_LIMIT`, `SEMRUSH_MAX_UNITS_PER_REQUEST` | Empty, `2500`, `1200` | The monthly limit is 5,000, or the one approved for the month in `lib/semrush-budget.ts`. These are the highest values; `0` refuses every request |
| `CRON_SECRET` | Random, at least 32 characters | Protects the scheduled updates |
| `DATA_REFRESH_SCHEDULE_ENABLED` | `true` | Scheduled updates of free data |
| `DATA_REFRESH_PAID_JOBS_AUTHORIZED` | `true` | Paid scheduled jobs. Also needs `approvedUnits` per job in `config/refresh-schedule.json` |

Never set `AHREFS_SYNTHETIC_DATA`: it shows invented figures. It has no effect on Vercel, and `npm run production:check` reports it.

If something is missing, the affected part stays off and the rest works: without credentials or switches a source is shown as not connected, without shared storage sign-in and every paid request are refused, and without a unit ledger paid requests are refused.

## Release checklist

**Before the merge**

1. Read the new privacy policy locally (`/privacy`) and work through `PRIVACY_POLICY_UPDATE_DRAFT.md`. The policy is published with the merge.
2. In Google Cloud, under Google Auth Platform, Audience, check that the publishing status is **In production**. While it is **Testing**, Google ends the GA4 refresh token seven days after consent. If the status has to be changed, authorize again afterwards with `npx tsx scripts/ga4-authorize.ts`.
3. Run the tests, `npm run lint`, `npm run build` and `npm audit --omit=dev`.
4. Back up the Claude ledger: `npm run ledger -- --shared backup --to <folder>`.

**Move the data into shared storage**, from the computer that holds it, with the two `KV_REST_API_…` values in `.env.shared.local`

5. `npm run ahrefs -- datasets verify`, then `npm run ahrefs -- datasets upload`. Copies the Ahrefs files, without the Search Console figures that were kept for a comparison.
6. `npm run ahrefs -- ledger init` books the 2,082 units already used.
7. `npm run semrush:budget -- plan`, then `npm run semrush:budget -- init`. Books the seven earlier Semrush requests, 6,090 units, of which 30 are uncertain.

Steps 5 to 7 can be repeated without booking or changing anything twice, and none of them makes a paid request. The Claude ledger is already there and is not touched.

**Settings, release and check**

8. Add the settings of the first table above in Vercel.
9. Merge to `main`. The merge deploys and needs the owner's approval.
10. `/api/health` answers `ok` four times, and `/privacy` shows the new text.
11. After sign-in, Organic Traffic opens with GA4 and shows 597,986 organic sessions for November 2026. Overall Keywords can be switched to Ahrefs and shows 554 tracked keywords. No page mentions synthetic data.
12. Ask AI answers "Which AI platforms drove the most sessions last month?" and "Compare SASE across search visibility, website traffic and rankings", each with its sources named.
13. Signed out, `/api/ga4/report`, `/api/gsc`, `/api/ahrefs/report` and `/api/export/xlsx` answer 401.

**Going back:** switch off a single source by removing its `…_REPORTS_ENABLED` setting and redeploying, or promote the previous deployment in Vercel. The earlier version ignores the new keys in the store. Publish the earlier policy text again if GA4 stays off. To remove the Ahrefs data, delete the keys that start with `fortinet:ahrefs:data:` and `fortinet:ahrefs:positions:`. Keep `fortinet:ahrefs:ledger` and `fortinet:semrush:ledger`.

### Scheduled updates

`npm run refresh -- plan` shows the jobs, their next times and the highest cost. To start them, set `CRON_SECRET` and `DATA_REFRESH_SCHEDULE_ENABLED`, and add this to `vercel.json`:

```json
"crons": [{ "path": "/api/cron/refresh", "schedule": "0 14 * * *" }]
```

Vercel's Hobby plan starts a cron job at most once a day and not at an exact minute. Vercel does not repeat a failed run and can deliver one twice; a lock and a record per job keep it from running twice.

### Primary keywords

Primary Keywords, Cyberglossary (Primary) and Articles (Primary) stay unavailable until the client's approved list is in `config/clients/fortinet.json` under `primaryKeywords`, with `approvedBy` and `approvedOn`. No other change is needed.

## Data sources and refreshing

Every report has one Data source menu. Selecting a source never makes a paid request. Reports show only the provider and when its figures were last updated; how data is kept (the table below) and data quality findings are internal. Findings are written to the server log as `[data-quality]` lines.

| Source | On opening a report | In the Refresh menu |
| --- | --- | --- |
| Search Console | Live, reused for up to 30 minutes | “Reload report” or “Get latest data” (free) |
| GA4 | Live, reused for six hours (recent days: ten minutes) | “Reload report” or “Get latest data” (free) |
| Ahrefs positions | Stored, or free live positions, reused for twelve hours | “Reload report” or “Get latest data” (free) |
| Ahrefs estimates and backlinks | Stored | “Reload report”, or request new data with units: administrator access, the highest cost, the units left and a confirmation come first |
| Semrush | Stored snapshot | “Reload report”, or request new data with units: administrator access, the highest cost, the units left and a confirmation come first |

Ask AI chooses the sources itself, uses free and stored data, and names the price when a question needs new paid data. A question never requests it: only an administrator can, in the Refresh menu of the report. Semrush figures are shown but never sent to Claude.

## Store size

| Data | Size in the store | Kept for |
| --- | --- | --- |
| Ahrefs datasets (38 files, 7.9 MB) | About 0.7 MB | Until replaced |
| Semrush tables of one month | Below 0.1 MB | 30 days after their own retrieval |
| Claude, Ahrefs and Semrush ledgers | Below 0.1 MB each | Permanently |
| Ask AI tables, the largest with 65,687 rows | About 1.3 MB each | 60 minutes |
| Ask AI follow-up context | Small | 30 minutes |
| GA4 reports | Small | Up to six hours |

The new permanent data takes about 1 MB of the free tier (about 250 MB, 500,000 commands and 10 GB of traffic a month). The commands and the traffic of the temporary tables decide when it is too small. For regular client use choose pay as you go with a monthly budget: when a free limit is reached, sign-in and Ask AI's written insights stop until it is lifted.

## Operation

- Back up the ledger regularly: `npm run ledger -- --shared backup --to <folder>`. Restore with `--shared restore --from <file> --confirmed-spend-usd <amount>`; used budget is never given back.
- Preview deployments connected to the same store use the same ledger and the same budget.
- If the store is unavailable, sign-in and paid requests are refused.
