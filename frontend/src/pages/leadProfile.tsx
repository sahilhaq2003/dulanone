/**
 * Customer profile — one page with everything about a lead: customer and
 * research details, approval, email & call history, meetings, follow-ups,
 * requirements, proposals, conversion probability (with history), documents
 * and the full activity timeline. Email (research team) and call (outbound
 * team) activities are recorded here in one shared history.
 */
import { ReactNode, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, CheckCircle2, ChevronDown, ExternalLink, Gauge, Mail, Paperclip, Pencil, Phone, PhoneCall, Plus, Repeat, ShieldCheck, Target, Trash2, User } from 'lucide-react';
import { RESOURCE_MAP, PROBABILITY_GUIDE, followUpState } from '@dulan/domain';
import { api, get, post, put, del } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Confirm, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, TabsBar, TabPanel, Textarea, statusTone } from '@/components/ui';
import { ResourceForm, RefSelect } from '@/modules/resources/ResourceForm';
import { FilesPanel } from '@/modules/shared/FilesPanel';
import { cn, fmtDate, fmtDateTime, money, toLocalInput, fromLocalInput, today } from '@/lib/utils';
import { EmailActivities, FileChip } from './research';
import { RecordDeleteButtons } from '@/modules/resources/ResourcePages';
import { ConvertDialog } from './sales';
import { CommBadges, FollowUpActions, FollowUpBadge, fmtFollowUp, OutreachActions, OutreachHistory } from '@/modules/leads/LeadParts';

/* ------------------------------------------------------------------ probability */

const probTone = (v: number) => (v >= 70 ? 'text-success' : v >= 40 ? 'text-warning' : 'text-subtle');
export function ProbabilityInput({ value, onChange, max = 100, label = 'Conversion probability' }: { value: number; onChange: (v: number) => void; max?: number; label?: string }) {
  const guide = [...PROBABILITY_GUIDE].reverse().find((g) => g.pct <= value);
  const clamp = (v: number) => Math.max(0, Math.min(max, Math.round(Number.isFinite(v) ? v : 0)));
  return (
    <div>
      <div className="mb-1 flex items-center justify-between"><span className="text-xs font-medium text-subtle">{label}</span><span className={cn('text-sm font-semibold tabular', probTone(value))}>{value}%</span></div>
      <div className="flex items-center gap-3">
        <input type="range" min={0} max={max} step={5} value={value} onChange={(e) => onChange(clamp(Number(e.target.value)))} aria-label={label} className="h-2 flex-1 cursor-pointer accent-[rgb(var(--primary))]" />
        <Input type="number" min={0} max={max} value={value} onChange={(e) => onChange(clamp(Number(e.target.value)))} className="w-20" aria-label={`${label} (number)`} />
      </div>
      {guide && <p className="mt-1 text-xs text-subtle">Guide: {guide.pct}% — {guide.label}</p>}
    </div>
  );
}

/* ------------------------------------------------------------------ page */

const Info = ({ label, value, wide }: { label: string; value: ReactNode; wide?: boolean }) => <div className={wide ? 'sm:col-span-2' : undefined}><p className="text-xs text-subtle">{label}</p><div className="break-words text-sm">{value || <span className="text-subtle">—</span>}</div></div>;
const ext = (url?: string | null) => (url ? <a href={/^https?:/.test(url) ? url : `https://${url}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">{url.replace(/^https?:\/\//, '').slice(0, 48)}<ExternalLink className="h-3 w-3" /></a> : null);

export function LeadProfile() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['lead-profile', id], queryFn: () => get<{ data: any }>(`/sales/leads/${id}/profile`) });
  const [tab, setTab] = useState('overview');
  const [dlg, setDlg] = useState<null | 'call' | 'meeting' | 'probability' | 'reassign' | 'edit' | 'stage'>(null);
  const [removeCall, setRemoveCall] = useState<any | null>(null);
  const { me, can } = useAuth();
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const d = q.data?.data;
  if (!d) return <div className="space-y-3"><Skeleton className="h-10 w-80" /><Skeleton className="h-28" /><Skeleton className="h-96" /></div>;
  const l = d.lead, r = d.research;
  const refresh = () => { q.refetch(); for (const key of [['r', 'leads'], ['pipeline'], ['my-leads'], ['research'], ['role-dashboard']]) qc.invalidateQueries({ queryKey: key }); };
  const prob = l.winProbability ?? 0;
  const closed = l.stage.isWon || l.stage.isLost;
  const overdue = !closed && followUpState(l) === 'overdue';
  const intake = (l.intakeData ?? {}) as Record<string, string>;
  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={<span className="text-xs text-subtle"><Link to="/sales/pipeline" className="hover:text-primary">Sales pipeline</Link> / {l.referenceNo}</span>}
        title={<span className="flex flex-wrap items-center gap-2">{l.name}<Badge tone={l.stage.isWon ? 'success' : l.stage.isLost ? 'danger' : 'primary'}>{l.stage.name}</Badge>{l.priority && <Badge tone={l.priority === 'High' ? 'danger' : l.priority === 'Medium' ? 'warning' : 'neutral'}>{l.priority} priority</Badge>}</span>}
        description={[l.contactPerson, l.jobTitle, l.phone, l.email].filter(Boolean).join(' · ')}
        actions={<div className="flex flex-wrap gap-2">
          <RecordDeleteButtons resource="leads" record={l} after="/sales/pipeline" />
          {d.can.logCall && <Button size="sm" variant="outline" onClick={() => setDlg('call')}><PhoneCall className="h-4 w-4" />Add call activity</Button>}
          {d.can.logEmail && <Button size="sm" variant="outline" onClick={() => setTab('emails')}><Mail className="h-4 w-4" />Add email activity</Button>}
          {d.can.edit && !l.stage.isWon && <Button size="sm" variant="outline" onClick={() => setDlg('stage')}>Change stage</Button>}
          {d.can.reassign && <Button size="sm" variant="outline" onClick={() => setDlg('reassign')}><Repeat className="h-4 w-4" />Reassign</Button>}
          {l.clientId ? <Link to={`/clients/${l.clientId}`}><Button size="sm" variant="outline">Open client</Button></Link> : d.can.convert && !l.stage.isLost && <ConvertButton lead={l} onDone={(pid) => nav(`/projects/${pid}`)} />}
        </div>}
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SummaryCard icon={<User />} label="Assigned employee" value={l.ownerId ? d.names[l.ownerId] : 'Unassigned'} hint={l.assignedAt ? `since ${fmtDate(l.assignedAt)}` : undefined} />
        <SummaryCard icon={l.commMethod === 'email' ? <Mail /> : <Phone />} label="Communication method" value={l.commMethod === 'email' ? 'Email — Lead Research Team' : l.commMethod === 'outbound' ? 'Phone — Outbound Team' : '—'} />
        <SummaryCard icon={<CalendarClock />} label="Next follow-up" value={l.nextFollowUpAt ? fmtFollowUp(l.nextFollowUpAt) : 'Not scheduled'} tone={overdue ? 'danger' : undefined} hint={<><FollowUpBadge lead={l} closed={closed} />{!l.nextFollowUpAt && l.followUpClosedAt && <span className="block">{fmtDateTime(l.followUpClosedAt)}{l.followUpClosedById ? ` by ${d.names[l.followUpClosedById] ?? '—'}` : ''}</span>}{d.can.edit && !closed && <FollowUpActions lead={l} onDone={refresh} />}</>} />
        <button type="button" disabled={!d.can.edit} onClick={() => setDlg('probability')} className="rounded-lg border border-border bg-surface p-3 text-left transition-colors enabled:hover:border-primary/40">
          <p className="flex items-center gap-1.5 text-xs text-subtle"><Gauge className="h-4 w-4" />Conversion probability</p>
          <p className={cn('mt-1 text-2xl font-semibold tabular', probTone(prob))}>{l.winProbability == null ? '—' : `${prob}%`}</p>
          <div className="mt-1.5 h-1.5 rounded-full bg-muted"><div className={cn('h-1.5 rounded-full', prob >= 70 ? 'bg-success' : prob >= 40 ? 'bg-warning' : 'bg-primary')} style={{ width: `${prob}%` }} /></div>
          {d.can.edit && <p className="mt-1 text-[11px] text-primary">Update with reason</p>}
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3">
        <p className="flex flex-wrap items-center gap-2 text-sm"><span className="text-subtle">Campaign</span><b className="font-medium">{d.campaign?.name ?? 'No campaign'}</b><CommBadges comm={d.comm} /></p>
        {d.can.edit && <OutreachActions basePath={`/sales/leads/${l.id}`} whatsapp={r?.whatsapp || intake.whatsapp || l.phone} comm={d.comm} onChange={refresh} />}
      </div>

      <TabsBar value={tab} onChange={setTab} tabs={[
        { value: 'overview', label: 'Customer & research' }, { value: 'outreach', label: `Communication (${d.communications.length})` }, { value: 'emails', label: `Emails (${d.emails.length})` }, { value: 'calls', label: `Calls (${d.calls.length})` },
        { value: 'meetings', label: `Meetings & follow-ups (${d.meetings.length})` }, { value: 'requirements', label: 'Requirements & proposals' }, { value: 'probability', label: 'Probability history' },
        { value: 'documents', label: 'Documents' }, { value: 'timeline', label: 'Timeline' },
      ]}>
        <TabPanel value="overview">
          <div className="grid gap-4 xl:grid-cols-3">
            <Card title="Customer information" className="xl:col-span-2" actions={d.can.edit && <Button size="sm" variant="ghost" onClick={() => setDlg('edit')}><Pencil className="h-4 w-4" />Edit</Button>}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Info label="Company" value={l.name} /><Info label="Industry / business type" value={[r?.industry, l.businessType].filter(Boolean).join(' · ')} />
                <Info label="Contact person" value={l.contactPerson} /><Info label="Designation" value={l.jobTitle} />
                <Info label="Phone" value={l.phone && <a className="text-primary hover:underline" href={`tel:${l.phone}`}>{l.phone}</a>} /><Info label="WhatsApp" value={r?.whatsapp ?? intake.whatsapp} />
                <Info label="Email" value={l.email && <a className="text-primary hover:underline" href={`mailto:${l.email}`}>{l.email}</a>} /><Info label="Address" value={r?.address ?? intake.address} />
                <Info label="Website" value={ext(r?.website ?? intake.website)} /><Info label="Facebook" value={ext(r?.facebook ?? intake.facebook)} />
                <Info label="Instagram" value={ext(r?.instagram ?? intake.instagram)} /><Info label="LinkedIn" value={ext(r?.linkedin ?? intake.linkedin)} />
                <Info label="Campaign" value={d.campaign?.name} /><Info label="Source / track" value={[l.source, l.salesTrack].filter(Boolean).join(' · ')} />
              </div>
            </Card>
            <Card title={<span className="flex items-center gap-1.5"><ShieldCheck className="h-4 w-4" />Approval</span>}>
              {l.approvedAt ? <div className="space-y-2 text-sm">
                <Info label="Approved by" value={d.names[l.approvedById]} /><Info label="Approved on" value={fmtDateTime(l.approvedAt)} /><Info label="Remarks" value={l.approvalRemarks} />
                {r && <><Info label="Researched by" value={d.names[r.researcherId]} /><Info label="Researcher recommended" value={r.recommendedMethod === 'email' ? 'Email communication' : r.recommendedMethod === 'outbound' ? 'Outbound team' : '—'} /><Link to={`/research/${r.id}`} className="text-xs text-primary hover:underline">Open research {r.referenceNo} →</Link></>}
              </div> : <p className="text-sm text-subtle">This lead was not created through the research approval workflow.</p>}
            </Card>
            {r && (
              <Card title="Business research" className="xl:col-span-3">
                <div className="grid gap-3 md:grid-cols-2">
                  {[['Business description', r.description], ['Existing digital presence', r.digitalPresence], ['Identified business problems', r.problems], ['Potential business opportunities', r.opportunities], ['Competitor information', r.competitors], ['Research findings', r.findings]].map(([k, v]) => <Expandable key={k} title={k} text={v} />)}
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">{(r.services ?? []).map((s: string) => <Badge key={s} tone="primary">{s}</Badge>)}</div>
                {r.files?.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{r.files.map((f: any) => <FileChip key={f.id} f={f} />)}</div>}
              </Card>
            )}
          </div>
        </TabPanel>

        <TabPanel value="outreach">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Communication history" description="Recorded by employees. It is not proof of delivery."><OutreachHistory rows={d.communications} /></Card>
            <Card title="Overdue reminder emails">{!d.reminders.length ? <p className="text-sm text-subtle">No reminder emails for this lead.</p> : <ul className="divide-y divide-border">{d.reminders.map((m: any) => (
              <li key={m.id} className="py-2 text-sm"><div className="flex items-start justify-between gap-2"><span className="min-w-0 truncate">To {m.recipient}</span><Badge tone={m.status === 'sent' ? 'success' : m.status === 'failed' ? 'danger' : 'neutral'}>{m.status}</Badge></div>
                <p className="text-xs text-subtle">{fmtDateTime(m.sentAt ?? m.createdAt)}{m.followUpAt ? ` · follow-up of ${fmtFollowUp(m.followUpAt)}` : ''}{m.attempts > 1 ? ` · ${m.attempts} attempts` : ''}</p>{m.lastError && m.status !== 'sent' && <p className="break-words text-xs text-danger">{m.lastError}</p>}</li>
            ))}</ul>}</Card>
          </div>
        </TabPanel>

        <TabPanel value="emails">
          <EmailActivities emails={d.emails} canAdd={d.can.logEmail} basePath={`/sales/leads/${l.id}/emails`} defaultRecipient={l.email ?? ''} onChange={refresh} canDelete={(e) => d.can.logEmail && (e.userId === me?.id || can('admin.delete'))} />
        </TabPanel>

        <TabPanel value="calls">
          {d.can.logCall && <Button size="sm" className="mb-3" onClick={() => setDlg('call')}><Plus className="h-4 w-4" />Add call activity</Button>}
          {!d.calls.length ? <Empty text="No calls recorded yet." /> : <div className="space-y-2">{d.calls.map((c: any) => (
            <article key={c.id} className="rounded-lg border border-border p-3 text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2"><p className="font-medium">{fmtDateTime(c.callAt)} · {c.duration} min{c.contactPerson ? ` · ${c.contactPerson}` : ''}</p><span className="flex items-center gap-1"><Badge tone={statusTone(c.outcome)}>{c.outcome ?? '—'}</Badge>{d.can.logCall && (c.userId === me?.id || can('admin.delete') || can('sales.calls.review')) && <Button size="icon" variant="ghost" className="text-danger" aria-label="Delete call record" onClick={() => setRemoveCall(c)}><Trash2 className="h-4 w-4" /></Button>}</span></div>
              <p className="text-xs text-subtle">by {c.user ?? '—'}</p>
              <div className="mt-1.5 grid gap-1 text-xs sm:grid-cols-2">
                {c.customerResponse && <p><b>Response:</b> {c.customerResponse}</p>}{c.requirements && <p><b>Requirements:</b> {c.requirements}</p>}
                {c.objections && <p><b>Objections:</b> {c.objections}</p>}{c.followUpDate && <p><b>Next follow-up:</b> {fmtDate(c.followUpDate)}</p>}
                {(c.remarks ?? c.notes) && <p className="sm:col-span-2"><b>Remarks:</b> {c.remarks ?? c.notes}</p>}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                {c.recordingConfirmed ? <Badge tone="success"><CheckCircle2 className="mr-1 h-3 w-3" aria-hidden />Recording on OneDrive</Badge> : <Badge tone="warning">Recording not confirmed</Badge>}
                {c.recordingUrl && <a href={c.recordingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline"><ExternalLink className="h-3.5 w-3.5" />Open recording</a>}
                {(c.files ?? []).map((f: any) => <FileChip key={f.id} f={f} />)}
              </div>
            </article>
          ))}</div>}
          <Confirm open={!!removeCall} onOpenChange={(o) => !o && setRemoveCall(null)} danger confirmLabel="Delete" title="Delete this call record?" body="The call is removed from the lead history. A copy stays in the Activity Log."
            onConfirm={async () => { try { await del(`/sales/leads/${l.id}/calls/${removeCall.id}`); toast.success('Call record deleted'); refresh(); } catch (e) { toast.error((e as Error).message); throw e; } }} />
        </TabPanel>

        <TabPanel value="meetings">
          {d.can.edit && <Button size="sm" className="mb-3" onClick={() => setDlg('meeting')}><Plus className="h-4 w-4" />Schedule meeting</Button>}
          {!d.meetings.length ? <Empty text="No meetings yet." /> : <div className="space-y-2">{d.meetings.map((m: any) => (
            <div key={m.id} className={cn('flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border p-3 text-sm', new Date(m.startAt) > new Date() && 'border-l-4 border-l-primary')}>
              <div><p className="font-medium">{m.title}</p><p className="text-xs text-subtle">{fmtDateTime(m.startAt)}{m.location ? ` · ${m.location}` : ''} · organiser {m.organizer}</p>{m.notes && <p className="mt-1 text-xs">{m.notes}</p>}</div>
              <Badge tone={new Date(m.startAt) > new Date() ? 'primary' : 'neutral'}>{new Date(m.startAt) > new Date() ? 'Upcoming' : 'Past'}</Badge>
            </div>
          ))}</div>}
        </TabPanel>

        <TabPanel value="requirements">
          <div className="grid gap-4 lg:grid-cols-2">
            <RequirementsCard lead={l} canEdit={d.can.edit} onDone={refresh} />
            <Card title="Proposals" actions={<Link to={`/r/proposals?new=1`}><Button size="sm" variant="ghost"><Plus className="h-4 w-4" />New</Button></Link>}>
              {!d.proposals.length ? <p className="text-sm text-subtle">No proposals yet.</p> : <ul className="divide-y divide-border">{d.proposals.map((p: any) => <li key={p.id} className="flex items-center justify-between gap-2 py-2 text-sm"><Link to={`/r/proposals/${p.id}`} className="hover:underline">{p.referenceNo} · {p.name}</Link><span className="flex items-center gap-2 text-xs">{money(p.amount)}<Badge tone={statusTone(p.status)}>{p.status}</Badge></span></li>)}</ul>}
            </Card>
          </div>
        </TabPanel>

        <TabPanel value="probability">
          {d.can.edit && <Button size="sm" className="mb-3" onClick={() => setDlg('probability')}><Gauge className="h-4 w-4" />Update probability</Button>}
          {!d.probability.length ? <Empty text="No probability changes yet." /> : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm"><thead className="bg-muted/50 text-xs text-subtle"><tr>{['Date & time', 'Previous', 'Updated', 'Reason', 'Employee'].map((h) => <th key={h} className="px-3 py-2 text-left font-medium">{h}</th>)}</tr></thead>
                <tbody>{d.probability.map((p: any) => <tr key={p.id} className="border-t border-border"><td className="whitespace-nowrap px-3 py-2">{fmtDateTime(p.createdAt)}</td><td className="px-3 py-2 tabular">{p.fromPct == null ? '—' : `${p.fromPct}%`}</td><td className={cn('px-3 py-2 font-medium tabular', probTone(p.toPct))}>{p.toPct}%</td><td className="px-3 py-2">{p.reason}</td><td className="px-3 py-2">{p.user ?? '—'}</td></tr>)}</tbody></table>
            </div>
          )}
          <p className="mt-2 text-xs text-subtle">The probability is the owner’s estimate for this one customer. It is not the company’s sales conversion rate.</p>
        </TabPanel>

        <TabPanel value="documents">
          <Card title="Lead documents"><FilesPanel entityType="lead" entityId={l.id} readOnly={!d.can.edit} /></Card>
          {(r?.files?.length > 0 || d.emails.some((e: any) => e.files.length)) && <Card title="From research and emails" className="mt-4"><div className="flex flex-wrap gap-1.5">{r?.files?.map((f: any) => <FileChip key={`r${f.id}`} f={f} />)}{d.emails.flatMap((e: any) => e.files).map((f: any) => <FileChip key={`e${f.id}`} f={f} />)}</div></Card>}
        </TabPanel>

        <TabPanel value="timeline">
          {!d.timeline.length ? <Empty text="No activity yet." /> : <ol className="relative space-y-3 border-l-2 border-border pl-4">{d.timeline.map((t: any) => (
            <li key={t.id} className="relative"><span className="absolute -left-[23px] top-1.5 h-3 w-3 rounded-full border-2 border-primary bg-surface" /><p className="whitespace-pre-line text-sm">{t.body}</p><p className="text-xs text-subtle">{fmtDateTime(t.at)} · {t.user} · {t.kind}</p></li>
          ))}</ol>}
        </TabPanel>
      </TabsBar>

      <CallDialog open={dlg === 'call'} onOpenChange={(o) => !o && setDlg(null)} lead={l} outcomes={d.callOutcomes} onDone={() => { setDlg(null); refresh(); }} />
      <MeetingDialog open={dlg === 'meeting'} onOpenChange={(o) => !o && setDlg(null)} lead={l} onDone={() => { setDlg(null); refresh(); }} />
      <ProbabilityDialog open={dlg === 'probability'} onOpenChange={(o) => !o && setDlg(null)} lead={l} onDone={() => { setDlg(null); refresh(); }} />
      <ReassignDialog open={dlg === 'reassign'} onOpenChange={(o) => !o && setDlg(null)} lead={l} onDone={() => { setDlg(null); refresh(); }} />
      <StageDialog open={dlg === 'stage'} onOpenChange={(o) => !o && setDlg(null)} lead={l} stages={d.stages} onDone={() => { setDlg(null); refresh(); }} />
      <Modal open={dlg === 'edit'} onOpenChange={(o) => !o && setDlg(null)} title="Edit lead details" wide>
        <ResourceForm def={RESOURCE_MAP.leads!} record={l} onCancel={() => setDlg(null)} onSaved={() => { setDlg(null); refresh(); toast.success('Saved'); }} />
      </Modal>
    </div>
  );
}

const Empty = ({ text }: { text: string }) => <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-subtle">{text}</div>;
function SummaryCard({ icon, label, value, hint, tone, action }: { icon: ReactNode; label: string; value: ReactNode; hint?: ReactNode; tone?: 'danger'; action?: ReactNode }) {
  return (
    <div className={cn('rounded-lg border border-border bg-surface p-3', tone === 'danger' && 'border-l-4 border-l-danger')}>
      <div className="flex items-start justify-between gap-2"><p className="flex items-center gap-1.5 text-xs text-subtle [&>svg]:h-4 [&>svg]:w-4">{icon}{label}</p>{action}</div>
      <p className={cn('mt-1 truncate font-semibold', tone === 'danger' && 'text-danger')}>{value}</p>
      {hint && <div className="text-xs text-subtle">{hint}</div>}
    </div>
  );
}
function Expandable({ title, text }: { title: string; text?: string | null }) {
  const [open, setOpen] = useState(false);
  const long = (text ?? '').length > 220;
  return (
    <div className="rounded-md border border-border p-3">
      <p className="text-xs font-semibold text-subtle">{title}</p>
      <p className={cn('mt-1 whitespace-pre-wrap break-words text-sm', !open && long && 'line-clamp-4')}>{text || <span className="text-subtle">—</span>}</p>
      {long && <button type="button" onClick={() => setOpen(!open)} className="mt-1 inline-flex items-center gap-0.5 text-xs text-primary">{open ? 'Show less' : 'Show more'}<ChevronDown className={cn('h-3 w-3', open && 'rotate-180')} /></button>}
    </div>
  );
}

function RequirementsCard({ lead, canEdit, onDone }: { lead: any; canEdit: boolean; onDone: () => void }) {
  const [v, setV] = useState(lead.requirements ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <Card title="Customer requirements" description="Collected from calls, emails and meetings.">
      <Textarea value={v} disabled={!canEdit} onChange={(e) => setV(e.target.value)} className="min-h-[160px]" />
      {canEdit && <Button size="sm" className="mt-2" loading={busy} disabled={v === (lead.requirements ?? '')} onClick={async () => { setBusy(true); try { await put(`/sales/leads/${lead.id}/details`, { requirements: v || null }); toast.success('Requirements saved'); onDone(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } }}>Save requirements</Button>}
    </Card>
  );
}

function CallDialog({ open, onOpenChange, lead, outcomes, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; lead: any; outcomes: string[]; onDone: () => void }) {
  const [f, setF] = useState({ callAt: toLocalInput(new Date().toISOString()), contactPerson: lead.contactPerson ?? '', duration: '5', outcome: 'Answered', customerResponse: '', requirements: '', objections: '', followUpDate: '', remarks: '', recordingUrl: '', recordingConfirmed: false });
  const [files, setFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Add call activity" wide footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={async () => {
      setBusy(true);
      try {
        const saved = await post<{ data: { id: number } }>(`/sales/leads/${lead.id}/calls`, { ...f, callAt: fromLocalInput(f.callAt), duration: Number(f.duration) || 0, contactPerson: f.contactPerson || null, customerResponse: f.customerResponse || null, requirements: f.requirements || null, objections: f.objections || null, followUpDate: f.followUpDate || null, remarks: f.remarks || null, recordingUrl: f.recordingUrl.trim() || null });
        if (files.length) {
          const fd = new FormData(); fd.set('entityType', 'sales_call'); fd.set('entityId', String(saved.data.id)); files.forEach((x) => fd.append('files', x));
          try { await api('/files', { method: 'POST', body: fd }); } catch (e) { toast.error(`Call recorded, but the attachments failed: ${(e as Error).message}`); onDone(); return; }
        }
        toast.success(files.length ? `Call recorded with ${files.length} attachment(s)` : 'Call recorded'); setFiles([]); onDone();
      }
      catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
    }}>Save call</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Call date & time" required><Input type="datetime-local" value={f.callAt} onChange={(e) => setF({ ...f, callAt: e.target.value })} /></Field>
        <Field label="Contact person"><Input value={f.contactPerson} onChange={(e) => setF({ ...f, contactPerson: e.target.value })} /></Field>
        <Field label="Call duration (minutes)"><Input type="number" min={0} value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value })} /></Field>
        <Field label="Call outcome" required><Select value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}>{outcomes.map((o) => <option key={o}>{o}</option>)}</Select></Field>
        <div className="sm:col-span-2"><Field label="Customer response"><Textarea value={f.customerResponse} onChange={(e) => setF({ ...f, customerResponse: e.target.value })} className="min-h-[60px]" /></Field></div>
        <Field label="Customer requirements"><Textarea value={f.requirements} onChange={(e) => setF({ ...f, requirements: e.target.value })} className="min-h-[60px]" /></Field>
        <Field label="Customer objections"><Textarea value={f.objections} onChange={(e) => setF({ ...f, objections: e.target.value })} className="min-h-[60px]" /></Field>
        <Field label="Next follow-up date"><Input type="date" value={f.followUpDate} min={today()} onChange={(e) => setF({ ...f, followUpDate: e.target.value })} /></Field>
        <Field label="Remarks"><Input value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Field label="Screenshots & call recordings" help="Call duration screenshots, call recordings (MP3, M4A, WAV, OGG) or other evidence — up to 10 files">
          <div>
            <input ref={fileInput} type="file" multiple accept="image/*,audio/*,video/mp4,.pdf,.m4a,.mp3,.wav,.ogg" className="sr-only" onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 10)); if (fileInput.current) fileInput.current.value = ''; }} />
            <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}><Paperclip className="h-4 w-4" />Add attachments</Button>
            {files.length > 0 && <ul className="mt-2 space-y-1">{files.map((x, i) => (
              <li key={i} className="flex items-center justify-between gap-2 rounded-md border border-border px-2 py-1 text-sm"><span className="truncate">{x.name} <span className="text-xs text-subtle">{x.size >= 1048576 ? `${(x.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(x.size / 1024))} KB`}</span></span><button type="button" className="text-subtle hover:text-danger" aria-label={`Remove ${x.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button></li>
            ))}</ul>}
          </div>
        </Field></div>
        <div className="sm:col-span-2"><Field label="OneDrive recording link" help="Paste the OneDrive link to the call recording"><Input type="url" placeholder="https://…sharepoint.com/… or https://1drv.ms/…" value={f.recordingUrl} onChange={(e) => setF({ ...f, recordingUrl: e.target.value })} /></Field></div>
        <label className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm sm:col-span-2', f.recordingConfirmed ? 'border-success/50 bg-success/5' : 'border-border')}>
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={f.recordingConfirmed} onChange={(e) => setF({ ...f, recordingConfirmed: e.target.checked })} />
          <span><b>I have added the call recording to OneDrive</b><span className="block text-xs text-subtle">Tick to confirm the recording of this call is saved in the OneDrive folder.</span></span>
        </label>
      </div>
    </Modal>
  );
}

function MeetingDialog({ open, onOpenChange, lead, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; lead: any; onDone: () => void }) {
  const [f, setF] = useState({ title: `Meeting with ${lead.name}`, startAt: toLocalInput(new Date(Date.now() + 86400_000).toISOString()), minutes: '60', location: '', notes: '' });
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Schedule meeting" footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={async () => { setBusy(true); try { await post(`/sales/leads/${lead.id}/meetings`, { ...f, startAt: fromLocalInput(f.startAt), minutes: Number(f.minutes) || 60, location: f.location || null, notes: f.notes || null }); toast.success('Meeting scheduled'); onDone(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } }}>Schedule</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Title" required><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
        <Field label="Starts" required><Input type="datetime-local" value={f.startAt} onChange={(e) => setF({ ...f, startAt: e.target.value })} /></Field>
        <Field label="Duration (minutes)"><Input type="number" min={15} step={15} value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Field label="Location / meeting link"><Input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field></div>
        <div className="sm:col-span-2"><Field label="Agenda / notes"><Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field></div>
      </div>
    </Modal>
  );
}

function ProbabilityDialog({ open, onOpenChange, lead, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; lead: any; onDone: () => void }) {
  const [v, setV] = useState<number>(lead.winProbability ?? 10);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Update conversion probability" description="Your estimate for this customer based on real interactions. A reason is required; 100% is set only by converting the customer."
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} disabled={reason.trim().length < 5 || v === (lead.winProbability ?? null)} onClick={async () => { setBusy(true); try { await post(`/sales/leads/${lead.id}/probability`, { value: v, reason }); toast.success('Probability updated'); setReason(''); onDone(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } }}>Save</Button></>}>
      <div className="space-y-3">
        <ProbabilityInput value={v} onChange={setV} max={lead.stage.isWon ? 100 : 95} />
        <Field label="Reason for the change" required><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Customer confirmed budget and asked for a proposal" /></Field>
        <details className="text-xs text-subtle"><summary className="cursor-pointer">Probability guide</summary><ul className="mt-1 grid grid-cols-2 gap-x-4">{PROBABILITY_GUIDE.map((g) => <li key={g.pct}><b>{g.pct}%</b> {g.label}</li>)}</ul></details>
      </div>
    </Modal>
  );
}

function ReassignDialog({ open, onOpenChange, lead, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; lead: any; onDone: () => void }) {
  const [owner, setOwner] = useState<number | null>(lead.ownerId);
  const [method, setMethod] = useState(lead.commMethod ?? 'outbound');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Reassign lead" description="Move the lead to another employee or communication team. The full customer history stays with the lead."
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} disabled={!owner || reason.trim().length < 3} onClick={async () => { setBusy(true); try { await post(`/sales/leads/${lead.id}/reassign`, { ownerId: owner, commMethod: method, reason }); toast.success('Lead reassigned — employee notified'); onDone(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } }}>Reassign</Button></>}>
      <div className="space-y-3">
        <Field label="Communication method"><Select value={method} onChange={(e) => setMethod(e.target.value)}><option value="email">Email — Lead Research Team</option><option value="outbound">Telephone — Outbound Sales Team</option></Select></Field>
        <Field label="Employee" required><RefSelect resource="users" value={owner} onChange={setOwner} /></Field>
        <Field label="Reason" required><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function StageDialog({ open, onOpenChange, lead, stages, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; lead: any; stages: any[]; onDone: () => void }) {
  const [stageId, setStageId] = useState<number>(lead.stageId);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const target = stages.find((s) => s.id === stageId);
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Change pipeline stage" description="Every stage change is recorded in the activity history."
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} disabled={stageId === lead.stageId || (target?.isLost && note.trim().length < 3)} onClick={async () => { setBusy(true); try { await post(`/sales/leads/${lead.id}/stage`, { stageId, lostReason: target?.isLost ? note : undefined, note: note || undefined }); toast.success(`Moved to ${target?.name}`); onDone(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } }}>Save</Button></>}>
      <div className="space-y-3">
        <Field label="Stage"><Select value={stageId} onChange={(e) => setStageId(Number(e.target.value))}>{stages.filter((s) => !s.isWon).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label={target?.isLost ? 'Reason (required)' : 'Note'}><Textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <p className="flex items-start gap-1.5 text-xs text-subtle"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5" />“Converted” is set with the Convert action once the paid agreement is in place.</p>
      </div>
    </Modal>
  );
}

function ConvertButton({ lead, onDone }: { lead: any; onDone: (projectId: number) => void }) {
  const [open, setOpen] = useState(false);
  return <><Button size="sm" onClick={() => setOpen(true)}><Target className="h-4 w-4" />Convert</Button><ConvertDialog open={open} onOpenChange={setOpen} lead={lead} onDone={(r) => onDone(r.projectId)} /></>;
}
