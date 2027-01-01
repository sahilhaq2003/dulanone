# Sales Department, Lead Research and Employee Performance Upgrade

**Date:** 1 January 2027 · **Status:** implemented and tested on a separate test database before release.

## 1. Original system

- Research leads went through an approval (Pending Approval → Approved / Rejected / Corrections Requested). Approval created the pipeline lead.
- The research form had many fields that the researcher could not know before speaking to the customer.
- The pipeline allowed moves between stages without checking the calling form, the call duration or a screenshot.
- Calls, follow-ups and targets existed, but a lead had no lasting "first successful contact", win or loss record. Targets were a general module without daily sales figures, working-day rules or dated history.

## 2. Completed updates

| Tasks | Update |
|---|---|
| 02–06 | No approval. Short research form in three sections, validated source URLs, duplicate check before saving with an authorised override |
| 07–09 | Research list with Unassigned/Assigned, saved filters, single and bulk assignment and reassignment, assignment history, individual permissions |
| 10–15 | Main stages New, Contacted, Follow-up 01, Follow-up 02, Won, Lost; calling form A–E; every call kept separately; server-checked conditions; each lead counts once; audited corrections |
| 16–21 | Automatic daily, weekly and monthly targets; warnings; dated target management by employee, role or department |
| 22–28 | Follow-up evidence, stage durations, overdue list, Lost reasons with automatic email, one win per converted lead |
| 29–38 | Shared lead counts, personal and management dashboards with the records behind every figure, plans, carry-forward, reports, recap, separate finance values |
| 39–41 | Audit entries, consistent messages, old records kept and marked as legacy |

## 3. Modified modules

- **Shared rules** (`packages/domain/src`): `salesOps.ts` (new), `sales.ts`, `leads.ts`, `rbac.ts`, `resources.ts`.
- **Backend** (`backend/src`): `modules/sales/` (new), `modules/research`, `pipeline`, `crm`, `campaigns`, `leads`, `resources`, `files`, `finance`, `targets`, `reports`, `jobs/worker.ts`, `seed/seed.ts`.
- **Frontend** (`frontend/src`): `modules/sales/` (new), `pages/salesPerformance.tsx` and `pages/salesPlanning.tsx` (new), `pages/research.tsx`, `leadProfile.tsx`, `sales.tsx`, `leadDashboards.tsx`, menu and routes. *Lead Management* is replaced by *Sales Performance*; the old address redirects.

## 4. Affected database tables

- **Extended:** `leads`, `sales_calls`, `lead_research`.
- **New:** `lead_qualifications` (calling form), `lead_contact_events` (first successful contact, one per lead), `lead_win_events` (one per lead), `lead_lost_events`, `lead_stage_history`, `lead_assignments`, `lead_follow_ups`, `sales_target_settings`, `sales_plans`, `research_recaps`.

## 5. Migration

`backend/prisma/migrations/20270101000000_sales_performance`. It only adds columns, tables and indexes; it drops nothing.

- Existing leads are marked `legacy`. Leads that were already contacted are marked `legacyContact` and can never create a new contact.
- The former research status is copied to `legacyStatus`. Pending Approval and Approved become *Active*, Corrections Requested becomes *Draft*, Rejected stays as history. Approver, date and remarks stay.
- When a lead entered its stage was not recorded before, so its duration is measured **from the day of the upgrade**.
- Missing information in old records is not invented.

Tested on a database with old-style records: all former values were unchanged afterwards. **Not tested on a copy of the production database.**

## 6. Lead research workflow

1. The researcher fills in business and contact, digital presence, and source and campaign. *Save as draft* needs only basic details and does not count.
2. *Save lead* requires business name, industry, type, city, phone, a recommended service, notes, the source platform and at least one valid source URL.
3. The system compares name, phone, WhatsApp, email, website and source URLs with research leads, pipeline leads and clients. A confirmed duplicate is refused. People with the duplicate permission can continue with a reason.
4. The lead is visible and counted at once, as *Unassigned*.
5. An authorised person assigns one lead, selected leads, or all leads that match the filters. The leads appear in the salesperson's pipeline under **New**. Assignment does not change the research count.
6. Reassignment needs a reason and keeps stage, history and follow-ups.

## 7. Sales pipeline workflow

| Move | Conditions checked by the server |
|---|---|
| New → Contacted | Done by the assigned salesperson; an answered call with duration and screenshot; completed calling form |
| Contacted → Follow-up 01 | Recorded follow-up call with screenshot, outcome, next action and next date. If answered, also duration, customer response and meeting status (or why there is none) |
| Follow-up 01 → 02 | The same from a new call, plus the package discussion and, if answered, the objections |
| → Won | Only by converting the deal. Default rule: a manager confirms the deal. Alternative: Finance has verified a payment |
| → Lost | Reason category and a meaningful explanation; an email is queued for the chosen recipients |

Unanswered and busy calls stay in New with a contact state. Calling form answers can be *Not Disclosed*, *Customer Declined to Answer* or *Not Applicable*. Package B can be offered only after Package A is rejected. Campaign, trial and agreement stages still exist and are shown only when they hold leads.

## 8. Target calculation

- **Customer acquisition** counts first successful contacts (one per lead, for ever). Follow-ups, repeated calls and unanswered calls are separate figures.
- **Lead research** counts valid, submitted research leads on the day they first became valid.
- The employee target overrides the role target, which overrides the department target. Each change is a new dated record with a reason, so earlier periods keep the target that was valid then.
- Weekly target: the given figure, or daily × working days. Monthly: the given figure, or daily × working days. Work days, personal schedules, holidays and approved leave are considered.
- A day is *Missed* only after the working day has ended, and never before the first target starts.
- The form proposes 20 a day, 25 days, 500 a month, 50 wins and 100% follow-ups for acquisition, and 30 a day and 720 a month for research. No employee name is in the code.

## 9. Permissions

| Permission | Allows |
|---|---|
| `research.view`, `research.create`, `research.edit` | See, add or edit research of other researchers |
| `research.duplicates.resolve` | Continue despite a duplicate, with a reason |
| `leads.assign`, `leads.assign_bulk`, `leads.reassign`, `leads.reassign_bulk` | Four separate assignment rights |
| `sales.leads.view_all`, `sales.leads.view_employee` | See all leads or the leads of individual employees |
| `sales.performance.view` | Performance of other employees |
| `sales.targets.manage` | Targets and plans |
| `sales.corrections.manage` | Void a contact or win, reopen or move back a lead |
| `sales.settings.manage` | Stage durations, win rule, Lost recipients |

The update gives them once to Director, Sales Manager and (without the sales rules) Marketing Manager. Change them under *Roles and Permissions*. The server checks every action; hidden buttons are not the protection.

## 10. Notifications and warnings

The worker process must be running.

| Event | Who | When |
|---|---|---|
| Assignment or reassignment | New (and former) salesperson | At once |
| Stage duration approaching or exceeded (New 2, Contacted 2, Follow-up 01 2, Follow-up 02 3 days) | Salesperson; summary to management | Once per lead, stage and level |
| Follow-up overdue | Salesperson, in the app and by email | Repeats until handled (existing setting) |
| Target still open | Employee | In the last two hours of the working day |
| Target missed | Employee; summary to management | Once, after the working day |
| Lead lost | Chosen recipients, by email and in the app | At once; one email per person |

Warnings never move a lead. Limits can be counted in calendar or working days.

## 11. Dashboard definitions

Every figure is the number of records in its *View* list, so a figure and its list cannot differ. The same functions produce the reports.

| Figure | Definition |
|---|---|
| Valid research leads | Research leads that first became valid in the period |
| Assigned / Unassigned | Active research leads with / without a salesperson, as of now |
| New contacts | First successful contacts in the period that were not voided |
| Call attempts, answered, unanswered | Recorded calls by outcome |
| Follow-up completion | Due follow-ups completed ÷ due follow-ups |
| Won / Lost | Win records / loss records in the period |
| Conversion | Won in the period ÷ new contacts in the period; also shown for the contacts of this period only |
| Potential, quoted, confirmed, invoiced, pending, verified, refunded, outstanding | Separate values that are never added together |
| Recognised revenue | Verified payments less refunds |

Reports (*Reports Centre*, CSV, XLSX and PDF): daily research, daily acquisition, weekly and monthly performance, campaigns, industries, missed targets, lead assignments, overdue leads, follow-up completion, won leads, lost leads, department performance, monthly research recap, finance reconciliation.

## 12. Test scenarios and results

Run on 1 January 2027 against a separate MySQL 8.4 database on this computer.

| Suite | Result |
|---|---|
| Shared rules (`packages/domain`) | 81 of 81 passed |
| Sales workflow, integration (`sales.test.ts`) | 14 of 14 passed |
| Leads, follow-ups and payments, integration (`leads.test.ts`) | 10 of 10 passed |
| General API, integration (`api.test.ts`) | 22 of 22 passed |
| Frontend | 46 of 46 passed |
| Backend security units / legacy migration | 6 of 6 / 3 of 3 passed |
| Type checks, lint, production builds | No errors |


| Scenario | Checked by | Result |
|---|---|---|
| 1–3 Research without approval, visible at once, no sales task before assignment | `sales.test.ts` "1-3" | Passed |
| 4–5 Missing source URL, duplicate | "4-5", form test | Passed |
| 6–10 Single and bulk assignment, New stage, research count, reassignment | "6-10", list test, browser | Passed |
| 11–15 Unanswered and busy calls, form, screenshot, duration | "11-15" | Passed |
| 16–20 First contact counts once, Follow-up 01 and 02 | "16-19", browser (first contact) | Passed |
| 21–22 Stage duration and overdue follow-up notifications | "20-21", `leads.test.ts` | Passed |
| 23–24 Lost reason and email | "22-23", browser (form) | Passed; the email was checked in the queue, not in a real mailbox |
| 25 Won calculations | "24", "24b" | Passed |
| 26–27 20 a day, 500 for 25 days | "25-32" | Passed |
| 28 Monthly winning target | "25-32" | Passed with 50; 20 is a setting (see 13) |
| 29–30 30 a day, 720 a month | "25-32" | Passed |
| 31–32 End-of-day warnings, history after target changes | "25-32" | Passed |
| 33–34 Permissions, unauthorised actions | "33-35" | Passed |
| 35–37 Counts against the database, periods, repeated requests | "36-37, 40" | Passed |
| 38 Finance figures | "24, 38" | Passed |
| 39 Historical records | "39", migration test | Passed |
| 40 Reports, plans and recap | "36-37, 40", "T15, T35-T37" | Passed |

In a real browser, as researcher, salesperson, manager and administrator: duplicate warning, recording a call with a screenshot, saving the calling form, moving to Contacted, marking as lost, assigning two leads, opening the records behind a figure, and phone width (390 px) for the research form, research list, My Performance, plans and recap. Follow-up 01/02, conversion to Won and saving a target were tested through the API, not clicked in the browser.

## 13. Remaining issues and limitations

1. **Winning target:** Task 17 says 50 a month, test scenario 28 says a minimum of 20. The form proposes 50. Management must decide.
2. **Research target:** 30 a day × 25 days is 750, but the specification says 720. 720 is used as the monthly figure.
3. **Detailed calling form:** management's final version was not supplied. The current form follows sections A–E of the specification.
4. **Lost emails** go to nobody until recipients are chosen under *Sales Targets & Rules*.
5. Targets are **not** created automatically; see 14.
6. The migration has not been run on a copy of production, and real email delivery was not tested.
7. Screenshots are checked for presence and file type. The system cannot confirm what an image shows.
8. Leads that were already contacted before the upgrade do not count toward the new contact target.

## 14. Deployment

> A push to `main` deploys to production. That process runs the migration and the seed automatically.

1. The deploy script backs up the database before pending migrations (`~/dulanone/backups` on the server) and stops if the backup fails. For a manual installation run `npm run db:backup` first.
2. Recommended: run `npx prisma migrate deploy` on a copy of production first and compare lead and research numbers.
3. Deploy. Manual installation: `npm ci`, `npm run build`, `cd backend && npx prisma migrate deploy && node dist/seed/seed.js`, then restart API and worker. The seed is repeatable and adds the new permissions once.
4. Check that the **worker** is running; warnings and emails depend on it.
5. Under *Sales Targets & Rules*: set the acquisition target for Sachini and the research target for Ruwanthi, choose the Lost email recipients, and check the stage durations and the win rule.
6. Check both employees' roles, work schedules and the holidays of the year.
7. Create one test lead, assign it and mark it as lost to check the email.

**Rollback:** the previous version can run on the migrated database structure, but it does not know the new research status *Active*. For a full rollback restore the backup from step 1.
