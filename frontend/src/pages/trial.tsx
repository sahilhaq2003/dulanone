/**
 * 14-day trial record: onboarding and activation gates, Finance payment
 * verification, the Day 1 → decision-deadline milestone timeline, the
 * 4 posts + 2 reels tracker, client response, paid conversion, fallback
 * offer and approved closure. Every action is validated again by the API.
 */
import { ReactNode, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, CalendarClock, CheckCircle2, CircleDashed, ClipboardCopy, Lock, MessageCircle, Rocket, ShieldCheck, Trash2, Wallet, XCircle } from 'lucide-react';
import { get, post, put, del, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Confirm, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, Textarea, statusTone } from '@/components/ui';
import { RefSelect } from '@/modules/resources/ResourceForm';
import { FilesPanel } from '@/modules/shared/FilesPanel';
import { cn, money, fmtDate, fmtDateTime, today } from '@/lib/utils';
import { fillTemplate, whatsappLink, copyText } from './campaigns';

const errMsg = (e: unknown) => {
  if (e instanceof ApiError && (e.details as { blockers?: string[] })?.blockers) return `${e.message} ${(e.details as { blockers: string[] }).blockers.join(' ')}`;
  return (e as Error).message;
};
const METRIC_LABEL: Record<string, string> = { reach: 'Reach', impressions: 'Impressions', engagement: 'Engagement', followersChange: 'Follower change', enquiries: 'Enquiries / leads', adSpendUsd: 'Ad spend (USD)', costPerLead: 'Cost per lead (USD)' };

export function TrialDetail() {
  const { id } = useParams();
  const tid = Number(id);
  const q = useQuery({ queryKey: ['trial', tid], queryFn: () => get<{ data: any }>(`/trials/${tid}`) });
  const { can } = useAuth();
  const nav = useNavigate();
  const [confirmDelete, setConfirmDelete] = useState(false);
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const t = q.data?.data;
  if (!t) return <div className="space-y-3"><Skeleton className="h-10 w-80" /><Skeleton className="h-24" /><Skeleton className="h-72" /></div>;
  const refresh = () => q.refetch();
  const open = !['Paid active', 'Closed - declined', 'Closed - no response'].includes(t.status);
  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={<span className="text-xs text-subtle"><Link to="/campaigns" className="hover:text-primary">Campaigns</Link> / <Link to={`/campaigns/${t.campaignId}?tab=trials`} className="hover:text-primary">{t.campaign.name}</Link></span>}
        title={<span className="flex flex-wrap items-center gap-2">{t.lead.name}<Badge tone={statusTone(t.status)}>{t.status}</Badge></span>}
        actions={can('admin.delete') && t.status !== 'Paid active' ? <Button variant="outline" size="sm" className="text-danger" onClick={() => setConfirmDelete(true)}><Trash2 className="h-4 w-4" />Delete trial</Button> : undefined}
        description={<span>{t.referenceNo} · sales {t.names[t.salesOwnerId] ?? '—'} · marketing {t.names[t.marketingOwnerId] ?? '—'}{t.clientId && <> · <Link className="text-primary hover:underline" to={`/clients/${t.clientId}`}>Client record & timeline</Link></>}</span>}
      />
      <Confirm open={confirmDelete} onOpenChange={setConfirmDelete} danger confirmLabel="Delete trial" title={`Delete trial ${t.referenceNo}?`} body="The trial record, its milestones and attachments are deleted. The lead, client and any projects are kept, and a copy stays in the Activity Log. This cannot be undone."
        onConfirm={async () => { try { await del(`/trials/${t.id}`); toast.success('Trial deleted'); nav(`/campaigns/${t.campaignId}?tab=trials`); } catch (e) { toast.error(errMsg(e)); throw e; } }} />
      {t.dates && <DateStrip dates={t.dates} status={t.status} />}
      {t.status === 'Pending start' && <Activation t={t} refresh={refresh} />}
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          {t.status === 'Pending start' && <Onboarding t={t} refresh={refresh} />}
          {t.milestones.length > 0 && <Milestones t={t} refresh={refresh} />}
          <Deliverables t={t} refresh={refresh} />
        </div>
        <div className="space-y-4">
          <Payment t={t} refresh={refresh} />
          <Card title="Agreement, proof & reports" description="Upload the signed agreement (required to start), payment receipt, week-one and final report PDFs and closure evidence.">
            <FilesPanel entityType="trial" entityId={t.id} readOnly={!t.permissions.manage && !t.permissions.verifyPayment} />
          </Card>
          {t.status !== 'Pending start' && <Response t={t} refresh={refresh} />}
          <Conversion t={t} refresh={refresh} />
          {(open || t.status.startsWith('Closed')) && t.status !== 'Pending start' && <Closure t={t} refresh={refresh} />}
          {t.status === 'Pending start' && <Closure t={t} refresh={refresh} />}
        </div>
      </div>
    </div>
  );
}

function DateStrip({ dates, status }: { dates: any; status: string }) {
  const items = [
    { k: 'Day 1', d: dates.day1, sub: 'Start' }, { k: 'Day 7', d: dates.day7, sub: 'Week-one report' }, { k: 'Day 12', d: dates.day12, sub: 'Expiry reminder' },
    { k: 'Day 14', d: dates.day14, sub: 'Free services stop' }, { k: 'Day 15', d: dates.day15, sub: 'Final report' }, { k: 'Deadline', d: dates.deadline, sub: 'Decision' },
  ];
  const day = Math.round((Date.parse(`${dates.today}T00:00:00Z`) - Date.parse(`${dates.day1}T00:00:00Z`)) / 86400000) + 1;
  return (
    <div className="rounded-lg border border-border bg-surface p-3">
      <p className="mb-2 text-xs text-subtle">{status === 'Trial active' && day >= 1 && day <= 14 ? <b className="text-fg">Day {day} of 14</b> : status === 'Pending start' ? 'Planned schedule (from the confirmed start date)' : 'Schedule'} · dates in Sri Lanka time</p>
      <div className="scrollbar-thin flex gap-2 overflow-x-auto pb-1">
        {items.map((i) => (
          <div key={i.k} className={cn('min-w-[104px] flex-1 rounded-md border px-2.5 py-2', i.d === dates.today ? 'border-primary bg-primary/5' : i.d < dates.today ? 'border-border bg-muted/40 text-subtle' : 'border-border')}>
            <p className="text-[11px] font-semibold uppercase tracking-wide">{i.k}</p>
            <p className="text-sm font-medium tabular">{fmtDate(i.d)}</p>
            <p className="text-[11px] text-subtle">{i.sub}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function Activation({ t, refresh }: { t: any; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const ready = !t.blockers.length;
  const notYet = ready && t.startDate > today();
  return (
    <Card title={<span className="flex items-center gap-2"><ShieldCheck className="h-4 w-4" />Activation gates</span>} description="All gates are required. The trial clock never starts on registration or payment submission alone." className={ready ? 'border-success/40' : 'border-warning/40'}>
      {ready ? <p className="flex items-center gap-2 text-sm text-success"><CheckCircle2 className="h-4 w-4" />All gates met.{notYet && ` Activate on the start date (${fmtDate(t.startDate)}).`}</p> : (
        <ul className="space-y-1.5">{t.blockers.map((b: string) => <li key={b} className="flex gap-2 text-sm"><CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-warning" />{b}</li>)}</ul>
      )}
      {t.schedulePreview && <p className="mt-3 text-xs text-subtle">On activation DP ONE creates the trial project with research, ad launch, 4 post and 2 reel tasks, report tasks, and {t.schedulePreview.length} milestones from Day 1 to the decision deadline ({fmtDate(t.dates?.deadline)}).</p>}
      {t.permissions.manage && <Button className="mt-3" disabled={!ready || notYet} loading={busy} onClick={async () => { setBusy(true); try { await post(`/trials/${t.id}/activate`); toast.success('Trial activated — tasks and milestones created'); refresh(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}><Rocket className="h-4 w-4" />Activate trial</Button>}
    </Card>
  );
}

function Onboarding({ t, refresh }: { t: any; refresh: () => void }) {
  const [f, setF] = useState(() => ({
    agreementRef: t.agreementRef ?? '', agreementVersion: t.agreementVersion ?? '', agreementSignedAt: t.agreementSignedAt?.slice(0, 10) ?? '', startDate: t.startDate ?? '',
    accountOwnership: t.accountOwnership ?? '', pageIds: t.pageIds ?? '', accessStatus: t.accessStatus ?? '', assetsReady: !!t.assetsReady,
    salesOwnerId: t.salesOwnerId, marketingOwnerId: t.marketingOwnerId, producerId: t.producerId, financeReviewerId: t.financeReviewerId, capacityOverride: !!t.capacityOverride, capacityOverrideReason: t.capacityOverrideReason ?? '',
  }));
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const capacityFull = t.campaign.trialCapacity != null && t.activeTrials >= t.campaign.trialCapacity;
  async function save() {
    setBusy(true);
    try {
      await put(`/trials/${t.id}`, {
        agreementRef: f.agreementRef || null, agreementVersion: f.agreementVersion || null, agreementSignedAt: f.agreementSignedAt || null, startDate: f.startDate || null,
        accountOwnership: f.accountOwnership || null, pageIds: f.pageIds || null, accessStatus: f.accessStatus || null, assetsReady: f.assetsReady,
        salesOwnerId: f.salesOwnerId, marketingOwnerId: f.marketingOwnerId, producerId: f.producerId, financeReviewerId: f.financeReviewerId,
        ...(t.permissions.overrideCapacity ? { capacityOverride: f.capacityOverride, capacityOverrideReason: f.capacityOverrideReason || null } : {}),
      });
      toast.success('Onboarding saved'); refresh();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  }
  const ro = !t.permissions.manage;
  return (
    <Card title="Onboarding" description="Agreement, accounts, assets, team and the official start date.">
      <fieldset disabled={ro} className="grid gap-3 sm:grid-cols-2">
        <Field label="Agreement reference" required><Input value={f.agreementRef} onChange={(e) => set('agreementRef', e.target.value)} placeholder="e.g. TRIAL-2026-014" /></Field>
        <Field label="Agreement version"><Input value={f.agreementVersion} onChange={(e) => set('agreementVersion', e.target.value)} /></Field>
        <Field label="Signed on" required><Input type="date" value={f.agreementSignedAt} max={today()} onChange={(e) => set('agreementSignedAt', e.target.value)} /></Field>
        <Field label="Official start date (Day 1)" required help={f.startDate ? `Day 14 ends free services; decision deadline follows Day 15 + 7.` : undefined}><Input type="date" value={f.startDate} min={today()} onChange={(e) => set('startDate', e.target.value)} /></Field>
        <Field label="Facebook / Instagram account ownership" required><Select value={f.accountOwnership} onChange={(e) => set('accountOwnership', e.target.value)}><option value="">Select…</option><option value="client">Existing client-owned accounts</option><option value="company">Designated company-owned trial resource</option></Select></Field>
        <Field label="Access status"><Select value={f.accessStatus} onChange={(e) => set('accessStatus', e.target.value)}><option value="">Select…</option>{['Requested', 'Partner access granted', 'Admin access granted', 'Company trial page created', 'Problem — follow up'].map((s) => <option key={s}>{s}</option>)}</Select></Field>
        <div className="sm:col-span-2"><Field label="Page / account IDs and asset inventory" help="Never store passwords here — use the approved credential manager."><Textarea value={f.pageIds} onChange={(e) => set('pageIds', e.target.value)} className="min-h-[60px]" /></Field></div>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.assetsReady} onChange={(e) => set('assetsReady', e.target.checked)} />Business details, branding, footage, approvals and authorised page access are collected</label>
        <Field label="Sales owner" required><RefSelect resource="users" value={f.salesOwnerId} onChange={(v) => set('salesOwnerId', v)} disabled={ro} /></Field>
        <Field label="Marketing owner" required><RefSelect resource="users" value={f.marketingOwnerId} onChange={(v) => set('marketingOwnerId', v)} disabled={ro} /></Field>
        <Field label="Content producer" required><RefSelect resource="users" value={f.producerId} onChange={(v) => set('producerId', v)} disabled={ro} /></Field>
        <Field label="Finance reviewer" required><RefSelect resource="users" value={f.financeReviewerId} onChange={(v) => set('financeReviewerId', v)} disabled={ro} /></Field>
        {capacityFull && t.permissions.overrideCapacity && (
          <div className="rounded-md border border-warning/40 bg-warning/5 p-3 sm:col-span-2">
            <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={f.capacityOverride} onChange={(e) => set('capacityOverride', e.target.checked)} />Authorised capacity override ({t.activeTrials}/{t.campaign.trialCapacity} active)</label>
            {f.capacityOverride && <Textarea className="mt-2 min-h-[50px]" placeholder="Reason (logged)" value={f.capacityOverrideReason} onChange={(e) => set('capacityOverrideReason', e.target.value)} />}
          </div>
        )}
      </fieldset>
      {!ro && <Button className="mt-3" loading={busy} onClick={save}>Save onboarding</Button>}
    </Card>
  );
}

function Payment({ t, refresh }: { t: any; refresh: () => void }) {
  const [f, setF] = useState({ currency: t.paidCurrency ?? 'USD', amount: t.paidAmount ?? '', fxRate: t.fxRate ?? '', paymentRef: t.paymentRef ?? '', paymentDate: t.paymentDate?.slice(0, 10) ?? today(), notes: '' });
  const [review, setReview] = useState('');
  const [busy, setBusy] = useState(false);
  const usd = f.currency === 'USD' ? Number(f.amount || 0) : f.fxRate ? Number(f.amount || 0) / Number(f.fxRate) : null;
  async function run(path: string, body: Record<string, unknown>, ok: string) { setBusy(true); try { await post(path, body); toast.success(ok); setReview(''); refresh(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }
  return (
    <Card title={<span className="flex items-center gap-2"><Wallet className="h-4 w-4" />Advertising budget</span>} description={`Client-funded. Separate from service revenue; spent funds are non-refundable.`}>
      <div className="mb-3 flex items-center gap-2"><Badge tone={statusTone(t.paymentStatus === 'Verified' ? 'approved' : t.paymentStatus)}>{t.paymentStatus}</Badge>{t.verifiedUsd && <span className="text-sm">USD {t.verifiedUsd} verified by {t.names[t.paymentVerifiedById] ?? '—'} {t.paymentVerifiedAt && `on ${fmtDate(t.paymentVerifiedAt)}`}</span>}</div>
      {t.paidAmount && <p className="mb-2 text-xs text-subtle">Recorded: {t.paidCurrency} {t.paidAmount}{t.fxRate ? ` @ ${t.fxRate}` : ''} · ref {t.paymentRef} · {fmtDate(t.paymentDate)}{t.paymentNotes ? ` · ${t.paymentNotes}` : ''}</p>}
      {t.status === 'Pending start' && t.paymentStatus !== 'Verified' && t.paymentStatus !== 'Submitted' && t.permissions.manage && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="Currency"><Select value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}><option>USD</option><option>LKR</option></Select></Field>
          <Field label="Amount"><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          {f.currency === 'LKR' && <Field label="Agreed rate (LKR per USD)"><Input inputMode="decimal" value={f.fxRate} onChange={(e) => setF({ ...f, fxRate: e.target.value.replace(/[^\d.]/g, '') })} /></Field>}
          <Field label="Paid on"><Input type="date" value={f.paymentDate} max={today()} onChange={(e) => setF({ ...f, paymentDate: e.target.value })} /></Field>
          <div className="col-span-2"><Field label="Transaction reference"><Input value={f.paymentRef} onChange={(e) => setF({ ...f, paymentRef: e.target.value })} /></Field></div>
          <div className="col-span-2"><Field label="Notes"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field></div>
          {usd != null && f.amount && <p className="col-span-2 text-xs text-subtle">≈ USD {usd.toFixed(2)}</p>}
          <Button className="col-span-2" loading={busy} onClick={() => run(`/trials/${t.id}/payment`, { ...f, fxRate: f.fxRate || null, notes: f.notes || null }, 'Sent to Finance for verification')}>Submit for Finance verification</Button>
          <p className="col-span-2 text-[11px] text-subtle">Attach the receipt under “Agreement, proof & reports”.</p>
        </div>
      )}
      {t.paymentStatus === 'Submitted' && (t.permissions.verifyPayment ? (
        <div className="space-y-2">
          <Textarea placeholder="Verification note (required to reject)" value={review} onChange={(e) => setReview(e.target.value)} className="min-h-[50px]" />
          <div className="flex gap-2"><Button loading={busy} onClick={() => run(`/trials/${t.id}/payment/review`, { decision: 'verify', notes: review || undefined }, 'Payment verified')}><CheckCircle2 className="h-4 w-4" />Verify received</Button><Button variant="danger" loading={busy} onClick={() => run(`/trials/${t.id}/payment/review`, { decision: 'reject', notes: review }, 'Payment proof rejected')}><XCircle className="h-4 w-4" />Reject</Button></div>
        </div>
      ) : <p className="text-sm text-subtle">Waiting for Finance to verify the funds.</p>)}
      {t.status !== 'Pending start' && (
        <AdSpend t={t} refresh={refresh} />
      )}
    </Card>
  );
}
function AdSpend({ t, refresh }: { t: any; refresh: () => void }) {
  const [v, setV] = useState(t.adSpendUsd ?? '');
  const [busy, setBusy] = useState(false);
  if (!t.permissions.manage && !t.permissions.verifyPayment) return t.adSpendUsd ? <p className="mt-2 text-sm">Actual spend USD {t.adSpendUsd}</p> : null;
  return (
    <div className="mt-3 flex items-end gap-2 border-t border-border pt-3">
      <Field label="Actual ad spend (USD) — reconciliation"><Input inputMode="decimal" value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
      <Button variant="outline" loading={busy} onClick={async () => { setBusy(true); try { await put(`/trials/${t.id}`, { adSpendUsd: v || null }); toast.success('Spend recorded'); refresh(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}>Save</Button>
    </div>
  );
}

function Milestones({ t, refresh }: { t: any; refresh: () => void }) {
  const [active, setActive] = useState<any | null>(null);
  const [mode, setMode] = useState<'done' | 'skip'>('done');
  const { me } = useAuth();
  const tpl = useQuery({ queryKey: ['campaign', t.campaignId, 'resources'], queryFn: () => get<{ data: any }>(`/campaigns/${t.campaignId}/resources`) });
  const vars = { name: t.lead.contactPerson || t.lead.name, business: t.lead.name, rep: me?.name, startDate: t.dates ? fmtDate(t.dates.day1) : '', deadline: t.dates ? fmtDate(t.dates.deadline) : '' };
  const ownerName = (o: string) => (o === 'sales' ? t.names[t.salesOwnerId] : o === 'marketing' ? t.names[t.marketingOwnerId] : o === 'finance' ? t.names[t.financeReviewerId] : 'Manager');
  return (
    <Card title={<span className="flex items-center gap-2"><CalendarClock className="h-4 w-4" />Trial timeline</span>} description="Each step records who did it, when and the evidence. Reminders go to the owner on the due date and when overdue.">
      <ol className="relative space-y-3 border-l-2 border-border pl-4">
        {t.milestones.map((m: any) => {
          const due = m.dueDate.slice(0, 10);
          const overdue = m.status === 'Pending' && due < today();
          return (
            <li key={m.id} className="relative">
              <span className={cn('absolute -left-[23px] top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full border-2 bg-surface', m.status === 'Done' ? 'border-success bg-success' : overdue ? 'border-danger' : m.status === 'Pending' ? 'border-primary' : 'border-border bg-muted')} />
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className={cn('text-sm font-medium', m.status === 'Cancelled' && 'text-subtle line-through')}>{m.label}</p>
                  <p className={cn('text-xs', overdue ? 'font-medium text-danger' : 'text-subtle')}>{fmtDate(due)} · {ownerName(m.owner) ?? m.owner}{overdue ? ' · overdue' : ''}</p>
                  {m.status === 'Pending' && <p className="mt-0.5 text-xs text-subtle">{m.description}</p>}
                  {m.evidence && <p className="mt-1 rounded bg-muted/50 px-2 py-1 text-xs">{m.status}: {m.evidence} <span className="text-subtle">— {t.names[m.completedById] ?? ''} {fmtDateTime(m.completedAt)}</span></p>}
                  {m.data && <p className="mt-1 text-xs text-subtle">{Object.entries(m.data).filter(([k]) => METRIC_LABEL[k]).map(([k, v]) => `${METRIC_LABEL[k]}: ${v ?? 'unavailable'}`).join(' · ')}</p>}
                </div>
                {m.status === 'Pending' && t.permissions.manage && (
                  <div className="flex shrink-0 gap-1.5">
                    <Button size="sm" onClick={() => { setMode('done'); setActive(m); }}>Complete</Button>
                    {!['day15_report', 'day14_stop'].includes(m.key) && <Button size="sm" variant="outline" onClick={() => { setMode('skip'); setActive(m); }}>Skip</Button>}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <MilestoneDialog t={t} m={active} mode={mode} template={active?.template ? tpl.data?.data.templates.find((x: any) => x.name === active.template) : null} vars={vars} onClose={() => setActive(null)} onDone={() => { setActive(null); refresh(); }} />
    </Card>
  );
}
function MilestoneDialog({ t, m, mode, template, vars, onClose, onDone }: { t: any; m: any; mode: 'done' | 'skip'; template: any; vars: Record<string, string | undefined>; onClose: () => void; onDone: () => void }) {
  const [evidence, setEvidence] = useState('');
  const [metrics, setMetrics] = useState<Record<string, string>>({});
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { setEvidence(''); setMetrics({}); setPeriod({ from: t.dates?.day1 ?? '', to: m?.key === 'day7_report' ? t.dates?.day7 ?? '' : t.dates?.day14 ?? '' }); }, [m, t.dates]);
  if (!m) return null;
  const text = template ? fillTemplate(template.body, vars) : null;
  const wa = text ? whatsappLink(t.lead.phone, text) : null;
  return (
    <Modal open={!!m} onOpenChange={(o) => !o && onClose()} title={`${mode === 'done' ? 'Complete' : 'Skip'}: ${m.label}`} description={m.description} wide
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={async () => {
        setBusy(true);
        try {
          const data = m.isReport && mode === 'done' ? Object.fromEntries(t.constants.reportMetrics.map((k: string) => [k, metrics[k] === undefined || metrics[k] === '' ? null : Number(metrics[k])])) : undefined;
          await post(`/trials/${t.id}/milestones/${m.key}`, { action: mode, evidence, data, periodFrom: m.isReport ? period.from || undefined : undefined, periodTo: m.isReport ? period.to || undefined : undefined });
          toast.success(mode === 'done' ? 'Step completed' : 'Step skipped'); onDone();
        } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
      }}>{mode === 'done' ? 'Mark complete' : 'Skip step'}</Button></>}>
      <div className="space-y-3">
        {text && mode === 'done' && (
          <div className="rounded-lg border border-border bg-muted/30 p-3">
            <p className="mb-1 text-xs font-medium text-subtle">Approved message — {template.name} (v{template.version})</p>
            <p className="whitespace-pre-wrap text-sm">{text}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {wa && <a href={wa} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#25D366] px-3 text-sm font-medium text-white"><MessageCircle className="h-4 w-4" />Open WhatsApp</a>}
              <Button size="sm" variant="outline" onClick={() => copyText(text, 'Message copied')}><ClipboardCopy className="h-4 w-4" />Copy</Button>
            </div>
            {['day7_report', 'day12_reminder'].includes(m.key) && <p className="mt-2 text-xs text-subtle">Attach the Package A PDF/prices.</p>}
          </div>
        )}
        {m.isReport && mode === 'done' && (
          <div>
            <p className="mb-1 text-xs font-medium">Report figures — leave blank when the data is unavailable (never estimate).</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Field label="Period from"><Input type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></Field>
              <Field label="Period to"><Input type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></Field>
              {t.constants.reportMetrics.map((k: string) => <Field key={k} label={METRIC_LABEL[k] ?? k}><Input inputMode="decimal" value={metrics[k] ?? ''} onChange={(e) => setMetrics({ ...metrics, [k]: e.target.value.replace(/[^\d.-]/g, '') })} placeholder="unavailable" /></Field>)}
            </div>
            <p className="mt-1 text-xs text-subtle">Upload the report PDF under “Agreement, proof & reports”.</p>
          </div>
        )}
        <Field label={mode === 'done' ? 'Evidence — what was sent / done, when and how' : 'Why is this step skipped?'} required><Textarea value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder={mode === 'done' ? 'e.g. Sent on WhatsApp 10:40 with report PDF and Package A PDF; client acknowledged.' : ''} /></Field>
      </div>
    </Modal>
  );
}

function Deliverables({ t, refresh }: { t: any; refresh: () => void }) {
  const [rows, setRows] = useState<any[]>(t.deliverables ?? []);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setRows(t.deliverables ?? []); setDirty(false); }, [t.deliverables]);
  const edit = (i: number, k: string, v: unknown) => { setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x))); setDirty(true); };
  const ro = !t.permissions.manage || t.status.startsWith('Closed') || t.status === 'Paid active';
  const published = rows.filter((r) => r.status === 'Published').length;
  return (
    <Card title={`Included content — ${published}/${rows.length} published`} description="4 promotional posts + 2 reels (Facebook & Instagram). Draft → internal review → client approval (log the WhatsApp/email evidence) → scheduled → published." actions={dirty && !ro ? <Button size="sm" loading={busy} onClick={async () => { setBusy(true); try { await put(`/trials/${t.id}`, { deliverables: rows.map((r) => ({ ...r, publishedUrl: r.publishedUrl || null })) }); toast.success('Content tracker saved'); refresh(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}>Save</Button> : undefined}>
      <div className="space-y-2">
        {rows.map((d, i) => (
          <div key={d.id} className="grid gap-2 rounded-lg border border-border p-2.5 sm:grid-cols-12 sm:items-center">
            <div className="sm:col-span-3"><p className="text-sm font-medium">{d.title}</p><p className="text-xs text-subtle">{d.kind === 'reel' ? 'Reel' : 'Post'} · due Day {d.dueDay}{t.dates ? ` (${fmtDate(addDaysLocal(t.dates.day1, d.dueDay - 1))})` : ''}</p></div>
            <Select className="sm:col-span-2" disabled={ro} value={d.status} onChange={(e) => edit(i, 'status', e.target.value)} aria-label="Status">{t.constants.deliverableStatuses.map((s: string) => <option key={s}>{s}</option>)}</Select>
            {d.kind === 'reel' ? <Select className="sm:col-span-2" disabled={ro} value={d.reelOption ?? ''} onChange={(e) => edit(i, 'reelOption', e.target.value || null)} aria-label="Reel option"><option value="">Reel option…</option>{t.constants.reelOptions.map((s: string) => <option key={s}>{s}</option>)}</Select> : <span className="hidden sm:col-span-2 sm:block" />}
            <Input className="sm:col-span-3" disabled={ro} placeholder="Published URL" value={d.publishedUrl ?? ''} onChange={(e) => edit(i, 'publishedUrl', e.target.value)} />
            <Input className="sm:col-span-2" disabled={ro} placeholder="Approval evidence" value={d.approvalEvidence ?? ''} onChange={(e) => edit(i, 'approvalEvidence', e.target.value)} />
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-subtle">Extras (company presenter, on-site filming, photography/travel, extra content) need an approved quotation before production.</p>
    </Card>
  );
}
const addDaysLocal = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

function Response({ t, refresh }: { t: any; refresh: () => void }) {
  const [f, setF] = useState({ interestLevel: t.interestLevel ?? '', preferredPackageId: t.preferredPackageId ?? '', responseNotes: t.responseNotes ?? '' });
  const [busy, setBusy] = useState(false);
  return (
    <Card title="Client response" description="During the decision period only sales follow-up, reporting and closure work continue — no new free content or ads.">
      <fieldset disabled={!t.permissions.manage} className="space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <Field label="Interest"><Select value={f.interestLevel} onChange={(e) => setF({ ...f, interestLevel: e.target.value })}><option value="">—</option>{['Hot', 'Warm', 'Cold', 'Unknown'].map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label="Preferred package"><Select value={String(f.preferredPackageId)} onChange={(e) => setF({ ...f, preferredPackageId: e.target.value })}><option value="">—</option>{t.packages.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        </div>
        <Textarea value={f.responseNotes} onChange={(e) => setF({ ...f, responseNotes: e.target.value })} placeholder="Feedback, objections, meeting notes, next action and date" />
        <Button size="sm" variant="outline" loading={busy} onClick={async () => { setBusy(true); try { await put(`/trials/${t.id}`, { interestLevel: f.interestLevel || null, preferredPackageId: f.preferredPackageId ? Number(f.preferredPackageId) : null, responseNotes: f.responseNotes || null }); toast.success('Saved'); refresh(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}>Save response</Button>
      </fieldset>
    </Card>
  );
}

function Conversion({ t, refresh }: { t: any; refresh: () => void }) {
  const canRequest = ['Trial active', 'Trial completed', 'Decision pending', 'Fallback offer sent', 'Closure review'].includes(t.status) && t.permissions.manage;
  const [f, setF] = useState({ packageId: '', fee: '', adBudget: '', startDate: today(), acceptanceRef: '', scope: '', meetingNotes: '' });
  const [inv, setInv] = useState({ invoiceId: '', acceptPartial: false, notes: '' });
  const [busy, setBusy] = useState(false);
  const pkg = t.packages.find((p: any) => String(p.id) === f.packageId);
  async function run(path: string, body: Record<string, unknown>, ok: string) { setBusy(true); try { await post(path, body); toast.success(ok); refresh(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }
  if (t.status === 'Paid active') return (
    <Card title={<span className="flex items-center gap-2 text-success"><CheckCircle2 className="h-4 w-4" />Paid client</span>}>
      <p className="text-sm">Package group {t.conversionGroup} · LKR {t.conversionFee} per cycle · started {fmtDate(t.conversionStartDate)}.</p>
      {t.paidProjectId && <Link to={`/projects/${t.paidProjectId}`} className="mt-1 inline-block text-sm text-primary hover:underline">Open paid project →</Link>}
    </Card>
  );
  if (t.status === 'Paid agreement / payment pending') {
    const chosen = t.invoices.find((i: any) => String(i.id) === inv.invoiceId);
    return (
      <Card title="Paid agreement / payment pending" description="A verbal yes or payment reference is not activation. Finance invoices, verifies payment, then activates the paid cycle.">
        <p className="text-sm">Group {t.conversionGroup} · fee LKR {t.conversionFee}{t.conversionAdBudget ? ` + ads LKR ${t.conversionAdBudget}` : ''} · start {fmtDate(t.conversionStartDate)} · acceptance {t.conversionRef}</p>
        {t.permissions.verifyPayment ? (
          <div className="mt-3 space-y-2">
            <Link to={`/finance/invoices/new?clientId=${t.clientId}`} className="text-sm text-primary hover:underline">Create the invoice in Finance →</Link>
            <Field label="Paid invoice"><Select value={inv.invoiceId} onChange={(e) => setInv({ ...inv, invoiceId: e.target.value })}><option value="">Select the client’s invoice…</option>{t.invoices.map((i: any) => <option key={i.id} value={i.id}>{i.number} · {money(i.total)} · {i.status}</option>)}</Select></Field>
            {chosen?.status === 'PARTIAL' && <><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={inv.acceptPartial} onChange={(e) => setInv({ ...inv, acceptPartial: e.target.checked })} />Accept partial payment under agreed terms</label><Textarea className="min-h-[50px]" placeholder="Agreed terms (required)" value={inv.notes} onChange={(e) => setInv({ ...inv, notes: e.target.value })} /></>}
            <Button loading={busy} disabled={!inv.invoiceId} onClick={() => run(`/trials/${t.id}/conversion/activate`, { invoiceId: Number(inv.invoiceId), acceptPartial: inv.acceptPartial, notes: inv.notes || undefined }, 'Paid cycle activated')}><ShieldCheck className="h-4 w-4" />Verify payment & activate paid cycle</Button>
          </div>
        ) : <p className="mt-2 text-sm text-subtle">Waiting for Finance.</p>}
      </Card>
    );
  }
  if (!canRequest) return null;
  return (
    <Card title={<span className="flex items-center gap-2"><Rocket className="h-4 w-4" />Paid continuation</span>} description="Record the meeting outcome and the client’s written acceptance. Package B only after the decision period.">
      <div className="space-y-2">
        <Field label="Package"><Select value={f.packageId} onChange={(e) => { const p = t.packages.find((x: any) => String(x.id) === e.target.value); setF({ ...f, packageId: e.target.value, fee: p ? String(Number(p.price)) : '' }); }}><option value="">Select…</option>{t.packages.map((p: any) => <option key={p.id} value={p.id}>{p.offerGroup ? `[${p.offerGroup}] ` : ''}{p.name} — {money(p.price)}</option>)}</Select></Field>
        {pkg && pkg.offerGroup === 'B' && !['Fallback offer sent', 'Closure review'].includes(t.status) && <p className="flex gap-1.5 text-xs text-warning"><AlertTriangle className="h-3.5 w-3.5" />Package B is a fallback after the decision period.</p>}
        <div className="grid grid-cols-2 gap-2">
          <Field label="Agreed fee (LKR)"><Input inputMode="decimal" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label="Ad budget (LKR)"><Input inputMode="decimal" value={f.adBudget} onChange={(e) => setF({ ...f, adBudget: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label="Paid start date"><Input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field>
          <Field label="Acceptance reference" help="Signed terms / email / quotation no."><Input value={f.acceptanceRef} onChange={(e) => setF({ ...f, acceptanceRef: e.target.value })} /></Field>
        </div>
        <Textarea className="min-h-[50px]" placeholder="Meeting notes and agreed scope" value={f.meetingNotes} onChange={(e) => setF({ ...f, meetingNotes: e.target.value })} />
        <Button loading={busy} disabled={!f.packageId || !f.fee || f.acceptanceRef.length < 2} onClick={() => run(`/trials/${t.id}/conversion`, { packageId: Number(f.packageId), fee: f.fee, adBudget: f.adBudget || null, startDate: f.startDate, acceptanceRef: f.acceptanceRef, meetingNotes: f.meetingNotes || null }, 'Acceptance recorded — Finance notified')}>Record acceptance</Button>
      </div>
    </Card>
  );
}

function Closure({ t, refresh }: { t: any; refresh: () => void }) {
  const [dlg, setDlg] = useState<null | 'fallback' | 'request' | 'decide' | 'reopen'>(null);
  const [f, setF] = useState({ evidence: '', reason: 'Declined', notes: '', accountAction: '', finalNoticeSentOn: today(), adSpendUsd: t.adSpendUsd ?? '', early: false });
  const [busy, setBusy] = useState(false);
  async function run(path: string, body: Record<string, unknown>, ok: string) { setBusy(true); try { await post(path, body); toast.success(ok); setDlg(null); refresh(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }
  const pastDeadline = t.decisionDeadline && today() > t.decisionDeadline.slice(0, 10);
  const actions: ReactNode[] = [];
  if (t.status === 'Decision pending' && t.permissions.manage) actions.push(<Button key="fb" size="sm" variant="outline" onClick={() => setDlg('fallback')} disabled={!pastDeadline && !t.permissions.overrideCapacity}>Send fallback offer</Button>);
  if (['Fallback offer sent', 'Decision pending', 'Trial completed', 'Pending start'].includes(t.status) && t.permissions.manage) actions.push(<Button key="rq" size="sm" variant="outline" onClick={() => setDlg('request')}>Request closure</Button>);
  if (t.status === 'Closure review' && t.permissions.close) actions.push(<Button key="dc" size="sm" onClick={() => setDlg('decide')}>Review closure</Button>);
  if (t.status.startsWith('Closed') && t.permissions.close) actions.push(<Button key="ro" size="sm" variant="outline" onClick={() => setDlg('reopen')}>Reopen (late reply)</Button>);
  if (!actions.length && !t.status.startsWith('Closed') && t.status !== 'Closure review') return null;
  return (
    <Card title={<span className="flex items-center gap-2"><Lock className="h-4 w-4" />Fallback & closure</span>} description="No automatic renewal and no automatic deletion. Client-owned accounts are never deleted or withheld.">
      {t.status === 'Decision pending' && <p className="mb-2 text-sm">Decision deadline {fmtDate(t.decisionDeadline)}{pastDeadline ? ' — passed. Present Package A plus Package B / custom and start the closure review.' : '.'}</p>}
      {t.fallbackSentAt && <p className="mb-2 text-xs text-subtle">Fallback offer sent {fmtDateTime(t.fallbackSentAt)}.</p>}
      {t.status === 'Closure review' && <p className="mb-2 text-sm">Closure requested: <b>{t.closureReason}</b> — {t.closureNotes}</p>}
      {t.status.startsWith('Closed') && <p className="mb-2 text-sm">Closed {fmtDate(t.closedAt)} ({t.closureReason}) · final notice {fmtDate(t.finalNoticeAt)} · approved by {t.names[t.closureApprovedById] ?? '—'}<span className="block text-xs text-subtle">Account action: {t.accountAction}</span></p>}
      <div className="flex flex-wrap gap-2">{actions}</div>
      <Modal open={dlg === 'fallback'} onOpenChange={(o) => !o && setDlg(null)} title="Send fallback offer" description="Restate that free services ended on Day 14 and present Package A plus Package B / custom quotation. Use the “Trial · Fallback offer” template." footer={<><Button variant="outline" onClick={() => setDlg(null)}>Cancel</Button><Button loading={busy} onClick={() => run(`/trials/${t.id}/fallback`, { evidence: f.evidence, early: f.early || undefined }, 'Fallback offer logged; final check scheduled')}>Log as sent</Button></>}>
        <Field label="Evidence (channel, time, attachments)" required><Textarea value={f.evidence} onChange={(e) => setF({ ...f, evidence: e.target.value })} /></Field>
        {!pastDeadline && t.permissions.overrideCapacity && <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.early} onChange={(e) => setF({ ...f, early: e.target.checked })} />Manager override: send before the deadline</label>}
      </Modal>
      <Modal open={dlg === 'request'} onOpenChange={(o) => !o && setDlg(null)} title="Request closure" description="Management approves every closure. An explicit decline can close directly; no response needs the fallback offer first." footer={<><Button variant="outline" onClick={() => setDlg(null)}>Cancel</Button><Button loading={busy} onClick={() => run(`/trials/${t.id}/closure/request`, { reason: f.reason, notes: f.notes }, 'Closure sent for approval')}>Request</Button></>}>
        <div className="space-y-2"><Field label="Reason"><Select value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })}>{t.constants.closureReasons.map((r: string) => <option key={r}>{r}</option>)}</Select></Field><Field label="Details" required><Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field></div>
      </Modal>
      <Modal open={dlg === 'decide'} onOpenChange={(o) => !o && setDlg(null)} title="Approve or reject closure" wide footer={<><Button variant="outline" onClick={() => setDlg(null)}>Cancel</Button><Button variant="outline" loading={busy} onClick={() => run(`/trials/${t.id}/closure/decide`, { decision: 'reject', notes: f.notes }, 'Closure rejected')}>Reject</Button><Button variant="danger" loading={busy} onClick={() => run(`/trials/${t.id}/closure/decide`, { decision: 'approve', accountAction: f.accountAction, finalNoticeSentOn: f.finalNoticeSentOn, adSpendUsd: f.adSpendUsd || undefined, notes: f.notes || undefined }, 'Trial closed')}>Approve closure</Button></>}>
        <div className="space-y-2">
          <p className="text-sm"><b>{t.closureReason}</b> — {t.closureNotes}</p>
          <p className="text-xs text-subtle">Accounts: {t.accountOwnership === 'company' ? 'designated company-owned trial resource — may be deactivated under the agreement.' : 'client-owned — never delete or withhold; remove company management access only.'}</p>
          <Field label="Account action taken" required><Textarea value={f.accountAction} onChange={(e) => setF({ ...f, accountAction: e.target.value })} placeholder="e.g. Removed our partner access from the client’s Business Manager on …" /></Field>
          <div className="grid grid-cols-2 gap-2"><Field label="Final notice sent on" required><Input type="date" value={f.finalNoticeSentOn} max={today()} onChange={(e) => setF({ ...f, finalNoticeSentOn: e.target.value })} /></Field><Field label="Reconciled ad spend (USD)"><Input inputMode="decimal" value={f.adSpendUsd} onChange={(e) => setF({ ...f, adSpendUsd: e.target.value.replace(/[^\d.]/g, '') })} /></Field></div>
          <Field label="Notes (required to reject)"><Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        </div>
      </Modal>
      <Modal open={dlg === 'reopen'} onOpenChange={(o) => !o && setDlg(null)} title="Reopen for a late reply" description="Reopens the record for a new paid agreement. The free trial does not restart." footer={<><Button variant="outline" onClick={() => setDlg(null)}>Cancel</Button><Button loading={busy} onClick={() => run(`/trials/${t.id}/reopen`, { notes: f.notes }, 'Trial reopened')}>Reopen</Button></>}>
        <Field label="What did the client say?" required><Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </Modal>
    </Card>
  );
}
