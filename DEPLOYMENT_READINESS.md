# Fortinet Dashboard — Deployment Readiness Audit

Audit date: 14 December 2026 (Asia/Calcutta)

## Executive status

- GitHub readiness: **NOT READY for push** until the local changes are reviewed, staged intentionally, and the security blocker is addressed or explicitly accepted.
- Vercel readiness: **NOT READY for client deployment**. The current login is a client-side demonstration gate, not authentication, and the API routes do not enforce a server-side session.
- Security readiness: **NOT READY** for confidential client data. A private GitHub repository does not protect a public Vercel deployment.
- Semrush metered requests: **none made during this audit**. The stored confirmed balance remains 8,910 units.

## Architecture

- Next.js App Router with React and TypeScript.
- Approved dashboard UI in `components/approved/`.
- Server-side GSC retrieval through `/api/gsc` using a Google service account and finalized-data cutoff.
- Server-side Semrush snapshot reader through `/api/semrush/snapshot`.
- Stored Semrush snapshots are read from `data/fortinet/semrush/` locally or `SEMRUSH_SNAPSHOT_JSON` in deployment.
- Ask reports use `/api/ask`; voice input uses the same frontend request path.
- No PostgreSQL dependency is present in `package.json` or required by the active routes.

## Verified functionality

| Area | Evidence | Result | Limitation |
|---|---|---|---|
| TypeScript | `npx tsc --noEmit --incremental false --pretty false` | Passed | None observed |
| Production build | `npm run build` | Passed | None observed |
| Production startup | `npm run start -- -p 3004` | Passed | No deployment performed |
| Root page | HTTP 200 from production server | Passed | Sign-in is only a demo gate |
| Snapshot API | `/api/semrush/snapshot?data=1` | Passed | Local stored data only |
| Semrush storage | `npm run test:semrush-storage` | Passed | Stored snapshots are limited coverage |
| Metric selection | `npm run test:metric-selection` | Passed | None observed |
| Importer | `npm run test:semrush-import` | Passed previously | Synthetic fixtures only |
| Source-aware Ask | `npm run test:source-aware-ask` | Passed previously | External AI was not tested with client data |
| Dependency audit | `npm audit`, `npm audit --omit=dev` | 0 vulnerabilities reported | `npm ci` emitted package deprecation warnings |
| Dependency tree | `npm ls --depth=0` | Application dependencies resolve | Two extraneous optional image packages are present in local `node_modules` |
| Lint | `npm run lint` | Not completed | `next lint` opens an interactive migration prompt; no ESLint configuration is committed |
| Browser screenshots | Existing sanitized screenshot artifacts | Partial | A fresh browser session was unavailable during this audit |

## Data coverage

The retained November snapshot is genuine and limited coverage. It contains the aggregate overview plus 20 keyword rows, 20 organic competitor rows, 20 landing-page rows and 20 subdomain rows. The dashboard preserves the ranking-distribution gap and does not fabricate missing positions or historical comparisons.

Current snapshot data is undated and must not be presented as a monthly period.

## Semrush API usage

Previous retrievals consumed 6,000 confirmed units, with the final confirmed balance recorded as 8,910. The budget ledger is stopped by default and metered requests require explicit authorization flags plus a bounded expected cost. This is an application guard, not a provider-side hard spending limit.

No Semrush API requests were made during this audit.

## AI and Ask / Voice

- Gemini remains the primary configured provider and Groq remains the fallback.
- `AI_CLIENT_DATA_AUTHORIZED=false` is the safe deployment default.
- Source-aware Semrush reporting uses deterministic local reporting unless explicit client-data authorization is enabled.
- The current Ask and Voice routes are not protected by server-side authentication or rate limiting.
- External provider testing must use synthetic fixtures until the company authorizes transmission of Fortinet data.

## Security findings

### Critical — no real authentication

`ApprovedDashboard` stores entry state only in client React state. “Open demo without signing in” intentionally bypasses the form, and direct visitors can load the page and call API routes without a session.

Affected routes include `/api/gsc`, `/api/semrush/snapshot`, `/api/ask`, `/api/data`, and `/api/export/pptx`.

Required before confidential deployment: add a server-enforced authentication mechanism suitable for the client demonstration, protect the API routes, and add rate limiting for external-provider routes. This audit did not introduce a paid service, database, or replacement authentication architecture.

### High — confidential snapshot deployment

Local snapshots are Git-ignored. Vercel must receive the validated `SEMRUSH_SNAPSHOT_JSON` value as a server-only environment variable or use approved private object storage. Do not use the Vercel writable filesystem for persistence.

### Medium — export coverage

The approved dashboard has a working CSV path. Excel and several PDF/PowerPoint paths are marked pending or are limited to the existing GSC deck route. They were not reported as fully working exports.

## Environment checklist

| Variable | Purpose | Required | Sensitive | Local status | Vercel |
|---|---|---:|---:|---|---|
| `GSC_SITE_URL` | GSC property | Yes for GSC | No | Configured | Add server-side |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | Google auth | Yes for GSC | Yes | Configured | Add server-side |
| `GOOGLE_PRIVATE_KEY` | Google auth | Yes for GSC | Yes | Configured | Add server-side |
| `GSC_REPORTING_LAG_DAYS` | Finalized-data cutoff | Yes for GSC | No | Configured | Add |
| `GEMINI_API_KEY` | Gemini provider | Optional | Yes | Configured | Add only if authorized |
| `GEMINI_MODEL` | Gemini model | Optional | No | Configured | Add |
| `GROQ_API_KEY` | Groq fallback | Optional | Yes | Configured | Add only if authorized |
| `GROQ_MODEL` | Groq model | Optional | No | Configured | Add |
| `AI_PRIMARY_PROVIDER` | Provider selection | Optional | No | Configured | Add |
| `AI_FALLBACK_PROVIDER` | Fallback selection | Optional | No | Configured | Add |
| `AI_CLIENT_DATA_AUTHORIZED` | Explicit client-data AI authorization | Required for client-data AI | No | Missing, safe default false | Set deliberately |
| `SEMRUSH_SNAPSHOT_JSON` | Deployment snapshot bundle | Required for deployed Semrush | Confidential | Missing locally; generated ignored bundle exists | Add server-only |
| `SEMRUSH_MODE` | Snapshot mode | Optional | No | Configured | Add |
| `SEMRUSH_DOMAIN` | Snapshot metadata | Optional | No | Configured | Add |
| `SEMRUSH_DATABASE` | Snapshot metadata | Optional | No | Configured | Add |
| `SEMRUSH_API_KEY` | Future/manual Semrush retrieval | Not required at runtime | Yes | Configured locally | Do not add unless retrieval is explicitly re-enabled |
| `SEMRUSH_MCP_URL` | Future/manual MCP retrieval | Not required at runtime | No | Configured locally | Do not add for snapshot-only deployment |
| `SEMRUSH_MAX_API_UNITS` | Retrieval guard | Not required at runtime | No | Configured locally | Do not enable metered retrieval |

No `NEXT_PUBLIC_` variables expose credentials.

## Git audit

- Branch: `main`.
- Remote: configured as `origin`.
- Local `main` and `origin/main` point to the same existing commit.
- Local changes are uncommitted and include the approved application updates.
- No force-push is indicated.
- Tracked-file and Git-history scans found no credential-pattern matches or tracked confidential snapshot paths.
- `.env.local`, credentials, snapshots, diagnostics, usage ledgers and Semrush import/export folders are excluded by `.gitignore`.

## Deployment prerequisites

1. Decide whether this is an authenticated private client deployment. If yes, implement and test server-enforced auth before deployment.
2. Configure only required server-side Vercel variables using safe secret handling.
3. Add the validated snapshot bundle to `SEMRUSH_SNAPSHOT_JSON`; do not commit the bundle.
4. Confirm client-data authorization before enabling AI providers with Fortinet data.
5. Replace or migrate the interactive `next lint` script to a non-interactive ESLint command if lint is required in CI.
6. Re-run production browser tests with a real browser session and capture fresh screenshots.

## Recommended Git commands after approval

```powershell
git status
git diff --check
git add <reviewed-files-only>
git commit -m "Prepare Fortinet dashboard for deployment"
git fetch origin
git diff --check origin/main...main
git push origin main
```

Do not force-push unless a separately reviewed history conflict makes it unavoidable; if that happens, use `git push --force-with-lease` only after confirming remote work is preserved.

## Vercel commands after approval

```powershell
npm ci
npm run build
npm run start
```

Configure the environment variables in Vercel’s server-side project settings, then deploy through the approved Vercel workflow. No deployment was performed during this audit.
