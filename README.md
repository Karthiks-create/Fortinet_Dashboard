# Fortinet SEO & Marketing Intelligence Dashboard

The final application is a Next.js App Router dashboard with live Google Search Console reporting, Ask AI (questions in plain language, typed or spoken) and stored Semrush snapshots.

Every report has the same sections: Key Metrics, Performance Overview (one chart at a time), Detailed Performance (one table at a time, with Excel and CSV) and Insights & Recommendations.

**Ranking groups.** Keywords are counted once, in exclusive groups: Position 1, 2–3, 4–10, 11–20, 21–50 and 51–100, with positions above 100 shown apart. [lib/ranking-metrics.ts](lib/ranking-metrics.ts) is the only calculation, for Standard Reports and Ask AI. In Search Console these are classes of *average* positions (1.4 belongs to 2–3), not exact tracked rankings. Ahrefs estimates and Semrush state positions 1–3 together. A count such as "top 10" is made only when a question names it, and is called cumulative.

**Traffic key figures.** GA4 shows sessions, Search Console clicks, Ahrefs and Semrush estimated visits; they never stand in for one another. Section figures use the page rules in `config/clients`. Figures without an approved definition are left out: International Pages, GA4 branded and non-branded sessions, Direct without email and live chat, and "valid" Direct. Users and engagement stay in the table over time, in the report of all channels and in Ask AI.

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

## Ask AI: topics and website sections

Ask AI retrieves from Google Search Console for each question; dashboard selections are not used. What counts as a topic ("SASE") or a section ("Cyberglossary pages") is defined per client under `categories` in `config/clients/<client>.json`:

- `topics`: `keywords` (matched on the search), `urls` (matched on the page address), `aliases` and optional `related` terms.
- `sections`: `paths` of the website, matched from the start of the address.

"SASE keywords" matches the search, "SASE performance" the pages, and "keywords for Cyberglossary pages" every search that led to those pages. The rule used is shown with each answer. Check a new path against real page addresses in Search Console before adding it. A topic that is not configured is matched by its wording and labelled as such; an unknown category gets no figures. Matching is by words and addresses, so it is not a complete semantic classification.

## Ask AI: sources

Ask AI answers from Google Search Console, Google Analytics 4, and the stored Ahrefs and Semrush data. A source named in the question is used as named; another one never takes its place. Ask AI never requests paid data.

- Semrush questions are answered completely in code. Semrush figures are never sent to Claude; in answers from several sources, code adds them after Claude has written about the others.
- Without a period, Semrush answers use the latest retrieved data. A named month that is not stored is reported as missing.
- Misspelled reporting words ("organix traffic") are corrected in code (`lib/question-spelling.ts`) and the correction is shown. Topics, products, quoted text and addresses are left as written.

`npm run test:ask-sources` checks this offline.

Questions the code can read completely are retrieved without a paid request. Otherwise Claude chooses the read-only tools and filters, and code does all calculations. `npm run test:category-agent` checks both offline.

## Production

The chosen production setup is Vercel with Upstash Redis: see [DEPLOYMENT_VERCEL.md](DEPLOYMENT_VERCEL.md). A single VPS remains possible: see [DEPLOYMENT_VPS.md](DEPLOYMENT_VPS.md). Open dependency advisories: [SECURITY_DEPENDENCIES.md](SECURITY_DEPENDENCIES.md).

On Vercel, sign-in and paid AI requests stay off until shared storage is connected and the spend ledger has been moved there. Pushing `main` deploys production.

## Vercel

Follow [DEPLOYMENT_VERCEL.md](DEPLOYMENT_VERCEL.md).

## Current limitations

- The Figma design was implemented from `design_reference/Untitled.png` because the Figma URL was not accessible in this environment.
- Production build execution is blocked in the Codex sandbox by Windows `spawn EPERM`; run `npm run build` locally.
- Semrush is connector-ready but not exercised because requests consume paid API units.
- The existing Dynamic Reports database/sync path remains in place; live GSC sync is triggered before dynamic chat requests when configured.
