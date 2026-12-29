# Semrush data: requests, retention and AI

## How it is used

- Reports and Ask AI read stored Semrush data only. Opening a page, changing a filter or date, exporting and asking a question never make a Semrush request.
- New data is requested one dataset at a time, in the Refresh menu of a report. This needs the four `SEMRUSH_…` switches, administrator access (`ADMIN_REFRESH_PASSWORD`), an account balance confirmed less than 15 minutes ago, enough units under the limits, and a confirmation of the highest cost. A failed request is not repeated, and the stored data stays as it was.
- Limits: 5,000 units a month (10,000 in December 2026 only), 2,500 a day, 1,200 per request. Units are reserved in the ledger before a request and settled with the actual cost afterwards. On December 29, 2026 only, 3,500 units a day were approved and 2,910 used.
- Dates: Semrush gives a date for each country and the day it last checked each keyword, and the tables show them. Pages, subdomains, competitors and the domain overview have none; their tables name the day of retrieval.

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

Paid requests are only sent with the read-only key "Fortinet Dashboard", which ends in `gQw4`. It is recognised by a fingerprint of the whole key in `lib/semrush-balance.ts`, and any other key is refused. A new key therefore needs a new fingerprint there. `npm run semrush:budget -- key` shows the last four characters of the configured key. Units belong to the Semrush user, not to a key, so other company projects may use the same units, and changing the key does not reset anything.

Version 4 of the API has no request for the units left. An administrator therefore confirms them in the Refresh menu:

- The number counts for 15 minutes and for this key only.
- The first request is the latest domain overview, for up to 10 units. The others wait until its answer has shown that the balance fits. After that the key counts as verified for 24 hours, as long as the figures keep fitting.
- 20,000 units always stay for other projects.
- Each answer names its cost and the units left. Semrush does not document these values, so a missing, unreadable or higher balance stops everything until it is confirmed again. So does use by others of more than 500 units before the first answer, or of more than 1,000 after a confirmation.
- Requests are made one at a time. A failed request is never repeated, and it also ends the confirmation.
- The overview can only be requested once in 24 hours. If a balance has to be verified again within that time, paid requests wait until then.

To compare the ledger with Semrush, export My Profile > Query log > API Queries as CSV and run `npm run semrush:budget -- reconcile <file.csv> +05:30`, with the time zone of the log. The file may contain queries of other projects. It is read on this computer, only totals are shown, and it should be deleted afterwards.

## Questions for Semrush support

1. How can we read the units left for a version 4 API key without using units? Is `metadata.usage.api_units_left` in the answers of the MCP server a reliable value for that?
2. May we send results from the API or MCP server to a third-party AI model (Anthropic's Claude API) to write summaries for our reports? If so, under which plan or agreement, and does using your MCP server count as an official integration?
3. May we show API data in a password-protected dashboard to one client whose website we report on? Is attribution required, and may the client export it as CSV, Excel, PDF or PowerPoint?
4. May we keep monthly figures for longer than one month, for example 24 months, to show trends? If so, please confirm this in writing. Does it also cover figures we calculate from the data?
5. If we request the same month again, does the one-month period start again for that data?
