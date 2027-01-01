# Changelog

All notable changes to Dulan One are recorded here. Versions follow semantic versioning.

## [Unreleased]

### Added
- **Sales performance**: daily, weekly and monthly results calculated from recorded work, personal and management dashboards with the records behind every figure, dated targets, plans, carry-forward, monthly research recap and 15 reports.
- Customer calling form, call evidence (duration and screenshot), stage conditions, stage durations with warnings, follow-up list, Lost reasons with automatic email.
- **Salesperson Leads** (Administration, super administrators only): all leads a person is assigned to or added to the system, including research that is not in the pipeline, with stage, campaign and date filters and Excel, CSV and PDF download.
- Single and bulk assignment and reassignment of research leads with history; individual permissions.

### Changed
- Research leads no longer need approval. Assignment moves a lead into the pipeline. Former approval information stays visible as history.
- Short research form with mandatory source URL and a duplicate check before saving.
- *Lead Management* is replaced by *Sales Performance*.
- PDF reports: long text wraps inside its own row.

### Fixed
- Bulk assignment stopped when a research lead had several phone numbers in one field. Leads and clients now hold the same length as research, and one failing lead is named and no longer stops the others.

See `docs/reports/SALES_PERFORMANCE_UPGRADE.md`.

## [2.1.0] — 2026-12-08

### Added
- **Campaigns** (one sidebar entry): campaign list and workspace with overview KPIs, leads, trials, calendar, packages & scripts and settings. Seeded “14-Day Free Digital Marketing Trial” and “Hardware & Tourism Acquisition” (6 Dec 2026 – 28 Feb 2027).
- Lead intake with duplicate protection (normalised phone/email, business name, Meta lead ID idempotency) and “link to existing record”; inbound/outbound tracks; reassignment with reason.
- Trial contact sequence: WhatsApp intro → information pack after 1 day → call 2 days after the pack → disqualify only after a logged unanswered call; replies and booked calls pause it. WhatsApp deep links with approved templates.
- 14-day trial lifecycle: activation gates (signed agreement file, Finance-verified USD 20 ad budget, accounts, assets, team, start date, capacity), trial project and tasks, Day 1/7/12/14/15/decision milestones with evidence and report figures, 4 posts + 2 reels tracker, paid conversion (A/B, invoice must be paid, Finance activates), fallback offer after the deadline, management-approved closure, late-reply reopen. Daily reminders for milestones, overdue outreach and training.
- Package A (4 tiers) and Package B (5 tiers) in the service catalogue; 11 versioned message templates.
- **Sales training**: 5-day programme for inbound and outbound reps (company, trial, packages, approved scripts, objections, compliance), day-by-day unlocking, server-scored quizzes, practical task and manager sign-off.
- Internal chat as a panel on the right side of every page (full screen on phones), with unread badge.
- New permissions (campaigns.*, trials.*, training.*), topped up once on existing roles.

### Fixed
- Home dashboard scrolled sideways on phones (chart cards did not shrink).
- New leads/clients/projects/proposals/tasks could fail with “A record with the same unique value already exists” after the legacy import: reference counters now continue after the imported legacy counters.

## [2.0.0-rc.1] — 2026-12-07

First release candidate of the rebuilt system. Not yet production-ready — see `KNOWN_LIMITATIONS.md`.

### Added
- New stack: React + TypeScript + Vite SPA, Node.js + Express + Prisma API, MySQL 8, Socket.IO, shared `@dulan/domain` package.
- Relational schema (129 models) replacing the legacy JSON `records` table; generated MySQL DDL and initial Prisma migration.
- Legacy migration tool with SQLite rehearsal, MySQL apply mode, idempotent upserts, `legacy_id_map`, 45 reconciliation checks and a markdown report; legacy file copy tool.
- RBAC with 20 roles, permission grants and record-level scopes; legacy roles mapped.
- Approval centre with multi-stage policies and per-type effects.
- Social media module: 17-state content workflow, versions, internal and client approval with content hash, calendar, research, plans → deliverables, publish queue with idempotency, Meta publishing path, manual publishing reminders, ad budgets/metrics, monthly client reports, AI drafting via Anthropic API or n8n.
- Project management: templates, tasks with workflow, dependencies, milestones, risks, change requests, checklist, timeline (Gantt-style) view, project finance, close-out.
- Time management: server-side timer, manual entries, corrections, weekly timesheets with approval, attendance, leave, workload, utilisation.
- Sales/CRM: pipeline Kanban, activities, lead import with duplicate detection, quotations, conversion, subscriptions, client workspace, portal users.
- Finance: double-entry ledger, invoices with PDF and public payment link, proof review, receipts, billing schedules, expenses, payroll (EPF/ETF), cheques, team fees, period close, financial statements.
- HR: employees with private data separation, departments, reviews, checklists, courses, policies, labour rates.
- Dashboards (company and personal, customisable widgets), 12 reports + client monthly report with CSV/Excel/PDF export, global search.
- Notifications with preferences and email outbox; real-time chat.
- Client portal: overview, content review and comments, invoices.
- Security: rotating refresh tokens with reuse detection, TOTP MFA, AES-256-GCM secret encryption, upload sniffing, CSP, rate limiting, audit log.
- Light/dark theme with the legacy brand palette.
- Docker Compose deployment, Windows-friendly setup/dev/backup scripts, documentation set.

### Changed (from legacy)
- Remember-me devices replaced by refresh-token sessions (users sign in once after migration with their existing passwords).
- Bank and company details moved from code to settings.
- Cron scripts replaced by a database-backed job worker.

### Removed
- PWA offline page and service worker (not carried over).
- Legacy catalogue brochure PDF (not yet rebuilt).
