/** Role-based sidebar. Items whose permission the user lacks are not rendered (and the API refuses them anyway). */
import {
  LayoutDashboard, UserCircle, Bell, CheckSquare, Target, KanbanSquare, Building2, FileText, FileSignature, FolderKanban, LayoutTemplate, ListTodo, Flag, CalendarDays, BarChart3,
  Megaphone, Users2, CalendarRange, Search, Rocket, Palette, ThumbsUp, BellRing, Wallet, LineChart, Timer, ClipboardList, Gauge, Fingerprint, CalendarClock, PieChart,
  Goal, Landmark, Receipt, GraduationCap, CreditCard, Banknote, ScrollText, HandCoins, Briefcase, Network, Package, Boxes, FolderOpen, MessageSquare, UserCog, ShieldCheck, Workflow, Plug, History, Trash2, Settings, LucideIcon,
} from 'lucide-react';

export interface NavItem { label: string; to: string; icon: LucideIcon; permission?: string | string[] }
export interface NavGroup { label: string; items: NavItem[] }

export const NAVIGATION: NavGroup[] = [
  { label: 'Overview', items: [
    { label: 'Dashboard', to: '/', icon: LayoutDashboard, permission: ['dashboard.view', 'research.prospects'] },
    { label: 'My Workspace', to: '/me', icon: UserCircle, permission: 'time.track' },
    { label: 'Notifications', to: '/notifications', icon: Bell },
    { label: 'Approval Centre', to: '/approvals', icon: CheckSquare, permission: 'approvals.view' },
    { label: 'Sales Training', to: '/training', icon: GraduationCap, permission: ['training.view', 'training.manage'] },
  ] },
  { label: 'Sales and Clients', items: [
    { label: 'Lead Research', to: '/research', icon: Search, permission: ['research.prospects', 'research.view', 'research.review', 'leads.assign'] },
    { label: 'Research Documents', to: '/research/documents', icon: FolderOpen, permission: ['research.prospects', 'research.review', 'research.documents.view', 'research.documents.manage'] },
    { label: 'Sales Performance', to: '/sales/performance', icon: Gauge, permission: 'sales.performance.view' },
    { label: 'My Performance', to: '/sales/performance/me', icon: LineChart, permission: ['research.prospects', 'sales.calls.log'] },
    { label: 'Follow-ups', to: '/sales/follow-ups', icon: CalendarClock, permission: ['sales.calls.log', 'sales.performance.view'] },
    { label: 'Sales Plans', to: '/sales/plans', icon: CalendarRange, permission: ['research.prospects', 'sales.calls.log', 'sales.performance.view'] },
    { label: 'Sales Targets & Rules', to: '/sales/targets', icon: Flag, permission: ['sales.targets.manage', 'sales.settings.manage'] },
    { label: 'My Leads', to: '/sales/my-leads', icon: UserCircle, permission: 'leads.view' },
    { label: 'Targets', to: '/targets', icon: Goal, permission: ['targets.view', 'targets.manage', 'sales.targets.manage'] },
    { label: 'Campaigns', to: '/campaigns', icon: Rocket, permission: 'campaigns.view' },
    { label: 'Leads', to: '/r/leads', icon: Target, permission: 'leads.view' },
    { label: 'Sales Pipeline', to: '/sales/pipeline', icon: KanbanSquare, permission: 'sales.pipeline.view' },
    { label: 'Clients', to: '/r/clients', icon: Building2, permission: 'clients.view' },
    { label: 'Quotations', to: '/r/quotations', icon: FileText, permission: 'quotations.manage' },
    { label: 'Proposals', to: '/r/proposals', icon: FileSignature, permission: 'proposals.manage' },
    { label: 'Message Templates', to: '/r/message-templates', icon: MessageSquare, permission: 'campaigns.manage' },
    { label: 'Meetings', to: '/r/meetings', icon: CalendarDays, permission: 'clients.view' },
  ] },
  { label: 'Projects', items: [
    { label: 'All Projects', to: '/projects', icon: FolderKanban, permission: 'projects.view' },
    { label: 'Project Templates', to: '/r/project-templates', icon: LayoutTemplate, permission: 'projects.templates.manage' },
    { label: 'Tasks', to: '/tasks', icon: ListTodo, permission: 'projects.view' },
    { label: 'Milestones', to: '/r/milestones', icon: Flag, permission: 'projects.view' },
    { label: 'Project Reports', to: '/reports?group=projects', icon: BarChart3, permission: 'reports.view' },
  ] },
  { label: 'Social Media', items: [
    { label: 'Marketing Overview', to: '/social', icon: Megaphone, permission: 'social.view' },
    { label: 'Client Accounts', to: '/r/social-profiles', icon: Users2, permission: 'social.view' },
    { label: 'Monthly Plans', to: '/r/marketing-plans', icon: CalendarRange, permission: 'social.view' },
    { label: 'Research', to: '/r/research', icon: Search, permission: 'social.view' },
    { label: 'Client Campaigns', to: '/r/campaigns', icon: Megaphone, permission: 'social.view' },
    { label: 'Content Calendar', to: '/social/calendar', icon: CalendarDays, permission: 'social.view' },
    { label: 'Creative Studio', to: '/r/content-items', icon: Palette, permission: 'social.view' },
    { label: 'Content Approvals', to: '/approvals?type=social_post', icon: ThumbsUp, permission: 'social.content.approve' },
    { label: 'Posting Reminders', to: '/social/publishing', icon: BellRing, permission: 'social.view' },
    { label: 'Advertising Budgets', to: '/social/ads', icon: Wallet, permission: 'social.view' },
    { label: 'Analytics and Reports', to: '/social/reports', icon: LineChart, permission: 'social.reports.manage' },
  ] },
  { label: 'Time Management', items: [
    { label: 'My Timer', to: '/time/timer', icon: Timer, permission: 'time.track' },
    { label: 'Timesheets', to: '/time/timesheets', icon: ClipboardList, permission: 'time.track' },
    { label: 'Team Workload', to: '/time/workload', icon: Gauge, permission: 'time.view_team' },
    { label: 'Attendance', to: '/time/attendance', icon: Fingerprint, permission: 'time.track' },
    { label: 'Work Schedules', to: '/r/work-schedules', icon: CalendarClock, permission: 'time.view_team' },
    { label: 'Leave', to: '/time/leave', icon: CalendarDays, permission: 'leave.request' },
    { label: 'Time Reports', to: '/reports?group=time', icon: PieChart, permission: 'time.reports' },
  ] },
  { label: 'Finance', items: [
    { label: 'Accounting', to: '/finance', icon: Landmark, permission: 'finance.view' },
    { label: 'Invoices', to: '/finance/invoices', icon: Receipt, permission: 'finance.view' },
    { label: 'Payments', to: '/finance/payments', icon: CreditCard, permission: 'finance.receipts.manage' },
    { label: 'Expenses', to: '/finance/expenses', icon: Banknote, permission: 'finance.expenses.submit' },
    { label: 'Cheques', to: '/r/cheques', icon: ScrollText, permission: 'finance.cheques.manage' },
    { label: 'Payroll', to: '/finance/payroll', icon: HandCoins, permission: 'finance.payroll.view' },
    { label: 'Team Payments', to: '/finance/team-payments', icon: HandCoins, permission: 'finance.team_payments.manage' },
    { label: 'Financial Reports', to: '/finance/reports', icon: BarChart3, permission: 'finance.reports' },
  ] },
  { label: 'Company', items: [
    { label: 'Employees', to: '/r/employees', icon: Briefcase, permission: 'employees.view' },
    { label: 'Departments', to: '/r/departments', icon: Network, permission: 'employees.view' },
    { label: 'Service Catalogue', to: '/r/services', icon: Boxes, permission: 'services.view' },
    { label: 'Service Packages', to: '/r/packages', icon: Package, permission: 'services.view' },
    { label: 'Documents', to: '/documents', icon: FolderOpen },
    { label: 'Internal Chat', to: '/chat', icon: MessageSquare, permission: 'chat.use' },
    { label: 'Reports Centre', to: '/reports', icon: BarChart3, permission: 'reports.view' },
  ] },
  { label: 'Administration', items: [
    { label: 'Users', to: '/admin/users', icon: UserCog, permission: 'admin.users' },
    // '*' is held only by super administrators.
    { label: 'Salesperson Leads', to: '/admin/salesperson-leads', icon: ClipboardList, permission: '*' },
    { label: 'Roles and Permissions', to: '/admin/roles', icon: ShieldCheck, permission: 'admin.roles' },
    { label: 'Workflow Settings', to: '/admin/workflows', icon: Workflow, permission: 'admin.workflows' },
    { label: 'Integrations', to: '/admin/integrations', icon: Plug, permission: 'admin.integrations' },
    { label: 'Activity Log', to: '/admin/audit', icon: History, permission: 'admin.audit' },
    { label: 'Recycle Bin', to: '/admin/recycle-bin', icon: Trash2, permission: 'admin.delete' },
    { label: 'System Settings', to: '/admin/settings', icon: Settings, permission: 'admin.settings' },
  ] },
];

export const PORTAL_NAVIGATION: NavGroup[] = [{ label: 'Client portal', items: [{ label: 'Overview', to: '/portal', icon: LayoutDashboard }, { label: 'Approvals', to: '/approvals', icon: CheckSquare }, { label: 'Notifications', to: '/notifications', icon: Bell }] }];

export const allowed = (item: NavItem, can: (p: string) => boolean) => !item.permission || (Array.isArray(item.permission) ? item.permission.some(can) : can(item.permission));
