import { lazy, Suspense, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { get, post, put, patch, del, Paged } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, Confirm, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Select, Skeleton, Textarea, TabsBar, TabPanel, statusTone } from '@/components/ui';
import { RefSelect } from '@/modules/resources/ResourceForm';
import { fmtDateTime, titleCase } from '@/lib/utils';
import { FileText, Trash2 } from 'lucide-react';
import { UserDocumentsPanel, uploadUserDocuments } from '@/modules/shared/UserDocuments';

export function UsersAdmin() {
  const qc = useQueryClient();
  const { me, can } = useAuth();
  const [removing, setRemoving] = useState<any | null>(null);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const users = useQuery({ queryKey: ['admin-users', page, q], queryFn: () => get<Paged<any>>('/r/users', { page, q: q || undefined, archived: 'true' }) });
  const roles = useQuery({ queryKey: ['admin-roles'], queryFn: () => get<{ data: any[] }>('/admin/roles') });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: '', email: '', roleId: 0, managerId: null as number | null, employeeId: null as number | null });
  const [docs, setDocs] = useState<File[]>([]);
  const [docsFor, setDocsFor] = useState<any | null>(null);
  const isSuper = !!me?.isAdmin;
  return (
    <div className="space-y-4">
      <PageHeader title="Users" description="New users receive a single-use link to set their own password. No default passwords are ever issued." actions={<Button onClick={() => setOpen(true)}>Invite user</Button>} />
      <Input placeholder="Search users" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" aria-label="Search users" />
      <DataTable loading={users.isLoading} rows={users.data?.data ?? []} columns={[
        { key: 'name', header: 'Name' }, { key: 'email', header: 'Email' }, { key: 'kind', header: 'Kind', cell: (u) => <Badge>{titleCase(u.kind)}</Badge> },
        { key: 'roleId', header: 'Role', cell: (u) => <Select value={u.roleId} disabled={u.id === me?.id} aria-label={`Role of ${u.name}`} onChange={async (e) => { try { await patch(`/admin/users/${u.id}`, { roleId: Number(e.target.value) }); toast.success('Role updated; user must sign in again'); users.refetch(); } catch (err) { toast.error((err as Error).message); } }}>{roles.data?.data.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select> },
        { key: 'mfaEnabled', header: 'MFA', cell: (u) => (u.mfaEnabled ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>) },
        { key: 'lastLoginAt', header: 'Last login', cell: (u) => fmtDateTime(u.lastLoginAt) },
        { key: 'active', header: 'Status', cell: (u) => <Badge tone={u.active ? 'success' : 'danger'}>{u.active ? 'Active' : 'Disabled'}</Badge> },
        { key: 'a', header: '', cell: (u) => u.id !== me?.id && <span className="flex gap-1"><Button size="sm" variant="outline" onClick={async () => { const r = await post<{ resetLink?: string }>(`/admin/users/${u.id}/reset-password`); toast.success(r.resetLink ? `Reset link (SMTP not configured): ${r.resetLink}` : 'Reset link emailed', { duration: 15000 }); }}>Reset password</Button><Button size="sm" variant="ghost" onClick={async () => { await patch(`/admin/users/${u.id}`, { active: !u.active }); users.refetch(); }}>{u.active ? 'Disable' : 'Enable'}</Button>{isSuper && <Button size="sm" variant="outline" onClick={() => setDocsFor(u)}><FileText className="h-4 w-4" />Documents</Button>}{can('admin.delete') && <Button size="sm" variant="ghost" className="text-danger" aria-label={`Delete ${u.name}`} onClick={() => setRemoving(u)}><Trash2 className="h-4 w-4" /></Button>}</span> },
      ]} />
      <Pagination page={page} pages={users.data?.pages ?? 1} onPage={setPage} />
      <Confirm open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} danger confirmLabel="Delete user" title={`Delete ${removing?.name ?? ''} permanently?`}
        body="The user is signed out everywhere and removed. If this person has work history (time entries, timesheets, payroll, invoices), their login, name, email and personal details are erased and that history stays in the books as “Deleted user”. A copy stays in the Activity Log."
        onConfirm={async () => { try { await del(`/r/users/${removing.id}?permanent=true`); toast.success('User deleted'); users.refetch(); } catch (e) { toast.error((e as Error).message); throw e; } }} />
      <Modal wide open={!!docsFor} onOpenChange={(o) => !o && setDocsFor(null)} title={`Documents for ${docsFor?.name ?? ''}`}>{docsFor && <UserDocumentsPanel userId={docsFor.id} isAdmin />}</Modal>
      <Modal open={open} onOpenChange={setOpen} title="Invite user" footer={<Button onClick={async () => { try { const r = await post<{ data: { id: number }; inviteLink?: string }>('/admin/users', { ...f, managerId: f.managerId ?? undefined, employeeId: f.employeeId ?? undefined }); toast.success(r.inviteLink ? `Invitation link (SMTP not configured): ${r.inviteLink}` : 'Invitation sent', { duration: 20000 }); if (docs.length) { try { await uploadUserDocuments(r.data.id, docs); toast.success(`${docs.length} document(s) assigned to ${f.name}`); } catch (e) { toast.error(`User created, but the documents were not uploaded: ${(e as Error).message}`); } } setDocs([]); setOpen(false); qc.invalidateQueries({ queryKey: ['admin-users'] }); } catch (e) { toast.error((e as Error).message); } }}>Send invitation</Button>}>
        <div className="grid gap-3"><Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Email"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Role"><Select value={f.roleId || ''} onChange={(e) => setF({ ...f, roleId: Number(e.target.value) })}><option value="">Select…</option>{roles.data?.data.filter((r) => r.key !== 'client').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
          <Field label="Manager"><RefSelect resource="users" value={f.managerId} onChange={(v) => setF({ ...f, managerId: v })} /></Field>
          <Field label="Link to employee profile"><RefSelect resource="employees" value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} /></Field>
          {isSuper && <Field label="Documents for this user (optional)"><input type="file" multiple className="block w-full text-sm" onChange={(e) => setDocs(Array.from(e.target.files ?? []))} />{docs.length > 0 && <p className="mt-1 text-xs text-subtle">{docs.length} file(s) will be assigned to this user. Only they and super admins can see them.</p>}</Field>}</div>
      </Modal>
    </div>
  );
}

export function RolesAdmin() {
  const { can } = useAuth();
  const [removeRole, setRemoveRole] = useState(false);
  const roles = useQuery({ queryKey: ['admin-roles'], queryFn: () => get<{ data: any[] }>('/admin/roles') });
  const perms = useQuery({ queryKey: ['admin-perms'], queryFn: () => get<{ data: { key: string; label: string; module: string }[] }>('/admin/permissions') });
  const [sel, setSel] = useState<any>(null);
  const [grants, setGrants] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  const [nr, setNr] = useState({ key: '', name: '' });
  const pick = (r: any) => { setSel(r); setGrants(Object.fromEntries(r.permissions.map((p: any) => [p.permission, p.scope]))); };
  const modules = [...new Set(perms.data?.data.map((p) => p.module) ?? [])];
  return (
    <div className="space-y-4">
      <PageHeader title="Roles and permissions" description="Scope limits which records a permission applies to: all, department, team (direct reports), assigned, or own." actions={<Button onClick={() => setCreating(true)}>New role</Button>} />
      <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
        <Card title="Roles"><ul className="space-y-0.5">{roles.data?.data.map((r) => <li key={r.id}><button onClick={() => pick(r)} className={`flex w-full justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-muted ${sel?.id === r.id ? 'bg-muted font-medium' : ''}`}><span>{r.name}</span><span className="text-xs text-subtle">{r._count.users}</span></button></li>)}</ul></Card>
        {!sel ? <Card><EmptyState title="Select a role" /></Card> : sel.key === 'super_admin' ? <Card title={sel.name}><p className="text-sm">The super administrator has every permission.</p></Card> : (
          <Card title={sel.name} actions={<span className="flex gap-2">{can('admin.delete') && !sel.isSystem && <Button size="sm" variant="outline" className="text-danger" onClick={() => setRemoveRole(true)}><Trash2 className="h-4 w-4" />Delete role</Button>}<Button size="sm" onClick={async () => { try { await put(`/admin/roles/${sel.id}`, { grants: Object.entries(grants).filter(([, s]) => s).map(([permission, scope]) => ({ permission, scope })) }); toast.success('Role saved; affected users get the change on their next request'); roles.refetch(); } catch (e) { toast.error((e as Error).message); } }}>Save</Button></span>}>
            <div className="space-y-4">{modules.map((m) => <div key={m}><p className="mb-1 text-xs font-semibold uppercase text-subtle">{m}</p><div className="grid gap-1 sm:grid-cols-2">{perms.data!.data.filter((p) => p.module === m).map((p) => <label key={p.key} className="flex items-center justify-between gap-2 rounded px-2 py-1 text-sm hover:bg-muted/50"><span>{p.label}</span><Select className="h-7 w-32 py-0 text-xs" value={grants[p.key] ?? ''} onChange={(e) => setGrants({ ...grants, [p.key]: e.target.value })} aria-label={p.label}><option value="">—</option>{['all', 'department', 'team', 'assigned', 'own'].map((s) => <option key={s} value={s}>{s}</option>)}</Select></label>)}</div></div>)}</div>
          </Card>
        )}
      </div>
      <Confirm open={removeRole} onOpenChange={setRemoveRole} danger confirmLabel="Delete role" title={`Delete the role ${sel?.name ?? ''}?`}
        body={sel?._count?.users ? `${sel._count.users} user(s) still have this role — move them to another role first.` : 'The role and its permissions are removed. A copy stays in the Activity Log.'}
        onConfirm={async () => { try { await del(`/r/roles/${sel.id}?permanent=true`); toast.success('Role deleted'); setSel(null); roles.refetch(); } catch (e) { toast.error((e as Error).message); throw e; } }} />
      <Modal open={creating} onOpenChange={setCreating} title="New role" footer={<Button onClick={async () => { try { await post('/admin/roles', { ...nr, grants: [] }); setCreating(false); roles.refetch(); } catch (e) { toast.error((e as Error).message); } }}>Create</Button>}>
        <div className="space-y-3"><Field label="Key" help="lowercase_with_underscores"><Input value={nr.key} onChange={(e) => setNr({ ...nr, key: e.target.value })} /></Field><Field label="Name"><Input value={nr.name} onChange={(e) => setNr({ ...nr, name: e.target.value })} /></Field></div>
      </Modal>
    </div>
  );
}

export function WorkflowsAdmin() {
  const wf = useQuery({ queryKey: ['admin-workflows'], queryFn: () => get<{ data: any[] }>('/admin/workflows') });
  const pol = useQuery({ queryKey: ['admin-policies'], queryFn: () => get<{ data: any[] }>('/admin/approval-policies') });
  const [editing, setEditing] = useState<{ key: string; json: string } | null>(null);
  const [policy, setPolicy] = useState<{ type: string; json: string } | null>(null);
  return (
    <div className="space-y-4">
      <PageHeader title="Workflow settings" description="Content and task workflows, and multi-stage approval policies. Changes are validated (unreachable states and unsafe publishing paths are rejected)." />
      {wf.data?.data.map((w) => (
        <Card key={w.id} title={w.name} actions={<Button size="sm" variant="outline" onClick={() => setEditing({ key: w.key, json: JSON.stringify({ states: w.states.map((s: any) => ({ key: s.key, label: s.label, category: s.category, initial: s.isInitial, terminal: s.isTerminal })), transitions: w.transitions.map((t: any) => ({ from: t.fromKey, to: t.toKey, permission: t.permission, requiresComment: t.requiresComment })) }, null, 2) })}>Edit</Button>}>
          <ol className="flex flex-wrap gap-1.5 text-xs">{w.states.map((s: any, i: number) => <li key={s.key}><Badge tone={statusTone(s.category)}>{i + 1}. {s.label}</Badge></li>)}</ol>
          <p className="mt-2 text-xs text-subtle">{w.transitions.length} allowed transitions, each tied to a permission.</p>
        </Card>
      ))}
      <Card title="Approval policies">{!pol.data ? <Skeleton className="h-40" /> : <ul className="divide-y divide-border">{pol.data.data.map((p) => <li key={p.type} className="flex items-center justify-between gap-2 py-2 text-sm"><span><span className="font-medium">{p.name}</span> <span className="text-xs text-subtle">{p.stages.map((s: any) => s.name).join(' → ')}{p.isDefault ? ' (default)' : ''}</span></span><Button size="sm" variant="outline" onClick={() => setPolicy({ type: p.type, json: JSON.stringify({ active: p.active ?? true, stages: p.stages.map((s: any) => ({ name: s.name, roleKey: s.roleKey ?? null, userId: s.userId ?? null, useManager: !!s.useManager, useClient: !!s.useClient, dueHours: s.dueHours ?? 48 })) }, null, 2) })}>Edit</Button></li>)}</ul>}</Card>
      <Modal wide open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={`Edit workflow ${editing?.key}`} footer={<Button onClick={async () => { try { await put(`/admin/workflows/${editing!.key}`, JSON.parse(editing!.json)); toast.success('Workflow saved'); setEditing(null); wf.refetch(); } catch (e) { toast.error((e as Error).message); } }}>Save</Button>}><Textarea rows={22} className="font-mono text-xs" value={editing?.json ?? ''} onChange={(e) => setEditing({ ...editing!, json: e.target.value })} /></Modal>
      <Modal wide open={!!policy} onOpenChange={(o) => !o && setPolicy(null)} title={`Approval policy: ${policy?.type}`} footer={<Button onClick={async () => { try { await put(`/admin/approval-policies/${policy!.type}`, JSON.parse(policy!.json)); toast.success('Policy saved'); setPolicy(null); pol.refetch(); } catch (e) { toast.error((e as Error).message); } }}>Save</Button>}><p className="mb-2 text-xs text-subtle">Each stage is assigned by roleKey, a specific userId, the requester's manager (useManager) or the client's portal users (useClient).</p><Textarea rows={16} className="font-mono text-xs" value={policy?.json ?? ''} onChange={(e) => setPolicy({ ...policy!, json: e.target.value })} /></Modal>
    </div>
  );
}

export function IntegrationsAdmin() {
  const q = useQuery({ queryKey: ['integrations'], queryFn: () => get<{ data: any[] }>('/admin/integrations') });
  const runs = useQuery({ queryKey: ['integration-runs'], queryFn: () => get<Paged<any>>('/admin/integration-runs') });
  const [token, setToken] = useState<{ id: number | null; value: string }>({ id: null, value: '' });
  return (
    <div className="space-y-4">
      <PageHeader title="Integrations" description="All integrations are optional. Secrets come from environment variables or are stored encrypted; they are never shown again." />
      <div className="grid gap-3 lg:grid-cols-2">{q.data?.data.map((i) => (
        <Card key={i.provider} title={i.label} actions={<Badge tone={i.configured ? (i.enabled ? 'success' : 'warning') : 'neutral'}>{i.configured ? (i.enabled ? 'Configured' : 'Disabled') : 'Not configured'}</Badge>}>
          <p className="text-sm text-subtle">{i.note}</p>
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="outline" onClick={async () => { const r = await post<{ data: { ok: boolean; message: string } }>(`/admin/integrations/${i.provider}/test`); (r.data.ok ? toast.success : toast.error)(r.data.message); }}>Test connection</Button>
            <Button size="sm" variant="ghost" onClick={async () => { await put(`/admin/integrations/${i.provider}`, { enabled: !i.enabled, config: i.config ?? {} }); q.refetch(); }}>{i.enabled ? 'Disable' : 'Enable'}</Button>
            {i.provider === 'google_calendar' && i.configured && <Button size="sm" variant="outline" onClick={async () => { const r = await get<{ url: string }>('/integrations/google/start'); window.location.assign(r.url); }}>Connect calendar</Button>}
          </div>
        </Card>
      ))}</div>
      <Card title="Connect a Facebook / Instagram account token">
        <p className="mb-2 text-sm text-subtle">Create the account under Social Media → Connected accounts first, then paste a long-lived Page or Instagram Business token here. It is encrypted at rest and switches the account to automatic publishing.</p>
        <div className="flex flex-wrap gap-2"><div className="w-64"><RefSelect resource="social-accounts" value={token.id} onChange={(v) => setToken({ ...token, id: v })} /></div><Input type="password" placeholder="Access token" value={token.value} onChange={(e) => setToken({ ...token, value: e.target.value })} className="max-w-md" autoComplete="off" /><Button disabled={!token.id || token.value.length < 20} onClick={async () => { await put(`/social/accounts/${token.id}/token`, { accessToken: token.value }); toast.success('Token stored'); setToken({ id: null, value: '' }); }}>Save token</Button></div>
      </Card>
      <Card title="Recent integration activity"><DataTable rows={runs.data?.data ?? []} columns={[{ key: 'createdAt', header: 'When', cell: (r) => fmtDateTime(r.createdAt) }, { key: 'provider', header: 'Provider' }, { key: 'operation', header: 'Operation' }, { key: 'status', header: 'Status', cell: (r) => <Badge tone={r.status === 'ok' ? 'success' : 'danger'}>{r.status}</Badge> }, { key: 'error', header: 'Error', cell: (r) => <span className="text-xs">{r.error ?? ''}</span> }, { key: 'durationMs', header: 'ms', align: 'right' }]} empty={<EmptyState title="No external calls yet" />} /></Card>
    </div>
  );
}

const SETTING_HELP: Record<string, string> = {
  'sales.followups.overdueEmails': 'true to email the responsible employee about each overdue follow-up, false to turn these emails off (in-app warnings stay)', 'sales.followups.reminderHours': 'Hours between reminders for the same overdue follow-up (default 24)', 'sales.followups.maxReminders': 'Most reminders per follow-up; 0 = continue until it is completed, cancelled or rescheduled',
  'company.name': 'Legal company name on invoices and reports', 'company.registrationNo': 'Company registration number printed on invoices', 'finance.accounts.clientAdFunds': 'Liability account for client-funded advertising on invoices (default 2160, created on first use)', 'invoice.bank.account': 'Bank account printed on invoices', 'tax.vatEnabled': '1 to allow VAT on invoices (requires tax.vatNumber)', 'tax.vatRate': 'Default VAT %',
  'payroll.epfEmployeePct': 'EPF employee %', 'payroll.epfEmployerPct': 'EPF employer %', 'payroll.etfEmployerPct': 'ETF employer %', 'system.timezone': 'Default timezone', 'time.allowOverlappingEntries': 'true to allow overlapping time entries',
};
const SUGGESTED = ['sales.followups.overdueEmails', 'sales.followups.reminderHours', 'sales.followups.maxReminders', 'company.name', 'company.tagline', 'company.address', 'company.registrationNo', 'company.email', 'company.phone', 'company.website', 'company.tin', 'invoice.bank.beneficiary', 'invoice.bank.name', 'invoice.bank.branch', 'invoice.bank.account', 'invoice.bank.swift', 'invoice.footer', 'finance.accounts.clientAdFunds', 'tax.vatEnabled', 'tax.vatNumber', 'tax.vatRate', 'payroll.epfEmployeePct', 'payroll.epfEmployerPct', 'payroll.etfEmployerPct', 'finance.fiscalStartMonth', 'system.timezone', 'time.allowOverlappingEntries'];

// The canvas editor is large; load it only when its tab is opened.
const InvoiceTemplateEditor = lazy(() => import('./invoiceTemplate').then((m) => ({ default: m.InvoiceTemplateEditor })));

export function SettingsAdmin() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'invoice-template' ? 'invoice-template' : 'general';
  const setTab = (v: string) => setParams(v === 'general' ? {} : { tab: v }, { replace: true });
  return (
    <div className={tab === 'general' ? 'max-w-4xl' : ''}>
      <PageHeader title="System settings" description={tab === 'general' ? 'Company details, bank account, tax and payroll rates used across the system.' : 'Design the invoice your clients receive. Edit directly on the page; every invoice PDF uses the saved design.'} />
      <TabsBar value={tab} onChange={setTab} tabs={[{ value: 'general', label: 'General' }, { value: 'invoice-template', label: 'Invoice template' }]}>
        <TabPanel value="general"><GeneralSettings /></TabPanel>
        <TabPanel value="invoice-template"><Suspense fallback={<Skeleton className="h-[640px]" />}><InvoiceTemplateEditor /></Suspense></TabPanel>
      </TabsBar>
    </div>
  );
}

function GeneralSettings() {
  const q = useQuery({ queryKey: ['settings'], queryFn: () => get<{ data: { key: string; value: string }[]; legacy: { key: string; value: string }[] }>('/admin/settings') });
  const [edits, setEdits] = useState<Record<string, string>>({});
  if (!q.data) return <Skeleton className="h-96" />;
  const current = Object.fromEntries(q.data.data.map((s) => [s.key, s.value]));
  const keys = [...new Set([...SUGGESTED, ...q.data.data.map((s) => s.key)])].filter((k) => k !== 'finance.closedThrough');
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button disabled={!Object.keys(edits).length} onClick={async () => { try { await put('/admin/settings', { settings: Object.entries(edits).map(([key, value]) => ({ key, value })) }); toast.success('Settings saved'); setEdits({}); q.refetch(); } catch (e) { toast.error((e as Error).message); } }}>Save changes</Button></div>
      <Card><div className="grid gap-3 sm:grid-cols-2">{keys.map((k) => <Field key={k} label={k} help={SETTING_HELP[k]}><Input value={edits[k] ?? current[k] ?? ''} onChange={(e) => setEdits({ ...edits, [k]: e.target.value })} /></Field>)}</div></Card>
      <Card title="Migrated legacy settings (read-only reference)"><dl className="grid gap-1 text-xs sm:grid-cols-2">{q.data.legacy.map((s) => <div key={s.key} className="flex min-w-0 gap-2"><dt className="shrink-0 text-subtle">{s.key}</dt><dd className="min-w-0 truncate">{s.value}</dd></div>)}</dl></Card>
    </div>
  );
}
