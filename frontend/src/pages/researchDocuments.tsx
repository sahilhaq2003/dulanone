/**
 * Research documents. Researchers upload research (files + notes) from the
 * research dashboard; super admins see every uploaded document.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, FileStack, Pencil, Search, Trash2, Upload } from 'lucide-react';
import { api, get, post, put, del, download } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Confirm, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, Textarea } from '@/components/ui';
import { DocumentTile, fileSize } from '@/modules/shared/DocumentTile';
import { FilePreview, PreviewTarget } from '@/modules/shared/FilePreview';
import { FilesPanel } from '@/modules/shared/FilesPanel';
import { cn, fmtDate } from '@/lib/utils';

type Box = 'uploaded' | 'assigned' | 'all';
interface DocFile { id: number; filename: string; mime: string; sizeBytes: number; createdAt: string }
interface ResearchDoc { id: number; title: string; category: string | null; notes: string | null; assignedToId: number | null; uploadedById: number; createdAt: string; viewedAt: string | null; uploadedBy: string | null; assignedTo: string | null; files: DocFile[]; canEdit: boolean; isNew: boolean }
interface DocList { data: ResearchDoc[]; total: number; unseen: number; canUpload: boolean; seeAll: boolean; categories: string[] }

const KEY = ['research-documents'];
const DASHBOARD_LIMIT = 5;
const useDocs = (box: Box, q: string, limit: number, enabled = true) => useQuery({ queryKey: [...KEY, box, q, limit], queryFn: () => get<DocList>('/research-documents', { box, q: q || undefined, limit }), enabled });

/** Sidebar → Research Documents: every document, with search (super admins switch between theirs and all). */
export function ResearchDocumentsPage() {
  return (
    <div className="space-y-4">
      <PageHeader title="Research documents" description="Research uploaded by the research team. Super admins and roles allowed to view research documents see every document." />
      <ResearchDocuments mode="page" />
    </div>
  );
}

/**
 * `page`: the full list (sidebar → Research Documents), with search and upload.
 * `researcher`: research dashboard card — upload and the latest few uploads.
 * `dashboard`: other dashboards — super admins see the latest few uploads; hidden for everyone else or when empty.
 */
export function ResearchDocuments({ mode }: { mode: 'page' | 'researcher' | 'dashboard' }) {
  const qc = useQueryClient();
  const [sp] = useSearchParams();
  const focusId = Number(sp.get('doc')) || null;
  const { me, can } = useAuth();
  // Super admins and roles with a research documents permission see every document.
  const isAdmin = !!me?.isAdmin || can('research.documents.view') || can('research.documents.manage');
  const full = mode === 'page';
  // Researchers see their own uploads; super admins see every uploaded research document.
  const [box, setBox] = useState<Box>(isAdmin && mode !== 'researcher' ? 'all' : 'uploaded');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<ResearchDoc | 'new' | null>(null);
  const [removing, setRemoving] = useState<ResearchDoc | null>(null);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const list = useDocs(box, full ? q : '', full ? 200 : mode === 'dashboard' ? 1 : DASHBOARD_LIMIT, mode !== 'dashboard' || isAdmin);
  const ref = useRef<HTMLDivElement>(null);
  const d = list.data;
  useEffect(() => { if (focusId && d?.data.some((x) => x.id === focusId)) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [focusId, d]);

  // On other dashboards only super admins see the card, and only once something has been uploaded.
  if (mode === 'dashboard' && (!isAdmin || !d || !d.total)) return null;

  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const tabs: [Box, string][] = full && isAdmin ? [['all', 'All research'], ['uploaded', 'Uploaded by me']] : [];

  return (
    <div ref={ref} id="research-documents">
      <Card title={<span className="inline-flex items-center gap-2"><FileStack className="h-4 w-4 text-primary" />{full ? 'All research documents' : mode === 'dashboard' ? 'Latest research' : 'Latest research documents'}</span>}
        description={full ? undefined : mode === 'researcher' ? 'Your most recent uploads. Super admins can see every uploaded document.' : 'The most recent research uploaded by the research team.'}
        actions={<div className="flex flex-wrap gap-2">
          {mode === 'dashboard' ? (d && d.total > 1 && <Link to="/research/documents"><Button size="sm" variant="outline">See others ({d.total - 1})<ArrowRight className="h-4 w-4" /></Button></Link>)
            : !full && <Link to="/research/documents"><Button size="sm" variant="outline">View all{d?.total ? ` (${d.total})` : ''}<ArrowRight className="h-4 w-4" /></Button></Link>}
          {d?.canUpload && mode !== 'dashboard' && <Button size="sm" onClick={() => setEditing('new')}><Upload className="h-4 w-4" />Upload research</Button>}
        </div>}>
        {full && (
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-1.5">{tabs.map(([k, l]) => <Button key={k} size="sm" variant={box === k ? 'primary' : 'outline'} onClick={() => setBox(k)}>{l}</Button>)}</div>
            <div className="relative sm:w-64"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-subtle" /><Input className="pl-8" placeholder="Search documents…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          </div>
        )}
        {list.isError ? <ErrorState error={list.error} retry={() => list.refetch()} /> : !d ? <Skeleton className="h-28" /> : !d.data.length ? (
          <EmptyState icon={<FileStack className="h-7 w-7" />} title={q ? 'Nothing matches' : box === 'uploaded' ? 'No research uploaded yet' : 'No research documents yet'}
            body={box === 'uploaded' && !q ? 'Use “Upload research” to add a document.' : undefined} />
        ) : (
          <ul className="space-y-3">{d.data.map((doc) => (
            <li key={doc.id} className={cn('rounded-lg border p-3', doc.id === focusId ? 'border-primary ring-2 ring-primary/20' : 'border-border')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">{doc.title}{doc.category && <Badge tone="neutral">{doc.category}</Badge>}</p>
                  <p className="mt-0.5 text-xs text-subtle">Uploaded by {doc.uploadedBy ?? 'Unknown'} · {fmtDate(doc.createdAt)}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  {doc.canEdit && <Button size="sm" variant="ghost" aria-label={`Edit ${doc.title}`} onClick={() => setEditing(doc)}><Pencil className="h-4 w-4" /></Button>}
                  {doc.canEdit && <Button size="sm" variant="ghost" aria-label={`Delete ${doc.title}`} onClick={() => setRemoving(doc)}><Trash2 className="h-4 w-4" /></Button>}
                </div>
              </div>
              {doc.notes && <p className={cn('mt-2 whitespace-pre-wrap text-sm', !full && 'line-clamp-2')}>{doc.notes}</p>}
              {doc.files.length > 0 ? (
                <div className="mt-2 grid gap-2 md:grid-cols-2">{doc.files.map((f) => (
                  <DocumentTile key={f.id} compact name={f.filename} filename={f.filename} mime={f.mime} meta={fileSize(f.sizeBytes)}
                    onPreview={() => setPreview({ title: f.filename, path: `/files/${f.id}/download`, query: { inline: 1 }, mime: f.mime })}
                    onDownload={() => download(`/files/${f.id}/download`).catch((e) => toast.error((e as Error).message))} />
                ))}</div>
              ) : <p className="mt-2 text-xs text-subtle">No files attached.</p>}
            </li>
          ))}</ul>
        )}
        {full && d && d.total > d.data.length && <p className="mt-2 text-xs text-subtle">Showing the latest {d.data.length} of {d.total}. Search to find older documents.</p>}
      </Card>
      <FilePreview target={preview} onClose={() => setPreview(null)} />
      {editing && <DocModal doc={editing === 'new' ? null : editing} categories={d?.categories ?? []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} />}
      <Confirm open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title="Delete research document?" body={`“${removing?.title}” and its files will be removed for everyone.`} confirmLabel="Delete" danger
        onConfirm={async () => { try { await del(`/research-documents/${removing!.id}`); toast.success('Research document deleted'); refresh(); } catch (e) { toast.error((e as Error).message); } setRemoving(null); }} />
    </div>
  );
}

function DocModal({ doc, categories, onClose, onSaved }: { doc: ResearchDoc | null; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ title: doc?.title ?? '', category: doc?.category ?? '', notes: doc?.notes ?? '' });
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const body = () => ({ title: f.title.trim(), category: f.category || null, notes: f.notes.trim() || null });
  async function save() {
    setBusy(true);
    try {
      if (doc) {
        await put(`/research-documents/${doc.id}`, body());
        toast.success('Research document updated');
      } else {
        const created = await post<{ data: { id: number } }>('/research-documents', body());
        const fd = new FormData();
        fd.set('entityType', 'research_document');
        fd.set('entityId', String(created.data.id));
        files.forEach((x) => fd.append('files', x));
        try { await api('/files', { method: 'POST', body: fd }); }
        catch (e) { await del(`/research-documents/${created.data.id}`).catch(() => undefined); throw e; }
        toast.success('Research uploaded');
      }
      onSaved();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  const valid = f.title.trim().length >= 2 && (!!doc || files.length > 0);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={doc ? 'Edit research document' : 'Upload research'} description="Super admins can see every uploaded research document." wide
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!valid} onClick={save}>{doc ? 'Save changes' : 'Upload research'}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Title" required><Input value={f.title} maxLength={190} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Competitor analysis — hardware stores, Colombo" /></Field></div>
        <div className="sm:col-span-2"><Field label="Category"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="">No category</option>{categories.map((c) => <option key={c}>{c}</option>)}</Select></Field></div>
        <div className="sm:col-span-2"><Field label="Summary / notes"><Textarea rows={4} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Key findings, what the assignee should do with it…" /></Field></div>
        <div className="sm:col-span-2">
          {doc ? (
            <Field label="Files"><FilesPanel entityType="research_document" entityId={doc.id} /></Field>
          ) : (
            <Field label="Files" required help="PDF, Word, Excel, PowerPoint, images, CSV or text — up to 10 files">
              <div>
                <input ref={input} type="file" multiple className="sr-only" onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 10)); if (input.current) input.current.value = ''; }} />
                <Button variant="outline" size="sm" onClick={() => input.current?.click()}><Upload className="h-4 w-4" />Choose files</Button>
                {files.length > 0 && <ul className="mt-2 space-y-1 text-sm">{files.map((x, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 rounded-md border border-border px-2 py-1"><span className="truncate">{x.name} <span className="text-xs text-subtle">{fileSize(x.size)}</span></span><button type="button" className="text-subtle hover:text-danger" aria-label={`Remove ${x.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button></li>
                ))}</ul>}
              </div>
            </Field>
          )}
        </div>
      </div>
    </Modal>
  );
}
