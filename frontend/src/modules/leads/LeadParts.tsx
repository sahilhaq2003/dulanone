/** Follow-up and outreach parts shared by the pipeline, lead profile, research and dashboards. */
import { useState } from 'react';
import { toast } from 'sonner';
import { CalendarCheck2, CalendarClock, CalendarX2, Check, ClipboardCheck, Mail, MessageCircle } from 'lucide-react';
import { COMMUNICATION_LABELS, COMMUNICATION_METHODS, CommunicationMethod, CommunicationSummary, FOLLOW_UP_LABELS, FollowUpFacts, followUpState, isDateOnlyFollowUp, overdueDuration } from '@dulan/domain';
import { post } from '@/lib/api';
import { whatsappLink } from '@/lib/whatsapp';
import { Badge, Button, Field, Input, Modal, Textarea } from '@/components/ui';
import { cn, fmtDate, fmtDateTime, fromLocalInput, toLocalInput } from '@/lib/utils';

export const fmtFollowUp = (at?: string | null) => (at ? (isDateOnlyFollowUp(at) ? fmtDate(at) : fmtDateTime(at)) : '');
const FOLLOW_UP_TONE = { none: 'text-subtle', upcoming: 'text-subtle', today: 'bg-warning/10 text-warning', overdue: 'bg-danger/10 text-danger', completed: 'bg-success/10 text-success', cancelled: 'bg-muted text-subtle' } as const;

export function FollowUpBadge({ lead, closed }: { lead: FollowUpFacts; closed?: boolean }) {
  const at = lead.nextFollowUpAt ? String(lead.nextFollowUpAt) : null;
  const st = followUpState(lead);
  if (closed && ['none', 'upcoming', 'today', 'overdue'].includes(st)) return <span className="text-subtle">Closed</span>;
  const text = st === 'overdue' ? `Overdue ${overdueDuration(at!)}` : st === 'upcoming' || st === 'today' ? `${st === 'today' ? 'Due today' : 'Upcoming'} · ${fmtFollowUp(at)}` : FOLLOW_UP_LABELS[st];
  return <span title={at ? `Scheduled ${fmtFollowUp(at)}` : undefined} className={cn('inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-xs font-medium', FOLLOW_UP_TONE[st])}><CalendarClock className="h-3 w-3 shrink-0" aria-hidden />{text}</span>;
}

const ICON: Record<CommunicationMethod, typeof Mail> = { whatsapp: MessageCircle, email: Mail, contact_form: ClipboardCheck };
/** Which outreach the team has recorded for this lead. */
export function CommBadges({ comm }: { comm?: CommunicationSummary }) {
  return (
    <span className="inline-flex items-center gap-1">
      {COMMUNICATION_METHODS.map((m) => {
        const at = comm?.[m], Icon = ICON[m], label = `${COMMUNICATION_LABELS[m].short}: ${at ? `recorded ${fmtDateTime(at)}` : 'not recorded'}`;
        return <span key={m} role="img" aria-label={label} title={label} className={cn('flex h-5 w-5 items-center justify-center rounded-full', at ? 'bg-success/15 text-success' : 'bg-muted text-subtle/60')}><Icon className="h-3 w-3" aria-hidden /></span>;
      })}
    </span>
  );
}

export async function recordOutreach(basePath: string, method: CommunicationMethod, notes?: string) {
  const r = await post<{ data: { duplicate: boolean } }>(`${basePath}/communications`, { method, status: 'confirmed', notes: notes || undefined });
  toast.success(r.data.duplicate ? 'Already recorded a moment ago' : `${COMMUNICATION_LABELS[method].sent} — recorded`);
}

/** Quick actions: record WhatsApp, email or contact form. Opening WhatsApp is logged separately from confirming a sent message. */
export function OutreachActions({ basePath, whatsapp, comm, onChange }: { basePath: string; whatsapp?: string | null; comm?: CommunicationSummary; onChange: () => void }) {
  const [method, setMethod] = useState<CommunicationMethod | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const wa = whatsappLink(whatsapp);
  const ask = (m: CommunicationMethod) => { setNotes(''); setMethod(m); };
  async function confirm() {
    setBusy(true);
    try { await recordOutreach(basePath, method!, notes.trim()); setMethod(null); onChange(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {wa && <a href={wa} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#25D366] px-3 text-sm font-medium text-white hover:opacity-90"
          onClick={() => { void post(`${basePath}/communications`, { method: 'whatsapp', status: 'opened' }).then(onChange).catch(() => undefined); ask('whatsapp'); }}><MessageCircle className="h-4 w-4" aria-hidden />Open WhatsApp</a>}
        {COMMUNICATION_METHODS.map((m) => { const Icon = ICON[m]; return <Button key={m} type="button" size="sm" variant="outline" onClick={() => ask(m)}>{comm?.[m] ? <Check className="h-4 w-4 text-success" aria-hidden /> : <Icon className="h-4 w-4" aria-hidden />}{COMMUNICATION_LABELS[m].sent}</Button>; })}
      </div>
      <Modal open={!!method} onOpenChange={(o) => !o && setMethod(null)} title={method ? `${COMMUNICATION_LABELS[method].sent}?` : ''} description="Record this only after you have done it. It is your confirmation, not proof of delivery."
        footer={<><Button variant="outline" onClick={() => setMethod(null)}>Not sent</Button><Button loading={busy} onClick={confirm}>Yes, record it</Button></>}>
        <div className="space-y-3 text-sm">
          {method && comm?.[method] && <p className="rounded-md bg-warning/10 px-3 py-2 text-warning">Already recorded on {fmtDateTime(comm[method])}. Record it again only if you contacted them again.</p>}
          <Field label="Notes (optional)" htmlFor="outreach-notes"><Textarea id="outreach-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
        </div>
      </Modal>
    </div>
  );
}

export function OutreachHistory({ rows }: { rows: { id: string; method: CommunicationMethod; status: string; at: string; user: string | null; campaign: string | null; notes: string | null }[] }) {
  if (!rows.length) return <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-subtle">No WhatsApp, email or contact form recorded yet.</p>;
  return (
    <ul className="divide-y divide-border">{rows.map((r) => {
      const Icon = ICON[r.method], opened = r.status === 'opened';
      return (
        <li key={r.id} className="flex items-start gap-2 py-2 text-sm">
          <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', opened ? 'text-subtle' : 'text-success')} aria-hidden />
          <div className="min-w-0 flex-1"><p className="flex flex-wrap items-center gap-2">{opened ? 'WhatsApp chat opened' : COMMUNICATION_LABELS[r.method].sent}{opened && <Badge>Not confirmed as sent</Badge>}</p>
            {r.notes && <p className="break-words text-xs">{r.notes}</p>}<p className="text-xs text-subtle">{fmtDateTime(r.at)} · {r.user ?? 'Unknown'}{r.campaign ? ` · ${r.campaign}` : ''}</p></div>
        </li>
      );
    })}</ul>
  );
}

/** Schedule, complete or cancel a follow-up. */
export function FollowUpActions({ lead, onDone }: { lead: { id: number; nextFollowUpAt?: string | null }; onDone: () => void }) {
  const [mode, setMode] = useState<null | 'schedule' | 'complete' | 'cancel'>(null);
  const [at, setAt] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const scheduled = !!lead.nextFollowUpAt;
  const start = (m: NonNullable<typeof mode>) => { setNote(''); setAt(m === 'schedule' ? toLocalInput(scheduled && !isDateOnlyFollowUp(lead.nextFollowUpAt!) && new Date(lead.nextFollowUpAt!) > new Date() ? lead.nextFollowUpAt : new Date(Math.ceil((Date.now() + 86_400_000) / 1_800_000) * 1_800_000).toISOString()) : ''); setMode(m); };
  async function save() {
    setBusy(true);
    try {
      await post(`/sales/leads/${lead.id}/follow-up`, { action: mode, at: at ? fromLocalInput(at) : undefined, note: note.trim() || undefined });
      toast.success(mode === 'schedule' ? 'Follow-up scheduled' : mode === 'complete' ? (at ? 'Completed — next follow-up scheduled' : 'Follow-up completed') : 'Follow-up cancelled');
      setMode(null); onDone();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  const title = mode === 'complete' ? 'Complete follow-up' : mode === 'cancel' ? 'Cancel follow-up' : scheduled ? 'Reschedule follow-up' : 'Schedule follow-up';
  return (
    <>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {scheduled && <Button size="sm" onClick={() => start('complete')}><CalendarCheck2 className="h-4 w-4" aria-hidden />Complete</Button>}
        <Button size="sm" variant="outline" onClick={() => start('schedule')}><CalendarClock className="h-4 w-4" aria-hidden />{scheduled ? 'Reschedule' : 'Schedule'}</Button>
        {scheduled && <Button size="sm" variant="ghost" onClick={() => start('cancel')}><CalendarX2 className="h-4 w-4" aria-hidden />Cancel</Button>}
      </div>
      <Modal open={!!mode} onOpenChange={(o) => !o && setMode(null)} title={title}
        footer={<><Button variant="outline" onClick={() => setMode(null)}>Back</Button><Button variant={mode === 'cancel' ? 'danger' : 'primary'} loading={busy} disabled={(mode === 'schedule' && !at) || (mode === 'cancel' && note.trim().length < 3)} onClick={save}>{title}</Button></>}>
        <div className="space-y-3">
          {mode !== 'cancel' && <Field label={mode === 'complete' ? 'Next follow-up (optional)' : 'Date and time'} required={mode === 'schedule'} htmlFor="follow-up-at" help="Sri Lanka time. It becomes overdue once this time passes."><Input id="follow-up-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>}
          <Field label={mode === 'cancel' ? 'Reason' : mode === 'complete' ? 'What happened?' : 'Note'} required={mode === 'cancel'} htmlFor="follow-up-note"><Textarea id="follow-up-note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
      </Modal>
    </>
  );
}
