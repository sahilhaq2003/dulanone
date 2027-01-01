/**
 * Customer profile — one page with everything about a lead: customer and
 * research details, sales progress, calling form, email & call history, meetings, follow-ups,
 * requirements, proposals, conversion probability (with history), documents
 * and the full activity timeline. Email (research team) and call (outbound
 * team) activities are recorded here in one shared history.
 */
import { ReactNode, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, ExternalLink, Flag, Gauge, Globe, Mail, Pencil, PhoneCall, Plus, Repeat, Target, User } from 'lucide-react';
import { RESOURCE_MAP, PROBABILITY_GUIDE, followUpState, safeUrl } from '@dulan/domain';
import { get, post, put, del } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Confirm, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, TabsBar, TabPanel, Textarea, statusTone } from '@/components/ui';
import { ResourceForm } from '@/modules/resources/ResourceForm';
import { FilesPanel } from '@/modules/shared/FilesPanel';
import { cn, fmtDate, fmtDateTime, money, toLocalInput, fromLocalInput } from '@/lib/utils';
import { EmailActivities, FileChip } from './research';
import { RecordDeleteButtons } from '@/modules/resources/ResourcePages';
import { ConvertDialog } from './sales';
import { AssignDialog, issuesOf } from '@/modules/sales/parts';
import { CallCard, CallDialog, CallingForm, CorrectionDialog, LeadHistory, LostDialog, ResearchCard, StagePanel } from '@/modules/sales/LeadSales';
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
const ext = (url?: string | null) => { const href = safeUrl(url); return href ? <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">{url!.replace(/^https?:\/\//, '').slice(0, 48)}<ExternalLink className="h-3 w-3" /></a> : url || null; };

export function LeadProfile() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['lead-profile', id], queryFn: () => get<{ data: any }>(`/sales/leads/${id}/profile`) });
  const [tab, setTab] = useState('overview');
  const [dlg, setDlg] = useState<null | 'call' | 'meeting' | 'probability' | 'reassign' | 'edit' | 'lost' | 'correct'>(null);
  const [removeCall, setRemoveCall] = useState<any | null>(null);
  const [voiding, setVoiding] = useState<'contact' | 'win' | null>(null);
  const { me, can } = useAuth();
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const d = q.data?.data;
  if (!d) return <div className="space-y-3"><Skeleton className="h-10 w-80" /><Skeleton className="h-28" /><Skeleton className="h-96" /></div>;
  const l = d.lead, r = d.research;
  const refresh = () => { q.refetch(); for (const key of [['r', 'leads'], ['pipeline'], ['my-leads'], ['research'], ['role-dashboard'], ['sales-performance'], ['follow-ups']]) qc.invalidateQueries({ queryKey: key }); };
  const prob = l.winProbability ?? 0;
  const closed = l.stage.isWon || l.stage.isLost;
  const overdue = !closed && followUpState(l) === 'overdue';
  const intake = (l.intakeData ?? {}) as Record<string, string>;
  const move = async (key: string) => {
    if (key === 'lost') return setDlg('lost');
    try { const x = await post<{ data: { firstContact: boolean } }>(`/sales/leads/${l.id}/stage`, { stageKey: key }); toast.success(x.data.firstContact ? 'Moved to Contacted. The contact counts toward the target.' : 'Stage changed'); } catch (e) { toast.error(issuesOf(e).join(' ')); }
    refresh();
  };
  const site = safeUrl(r?.website), source = safeUrl(r?.sourceUrls?.[0]);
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
          {d.can.correct && !l.stage.isWon && <Button size="sm" variant="outline" onClick={() => setDlg('correct')}>Correct stage</Button>}
          {d.can.reassign && <Button size="sm" variant="outline" onClick={() => setDlg('reassign')}><Repeat className="h-4 w-4" />{l.ownerId ? 'Reassign' : 'Assign'}</Button>}
          {l.clientId ? <Link to={`/clients/${l.clientId}`}><Button size="sm" variant="outline">Open client</Button></Link> : d.can.convert && d.nextStages.includes('won') && <ConvertButton lead={l} onDone={(pid) => nav(`/projects/${pid}`)} />}
        </div>}
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SummaryCard icon={<User />} label="Assigned employee" value={l.ownerId ? d.names[l.ownerId] : 'Unassigned'} hint={l.assignedAt ? `since ${fmtDate(l.assignedAt)}` : undefined} />
        <SummaryCard icon={<Flag />} label="Priority" value={d.can.prioritise ? <Select aria-label="Lead priority" value={l.priority ?? ''} onChange={async (e) => { try { await put(`/sales/leads/${l.id}/details`, { priority: e.target.value || null }); toast.success('Priority updated'); refresh(); } catch (x) { toast.error((x as Error).message); } }}><option value="">None</option>{['High', 'Medium', 'Low'].map((x) => <option key={x}>{x}</option>)}</Select> : l.priority ?? 'None'} />
        <SummaryCard icon={<CalendarClock />} label="Next follow-up" value={l.nextFollowUpAt ? fmtFollowUp(l.nextFollowUpAt) : 'Not scheduled'} tone={overdue ? 'danger' : undefined} hint={<><FollowUpBadge lead={l} closed={closed} />{!l.nextFollowUpAt && l.followUpClosedAt && <span className="block">{fmtDateTime(l.followUpClosedAt)}{l.followUpClosedById ? ` by ${d.names[l.followUpClosedById] ?? '—'}` : ''}</span>}{d.can.edit && !closed && <FollowUpActions lead={l} onDone={refresh} />}</>} />
        <button type="button" disabled={!d.can.edit} onClick={() => setDlg('probability')} className="rounded-lg border border-border bg-surface p-3 text-left transition-colors enabled:hover:border-primary/40">
          <p className="flex items-center gap-1.5 text-xs text-subtle"><Gauge className="h-4 w-4" />Conversion probability</p>
          <p className={cn('mt-1 text-2xl font-semibold tabular', probTone(prob))}>{l.winProbability == null ? '—' : `${prob}%`}</p>
          <div className="mt-1.5 h-1.5 rounded-full bg-muted"><div className={cn('h-1.5 rounded-full', prob >= 70 ? 'bg-success' : prob >= 40 ? 'bg-warning' : 'bg-primary')} style={{ width: `${prob}%` }} /></div>
          {d.can.edit && <p className="mt-1 text-[11px] text-primary">Update with reason</p>}
        </button>
      </div>

      <StagePanel d={d} onMove={move} onCall={() => setDlg('call')} onForm={() => setTab('form')} />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3">
        <p className="flex flex-wrap items-center gap-2 text-sm"><span className="text-subtle">Campaign</span><b className="font-medium">{d.campaign?.name ?? 'No campaign'}</b><CommBadges comm={d.comm} />{site && <a href={site} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline"><Globe className="h-4 w-4" aria-hidden />Website</a>}{source && <a href={source} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline"><ExternalLink className="h-4 w-4" aria-hidden />Source URL</a>}<button type="button" className="text-primary hover:underline" onClick={() => setTab('timeline')}>Activity history</button></p>
        {d.can.edit && <OutreachActions basePath={`/sales/leads/${l.id}`} whatsapp={r?.whatsapp || intake.whatsapp || l.phone} comm={d.comm} onChange={refresh} />}
      </div>

      <TabsBar value={tab} onChange={setTab} tabs={[
        { value: 'overview', label: 'Customer & research' }, { value: 'form', label: 'Calling form' }, { value: 'history', label: 'Sales history' }, { value: 'outreach', label: `Communication (${d.communications.length})` }, { value: 'emails', label: `Emails (${d.emails.length})` }, { value: 'calls', label: `Calls (${d.calls.length})` },
        { value: 'meetings', label: `Meetings & follow-ups (${d.meetings.length})` }, { value: 'requirements', label: 'Requirements & proposals' }, { value: 'probability', label: 'Probability history' },
        { value: 'documents', label: 'Documents' }, { value: 'timeline', label: 'Timeline' },
      ]}>
        <TabPanel value="overview">
          <div className="grid gap-4 xl:grid-cols-2">
            <Card title="Customer information" actions={d.can.edit && <Button size="sm" variant="ghost" onClick={() => setDlg('edit')}><Pencil className="h-4 w-4" />Edit</Button>}>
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
            <ResearchCard d={d} />
          </div>
        </TabPanel>

        <TabPanel value="form"><CallingForm d={d} onSaved={refresh} /></TabPanel>
        <TabPanel value="history"><LeadHistory d={d} onVoid={setVoiding} /></TabPanel>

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
            <CallCard key={c.id} c={c} canEdit={d.can.logCall && (c.userId === me?.id || can('sales.calls.review'))} onChange={refresh} onRemove={d.can.logCall && (c.userId === me?.id || d.can.correct || can('admin.delete') || can('sales.calls.review')) ? () => setRemoveCall(c) : undefined} />
          ))}</div>}
          <Confirm open={!!removeCall} onOpenChange={(o) => !o && setRemoveCall(null)} danger requireReason confirmLabel="Void call" title="Void this call record?" body="The call stays in the history, marked as void, and no longer counts."
            onConfirm={async (reason) => { await del(`/sales/leads/${l.id}/calls/${removeCall.id}?reason=${encodeURIComponent(reason)}`); toast.success('Call voided'); refresh(); }} />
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

      <CallDialog open={dlg === 'call'} onOpenChange={(o) => !o && setDlg(null)} lead={l} onDone={() => { setDlg(null); refresh(); }} />
      <MeetingDialog open={dlg === 'meeting'} onOpenChange={(o) => !o && setDlg(null)} lead={l} onDone={() => { setDlg(null); refresh(); }} />
      <ProbabilityDialog open={dlg === 'probability'} onOpenChange={(o) => !o && setDlg(null)} lead={l} onDone={() => { setDlg(null); refresh(); }} />
      <AssignDialog open={dlg === 'reassign'} onOpenChange={(o) => !o && setDlg(null)} rows={[{ leadId: l.id, researchId: r?.id, ownerId: l.ownerId, name: l.name }]} onDone={refresh} />
      <LostDialog open={dlg === 'lost'} onOpenChange={(o) => !o && setDlg(null)} lead={l} onDone={() => { setDlg(null); refresh(); }} />
      <CorrectionDialog open={dlg === 'correct'} onOpenChange={(o) => !o && setDlg(null)} lead={l} onDone={() => { setDlg(null); refresh(); }} />
      <Confirm open={!!voiding} onOpenChange={(o) => !o && setVoiding(null)} danger requireReason confirmLabel="Void" title={voiding === 'win' ? 'Void this win?' : 'Void this first contact?'} body={voiding === 'win' ? 'The win no longer counts. Client, project, invoices and payments are not changed.' : 'The contact no longer counts toward the target. The calls and the form stay in the history.'}
        onConfirm={async (reason) => { await post(`/sales/leads/${l.id}/void`, { kind: voiding, reason }); toast.success('Correction saved'); refresh(); }} />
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

function ConvertButton({ lead, onDone }: { lead: any; onDone: (projectId: number) => void }) {
  const [open, setOpen] = useState(false);
  return <><Button size="sm" onClick={() => setOpen(true)}><Target className="h-4 w-4" />Convert</Button><ConvertDialog open={open} onOpenChange={setOpen} lead={lead} onDone={(r) => onDone(r.projectId)} /></>;
}
