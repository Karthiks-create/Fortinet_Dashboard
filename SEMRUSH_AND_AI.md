# Semrush data: requests, retention and AI

## How it is used

- Reports and Ask AI read stored Semrush data only. Opening a page, changing a filter or date, exporting and asking a question never make a Semrush request.
- New data is requested one dataset at a time, in the Refresh menu of a report. This needs the four `SEMRUSH_…` switches, administrator access (`ADMIN_REFRESH_PASSWORD`), a readable account balance, enough units under the limits, and a confirmation of the highest cost. A failed request is not repeated, and the stored data stays as it was.
- Limits: 5,000 units a month, 2,500 a day, 1,200 per request. Units are reserved in the ledger before a request and settled with the actual cost afterwards.

## Retention

The [terms](https://www.semrush.com/company/legal/terms-of-service/) do not allow keeping data for more than one month without written consent. Every part of the stored data therefore ends 30 days after **its own** retrieval. Refreshing one dataset does not extend another one. In Redis the entries expire by themselves; local copies are ignored after their end but stay on the disk until they are deleted:

```
npm run semrush:budget -- snapshots upload          # local copies to shared storage, with their end dates
npm run semrush:budget -- snapshots expire          # lists local copies and their end dates
npm run semrush:budget -- snapshots expire delete   # deletes local copies that have ended
```

`SEMRUSH_EXTENDED_RETENTION_DAYS` sets a longer period. Use it only with Semrush's written consent.

## AI

The terms exclude using the data as input for AI systems, except through Semrush's own integrations. Semrush figures are therefore never sent to Claude. Code writes the answer about them, and in a mixed question Claude receives the other sources only. Every request is checked again just before it is sent. `SEMRUSH_AI_ACCESS_AUTHORIZED=true` removes this block; set it only with written consent.

## API key and balance

Keys that start with `semrtk` belong to version 4 of the API. The free balance request belongs to version 3 and refuses them, and version 4 documents no balance request. Units belong to a user, so the balance shown on the website counts only if the key belongs to the same user. Until `SEMRUSH_BALANCE_API_KEY` holds the version 3 key of that user, no paid request is possible. If a response reports a balance that does not match, all further requests stop.

## Questions for Semrush support

1. Does the version 4 API key belong to the same user and unit balance as the version 3 key on our Subscription info page? How can we read the balance for a version 4 key without using units?
2. May we send results from the API or MCP server to a third-party AI model (Anthropic's Claude API) to write summaries for our reports? If so, under which plan or agreement, and does using your MCP server count as an official integration?
3. May we show API data in a password-protected dashboard to one client whose website we report on? Is attribution required, and may the client export it as CSV, Excel, PDF or PowerPoint?
4. May we keep monthly figures for longer than one month, for example 24 months, to show trends? If so, please confirm this in writing. Does it also cover figures we calculate from the data?
5. If we request the same month again, does the one-month period start again for that data?
