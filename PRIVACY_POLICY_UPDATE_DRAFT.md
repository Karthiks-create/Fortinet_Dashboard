# Privacy policy update: for review, not published

The new text is in [app/privacy/page.tsx](app/privacy/page.tsx) and can be read locally at `http://localhost:3000/privacy`. The policy on the production site is unchanged. It is published automatically with the next production deployment, so review it before that release.

## What changed

| Section | Change |
| --- | --- |
| Google Analytics 4 data | In use instead of planned: OAuth consent, read-only permission, the data types retrieved, the credentials and where they are kept |
| Other data we handle | Ahrefs added next to Semrush; what our requests to them contain |
| AI processing by Anthropic Claude | Summaries of Google Analytics, Ahrefs and Semrush data can now be sent, with the categories listed; personal details are removed first |
| Service providers and sharing | Ahrefs and Semrush added; Vercel and Upstash also hold the Google Analytics credentials and copies of reports |
| How long data is kept | Periods for Google Analytics reports and tokens, Ahrefs positions, stored Ahrefs and Semrush reports, and request records |
| How to withdraw Google access | The steps for Google Analytics 4 |
| How to request deletion | Removal of stored Google credentials and cached reports on request |
| Sign-in page | "It uses read-only access to Google Search Console and Google Analytics 4." |

## Decisions and checks before publishing

1. **Google Limited Use.** Google allows transfers of user data only for features the user can see, with consent where its policy requires it. The page says Google Analytics summaries are sent to Anthropic only to answer a user's question and only where the client has authorized it. The person responsible for the Google Cloud project should confirm that this matches the consent given and the data-use answers on the OAuth consent screen.
2. **Ahrefs and Semrush terms.** Confirm that the licence of each account allows showing its data to the client and processing summaries of it with Claude. The page does not claim that a licence covers this.
3. **Anthropic.** The page makes no promise about how long Anthropic keeps data or whether it uses it for training. It refers to Anthropic's own terms.
4. **Production switches.** If a source stays off in production, change its section back before publishing. `GA4_AI_ACCESS_AUTHORIZED` and `AHREFS_AI_ACCESS_AUTHORIZED` decide whether a source reaches Claude.
5. **Retention.** The periods assume that `GA4_CACHE_TTL_MINUTES`, `CONTEXT_TTL_MINUTES` and `DATASET_TTL_MINUTES` are not set, or not above 360, 30 and 60.
6. **Date.** Set "Last updated" to the day of publication, and tell existing users about the change to how Google data is used.

## Where the statements come from

| Statement | Code |
| --- | --- |
| Data types and read-only access | `lib/ga4/reports.ts`, `lib/ga4/client.ts` |
| Retention of Google Analytics reports | `lib/ga4/service.ts` |
| Retention of Ahrefs positions | `lib/ahrefs/rankings.ts` |
| Removal of personal details before AI processing | `lib/private-text.ts` |
| Permission for each source before Ask AI reads it | `lib/provider-access.ts`, `lib/provider-ai-tools.ts` |
| Conversation data tied to its session and deleted at sign-out | `lib/shared-answers.ts` |
