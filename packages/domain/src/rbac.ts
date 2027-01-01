/**
 * Role-based access control. Permissions are strings ("module.action"); a role
 * grants a permission with a record scope. Roles and grants live in the
 * database and are editable by administrators; these are the seed defaults.
 */
export type Scope = 'all' | 'department' | 'team' | 'assigned' | 'own';
export const SCOPE_RANK: Record<Scope, number> = { own: 0, assigned: 1, team: 2, department: 3, all: 4 };

export const PERMISSIONS = {
  'dashboard.view': 'View dashboards',
  'dashboard.finance': 'See financial KPIs on dashboards',
  'clients.view': 'View clients', 'clients.create': 'Create clients', 'clients.edit': 'Edit clients', 'clients.delete': 'Archive clients',
  'leads.view': 'View leads', 'leads.create': 'Create leads', 'leads.edit': 'Edit leads', 'leads.delete': 'Archive leads', 'leads.import': 'Import leads',
  'sales.pipeline.view': 'View sales pipeline', 'sales.deals.manage': 'Manage deals & convert won deals', 'sales.calls.log': 'Log sales calls & shifts',
  'sales.calls.review': 'Review sales calls', 'sales.commissions.view': 'View commissions', 'sales.targets.manage': 'Manage employee sales & research targets, plans and working days',
  'sales.leads.view_all': 'View all sales leads', 'sales.leads.view_employee': 'View leads of individual employees (scope: team / all)',
  'sales.performance.view': 'View sales & research performance reports of other employees', 'sales.corrections.manage': 'Authorised corrections: void contacts and wins, reopen or move leads back',
  'sales.settings.manage': 'Sales rules: stage durations, winning criteria, Lost email recipients',
  'targets.view': 'View own sales & marketing targets and record authorised achievements', 'targets.manage': 'Create, assign and monitor sales & marketing targets (scope: team / department / all)',
  'targets.approve': 'Verify manually recorded target achievements', 'targets.configure': 'Configure target categories, KPIs, teams and working days',
  'quotations.manage': 'Manage quotations', 'proposals.manage': 'Manage proposals',
  'campaigns.view': 'View sales campaigns', 'campaigns.manage': 'Create & configure campaigns, templates and reassign leads',
  'trials.manage': 'Run 14-day trials (enrol, onboard, milestones, conversion requests)', 'trials.verify_payment': 'Verify trial ad-budget and conversion payments',
  'trials.close': 'Approve trial closures and reopen late replies',
  'research.prospects': 'Lead research workspace (own research)', 'research.view': 'View research leads of all researchers', 'research.create': 'Create research leads', 'research.edit': 'Edit research leads of any researcher', 'research.duplicates.resolve': 'Save a research lead that matches an existing business (e.g. a separate branch)', 'research.review': 'View all lead research and researchers’ results',
  'research.documents.view': 'View all research documents', 'research.documents.manage': 'Upload, assign, edit and delete research documents',
  'leads.assign': 'Assign a research lead to a salesperson', 'leads.assign_bulk': 'Assign many research leads at once', 'leads.reassign': 'Reassign a lead to another salesperson', 'leads.reassign_bulk': 'Reassign many leads at once',
  'leads.approve': 'Former lead approval (kept for historical records; nothing waits for approval any more)',
  'training.view': 'Take assigned sales training', 'training.manage': 'Manage training programmes, assign and sign off trainees',
  'services.view': 'View service catalogue', 'services.manage': 'Manage services', 'packages.manage': 'Manage service packages',
  'projects.view': 'View projects', 'projects.create': 'Create projects', 'projects.edit': 'Edit projects', 'projects.delete': 'Archive projects',
  'projects.tasks.edit': 'Create and edit tasks', 'projects.tasks.complete': 'Complete and review tasks',
  'projects.templates.manage': 'Manage project templates', 'projects.finance.view': 'View project finance', 'projects.risks.manage': 'Manage risks & issues',
  'projects.changes.manage': 'Manage change requests',
  'social.view': 'View social media workspace', 'social.clients.manage': 'Manage social client onboarding', 'social.plans.manage': 'Manage monthly plans & campaigns',
  'social.research.edit': 'Create research', 'social.research.approve': 'Approve research', 'social.content.create': 'Create content items',
  'social.content.edit': 'Edit content & move through production', 'social.content.approve': 'Internal content approval',
  'social.content.client_review': 'Client review of content', 'social.publish': 'Schedule & publish content', 'social.ads.manage': 'Manage advertising budgets & metrics',
  'social.reports.manage': 'Generate client reports', 'social.ai.use': 'Use AI content generation',
  'time.track': 'Track own time', 'time.view_team': 'View team time & workload', 'time.approve': 'Approve timesheets', 'time.reports': 'Time reports',
  'time.rates.manage': 'Manage labour rates & see labour cost', 'attendance.manage': 'Manage attendance',
  'finance.view': 'View finance', 'finance.journals.post': 'Post journals', 'finance.invoices.manage': 'Manage invoices', 'finance.receipts.manage': 'Record receipts',
  'finance.expenses.submit': 'Submit expenses & claims', 'finance.expenses.approve': 'Approve expenses', 'finance.cheques.manage': 'Manage cheques',
  'finance.payroll.view': 'View payroll', 'finance.payroll.manage': 'Run payroll', 'finance.periods.close': 'Close financial periods',
  'finance.reports': 'Financial reports', 'finance.team_payments.manage': 'Team fees & payment advices',
  'employees.view': 'View employees', 'employees.manage': 'Manage employees', 'employees.private': 'See salary, NIC & bank details',
  'departments.manage': 'Manage departments', 'leave.request': 'Request leave', 'leave.approve': 'Approve leave',
  'documents.view': 'View documents', 'documents.manage': 'Manage documents', 'chat.use': 'Use internal chat',
  'notifications.announce': 'Send management announcements to staff',
  'approvals.view': 'Use approval centre', 'reports.view': 'View reports', 'reports.export': 'Export reports',
  'admin.users': 'Manage users', 'admin.roles': 'Manage roles & permissions', 'admin.settings': 'System settings',
  'admin.workflows': 'Workflow settings', 'admin.delete': 'Delete any record (archive, restore and permanent delete)', 'admin.integrations': 'Manage integrations', 'admin.audit': 'View audit logs',
  'portal.access': 'Client portal access',
} as const;
export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export type Grant = { permission: string; scope: Scope };
export interface RoleDef { key: string; name: string; grants: (string | [string, Scope])[] }

/** Lead Research Executive: only their research workspace and personal basics — no company-wide data. */
export const RESEARCHER_GRANTS: (string | [string, Scope])[] = ['research.prospects', 'research.documents.manage', ['leads.view', 'own'], ['leads.edit', 'own'], 'time.track', 'leave.request', 'chat.use', 'training.view'];

const staffBase: (string | [string, Scope])[] = [
  'dashboard.view', 'time.track', 'leave.request', 'chat.use', 'approvals.view', 'documents.view', 'finance.expenses.submit', 'training.view',
  ['projects.view', 'assigned'], ['projects.tasks.edit', 'assigned'], ['clients.view', 'assigned'], 'services.view',
];

export const DEFAULT_ROLES: RoleDef[] = [
  { key: 'super_admin', name: 'Super Administrator', grants: ['*'] },
  { key: 'director', name: 'CEO or Director', grants: ALL_PERMISSIONS.filter((p) => p !== 'portal.access' && p !== 'social.content.client_review') },
  { key: 'operations_manager', name: 'Operations Manager', grants: [...staffBase, 'dashboard.finance', 'clients.view', 'clients.create', 'clients.edit', 'projects.view', 'projects.create', 'projects.edit', 'projects.tasks.edit', 'projects.tasks.complete', 'projects.templates.manage', 'projects.finance.view', 'projects.risks.manage', 'projects.changes.manage', 'time.view_team', 'time.approve', 'time.reports', 'employees.view', 'leave.approve', 'social.view', 'reports.view', 'reports.export', 'services.manage', 'packages.manage', 'documents.manage', 'campaigns.view', 'campaigns.manage', 'trials.manage', 'trials.close', 'training.manage', 'research.review', 'notifications.announce'] },
  { key: 'department_manager', name: 'Department Manager', grants: [...staffBase, ['projects.view', 'department'], ['projects.tasks.complete', 'department'], ['time.view_team', 'department'], ['time.approve', 'department'], ['employees.view', 'department'], ['leave.approve', 'department'], 'reports.view'] },
  { key: 'project_manager', name: 'Project Manager', grants: [...staffBase, 'clients.view', 'projects.view', 'projects.create', 'projects.edit', 'projects.tasks.edit', 'projects.tasks.complete', 'projects.risks.manage', 'projects.changes.manage', 'projects.templates.manage', ['projects.finance.view', 'assigned'], ['time.view_team', 'team'], ['time.approve', 'team'], 'reports.view'] },
  { key: 'marketing_manager', name: 'Marketing Manager', grants: [...staffBase, 'clients.view', 'clients.edit', 'leads.view', 'proposals.manage', 'projects.view', 'projects.create', 'projects.edit', 'projects.tasks.complete', 'social.view', 'social.clients.manage', 'social.plans.manage', 'social.research.edit', 'social.research.approve', 'social.content.create', 'social.content.edit', 'social.content.approve', 'social.publish', 'social.ads.manage', 'social.reports.manage', 'social.ai.use', ['time.view_team', 'department'], ['time.approve', 'department'], 'reports.view', 'campaigns.view', 'trials.manage', 'research.review', 'leads.approve', 'leads.edit', 'sales.pipeline.view'] },
  { key: 'account_manager', name: 'Account Manager', grants: [...staffBase, ['clients.view', 'assigned'], ['clients.edit', 'assigned'], ['projects.view', 'assigned'], 'social.view', 'social.content.edit', 'social.content.approve', 'social.reports.manage', 'proposals.manage', 'quotations.manage'] },
  { key: 'sales_manager', name: 'Sales Manager', grants: [...staffBase, 'leads.view', 'leads.create', 'leads.edit', 'leads.delete', 'leads.import', 'clients.view', 'clients.create', 'sales.pipeline.view', 'sales.deals.manage', 'sales.calls.log', 'sales.calls.review', 'sales.commissions.view', 'sales.targets.manage', 'quotations.manage', 'proposals.manage', ['time.view_team', 'team'], 'reports.view', 'campaigns.view', 'campaigns.manage', 'trials.manage', 'trials.close', 'training.manage', 'research.review'] },
  { key: 'sales_executive', name: 'Sales Executive', grants: [...staffBase, ['leads.view', 'own'], 'leads.create', ['leads.edit', 'own'], 'sales.pipeline.view', 'sales.calls.log', ['sales.commissions.view', 'own'], ['quotations.manage', 'own'], ['proposals.manage', 'own'], 'campaigns.view', ['trials.manage', 'own']] },
  { key: 'research_executive', name: 'Lead Research Executive', grants: RESEARCHER_GRANTS },
  { key: 'graphic_designer', name: 'Graphic Designer', grants: [...staffBase, 'social.view', 'social.content.edit', 'social.ai.use'] },
  { key: 'content_creator', name: 'Content Creator', grants: [...staffBase, 'social.view', 'social.content.create', 'social.content.edit', 'social.ai.use'] },
  { key: 'video_editor', name: 'Video Editor', grants: [...staffBase, 'social.view', 'social.content.edit'] },
  { key: 'software_developer', name: 'Software Developer', grants: [...staffBase, 'documents.view'] },
  { key: 'finance_officer', name: 'Finance Officer', grants: [...staffBase, 'dashboard.finance', 'clients.view', 'projects.view', 'projects.finance.view', 'finance.view', 'finance.journals.post', 'finance.invoices.manage', 'finance.receipts.manage', 'finance.expenses.approve', 'finance.cheques.manage', 'finance.payroll.view', 'finance.payroll.manage', 'finance.reports', 'finance.team_payments.manage', 'time.rates.manage', 'employees.view', 'employees.private', 'reports.view', 'reports.export', 'campaigns.view', 'trials.verify_payment'] },
  { key: 'hr_officer', name: 'HR Officer', grants: [...staffBase, 'employees.view', 'employees.manage', 'employees.private', 'departments.manage', 'leave.approve', 'attendance.manage', 'time.view_team', 'finance.payroll.view', 'documents.manage', 'training.manage'] },
  { key: 'employee', name: 'Employee', grants: staffBase },
  { key: 'intern', name: 'Intern', grants: ['dashboard.view', 'time.track', 'leave.request', 'chat.use', 'approvals.view', 'training.view', ['projects.view', 'assigned'], ['projects.tasks.edit', 'assigned']] },
  { key: 'external_contractor', name: 'External Contractor', grants: ['dashboard.view', 'time.track', ['projects.view', 'assigned'], ['projects.tasks.edit', 'assigned'], 'approvals.view'] },
  { key: 'client', name: 'Client', grants: ['portal.access', ['social.content.client_review', 'own'], 'approvals.view'] },
];

/**
 * Grants added after go-live. Roles created by earlier seeds are topped up
 * once with these (the seed records that it ran), so administrators' later
 * edits are never overwritten.
 */
export const GRANT_UPGRADES: { id: string; grants: Record<string, (string | [string, Scope])[]> }[] = [
  {
    id: '2026-12-campaigns-training',
    grants: {
      director: ['campaigns.view', 'campaigns.manage', 'trials.manage', 'trials.verify_payment', 'trials.close', 'training.view', 'training.manage'],
      operations_manager: ['campaigns.view', 'campaigns.manage', 'trials.manage', 'trials.close', 'training.view', 'training.manage'],
      sales_manager: ['campaigns.view', 'campaigns.manage', 'trials.manage', 'trials.close', 'training.view', 'training.manage'],
      sales_executive: ['campaigns.view', ['trials.manage', 'own'], 'training.view'],
      marketing_manager: ['campaigns.view', 'trials.manage', 'training.view'],
      account_manager: ['training.view'],
      research_executive: ['campaigns.view', 'training.view'],
      finance_officer: ['campaigns.view', 'trials.verify_payment', 'training.view'],
      hr_officer: ['training.view', 'training.manage'],
      department_manager: ['training.view'], project_manager: ['training.view'], graphic_designer: ['training.view'], content_creator: ['training.view'],
      video_editor: ['training.view'], software_developer: ['training.view'], employee: ['training.view'], intern: ['training.view'],
    },
  },
];

/** Additional grants for the researcher upgrade (added once, like GRANT_UPGRADES). */
GRANT_UPGRADES.push({
  id: '2026-12-lead-research',
  grants: { director: ['research.review'], operations_manager: ['research.review'], sales_manager: ['research.review'], marketing_manager: ['research.review'] },
});
/** Lead approvers (role-based, never by name): Marketing Manager and Director; Super Admin has every permission. */
GRANT_UPGRADES.push({
  id: '2026-12-lead-approval',
  grants: { director: ['leads.approve'], marketing_manager: ['leads.approve', 'leads.edit', 'sales.pipeline.view', 'research.review'] },
});

/** Research documents get their own permissions; roles that could upload before keep that ability. */
GRANT_UPGRADES.push({
  id: '2026-12-research-documents',
  grants: {
    research_executive: ['research.documents.manage'], director: ['research.documents.view', 'research.documents.manage'],
    operations_manager: ['research.documents.manage'], sales_manager: ['research.documents.manage'], marketing_manager: ['research.documents.manage'],
  },
});

/** Sales & marketing targets: everyone sees their own targets; managers set and verify them. */
const TARGET_VIEWERS = ['operations_manager', 'department_manager', 'project_manager', 'marketing_manager', 'account_manager', 'sales_manager', 'sales_executive', 'research_executive', 'graphic_designer', 'content_creator', 'video_editor', 'software_developer', 'finance_officer', 'hr_officer', 'employee', 'intern'];
GRANT_UPGRADES.push({
  id: '2026-12-targets',
  grants: {
    ...Object.fromEntries(TARGET_VIEWERS.map((r) => [r, ['targets.view']])),
    director: ['targets.view', 'targets.manage', 'targets.approve', 'targets.configure'],
    operations_manager: ['targets.view', 'targets.manage', 'targets.approve'],
    sales_manager: ['targets.view', 'targets.manage', 'targets.approve'],
    marketing_manager: ['targets.view', 'targets.manage', 'targets.approve'],
    department_manager: ['targets.view', ['targets.manage', 'department'], ['targets.approve', 'department']],
  },
});

/** Lead research and sales performance upgrade: assignment replaces approval; every right can be granted on its own. */
const ASSIGNMENT = ['research.view', 'leads.assign', 'leads.assign_bulk', 'leads.reassign', 'leads.reassign_bulk', 'sales.performance.view', 'sales.targets.manage', 'research.duplicates.resolve', 'sales.corrections.manage', 'sales.leads.view_all', 'sales.leads.view_employee'];
GRANT_UPGRADES.push({
  id: '2027-01-sales-performance',
  grants: {
    director: [...ASSIGNMENT, 'research.create', 'research.edit', 'sales.settings.manage'],
    marketing_manager: ASSIGNMENT,
    sales_manager: [...ASSIGNMENT, 'sales.settings.manage'],
  },
});

/** Management announcements: directors and operations managers (administrators can change this under Roles). */
GRANT_UPGRADES.push({ id: '2026-12-announcements', grants: { director: ['notifications.announce'], operations_manager: ['notifications.announce'] } });

/**
 * One-time role replacements: the role's grants are replaced by exactly this
 * list (recorded so it never runs twice and later admin edits are kept).
 */
export const ROLE_RESETS: { id: string; role: string; grants: (string | [string, Scope])[] }[] = [
  { id: '2026-12-researcher-workspace-v2', role: 'research_executive', grants: RESEARCHER_GRANTS },
];

/** Legacy role name → new role key (legacy roles table had 7 roles). */
export const LEGACY_ROLE_MAP: Record<string, string> = {
  Admin: 'super_admin',
  Developer: 'software_developer',
  Finance: 'finance_officer',
  HR: 'hr_officer',
  'Marketing Manager': 'marketing_manager',
  Sales: 'sales_executive',
  'Sales Manager': 'sales_manager',
};

export function expandGrants(def: RoleDef): Grant[] {
  return def.grants.map((g) => (Array.isArray(g) ? { permission: g[0], scope: g[1] } : { permission: g, scope: 'all' as Scope }))
    // keep widest scope if listed twice
    .reduce<Grant[]>((acc, g) => {
      const i = acc.findIndex((x) => x.permission === g.permission);
      if (i < 0) acc.push(g);
      else if (SCOPE_RANK[g.scope] > SCOPE_RANK[acc[i].scope]) acc[i] = g;
      return acc;
    }, []);
}

export interface Principal {
  id: number;
  kind?: 'STAFF' | 'CLIENT' | 'CONTRACTOR';
  grants: Grant[];
  departmentId?: number | null;
  clientId?: number | null;
}

function match(grant: string, perm: string): boolean {
  if (grant === '*' || grant === perm) return true;
  return grant.endsWith('.*') && perm.startsWith(grant.slice(0, -1));
}

/**
 * Permissions that include another: holding any listed permission also grants the key.
 * Managing services or packages is meaningless without seeing the catalogue, so either one
 * gives catalogue access (menu, package list, package documents and brochure PDF).
 */
export const IMPLIED_BY: Record<string, string[]> = {
  'services.view': ['services.manage', 'packages.manage'],
  'targets.view': ['targets.manage', 'targets.approve', 'targets.configure', 'sales.targets.manage'],
  'targets.manage': ['sales.targets.manage'],
  // The research workspace includes creating research (and editing one’s own, checked per record).
  'research.create': ['research.prospects'], 'research.view': ['research.review'],
  'leads.view': ['sales.leads.view_all', 'sales.leads.view_employee'],
};

/** Widest scope the principal has for a permission, or null if denied. */
export function scopeFor(p: Principal, perm: string): Scope | null {
  let best: Scope | null = null;
  const accepted = [perm, ...(IMPLIED_BY[perm] ?? [])];
  for (const g of p.grants) if (accepted.some((a) => match(g.permission, a)) && (best === null || SCOPE_RANK[g.scope] > SCOPE_RANK[best])) best = g.scope;
  // Clients are always restricted to their own records, whatever a role says.
  if (best && p.kind === 'CLIENT') return 'own';
  return best;
}

export const can = (p: Principal, perm: string): boolean => scopeFor(p, perm) !== null;

/** Record-level check given the facts about a record. */
export interface RecordFacts {
  ownerIds?: (number | null | undefined)[]; // creator/owner/account manager
  assigneeIds?: (number | null | undefined)[]; // assignees/members
  teamUserIds?: (number | null | undefined)[]; // direct reports of the principal
  departmentId?: number | null;
  clientId?: number | null;
}
export function canAccessRecord(p: Principal, perm: string, r: RecordFacts): boolean {
  const scope = scopeFor(p, perm);
  if (!scope) return false;
  if (p.kind === 'CLIENT') return r.clientId != null && r.clientId === p.clientId;
  const isOwner = (r.ownerIds ?? []).includes(p.id);
  const isAssigned = isOwner || (r.assigneeIds ?? []).includes(p.id);
  switch (scope) {
    case 'all': return true;
    case 'department': return isAssigned || (r.departmentId != null && r.departmentId === p.departmentId);
    case 'team': return isAssigned || (r.teamUserIds ?? []).some((id) => id != null && [...(r.ownerIds ?? []), ...(r.assigneeIds ?? [])].includes(id));
    case 'assigned': return isAssigned;
    case 'own': return isOwner;
  }
}
