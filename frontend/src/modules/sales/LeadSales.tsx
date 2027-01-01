/**
 * Sales work on one lead: call records, the customer calling form, stage moves
 * with their requirements, and the Lost form. The rules come from
 * @dulan/domain and are checked again by the server.
 */
import { ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, Circle, ExternalLink, Paperclip, Save, Trash2, Upload } from 'lucide-react';
import { CALL_ACTIVITY_OUTCOMES, CALLING_FORM, callingFieldVisible, CallingField, CallingFormData, callingFormIssues, LOST_CATEGORIES, MAIN_STAGES, MEETING_STATUSES, PACKAGE_DISCUSSION, UNDISCLOSED } from '@dulan/domain';
import { api, newRequestKey, post, put } from '@/lib/api';
import { Badge, Button, Card, Field, Input, Modal, Select, Textarea, statusTone } from '@/components/ui';
import { cn, fmtDate, fmtDateTime, fromLocalInput, money, today, toLocalInput } from '@/lib/utils';
import { FileChip, ResearchFacts } from '@/pages/research';
import { IssueList, issuesOf, StageClockBadge } from './parts';

const KEY_LABEL: Record<string, string> = { new: 'New', contacted: 'Contacted', follow_up_1: 'Follow-up 01', follow_up_2: 'Follow-up 02', won: 'Won', lost: 'Lost' };
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const uploadEvidence = (callId: number, files: File[]) => { const fd = new FormData(); fd.set('entityType', 'sales_call'); fd.set('entityId', String(callId)); files.forEach((x) => fd.append('files', x)); return api('/files', { method: 'POST', body: fd }); };

/* ------------------------------------------------------------------ progress of the lead */

export function StagePanel({ d, onMove, onForm, onCall }: { d: any; onMove: (key: string) => void; onForm: () => void; onCall: () => void }) {
  const closed = d.lead.stage.isWon || d.lead.stage.isLost;
  const next = (d.nextStages as string[]).filter((k) => k !== 'won' && k !== 'lost');
  return (
    <Card title="Sales progress">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={d.lead.stage.isWon ? 'success' : d.lead.stage.isLost ? 'danger' : 'primary'}>{d.lead.stage.name}</Badge>{d.contactState && <Badge tone="neutral">{d.contactState}</Badge>}<StageClockBadge clock={d.clock} />
        {d.clock.daysInStage != null && !closed && <span className="text-xs text-subtle">{d.clock.daysInStage} day(s) in this stage{d.clock.limitDays ? ` · limit ${d.clock.limitDays}` : ''}{d.clock.dueAt ? ` · due ${fmtDateTime(d.clock.dueAt)}` : ''}</span>}
        <span className="text-xs text-subtle sm:ml-auto">Commercial status: <b className="text-fg">{d.commercialStage}</b></span>
      </div>
      {d.lead.stage.isLost && <p className="mt-2 text-sm"><b>{d.lead.lostCategory ?? 'Lost'}</b>{d.lead.lostReason ? `: ${d.lead.lostReason}` : ''}</p>}
      {!closed && <div className="mt-3 grid gap-3 md:grid-cols-2">
        {next.map((k) => { const left: { field: string; message: string }[] = d.readiness[k] ?? []; return (
          <div key={k} className="rounded-md border border-border p-3 text-sm">
            <div className="flex items-center justify-between gap-2"><p className="font-medium">To {KEY_LABEL[k]}</p>{d.can.edit && <Button size="sm" disabled={left.length > 0} onClick={() => onMove(k)}>Move to {KEY_LABEL[k]}</Button>}</div>
            {left.length ? <ul className="mt-2 space-y-1 text-xs">{left.map((i) => <li key={i.field + i.message} className="flex items-start gap-1.5"><Circle className="mt-0.5 h-3 w-3 shrink-0 text-warning" aria-hidden />{i.message}</li>)}</ul> : <p className="mt-2 flex items-center gap-1.5 text-xs text-success"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden />Everything needed is recorded.</p>}
          </div>); })}
        <div className="rounded-md border border-border p-3 text-sm">
          <p className="font-medium">Record your work</p>
          <p className="mt-1 text-xs text-subtle">Calling form: {d.qualification?.completedAt ? `completed ${fmtDateTime(d.qualification.completedAt)}${d.qualification.completedBy ? ` by ${d.qualification.completedBy}` : ''}` : d.qualification ? `${d.qualification.issues.length} answer(s) missing` : 'not started'}</p>
          {d.can.edit && <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={onCall}>Add call</Button><Button size="sm" variant="outline" onClick={onForm}>Open calling form</Button><Button size="sm" variant="ghost" className="text-danger" onClick={() => onMove('lost')}>Mark as lost</Button></div>}
        </div>
      </div>}
    </Card>
  );
}

/* ------------------------------------------------------------------ calls */

function FilePicker({ files, onChange, label = 'Add screenshot or recording' }: { files: File[]; onChange: (f: File[]) => void; label?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div>
      <input ref={ref} type="file" multiple aria-label={label} accept="image/*,audio/*,video/mp4,.m4a,.mp3,.wav,.ogg" className="sr-only" onChange={(e) => { onChange([...files, ...Array.from(e.target.files ?? [])].slice(0, 10)); if (ref.current) ref.current.value = ''; }} />
      <Button type="button" variant="outline" size="sm" onClick={() => ref.current?.click()}><Paperclip className="h-4 w-4" />{label}</Button>
      {files.length > 0 && <ul className="mt-2 space-y-1">{files.map((x, i) => <li key={i} className="flex items-center justify-between gap-2 rounded-md border border-border px-2 py-1 text-sm"><span className="truncate">{x.name}</span><button type="button" className="text-subtle hover:text-danger" aria-label={`Remove ${x.name}`} onClick={() => onChange(files.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button></li>)}</ul>}
    </div>
  );
}

const newCall = (lead: any) => ({ callAt: toLocalInput(new Date().toISOString()), contactNumber: lead.phone ?? '', contactPerson: lead.contactPerson ?? '', minutes: '', seconds: '', outcome: '', customerResponse: '', requirements: '', objections: '', meetingStatus: '', noMeetingReason: '', packageStatus: '', nextAction: '', followUpDate: '', remarks: '', recordingUrl: '', recordingConfirmed: false });
export function CallDialog({ open, onOpenChange, lead, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; lead: any; onDone: () => void }) {
  const [f, setF] = useState(() => newCall(lead));
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  // One key per opened form: pressing Save twice records one call.
  const [key, setKey] = useState(newRequestKey);
  useEffect(() => { if (open) { setF(newCall(lead)); setFiles([]); setIssues([]); setKey(newRequestKey()); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const answered = f.outcome === 'Answered', isNew = lead.stage.key === 'new', followUp = !isNew && !lead.stage.isWon && !lead.stage.isLost;
  const seconds = (Number(f.minutes) || 0) * 60 + (Number(f.seconds) || 0);
  const image = files.some((x) => x.type.startsWith('image/'));
  async function save() {
    const bad = [!f.outcome && 'Call outcome is required.', f.outcome === 'Other' && !f.remarks.trim() && 'Describe what happened on the call.', answered && !seconds && 'Call duration is required.'].filter(Boolean) as string[];
    setIssues(bad); if (bad.length) return;
    setBusy(true);
    try {
      const rest: Record<string, unknown> = { ...f }; delete rest.minutes; delete rest.seconds;
      const text = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, typeof v === 'string' ? v.trim() || null : v]));
      const saved = await post<{ data: { id: number } }>(`/sales/leads/${lead.id}/calls`, { ...text, callAt: fromLocalInput(f.callAt), durationSeconds: seconds, requestKey: key });
      if (files.length) try { await uploadEvidence(saved.data.id, files); } catch (e) { toast.error(`The call is recorded, but the files failed: ${(e as Error).message}. Add them from the Calls tab.`); onDone(); return; }
      toast.success(answered && !image ? 'Call recorded. Add the call screenshot to complete it.' : 'Call recorded'); onDone();
    } catch (e) { setIssues(issuesOf(e)); } finally { setBusy(false); }
  }
  const area = (k: 'customerResponse' | 'requirements' | 'objections' | 'remarks' | 'noMeetingReason', label: string, required?: boolean) => <Field label={label} required={required} htmlFor={`c-${k}`}><Textarea id={`c-${k}`} className="min-h-[56px]" value={f[k]} onChange={(e) => set({ [k]: e.target.value })} /></Field>;
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={followUp ? 'Record follow-up call' : 'Record call'} description={isNew ? 'Every attempt is saved separately. An unanswered call does not count as a contact.' : undefined} wide footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} onClick={save}>Save call</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {issues.length > 0 && <div className="sm:col-span-2"><IssueList issues={issues} title="The call was not saved" /></div>}
        <Field label="Call outcome" required htmlFor="c-outcome"><Select id="c-outcome" value={f.outcome} onChange={(e) => set({ outcome: e.target.value })}><option value="">Choose…</option>{CALL_ACTIVITY_OUTCOMES.map((o) => <option key={o}>{o}</option>)}</Select></Field>
        <Field label="Call date and time" required htmlFor="c-at"><Input id="c-at" type="datetime-local" value={f.callAt} onChange={(e) => set({ callAt: e.target.value })} /></Field>
        <Field label="Number called" htmlFor="c-num"><Input id="c-num" type="tel" value={f.contactNumber} onChange={(e) => set({ contactNumber: e.target.value })} /></Field>
        <Field label="Call duration" required={answered}><div className="flex items-center gap-1.5"><Input type="number" min={0} max={600} aria-label="Minutes" value={f.minutes} onChange={(e) => set({ minutes: e.target.value })} /><span className="text-xs text-subtle">min</span><Input type="number" min={0} max={59} aria-label="Seconds" value={f.seconds} onChange={(e) => set({ seconds: e.target.value })} /><span className="text-xs text-subtle">sec</span></div></Field>
        {answered && <><Field label="Contact person" htmlFor="c-person"><Input id="c-person" value={f.contactPerson} onChange={(e) => set({ contactPerson: e.target.value })} /></Field>
          <Field label="Meeting" required={followUp} htmlFor="c-meeting"><Select id="c-meeting" value={f.meetingStatus} onChange={(e) => set({ meetingStatus: e.target.value })}><option value="">Choose…</option>{MEETING_STATUSES.map((o) => <option key={o}>{o}</option>)}</Select></Field>
          {area('customerResponse', 'Customer response', followUp)}{f.meetingStatus === 'Not arranged' ? area('noMeetingReason', 'Actual reason no meeting was arranged', followUp) : area('requirements', 'Customer requirements')}
          {area('objections', followUp ? 'Objections (or “None”)' : 'Objections')}
          <Field label="Package discussion" help={followUp ? 'Required for Follow-up 02.' : undefined} htmlFor="c-package"><Select id="c-package" value={f.packageStatus} onChange={(e) => set({ packageStatus: e.target.value })}><option value="">Choose…</option>{PACKAGE_DISCUSSION.map((o) => <option key={o}>{o}</option>)}</Select></Field></>}
        <Field label="Next action" required={followUp} htmlFor="c-next"><Input id="c-next" value={f.nextAction} placeholder="e.g. Send package details by WhatsApp" onChange={(e) => set({ nextAction: e.target.value })} /></Field>
        <Field label={isNew ? 'Next attempt' : 'Next follow-up date'} required={followUp} htmlFor="c-follow"><Input id="c-follow" type="date" min={today()} value={f.followUpDate} onChange={(e) => set({ followUpDate: e.target.value })} /></Field>
        {area('remarks', 'Remarks', f.outcome === 'Other')}
        <div className={cn('rounded-md border p-3', (answered || followUp) && !image ? 'border-warning/40 bg-warning/5' : 'border-border')}><Field label="Call screenshot" required={answered || followUp} help="Shows the number, time and duration. Recordings can be added too."><FilePicker files={files} onChange={setFiles} /></Field></div>
        <details className="text-sm sm:col-span-2"><summary className="cursor-pointer text-xs text-subtle">Recording on OneDrive (optional)</summary><div className="mt-2 space-y-2"><Input type="url" aria-label="OneDrive recording link" placeholder="https://…sharepoint.com/…" value={f.recordingUrl} onChange={(e) => set({ recordingUrl: e.target.value })} /><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={f.recordingConfirmed} onChange={(e) => set({ recordingConfirmed: e.target.checked })} />The recording is saved in the OneDrive folder</label></div></details>
      </div>
    </Modal>
  );
}

export function CallCard({ c, canEdit, onRemove, onChange }: { c: any; canEdit: boolean; onRemove?: () => void; onChange: () => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const line = (label: string, v: unknown, wide = false) => (v ? <p className={cn('whitespace-pre-wrap', wide && 'sm:col-span-2')}><b>{label}:</b> {String(v)}</p> : null);
  return (
    <article className={cn('rounded-lg border border-border p-3 text-sm', c.voidedAt && 'opacity-60')}>
      <div className="flex flex-wrap items-start justify-between gap-2"><p className="font-medium">{fmtDateTime(c.callAt)} · {c.durationSeconds != null ? clock(c.durationSeconds) : `${c.duration} min`}{c.contactPerson ? ` · ${c.contactPerson}` : ''}</p>
        <span className="flex items-center gap-1">{c.voidedAt ? <Badge>Void</Badge> : <Badge tone={statusTone(c.outcome)}>{c.outcome ?? '—'}</Badge>}{onRemove && !c.voidedAt && <Button size="icon" variant="ghost" className="text-danger" aria-label="Void call record" onClick={onRemove}><Trash2 className="h-4 w-4" /></Button>}</span></div>
      <p className="text-xs text-subtle">by {c.user ?? '—'}{c.contactNumber ? ` · ${c.contactNumber}` : ''}{c.stageKey ? ` · in ${KEY_LABEL[c.stageKey] ?? c.stageKey}` : ''}{!c.purpose ? ' · legacy record' : ''}</p>
      {c.voidedAt && <p className="mt-1 text-xs">Voided {fmtDateTime(c.voidedAt)} by {c.voidedBy}: {c.voidReason}</p>}
      <div className="mt-1.5 grid gap-1 text-xs sm:grid-cols-2">
        {line('Response', c.customerResponse)}{line('Requirements', c.requirements)}{line('Objections', c.objections)}{line('Meeting', c.meetingStatus && `${c.meetingStatus}${c.noMeetingReason ? ` (${c.noMeetingReason})` : ''}`)}{line('Package', c.packageStatus)}{line('Next action', c.nextAction)}{line('Next follow-up', c.followUpDate && fmtDate(c.followUpDate))}{line('Remarks', c.remarks ?? c.notes, true)}
      </div>
      {c.missing?.length > 0 && <p className="mt-2 flex items-center gap-1.5 text-xs text-warning"><AlertTriangle className="h-3.5 w-3.5" aria-hidden />{c.missing.join(' ')}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        {c.recordingUrl && <a href={c.recordingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline"><ExternalLink className="h-3.5 w-3.5" />Open recording</a>}
        {(c.files ?? []).map((f: any) => <FileChip key={f.id} f={f} />)}
      </div>
      {canEdit && !c.voidedAt && <div className="mt-2 flex flex-wrap items-start gap-2"><FilePicker files={files} onChange={setFiles} label="Add screenshot" />{files.length > 0 && <Button size="sm" loading={busy} onClick={async () => { setBusy(true); try { await uploadEvidence(c.id, files); setFiles([]); toast.success('Evidence added'); onChange(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } }}><Upload className="h-4 w-4" />Upload</Button>}</div>}
    </article>
  );
}

/* ------------------------------------------------------------------ calling form */

export function CallingForm({ d, onSaved }: { d: any; onSaved: () => void }) {
  const r = d.research, l = d.lead;
  const start = (): CallingFormData => ({ businessName: l.name, industry: r?.industry ?? l.businessType ?? '', decisionMaker: l.contactPerson ?? '', ...(d.qualification?.data ?? {}) });
  const [f, setF] = useState<CallingFormData>(start);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  useEffect(() => { if (!dirty) setF(start()); }, [d.qualification?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const ro = !d.can.edit;
  const issues = callingFormIssues(f), errorOf = (k: string) => (tried ? issues.find((i) => i.field === k)?.message : undefined);
  const set = (k: string, v: string) => { setDirty(true); setF((x) => {
    const n = { ...x, [k]: v };
    // Choosing a package fills in its current price; the agreed price can still be typed.
    const p = (k === 'packageAId' || k === 'packageBId') && d.packages.find((y: any) => String(y.id) === v);
    if (p) n[k.replace('Id', 'Price')] = String(Number(p.price));
    return n;
  }); };
  async function save() {
    setTried(true); setBusy(true); setProblems([]);
    // Answers of questions that no longer apply are not sent.
    const visible = new Set(CALLING_FORM.flatMap((s) => s.fields).filter((x) => callingFieldVisible(x, f)).map((x) => x.key));
    try { await put(`/sales/leads/${l.id}/qualification`, { data: Object.fromEntries(Object.entries(f).filter(([k]) => visible.has(k))) }); setDirty(false); toast.success(issues.length ? `Saved. ${issues.length} required answer(s) still missing.` : 'Calling form completed'); onSaved(); }
    catch (e) { setProblems(issuesOf(e)); } finally { setBusy(false); }
  }
  const input = (x: CallingField) => {
    const id = `q-${x.key}`, v = f[x.key] ?? '', props = { id, disabled: ro, value: v };
    const list: { value: string; label: string }[] | null = x.type === 'select' ? x.options!.map((o) => ({ value: o, label: o })) : x.type === 'service' ? [...new Set([...(r?.services ?? []), ...d.packages.map((p: any) => p.name), ...(v ? [v] : [])])].map((o: string) => ({ value: o, label: o })) : x.type === 'package' ? d.packages.map((p: any) => ({ value: String(p.id), label: `${p.name} (${money(p.price)})` })) : null;
    return (
      <div key={x.key} className={x.type === 'textarea' ? 'sm:col-span-2' : undefined}><Field label={x.label} required={x.required} htmlFor={id} help={x.hint} error={errorOf(x.key)}>
        {list ? <Select {...props} onChange={(e) => set(x.key, e.target.value)}><option value="">Choose…</option>{list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>
          : x.type === 'textarea' ? <Textarea {...props} className="min-h-[52px]" onChange={(e) => set(x.key, e.target.value)} />
            : <Input {...props} type={x.type === 'date' ? 'date' : 'text'} inputMode={x.type === 'money' ? 'decimal' : undefined} min={x.type === 'date' && !v ? today() : undefined} onChange={(e) => set(x.key, e.target.value)} />}
      </Field>{x.undisclosed && !ro && <div className="mt-1 flex flex-wrap gap-1">{UNDISCLOSED.map((u) => <button key={u} type="button" aria-pressed={v === u} onClick={() => set(x.key, v === u ? '' : u)} className={cn('rounded-full border px-2 py-0.5 text-[11px]', v === u ? 'border-primary bg-primary/10 text-primary' : 'border-border text-subtle hover:bg-muted')}>{u}</button>)}</div>}</div>
    );
  };
  const bar = !ro && <div className="flex flex-wrap items-center gap-3"><Button loading={busy} disabled={!dirty && !!d.qualification} onClick={save}><Save className="h-4 w-4" />Save form</Button><span className="text-xs text-subtle">{issues.length ? `${issues.length} required answer(s) missing. You can save and continue later.` : 'All required answers are recorded.'}</span></div>;
  return (
    <div className="space-y-4">
      <IssueList issues={problems} title="The form was not saved" />
      {CALLING_FORM.map((s) => <Card key={s.key} title={s.title} description={s.note}><div className="grid gap-3 sm:grid-cols-2">{s.fields.filter((x) => callingFieldVisible(x, f)).map(input)}</div></Card>)}
      {bar && <div className="sticky bottom-0 z-10 border-t border-border bg-bg/95 py-3 backdrop-blur">{bar}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ stage and Lost dialogs */

export function LostDialog({ lead, open, onOpenChange, onDone }: { lead: { id: number; name: string } | null; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const empty = { lostCategory: '', lostReason: '', customerResponse: '', budgetMainConcern: '', finalOutcome: '' };
  const [f, setF] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  useEffect(() => { if (open) { setF(empty); setIssues([]); } }, [open, lead?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Why was this lead lost?" description={lead ? `${lead.name} moves to Lost and management is informed.` : undefined}
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="danger" loading={busy} disabled={!f.lostCategory || f.lostReason.trim().length < 10} onClick={async () => {
        setBusy(true); setIssues([]);
        try { await post(`/sales/leads/${lead!.id}/stage`, { stageKey: 'lost', ...Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim())) }); toast.success('Moved to Lost'); onDone(); } catch (e) { setIssues(issuesOf(e)); } finally { setBusy(false); }
      }}>Mark as lost</Button></>}>
      <div className="space-y-3">
        <IssueList issues={issues} title="The lead was not moved" />
        <Field label="Lost reason" required htmlFor="l-cat"><Select id="l-cat" value={f.lostCategory} onChange={(e) => set({ lostCategory: e.target.value })}><option value="">Choose…</option>{LOST_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</Select></Field>
        <Field label="Explanation" required htmlFor="l-why" help="In your own words: what did the customer say?"><Textarea id="l-why" value={f.lostReason} onChange={(e) => set({ lostReason: e.target.value })} /></Field>
        <Field label="Customer response" htmlFor="l-resp"><Textarea id="l-resp" className="min-h-[52px]" value={f.customerResponse} onChange={(e) => set({ customerResponse: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Was budget the main concern?" htmlFor="l-budget"><Select id="l-budget" value={f.budgetMainConcern} onChange={(e) => set({ budgetMainConcern: e.target.value })}><option value="">From the calling form</option>{['Yes', 'No', ...UNDISCLOSED].map((o) => <option key={o}>{o}</option>)}</Select></Field>
          <Field label="Final outcome" htmlFor="l-final"><Input id="l-final" value={f.finalOutcome} onChange={(e) => set({ finalOutcome: e.target.value })} /></Field></div>
      </div>
    </Modal>
  );
}

/** Moves a lead outside the normal order. Only for people with the correction right, always with a reason. */
export function CorrectionDialog({ lead, open, onOpenChange, onDone }: { lead: any; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Authorised stage correction" description="Use this only to correct a mistake. It never adds a contact or a win, and the reason is kept in the audit log."
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} disabled={!to || note.trim().length < 5} onClick={async () => { setBusy(true); setIssues([]); try { await post(`/sales/leads/${lead.id}/stage`, { stageKey: to, correction: true, note: note.trim() }); toast.success('Stage corrected'); setTo(''); setNote(''); onDone(); } catch (e) { setIssues(issuesOf(e)); } finally { setBusy(false); } }}>Correct stage</Button></>}>
      <div className="space-y-3"><IssueList issues={issues} title="The stage was not changed" />
        <Field label="Correct stage" required htmlFor="k-to"><Select id="k-to" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose…</option>{MAIN_STAGES.filter((k) => k !== 'won' && k !== 'lost' && k !== lead.stage.key).map((k) => <option key={k} value={k}>{KEY_LABEL[k]}</option>)}</Select></Field>
        <Field label="Reason" required htmlFor="k-why"><Textarea id="k-why" value={note} onChange={(e) => setNote(e.target.value)} /></Field></div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ research and history */

export function ResearchCard({ d }: { d: any }) {
  const r = d.research;
  const old: [string, string][] = r ? ([['Business description', r.description], ['Digital presence', r.digitalPresence], ['Business problems', r.problems], ['Opportunities', r.opportunities], ['Competitors', r.competitors], ['Findings', r.findings]] as [string, string][]).filter(([, v]) => v) : [];
  if (!r) return <Card title="Lead research"><p className="text-sm text-subtle">This lead was not created from a research record.</p></Card>;
  return (
    <Card title={`Lead research ${r.referenceNo}`} description={`By ${d.names[r.researcherId] ?? '—'}${d.campaign ? ` · campaign ${d.campaign.name}` : ''}`} actions={<Link to={`/research/${r.id}`} className="text-xs text-primary hover:underline">Open record</Link>}>
      <ResearchFacts r={r} />
      {old.length > 0 && <details className="mt-3"><summary className="cursor-pointer text-xs text-subtle">Earlier detailed research</summary><dl className="mt-2 grid gap-3 md:grid-cols-2">{old.map(([k, v]) => <div key={k}><dt className="text-xs font-semibold text-subtle">{k}</dt><dd className="whitespace-pre-wrap break-words text-sm">{v}</dd></div>)}</dl></details>}
      {d.lead.approvedAt && <p className="mt-3 text-xs text-subtle">Approved {fmtDateTime(d.lead.approvedAt)} by {d.names[d.lead.approvedById] ?? '—'} under the former approval process.{d.lead.approvalRemarks ? ` ${d.lead.approvalRemarks}` : ''}</p>}
      {r.files?.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{r.files.map((x: any) => <FileChip key={x.id} f={x} />)}</div>}
    </Card>
  );
}

const Rows = ({ items, empty }: { items: { key: number; main: ReactNode; sub: string }[]; empty: string }) => (items.length ? <ul className="divide-y divide-border text-sm">{items.map((i) => <li key={i.key} className="py-2"><p>{i.main}</p><p className="text-xs text-subtle">{i.sub}</p></li>)}</ul> : <p className="text-sm text-subtle">{empty}</p>);
export function LeadHistory({ d, onVoid }: { d: any; onVoid: (kind: 'contact' | 'win') => void }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Counted results" description="Each lead counts once as a contact and once as a win." className="lg:col-span-2">
        <ul className="space-y-1 text-sm">
          <li className="flex flex-wrap items-center gap-2">First successful contact: {d.contactEvent ? <b>{fmtDateTime(d.contactEvent.at)} · {d.contactEvent.user}</b> : d.lead.legacyContact ? 'contacted before this count started (legacy record)' : 'not yet'}{d.contactEvent && d.can.correct && <Button size="sm" variant="ghost" className="text-danger" onClick={() => onVoid('contact')}>Void</Button>}</li>
          <li className="flex flex-wrap items-center gap-2">Won: {d.winEvent ? <b>{fmtDateTime(d.winEvent.at)} · {d.winEvent.user ?? '—'} · {money(d.winEvent.value)}</b> : 'no'}{d.winEvent && d.can.correct && <Button size="sm" variant="ghost" className="text-danger" onClick={() => onVoid('win')}>Void</Button>}</li>
        </ul>
      </Card>
      <Card title="Stage history"><Rows empty="No stage changes recorded." items={d.stageHistory.map((h: any) => ({ key: h.id, main: <>{h.from ? `${h.from} → ` : ''}<b className="font-medium">{h.to}</b></>, sub: [fmtDateTime(h.at), h.by, h.owner && `salesperson ${h.owner}`, h.reason].filter(Boolean).join(' · ') }))} /></Card>
      <Card title="Assignment history"><Rows empty="No assignments recorded." items={d.assignments.map((a: any) => ({ key: a.id, main: a.from ? `${a.from} → ${a.to ?? 'Unassigned'}` : `Assigned to ${a.to}`, sub: [fmtDateTime(a.at), a.by && `by ${a.by}`, a.reason].filter(Boolean).join(' · ') }))} /></Card>
      <Card title="Follow-ups"><Rows empty="No follow-ups recorded." items={d.followUps.map((x: any) => ({ key: x.id, main: <span className="flex items-center gap-2">Due {fmtDate(x.dueAt)}<Badge tone={statusTone(x.status)}>{x.status}</Badge></span>, sub: [x.closedAt && `closed ${fmtDateTime(x.closedAt)}`, x.note].filter(Boolean).join(' · ') }))} /></Card>
      <Card title="Lost records"><Rows empty="Never lost." items={d.lostEvents.map((x: any) => ({ key: x.id, main: <><b className="font-medium">{x.category}</b>: {x.explanation}</>, sub: [fmtDateTime(x.lostAt), x.reopenedAt && `reopened ${fmtDateTime(x.reopenedAt)}`].filter(Boolean).join(' · ') }))} /></Card>
    </div>
  );
}
