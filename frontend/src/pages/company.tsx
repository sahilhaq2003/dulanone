import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronLeft, Folder, FolderPlus, MessageSquare, Plus, Smile, Trash2, UserPlus, Users, X } from 'lucide-react';
import { get, post, patch, del, download, newRequestKey } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Button, Card, Confirm, DataTable, EmptyState, Field, Input, Modal, PageHeader, Select, Skeleton } from '@/components/ui';
import { RefSelect } from '@/modules/resources/ResourceForm';
import { FilesPanel } from '@/modules/shared/FilesPanel';
import { AssignDocumentModal, UserDocumentsPanel } from '@/modules/shared/UserDocuments';
import { ResourceListPage } from '@/modules/resources/ResourcePages';
import { cn, fmtDateTime, money, today, titleCase } from '@/lib/utils';

interface DocFolder { id: number; title: string; parentId: number | null; memberIds: number[]; members: { id: number; name: string }[] }

/** Create a folder or change who it is assigned to (super admins). */
function FolderModal({ folder, open, onClose, onSaved }: { folder: DocFolder | null; open: boolean; onClose: () => void; onSaved: (id: number) => void }) {
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<{ id: number; name: string }[]>([]);
  const [pick, setPick] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setTitle(folder?.title ?? ''); setMembers(folder?.members ?? []); setPick(null); } }, [open, folder]);
  async function add(id: number | null) {
    setPick(null);
    if (!id || members.some((m) => m.id === id)) return;
    let name = `User #${id}`;
    try { const r = await get<{ data: { id: number; label: string }[] }>('/lookup/users', { ids: id }); name = r.data.find((x) => x.id === id)?.label ?? name; } catch { /* keep fallback */ }
    setMembers((m) => [...m, { id, name }]);
  }
  async function save() {
    setBusy(true);
    try {
      const body = { title: title.trim(), memberIds: members.map((m) => m.id) };
      const r = folder ? await patch<{ data: { id: number } }>(`/files/folders/${folder.id}`, body) : await post<{ data: { id: number } }>('/files/folders', body);
      toast.success(folder ? 'Folder updated' : 'Folder created');
      onSaved(r.data.id); onClose();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={folder ? `Folder: ${folder.title}` : 'New folder'} footer={<Button loading={busy} disabled={!title.trim()} onClick={save}>{folder ? 'Save' : 'Create folder'}</Button>}>
      <div className="space-y-3">
        <Field label="Folder name"><Input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Assign to users"><RefSelect resource="users" value={pick} onChange={add} placeholder="Add a user…" /></Field>
        {members.length ? <ul className="flex flex-wrap gap-2">{members.map((m) => <li key={m.id} className="flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs">{m.name}<button type="button" aria-label={`Remove ${m.name}`} className="text-subtle hover:text-danger" onClick={() => setMembers(members.filter((x) => x.id !== m.id))}><X className="h-3 w-3" /></button></li>)}</ul>
          : <p className="text-xs text-subtle">No users yet: only super admins can see this folder.</p>}
        <p className="text-xs text-subtle">Assigned users can open this folder and upload, download and delete files in it.</p>
      </div>
    </Modal>
  );
}

/**
 * Documents. Super admins see everything: documents assigned to users, every folder
 * (and who it is assigned to) and the library. Everyone else sees the folders and
 * documents assigned to them.
 */
export function DocumentsPage() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const isAdmin = !!me?.isAdmin;
  const folders = useQuery({ queryKey: ['doc-folders'], queryFn: () => get<{ data: DocFolder[] }>('/files/folders') });
  const [sel, setSel] = useState<number | null>(null);
  const [assigning, setAssigning] = useState<{ id: number; filename: string } | null>(null);
  const [editing, setEditing] = useState<{ folder: DocFolder | null } | null>(null);
  const [trashing, setTrashing] = useState<DocFolder | null>(null);
  const list = folders.data?.data ?? [];
  const current = list.find((f) => f.id === sel) ?? null;
  const folderList = (
    <Card title={isAdmin ? 'Folders' : 'My folders'} actions={isAdmin && <Button size="sm" variant="outline" onClick={() => setEditing({ folder: null })}><FolderPlus className="h-4 w-4" />New folder</Button>}>
      {list.length ? <ul className="space-y-0.5 text-sm">{list.map((f) => <li key={f.id}><button onClick={() => setSel(f.id)} className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-muted ${sel === f.id ? 'bg-muted font-medium' : ''}`} style={{ paddingLeft: f.parentId ? 20 : 8 }}><Folder className="h-4 w-4 shrink-0 text-subtle" aria-hidden /><span className="min-w-0 flex-1 truncate">{f.title}</span>{isAdmin && f.memberIds.length > 0 && <span className="flex items-center gap-0.5 text-xs text-subtle" title={f.members.map((m) => m.name).join(', ')}><Users className="h-3 w-3" />{f.memberIds.length}</span>}</button></li>)}</ul>
        : <EmptyState title={isAdmin ? 'No folders yet' : 'No folders assigned to you yet'} />}
    </Card>
  );
  const folderFiles = (
    <Card title={current?.title ?? 'Select a folder'} actions={isAdmin && current && <span className="flex gap-2"><Button size="sm" variant="outline" onClick={() => setEditing({ folder: current })}><Users className="h-4 w-4" />Assign users</Button><Button size="sm" variant="ghost" className="text-danger" aria-label="Delete folder" onClick={() => setTrashing(current)}><Trash2 className="h-4 w-4" /></Button></span>}>
      {current ? <>
        {isAdmin && <p className="mb-3 text-xs text-subtle">{current.members.length ? `Assigned to ${current.members.map((m) => m.name).join(', ')}` : 'Not assigned to anyone: only super admins can see it.'}</p>}
        <FilesPanel entityType="folder" entityId={current.id} actions={isAdmin ? (f) => <button type="button" aria-label={`Assign ${f.filename}`} title="Assign to a user" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-subtle transition-colors hover:bg-muted hover:text-fg" onClick={() => setAssigning(f)}><UserPlus className="h-4 w-4" /></button> : undefined} />
      </> : <EmptyState title="Choose a folder on the left" />}
    </Card>
  );
  return (
    <div className="space-y-4">
      <PageHeader title={isAdmin ? 'Documents' : 'My documents'} description={isAdmin ? 'All documents. Assign a folder or document to users and only they (and super admins) can see it.' : 'Folders and documents assigned to you.'} />
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">{folderList}{folderFiles}</div>
      <Card title={isAdmin ? 'Assigned documents' : 'Documents assigned to me'}><UserDocumentsPanel isAdmin={isAdmin} /></Card>
      {isAdmin && <>
        <AssignDocumentModal fileId={assigning?.id ?? null} filename={assigning?.filename} onClose={() => setAssigning(null)} onDone={() => qc.invalidateQueries({ queryKey: ['user-documents'] })} />
        <FolderModal open={!!editing} folder={editing?.folder ?? null} onClose={() => setEditing(null)} onSaved={(id) => { setSel(id); qc.invalidateQueries({ queryKey: ['doc-folders'] }); }} />
        <Confirm open={!!trashing} onOpenChange={(o) => !o && setTrashing(null)} title={`Delete folder "${trashing?.title ?? ''}"?`} body="The folder is moved to the trash and its users lose access." confirmLabel="Delete" danger
          onConfirm={async () => { try { await del(`/files/folders/${trashing!.id}`); setSel(null); qc.invalidateQueries({ queryKey: ['doc-folders'] }); } catch (e) { toast.error((e as Error).message); throw e; } }} />
        <ResourceListPage resourceKey="library-items" embedded />
      </>}
    </div>
  );
}

export function ChatPage() {
  const { id } = useParams();
  const nav = useNavigate();
  return (
    <div className="h-[calc(100dvh-7rem)] md:h-[calc(100vh-7rem)]">
      <ChatWorkspace threadId={id ? Number(id) : null} onSelect={(t) => nav(t ? `/chat/${t}` : '/chat')} />
    </div>
  );
}

/**
 * Internal chat. Used full-page (/chat) and as the right-hand chat panel in
 * the app shell (`compact`: one column — conversation list, then the
 * conversation with a back button). On phones the page also behaves this way.
 */
export function ChatWorkspace({ threadId, onSelect, compact }: { threadId: number | null; onSelect: (id: number | null) => void; compact?: boolean }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const threads = useQuery({ queryKey: ['chat', 'threads'], queryFn: () => get<{ data: any[] }>('/chat/threads'), refetchInterval: 30_000 });
  // Full page on desktop opens the latest conversation; the panel starts on the list.
  const tid = threadId ?? (compact ? null : threads.data?.data[0]?.id ?? null);
  const current = threads.data?.data.find((t) => t.id === tid);
  const msgs = useQuery({ queryKey: ['chat', 'messages', tid], queryFn: () => get<{ data: any[] }>(`/chat/threads/${tid}/messages`), enabled: !!tid, refetchInterval: 15_000 });
  const [text, setText] = useState('');
  const [newOpen, setNewOpen] = useState(false);
  const [nt, setNt] = useState({ kind: 'direct', title: '', member: null as number | null, departmentId: null as number | null, projectId: null as number | null });
  const [search, setSearch] = useState('');
  const results = useQuery({ queryKey: ['chat', 'search', search], queryFn: () => get<{ data: any[] }>('/chat/search', { q: search }), enabled: search.length >= 2 });
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); if (tid) post(`/chat/threads/${tid}/read`).then(() => qc.invalidateQueries({ queryKey: ['chat', 'threads'] })).catch(() => undefined); }, [msgs.data, tid, qc]);
  async function send() {
    if (!text.trim() || !tid) return;
    const body = text;
    setText('');
    try { await post(`/chat/threads/${tid}/messages`, { body, requestKey: newRequestKey() }); qc.invalidateQueries({ queryKey: ['chat'] }); } catch (e) { toast.error((e as Error).message); setText(body); }
  }
  // In compact mode (and on phones) only one column shows at a time.
  const showList = compact ? !threadId : true;
  const showThread = compact ? !!threadId : true;
  const listHiddenOnPhone = !compact && !!threadId;
  const threadHiddenOnPhone = !compact && !threadId;
  return (
    <div className={cn('flex h-full min-h-0', compact ? '' : 'gap-4')}>
      {showList && (
        <aside className={cn('flex min-h-0 flex-col bg-surface', compact ? 'w-full' : 'w-full rounded-lg border border-border md:w-72 md:shrink-0', listHiddenOnPhone && 'hidden md:flex')}>
          <div className="flex items-center gap-2 border-b border-border p-2"><Input placeholder="Search messages" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search messages" /><Button size="sm" onClick={() => setNewOpen(true)}><Plus className="h-4 w-4" />New</Button></div>
          {search.length >= 2 ? <ul className="flex-1 overflow-y-auto p-2 text-sm">{results.data?.data.map((m) => <li key={m.id}><button className="w-full rounded p-1.5 text-left hover:bg-muted" onClick={() => { setSearch(''); onSelect(m.threadId); }}><span className="text-xs text-subtle">{m.user.name}</span><p className="truncate">{m.body}</p></button></li>)}{results.data && !results.data.data.length && <li className="p-2 text-subtle">No messages found</li>}</ul> : (
            <ul className="flex-1 overflow-y-auto p-1">
              {threads.data?.data.map((t) => <li key={t.id}><button onClick={() => onSelect(t.id)} className={`flex w-full items-center justify-between rounded px-2 py-2 text-left text-sm hover:bg-muted ${t.id === tid ? 'bg-muted' : ''}`}><span className="min-w-0"><span className="block truncate font-medium">{t.title}</span><span className="block truncate text-xs text-subtle">{t.last?.body ?? 'No messages yet'}</span></span>{t.unread > 0 && <span className="ml-2 rounded-full bg-primary px-1.5 text-xs text-primary-fg">{t.unread}</span>}</button></li>)}
              {threads.data && !threads.data.data.length && <li><EmptyState icon={<MessageSquare className="h-7 w-7" />} title="No conversations yet" body="Start one with “New”." /></li>}
            </ul>
          )}
        </aside>
      )}
      {showThread && (
        <section className={cn('flex min-h-0 min-w-0 flex-1 flex-col bg-surface', !compact && 'rounded-lg border border-border', threadHiddenOnPhone && 'hidden md:flex')}>
          {(compact || listHiddenOnPhone) && tid && (
            <div className={cn('flex items-center gap-2 border-b border-border px-2 py-1.5', !compact && 'md:hidden')}>
              <Button variant="ghost" size="icon" aria-label="Back to conversations" onClick={() => onSelect(null)}><ChevronLeft className="h-4 w-4" /></Button>
              <p className="truncate text-sm font-medium">{current?.title ?? 'Conversation'}</p>
            </div>
          )}
          {!tid ? <EmptyState icon={<MessageSquare className="h-8 w-8" />} title="Start a conversation" body="Choose a conversation or press “New”." /> : (<>
            <div className="flex-1 space-y-3 overflow-y-auto p-3 md:p-4" aria-live="polite">
              {msgs.data?.data.map((m) => <div key={m.id} className={`flex ${m.userId === me?.id ? 'justify-end' : ''}`}><div className={`max-w-[85%] break-words rounded-lg px-3 py-2 text-sm ${m.userId === me?.id ? 'bg-primary text-primary-fg' : 'bg-muted'}`}><p className="text-xs opacity-75">{m.user.name} · {fmtDateTime(m.createdAt)}{m.editedAt ? ' · edited' : ''}</p><p className="whitespace-pre-line">{m.deletedAt ? <em>Message deleted</em> : m.body}</p>{m.reactions.length > 0 && <p className="mt-1 text-xs">{[...new Set(m.reactions.map((r: any) => r.emoji))].map((e) => `${e} ${m.reactions.filter((r: any) => r.emoji === e).length}`).join('  ')}</p>}<button aria-label="React" className="mt-0.5 opacity-60 hover:opacity-100" onClick={() => post(`/chat/messages/${m.id}/reactions`, { emoji: '👍' }).then(() => msgs.refetch())}><Smile className="h-3 w-3" /></button></div></div>)}
              <div ref={end} />
            </div>
            <form className="flex gap-2 border-t border-border p-2 md:p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a message…" aria-label="Message" /><Button type="submit" disabled={!text.trim()}>Send</Button></form>
          </>)}
        </section>
      )}
      <Modal open={newOpen} onOpenChange={setNewOpen} title="New conversation" footer={<Button onClick={async () => { try { const r = await post<{ data: { id: number } }>('/chat/threads', { kind: nt.kind, title: nt.title, memberIds: nt.member ? [nt.member] : [], departmentId: nt.departmentId ?? undefined, projectId: nt.projectId ?? undefined }); setNewOpen(false); qc.invalidateQueries({ queryKey: ['chat'] }); onSelect(r.data.id); } catch (e) { toast.error((e as Error).message); } }}>Create</Button>}>
        <div className="space-y-3">
          <Field label="Type"><Select value={nt.kind} onChange={(e) => setNt({ ...nt, kind: e.target.value })}><option value="direct">Direct message</option><option value="group">Group</option><option value="department">Department channel</option><option value="project">Project channel</option></Select></Field>
          {nt.kind !== 'direct' && <Field label="Title"><Input value={nt.title} onChange={(e) => setNt({ ...nt, title: e.target.value })} /></Field>}
          {['direct', 'group'].includes(nt.kind) && <Field label="Person"><RefSelect resource="users" value={nt.member} onChange={(v) => setNt({ ...nt, member: v })} /></Field>}
          {nt.kind === 'department' && <Field label="Department"><RefSelect resource="departments" value={nt.departmentId} onChange={(v) => setNt({ ...nt, departmentId: v })} /></Field>}
          {nt.kind === 'project' && <Field label="Project"><RefSelect resource="projects" value={nt.projectId} onChange={(v) => setNt({ ...nt, projectId: v })} /></Field>}
        </div>
      </Modal>
    </div>
  );
}

export function ReportsCentre() {
  const { can } = useAuth();
  const [sp] = useSearchParams();
  const list = useQuery({ queryKey: ['reports'], queryFn: () => get<{ data: { key: string; title: string; columns: any[] }[] }>('/reports') });
  const group = sp.get('group');
  const defaultKey = group === 'time' ? 'time-utilisation' : group === 'projects' ? 'project-progress' : '';
  const [key, setKey] = useState(defaultKey);
  const [f, setF] = useState({ from: `${today().slice(0, 4)}-01-01`, to: today(), clientId: null as number | null, compare: false, compareFrom: '', compareTo: '' });
  const active = key || list.data?.data[0]?.key;
  const query = { from: f.from, to: f.to, clientId: f.clientId ?? undefined, ...(f.compare && f.compareFrom && f.compareTo ? { compareFrom: f.compareFrom, compareTo: f.compareTo } : {}) };
  const r = useQuery({ queryKey: ['report', active, query], queryFn: () => get<{ data: any[]; comparison: any[] | null; columns: any[]; title: string }>(`/reports/${active}`, query), enabled: !!active });
  const fmt = (c: any, v: unknown) => (c.type === 'money' ? money(v) : v == null ? '—' : String(v));
  return (
    <div className="space-y-4">
      <PageHeader title="Reports centre" actions={can('reports.export') && active && <>{['csv', 'xlsx', 'pdf'].map((x) => <Button key={x} variant="outline" size="sm" onClick={() => download(`/reports/${active}`, { ...query, format: x })}>{x.toUpperCase()}</Button>)}<Button variant="outline" size="sm" onClick={() => window.print()}>Print</Button></>} />
      <Card>
        <div className="grid gap-3 sm:grid-cols-5">
          <Field label="Report"><Select value={active ?? ''} onChange={(e) => setKey(e.target.value)}>{list.data?.data.map((x) => <option key={x.key} value={x.key}>{x.title}</option>)}</Select></Field>
          <Field label="From"><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="To"><Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
          <Field label="Client"><RefSelect resource="clients" value={f.clientId} onChange={(v) => setF({ ...f, clientId: v })} placeholder="All" /></Field>
          <Field label="Compare with"><div className="flex items-center gap-1"><input type="checkbox" checked={f.compare} onChange={(e) => setF({ ...f, compare: e.target.checked })} aria-label="Enable comparison" /><Input type="date" disabled={!f.compare} value={f.compareFrom} onChange={(e) => setF({ ...f, compareFrom: e.target.value })} aria-label="Compare from" /><Input type="date" disabled={!f.compare} value={f.compareTo} onChange={(e) => setF({ ...f, compareTo: e.target.value })} aria-label="Compare to" /></div></Field>
        </div>
      </Card>
      {!r.data ? <Skeleton className="h-64" /> : <>
        <DataTable rows={r.data.data.map((x, i) => ({ id: i, ...x }))} columns={r.data.columns.map((c: any) => ({ key: c.key, header: c.label, align: c.type === 'money' || c.type === 'number' ? 'right' as const : undefined, cell: (row: any) => fmt(c, row[c.key]) }))} empty={<EmptyState title="No data for this period" />} />
        {r.data.comparison && <Card title={`Comparison period ${f.compareFrom} – ${f.compareTo}`}><DataTable rows={r.data.comparison.map((x, i) => ({ id: i, ...x }))} columns={r.data.columns.map((c: any) => ({ key: c.key, header: c.label, align: c.type === 'money' || c.type === 'number' ? 'right' as const : undefined, cell: (row: any) => fmt(c, row[c.key]) }))} /></Card>}
      </>}
      <p className="text-xs text-subtle">{titleCase('all reports use posted ledger entries and recorded operational data, filtered by your permissions.')}</p>
    </div>
  );
}
