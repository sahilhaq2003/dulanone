import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { get, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, DataTable, EmptyState, Field, PageHeader, Select, Skeleton, Textarea, statusTone, ErrorState } from '@/components/ui';
import { FilesPanel } from '@/modules/shared/FilesPanel';
import { fmtDateTime, titleCase } from '@/lib/utils';

const ENTITY_LINK: Record<string, (id: number) => string> = { content_item: (id) => `/social/content/${id}`, milestone: () => '/r/milestones', expense: () => '/finance/expenses', leave_request: () => '/time/leave', timesheet: () => '/time/timesheets?review=1', change_request: () => '/r/change-requests', research: () => '/r/research' };

export function ApprovalCentre() {
  const [sp] = useSearchParams();
  const [box, setBox] = useState('inbox');
  const [type, setType] = useState(sp.get('type') ?? '');
  const q = useQuery({ queryKey: ['approvals', box, type], queryFn: () => get<{ data: any[]; types: Record<string, string> }>('/approvals', { box, type: type || undefined, pageSize: 100 }) });
  return (
    <div>
      <PageHeader title="Approval centre" description="Everything waiting for a decision, with full history." />
      <div className="mb-3 flex flex-wrap gap-2">
        {[['inbox', 'Waiting for me'], ['mine', 'My requests'], ['involved', 'History']].map(([v, l]) => <Button key={v} variant={box === v ? 'primary' : 'outline'} size="sm" onClick={() => setBox(v)}>{l}</Button>)}
        <Select value={type} onChange={(e) => setType(e.target.value)} className="ml-auto w-auto" aria-label="Request type"><option value="">All types</option>{Object.entries(q.data?.types ?? {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
      </div>
      {q.isError ? <ErrorState error={q.error} /> : <DataTable loading={q.isLoading} rows={q.data?.data ?? []} columns={[
        { key: 'title', header: 'Request', cell: (r) => <Link to={`/approvals/${r.id}`} className="font-medium hover:underline">{r.title}</Link> },
        { key: 'type', header: 'Type', cell: (r) => q.data?.types[r.type] ?? r.type },
        { key: 'requestedBy', header: 'Requested by', cell: (r) => r.requestedBy?.name },
        { key: 'stage', header: 'Stage', cell: (r) => `${r.currentStage} of ${r.totalStages}` },
        { key: 'status', header: 'Status', cell: (r) => <Badge tone={statusTone(r.status)}>{titleCase(r.status)}</Badge> },
        { key: 'dueAt', header: 'Due', cell: (r) => <span className={r.dueAt && new Date(r.dueAt) < new Date() && r.status === 'PENDING' ? 'text-danger' : ''}>{fmtDateTime(r.dueAt)}</span> },
      ]} empty={<EmptyState title={box === 'inbox' ? 'Nothing waiting for you' : 'No requests'} />} />}
    </div>
  );
}

export function ApprovalDetail() {
  const { id } = useParams();
  const { me } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['approval', id], queryFn: () => get<{ data: any }>(`/approvals/${id}`) });
  const [comment, setComment] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  if (q.isLoading) return <Skeleton className="h-96" />;
  if (q.isError) return <ErrorState error={q.error} />;
  const r = q.data!.data;
  const current = r.steps.filter((s: any) => s.stage === r.currentStage && s.decision === 'PENDING');
  const canAct = r.status === 'PENDING' && r.requestedById !== me?.id && current.some((s: any) => s.assigneeId === me?.id || (!s.assigneeId && (s.roleKey === me?.role || me?.isAdmin))) || (r.type === 'leave' && r.canDecide);
  async function decide(decision: string) {
    setBusy(decision);
    try { await post(`/approvals/${id}/decision`, { decision, comment: comment || undefined }); toast.success('Decision recorded'); qc.invalidateQueries({ queryKey: ['approval', id] }); qc.invalidateQueries({ queryKey: ['approvals'] }); if (r.type === 'leave') { qc.invalidateQueries({ queryKey: ['leave-to-review'] }); qc.invalidateQueries({ queryKey: ['leave-balances'] }); qc.invalidateQueries({ queryKey: ['r', 'leave-requests'] }); } }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(''); }
  }
  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title={r.title} description={<>Requested by {r.requestedBy.name} · {fmtDateTime(r.createdAt)} · <Badge tone={statusTone(r.status)}>{titleCase(r.status)}</Badge></>} breadcrumbs={<Link to="/approvals" className="text-xs text-subtle hover:underline">Approval centre</Link>} actions={ENTITY_LINK[r.entityType] && me?.kind !== 'CLIENT' ? <Link to={ENTITY_LINK[r.entityType](r.entityId)}><Button variant="outline">Open record</Button></Link> : r.entityType === 'content_item' ? <Link to={`/portal/content/${r.entityId}`}><Button variant="outline">Preview content</Button></Link> : null} />
      {r.summary && <Card title="Summary"><p className="whitespace-pre-line text-sm">{r.summary}</p></Card>}
      {canAct && (
        <Card title="Your decision">
          <Field label="Comment (required to reject or request changes)"><Textarea value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button loading={busy === 'APPROVED'} onClick={() => decide('APPROVED')}>Approve</Button>
            <Button variant="outline" loading={busy === 'CHANGES_REQUESTED'} onClick={() => decide('CHANGES_REQUESTED')}>Request changes</Button>
            <Button variant="danger" loading={busy === 'REJECTED'} onClick={() => decide('REJECTED')}>Reject</Button>
          </div>
        </Card>
      )}
      <Card title="Approval history">
        <ol className="space-y-3">
          {r.steps.map((s: any) => (
            <li key={s.id} className="flex items-start justify-between gap-3 border-l-2 border-border pl-3 text-sm">
              <div><p className="font-medium">Stage {s.stage}: {s.name}</p><p className="text-xs text-subtle">{s.assignee?.name ?? (s.isClient ? 'Client' : titleCase(s.roleKey ?? 'any reviewer'))}{s.decidedAt ? ` · decided ${fmtDateTime(s.decidedAt)}` : s.dueAt ? ` · due ${fmtDateTime(s.dueAt)}` : ''}</p>{s.comment && <p className="mt-1 whitespace-pre-line">{s.comment}</p>}</div>
              <Badge tone={statusTone(s.decision)}>{titleCase(s.decision)}</Badge>
            </li>
          ))}
        </ol>
      </Card>
      <Card title="Discussion">
        <ul className="mb-3 space-y-2">{r.comments.map((c: any) => <li key={c.id} className="text-sm"><span className="font-medium">{c.user.name}</span> <span className="text-xs text-subtle">{fmtDateTime(c.createdAt)}</span><p className="whitespace-pre-line">{c.body}</p></li>)}</ul>
        <div className="flex gap-2"><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a comment" className="min-h-[40px]" /><Button onClick={async () => { await post(`/approvals/${id}/comments`, { body: note }); setNote(''); qc.invalidateQueries({ queryKey: ['approval', id] }); }} disabled={!note.trim()}>Post</Button></div>
      </Card>
      <Card title="Supporting documents"><FilesPanel entityType="approval" entityId={r.id} readOnly={r.status !== 'PENDING'} /></Card>
    </div>
  );
}
