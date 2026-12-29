# Semrush data availability

This dashboard uses stored, validated Semrush snapshots only. Stored data ends 30 days after its retrieval, see `SEMRUSH_AND_AI.md`. Normal dashboard use never makes a Semrush API request. Semrush estimated traffic is not equivalent to GSC clicks or GA4 sessions.

## Availability classification

### A. Successfully retrieved with existing access

- Current domain rank snapshot: one Fortinet row, observed cost 10 API units.
- Historical domain overview: two monthly rows, observed cost 20 API units.
- Historical organic keyword snapshot: 20 rows, observed cost 1,000 API units.
- Organic competitor snapshot: 20 rows, observed cost 4,000 API units.
- Subdomain snapshot: 20 rows, observed cost 1,000 API units.
- Organic landing-page snapshot: 20 rows, observed cost 1,000 API units.
- The known successful Fortinet retrievals total 7,030 units.

These are historical observations from this project, not a current balance check or universal pricing guarantee. The last observed account balance was 2,480 units on 14 December 2026.

### B. Billable API reports

Additional Organic Research, domain overview, competitor, subdomain and landing-page reports may be available through eligible standard API access and sufficient units. Exact cost depends on the report, database, rows and export parameters. No further requests were made for this implementation.

### C. Subscription, project or permission dependent

- Enterprise Prompt Tracking and AI Optimization visibility require an eligible Enterprise subscription, workspace/project access and the relevant permissions.
- Brand visibility, mentions, citations, competitor visibility and Share of Voice depend on the corresponding eligible project and report access.
- An Enterprise workspaces request previously returned HTTP 403 Forbidden.
- Standard API units do not automatically grant Enterprise access.
- AI Visibility Toolkit UI access does not establish direct API entitlement.
- Enterprise API documentation states that Enterprise endpoints do not consume standard API units, but account entitlement and project access are still required.

### D. Not available from Semrush as currently configured

- LLM referral traffic requires GA4 referral attribution.
- Direct traffic and conversion events require GA4.
- Bing AI citations require an appropriate Bing data source.
- New content, content refresh and internal linking require CMS, crawler or internal records.
- Infographic performance requires internal content records.

These unavailable values are not represented as zeroes. Some may become available through another eligible Semrush report or subscription, so this document does not describe them as permanently impossible.

## Important distinctions

- Google AI Overview SERP features and Enterprise AI Optimization Prompt Tracking are different reports.
- Claude or MCP integration cannot bypass Semrush subscription or workspace restrictions.
- A Semrush rank or estimated traffic value is not a GSC average position, GSC click total or GA4 session count.
- Stored snapshots preserve their actual reporting period and limited coverage. The dashboard does not invent daily trends, missing ranking positions or historical comparisons.

## Official references

- [Semrush API overview](https://developer.semrush.com/api/v4/seo/overview/)
- [Semrush Enterprise API overview](https://developer.semrush.com/api/v4/enterprise/overview/)
- [Semrush available data](https://developer.semrush.com/api/v4/introduction/available-data/)
- [Google Search Analytics query](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)
- [Google Search Console data limits](https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data)
