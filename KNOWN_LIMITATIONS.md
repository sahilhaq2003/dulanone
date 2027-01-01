# Known Limitations — Dulan One 2.0 (release 2.0.0-rc.1)

This release is **not production-ready**. It is ready to be installed on staging, type-checked, tested against MySQL and acceptance-tested.

## Verification gaps (build environment)

1. **No dependency install was possible**, so there is no `package-lock.json`, and the following were not run: backend/frontend `tsc`, ESLint, Prisma `validate`/`generate`/`migrate`, Vite production build, Docker builds, backend integration tests (11) and frontend tests. Expect type and lint fixes on the first `npm install && npm run typecheck && npm run lint`. Commit the generated `package-lock.json`.
2. **No MySQL server was available.** The schema was generated and relation-checked by the project's own generator, and the legacy migration was validated against the real dump in SQLite only. The MySQL writer path has not run.
3. **No UI was run in a browser.** Layout, responsiveness, accessibility and dark mode have not been visually verified.
4. **No performance or load testing.** No performance figures are claimed.
5. **The company website could not be reached** from the build environment. The service catalogue therefore contains only services, packages and industries found in the legacy data; nothing was invented. Review and complete it in Catalogue after migration.

## Sales performance upgrade (January 2027)

See section 13 of `docs/reports/SALES_PERFORMANCE_UPGRADE.md`: open management decisions, Lost email recipients, and the migration not yet run on a copy of production.

## Functional gaps

| Area | Limitation |
|---|---|
| Social publishing | Only Meta (Facebook Pages / Instagram Business) has an API publishing path, and it has never been run against Meta. LinkedIn, TikTok, YouTube, X and "other" are manual (reminder → post → confirm with URL). Meta app review and permissions are the company's responsibility. |
| Ads | Spend, reach, clicks etc. are entered manually; no ads-API import. Reports label manual data as such. |
| AI assist | Direct Anthropic API and n8n paths are written but untested against live services. The n8n workflow JSON has not been imported into n8n. |
| Google | Only Google Calendar event creation for meetings; OAuth flow untested. No Gmail/Drive sync. |
| Service catalogue PDF | The legacy brochure-style catalogue PDF was not rebuilt; invoices, quotations and report exports have PDFs. |
| Sales commission | Commission agreements and team fees exist; automatic commission statements from deals (legacy `sales_statements166`, 0 rows) are not automated. |
| MFA | Optional per user; no organisation-wide "MFA required for role X" policy. |
| Offline / PWA | Legacy offline page and service worker not carried over. |
| Productivity scoring | Not built (deliberately: needs a company-approved scoring policy). Utilisation, billable % and on-time % reports are available. |
| Multi-currency | LKR default; currency fields exist and conversion helpers are tested, but FX revaluation is not implemented. |
| Real-time | Socket connections authenticate at connect time; a revoked user is disconnected at next reconnect, not instantly. Rate limiting is per process (use a shared store for multiple instances). |
| Localisation | English UI only; Sinhala/Tamil not included. |
| Email | Plain-text emails; no HTML templates or inbound email handling. |

## Data notes

- Modules with no legacy data start empty: time tracking, leave, ad campaigns, risks, change requests, research, publishing queue.
- Legacy remember-me devices are not migrated; users sign in once with their existing passwords.
- Legacy `workflow_alerts` are folded into notification de-duplication keys rather than kept as separate rows.
- Labour cost in project and client profitability reports is an **estimate** (approved hours × effective labour rate) and is not posted to the ledger.
