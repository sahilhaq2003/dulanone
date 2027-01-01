import { lazy, Suspense, ReactNode } from 'react';
import { SnowFall } from '@/components/Festive';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { AuthProvider, useAuth } from '@/lib/auth';
import { AuthTransition } from '@/components/AuthTransition';
import { Button, Spinner, EmptyState } from '@/components/ui';
import { LoginPage, ResetPasswordPage, PublicPayPage } from '@/pages/auth';

// Route-level code splitting: each area loads on first visit.
const L = <T extends Record<string, unknown>>(f: () => Promise<T>, name: keyof T) => lazy(async () => ({ default: (await f())[name] as React.ComponentType }));
// The signed-in shell (sidebar, live updates) loads after login, keeping the login page light on phones.
const AppShell = lazy(() => import('@/layouts/AppShell').then((m) => ({ default: m.AppShell })));
const dash = () => import('@/pages/dashboard');
const roleDash = () => import('@/pages/roleDashboards');
const appr = () => import('@/pages/approvals');
const sales = () => import('@/pages/sales');
const proj = () => import('@/pages/projects');
const time = () => import('@/pages/time');
const social = () => import('@/pages/social');
const fin = () => import('@/pages/finance');
const comp = () => import('@/pages/company');
const adm = () => import('@/pages/admin');
const portal = () => import('@/pages/portal');
const res = () => import('@/modules/resources/ResourcePages');
const auth = () => import('@/pages/auth');
const camp = () => import('@/pages/campaigns');
const trial = () => import('@/pages/trial');
const train = () => import('@/pages/training');
const research = () => import('@/pages/research');
const researchDocs = () => import('@/pages/researchDocuments');
const leadProfile = () => import('@/pages/leadProfile');
const leadDash = () => import('@/pages/leadDashboards');
const salesPerf = () => import('@/pages/salesPerformance');
const salesPlan = () => import('@/pages/salesPlanning');
const personLeads = () => import('@/pages/salespersonLeads');
const activityLog = () => import('@/pages/activityLog');
const targets = () => import('@/pages/targets');

const P = {
  Home: L(roleDash, 'HomeDashboard'), CompanyDashboard: L(dash, 'CompanyDashboard'), MyWorkspace: L(dash, 'MyWorkspace'), Notifications: L(() => import('@/pages/notifications'), 'NotificationsPage'),
  Approvals: L(appr, 'ApprovalCentre'), ApprovalDetail: L(appr, 'ApprovalDetail'),
  Pipeline: L(sales, 'PipelinePage'), LeadDetail: L(sales, 'LeadDetail'), ClientWorkspace: L(sales, 'ClientWorkspace'),
  Projects: L(proj, 'ProjectsPage'), ProjectDetail: L(proj, 'ProjectDetail'), Tasks: L(proj, 'TasksPage'), TaskDetail: L(proj, 'TaskDetailPage'),
  Timer: L(time, 'TimerPage'), Timesheets: L(time, 'TimesheetsPage'), Workload: L(time, 'WorkloadPage'), Attendance: L(time, 'AttendancePage'), Leave: L(time, 'LeavePage'),
  Social: L(social, 'SocialOverview'), Calendar: L(social, 'ContentCalendar'), Content: L(social, 'ContentDetail'), Publishing: L(social, 'PublishingQueue'), Ads: L(social, 'AdBudgets'), SocialReports: L(social, 'SocialReports'),
  Finance: L(fin, 'FinanceHome'), Journal: L(fin, 'JournalDetail'), Invoices: L(fin, 'InvoicesPage'), NewInvoice: L(fin, 'NewInvoicePage'), Invoice: L(fin, 'InvoiceDetail'), Payments: L(fin, 'PaymentsPage'), Expenses: L(fin, 'ExpensesPage'), Payroll: L(fin, 'PayrollPage'), TeamPayments: L(fin, 'TeamPaymentsPage'), FinReports: L(fin, 'FinancialReports'),
  Documents: L(comp, 'DocumentsPage'), Chat: L(comp, 'ChatPage'), Reports: L(comp, 'ReportsCentre'),
  Users: L(adm, 'UsersAdmin'), SalespersonLeads: L(personLeads, 'SalespersonLeadsPage'), Roles: L(adm, 'RolesAdmin'), Workflows: L(adm, 'WorkflowsAdmin'), Integrations: L(adm, 'IntegrationsAdmin'), Audit: L(activityLog, 'ActivityLogPage'), RecycleBin: L(activityLog, 'RecycleBinPage'), Settings: L(adm, 'SettingsAdmin'),
  Portal: L(portal, 'PortalOverview'), PortalContent: L(portal, 'PortalContent'),
  Campaigns: L(camp, 'CampaignsPage'), Campaign: L(camp, 'CampaignWorkspace'), Trial: L(trial, 'TrialDetail'), Training: L(train, 'TrainingHome'), TrainingEnrollment: L(train, 'TrainingEnrollmentPage'), LeadProfile: L(leadProfile, 'LeadProfile'), SalesPerformance: L(salesPerf, 'SalesPerformancePage'), MyPerformance: L(salesPerf, 'MyPerformancePage'), FollowUps: L(salesPerf, 'FollowUpsPage'), SalesTargets: L(salesPlan, 'SalesTargetsPage'), SalesPlans: L(salesPlan, 'SalesPlansPage'), ResearchRecap: L(salesPlan, 'ResearchRecapPage'), MyLeads: L(leadDash, 'MyLeadsDashboard'), Research: L(research, 'ResearchHome'), ResearchDocuments: L(researchDocs, 'ResearchDocumentsPage'), ResearchForm: L(research, 'ResearchForm'),
  Targets: L(targets, 'TargetsPage'),
  ResourceList: L(res, 'ResourceListPage'), ResourceDetail: L(res, 'ResourceDetailPage'), Account: L(auth, 'AccountPage'),
};

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: (n, e) => n < 2 && !(e as { status?: number }).status?.toString().startsWith('4'), refetchOnWindowFocus: false } } });

function Protected({ children, permission, staff }: { children: ReactNode; permission?: string; staff?: boolean }) {
  const { me, loading, unavailable, retry, can } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  // Not signed out, just unreachable: keep the page and reconnect instead of showing the login form.
  if (!me && unavailable) return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="font-medium">Can't reach the server</p>
      <p className="text-sm text-subtle">Reconnecting automatically. You do not need to sign in again.</p>
      <Button onClick={retry}>Try now</Button>
    </div>
  );
  if (!me) return <Navigate to="/login" state={{ from: loc.pathname }} replace />;
  if (staff && me.kind === 'CLIENT') return <Navigate to="/portal" replace />;
  if (permission && !can(permission)) return <EmptyState title="No access" body="Your role does not include this area. Ask an administrator if you need it." />;
  return <>{children}</>;
}
const S = (el: ReactNode, permission?: string) => <Protected staff permission={permission}>{el}</Protected>;

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || undefined}>
          <Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner /></div>}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/pay/:token" element={<PublicPayPage />} />
              <Route element={<Protected><AppShell /></Protected>}>
                <Route index element={S(<P.Home />)} />
                <Route path="me" element={S(<P.MyWorkspace />)} />
                <Route path="account" element={<P.Account />} />
                <Route path="notifications" element={<P.Notifications />} />
                <Route path="approvals" element={<P.Approvals />} />
                <Route path="approvals/:id" element={<P.ApprovalDetail />} />
                <Route path="r/:resource" element={S(<P.ResourceList />)} />
                <Route path="r/:resource/:id" element={S(<P.ResourceDetail />)} />
                <Route path="sales/pipeline" element={S(<P.Pipeline />, 'sales.pipeline.view')} />
                <Route path="sales/leads/:id" element={S(<P.LeadProfile />, 'leads.view')} />
                <Route path="sales/my-leads" element={S(<P.MyLeads />, 'leads.view')} />
                {/* Former approvals dashboard; old bookmarks open its replacement. */}
                <Route path="sales/lead-management" element={<Navigate to="/sales/performance" replace />} />
                <Route path="sales/performance" element={S(<P.SalesPerformance />, 'sales.performance.view')} />
                <Route path="sales/performance/me" element={S(<P.MyPerformance />)} />
                <Route path="sales/follow-ups" element={S(<P.FollowUps />, 'leads.view')} />
                <Route path="sales/targets" element={S(<P.SalesTargets />)} />
                <Route path="sales/plans" element={S(<P.SalesPlans />)} />
                <Route path="sales/recap" element={S(<P.ResearchRecap />)} />
                <Route path="targets" element={S(<P.Targets />, 'targets.view')} />
                <Route path="clients/:id" element={S(<P.ClientWorkspace />, 'clients.view')} />
                <Route path="campaigns" element={S(<P.Campaigns />, 'campaigns.view')} />
                <Route path="campaigns/:id" element={S(<P.Campaign />, 'campaigns.view')} />
                <Route path="trials/:id" element={S(<P.Trial />, 'campaigns.view')} />
                <Route path="research" element={S(<P.Research />)} />
                <Route path="research/documents" element={S(<P.ResearchDocuments />)} />
                <Route path="research/:id" element={S(<P.ResearchForm />)} />
                <Route path="training" element={S(<P.Training />)} />
                <Route path="training/:id" element={S(<P.TrainingEnrollment />)} />
                <Route path="projects" element={S(<P.Projects />, 'projects.view')} />
                <Route path="projects/:id" element={S(<P.ProjectDetail />, 'projects.view')} />
                <Route path="tasks" element={S(<P.Tasks />, 'projects.view')} />
                <Route path="tasks/:id" element={S(<P.TaskDetail />, 'projects.view')} />
                <Route path="time/timer" element={S(<P.Timer />, 'time.track')} />
                <Route path="time/timesheets" element={S(<P.Timesheets />, 'time.track')} />
                <Route path="time/workload" element={S(<P.Workload />, 'time.view_team')} />
                <Route path="time/attendance" element={S(<P.Attendance />, 'time.track')} />
                <Route path="time/leave" element={S(<P.Leave />, 'leave.request')} />
                <Route path="social" element={S(<P.Social />, 'social.view')} />
                <Route path="social/calendar" element={S(<P.Calendar />, 'social.view')} />
                <Route path="social/content/:id" element={S(<P.Content />, 'social.view')} />
                <Route path="social/publishing" element={S(<P.Publishing />, 'social.view')} />
                <Route path="social/ads" element={S(<P.Ads />, 'social.view')} />
                <Route path="social/reports" element={S(<P.SocialReports />, 'social.reports.manage')} />
                <Route path="finance" element={S(<P.Finance />, 'finance.view')} />
                <Route path="finance/journals/:id" element={S(<P.Journal />, 'finance.view')} />
                <Route path="finance/invoices" element={S(<P.Invoices />, 'finance.view')} />
                <Route path="finance/invoices/new" element={S(<P.NewInvoice />, 'finance.invoices.manage')} />
                <Route path="finance/invoices/:id/edit" element={S(<P.NewInvoice />, 'finance.invoices.manage')} />
                <Route path="finance/invoices/:id" element={S(<P.Invoice />, 'finance.view')} />
                <Route path="finance/payments" element={S(<P.Payments />, 'finance.receipts.manage')} />
                <Route path="finance/expenses" element={S(<P.Expenses />, 'finance.expenses.submit')} />
                <Route path="finance/payroll" element={S(<P.Payroll />)} />
                <Route path="finance/team-payments" element={S(<P.TeamPayments />, 'finance.team_payments.manage')} />
                <Route path="finance/reports" element={S(<P.FinReports />, 'finance.reports')} />
                <Route path="documents" element={S(<P.Documents />)} />
                <Route path="chat" element={S(<P.Chat />, 'chat.use')} />
                <Route path="chat/:id" element={S(<P.Chat />, 'chat.use')} />
                <Route path="reports" element={S(<P.Reports />, 'reports.view')} />
                <Route path="admin/users" element={S(<P.Users />, 'admin.users')} />
                <Route path="admin/salesperson-leads" element={S(<P.SalespersonLeads />, '*')} />
                <Route path="admin/roles" element={S(<P.Roles />, 'admin.roles')} />
                <Route path="admin/workflows" element={S(<P.Workflows />, 'admin.workflows')} />
                <Route path="admin/integrations" element={S(<P.Integrations />, 'admin.integrations')} />
                <Route path="admin/audit" element={S(<P.Audit />, 'admin.audit')} />
                <Route path="admin/recycle-bin" element={S(<P.RecycleBin />, 'admin.delete')} />
                <Route path="admin/settings" element={S(<P.Settings />, 'admin.settings')} />
                <Route path="portal" element={<P.Portal />} />
                <Route path="portal/content/:id" element={<P.PortalContent />} />
                <Route path="*" element={<EmptyState title="Page not found" />} />
              </Route>
            </Routes>
          </Suspense>
        </BrowserRouter>
        <SnowFall />
        <Toaster richColors closeButton position="top-right" />
        <AuthTransition />
      </AuthProvider>
    </QueryClientProvider>
  );
}
