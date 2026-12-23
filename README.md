# Fortinet SEO & Marketing Intelligence Dashboard

The final application is a Next.js App Router dashboard with live Google Search Console reporting, Ask AI (questions in plain language, typed or spoken) and stored Semrush snapshots.

Every report has the same sections: Key Metrics, Performance Overview (one chart at a time), Detailed Performance (one table at a time, with Excel and CSV) and Insights & Recommendations.

Ask AI retrieves and calculates figures in code. Tables and rankings need no AI request. Claude writes the explanation only when a question asks for one, within the spending limits; without it, the answer still shows the figures. "Last week" is the previous Monday-Sunday week that Search Console has finalized, in Ask AI and in the dashboard.

## Local setup

```powershell
npm install
Copy-Item .env.example .env.local
# Fill the server-side values in .env.local
npx tsc --noEmit
npm run build
npm run dev
```

Open `http://localhost:3000`.

Required GSC variables are `GSC_SITE_URL`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, and `GOOGLE_PRIVATE_KEY`. Ask AI uses Claude (`ANTHROPIC_API_KEY`, see `.env.example`). The older Gemini and Groq providers stay disabled. Semrush is manual snapshot retrieval only; it is never called by dashboard startup, filtering, chart changes or exports. Run `npm run semrush:plan` before any paid retrieval and use `npm run semrush:fetch -- --confirm` only after reviewing the plan.

## Manual Semrush imports

Place confidential `.csv`, `.xlsx` or `.xls` exports in `data/imports/semrush/`. The importer supports monthly historical trend exports with columns such as `Date`, `Organic Keywords`, `Organic Traffic`, `Organic Traffic Cost` and `Semrush Rank`, plus individual keyword exports with `Keyword`, `Position`, `Date`, `Domain` and `Database`. Individual keyword positions produce ranking distributions and average position; aggregate trend exports remain clearly marked as limited and do not receive fabricated distributions.

```powershell
npm run semrush:import -- --dry-run
npm run semrush:import
# Or import one file from another location:
npm run semrush:import -- --file="C:\path\to\semrush-export.xlsx"
```

Validated snapshots are written to `data/fortinet/semrush/` and consumed by the Semrush source selector and report views. Imported files and snapshots are excluded from Git. `npm run test:semrush-import` runs synthetic in-memory importer checks and never displays client data.

For the separately authorized current Semrush retrieval plan, review the `domain_rank` schema first, then run exactly one current-row request with `npm run semrush:fetch-current -- --confirm`. It costs 10 API units and writes a validated limited snapshot; it is never called by normal dashboard interactions.

## Production

The approved production setup is a single VPS: see [DEPLOYMENT_VPS.md](DEPLOYMENT_VPS.md). Open dependency advisories: [SECURITY_DEPENDENCIES.md](SECURITY_DEPENDENCIES.md).

Ask AI does not work on Vercel, because the spend ledger needs a persistent disk. `vercel.json` stops Vercel from building the branch `feature/claude-gsc-conversational-poc`; decide what `main` should do before merging it.

## Vercel

Import the repository as a private project, add the same environment variables in Vercel, and deploy only after client access protection is configured. No Python service or localhost API is required.

## Current limitations

- The Figma design was implemented from `design_reference/Untitled.png` because the Figma URL was not accessible in this environment.
- Production build execution is blocked in the Codex sandbox by Windows `spawn EPERM`; run `npm run build` locally.
- Semrush is connector-ready but not exercised because requests consume paid API units.
- The existing Dynamic Reports database/sync path remains in place; live GSC sync is triggered before dynamic chat requests when configured.
