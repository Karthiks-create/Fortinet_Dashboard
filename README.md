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

Required GSC variables are `GSC_SITE_URL`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, and `GOOGLE_PRIVATE_KEY`. Gemini uses `GEMINI_API_KEY` and optional `GEMINI_MODEL`. Semrush is optional and paid; do not run a Semrush request without approval. The dashboard uses finalized GSC data with a three-day reporting lag.

## Vercel

Import the repository as a private project, add the same environment variables in Vercel, and deploy only after client access protection is configured. No Python service or localhost API is required.

## Current limitations

- The Figma design was implemented from `design_reference/Untitled.png` because the Figma URL was not accessible in this environment.
- Production build execution is blocked in the Codex sandbox by Windows `spawn EPERM`; run `npm run build` locally.
- Semrush is connector-ready but not exercised because requests consume paid API units.
- The existing Dynamic Reports database/sync path remains in place; live GSC sync is triggered before dynamic chat requests when configured.
