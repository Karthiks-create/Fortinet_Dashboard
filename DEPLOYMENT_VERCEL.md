# Deploying on Vercel

Vercel runs several short-lived copies of the application, so the spend ledger, sign-outs, sign-in limits, follow-up context and complete datasets are kept in one Upstash Redis database. Without it, sign-in and paid AI requests stay off.

## Setup

1. **Create the store.** In the Vercel project `fortinet-dashboard`, open Storage, add Upstash Redis in the region closest to the functions (US East, `iad1`), leave **eviction off**, and connect it to the Production environment. This sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
2. **Set the environment variables** below for Production.
3. **Move the spend ledger**, once, from the computer that holds it. Stop the local application first. Put the two `KV_REST_API_…` values in `.env.shared.local` (ignored by Git), then use the total spend shown in the Anthropic Console:

   ```
   npm run ledger -- --shared move --confirmed-spend-usd 0.0254
   npm run ledger -- --shared status
   ```

   Every record is kept. The local ledger is closed, so the budget cannot be spent twice.
4. **Allow the deployment**: remove `git.deploymentEnabled` and `ignoreCommand` from `vercel.json`, then merge to `main`, the production branch.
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
| `ANTHROPIC_TESTING_CAP_USD` | `0.05` while testing; remove to use the full budget |
| `AI_PRIMARY_PROVIDER` | `anthropic` |
| `AI_FALLBACK_ENABLED` | `false` |
| `AI_CLIENT_DATA_AUTHORIZED` | `true` only with the client's approval |
| `GSC_MAX_PAGES` | `20` |
| `GSC_SITE_URL`, `GSC_REPORTING_LAG_DAYS`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY` | Already set |
| `DEMO_SHARED_PASSWORD`, `AUTH_SESSION_SECRET`, `AUTH_SESSION_TTL_SECONDS` | Already set |
| `SEMRUSH_MODE`, `SEMRUSH_DOMAIN`, `SEMRUSH_DATABASE`, `SEMRUSH_SNAPSHOT_JSON_GZIP_B64` | Already set; `npm run semrush:prepare-env` creates a new snapshot value |

Not needed: `APP_DATA_DIR`, `TRUST_PROXY`, and the ledger path settings. Do not set `SEMRUSH_API_KEY` or any Semrush live or metered setting; Semrush requests are refused on Vercel. The Gemini and Groq settings are no longer used and can be removed.

## Store size

A complete 65,687-row dataset takes about 1.3 MB in the store. Datasets are removed after 60 minutes and follow-up context after 30, or when the user signs out. The free tier (about 250 MB, 500,000 commands and 10 GB of traffic a month) is enough for a demonstration. For regular client use choose pay as you go with a monthly budget: when a free limit is reached, sign-in and Ask AI's written insights stop until it is lifted.

## Operation

- Back up the ledger regularly: `npm run ledger -- --shared backup --to <folder>`. Restore with `--shared restore --from <file> --confirmed-spend-usd <amount>`; used budget is never given back.
- Preview deployments connected to the same store use the same ledger and the same budget.
- If the store is unavailable, sign-in and paid requests are refused.
