# Fortinet SEO & Marketing Intelligence Dashboard

The final application is a Next.js App Router dashboard with live Google Search Console reporting, a Dynamic Reports experience with Gemini/voice support, and a preserved Semrush connector.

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

Required GSC variables are `GSC_SITE_URL`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, and `GOOGLE_PRIVATE_KEY`. AI uses Gemini first and falls back to Groq when configured. Semrush is manual snapshot retrieval only; it is never called by dashboard startup, filtering, chart changes or exports. Run `npm run semrush:plan` before any paid retrieval and use `npm run semrush:fetch -- --confirm` only after reviewing the plan.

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

## Vercel

Import the repository as a private project, add the same environment variables in Vercel, and deploy only after client access protection is configured. No Python service or localhost API is required.

## Current limitations

- The Figma design was implemented from `design_reference/Untitled.png` because the Figma URL was not accessible in this environment.
- Production build execution is blocked in the Codex sandbox by Windows `spawn EPERM`; run `npm run build` locally.
- Semrush is connector-ready but not exercised because requests consume paid API units.
- The existing Dynamic Reports database/sync path remains in place; live GSC sync is triggered before dynamic chat requests when configured.
