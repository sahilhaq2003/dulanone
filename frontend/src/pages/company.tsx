import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Ban, ChevronLeft, Copy, Download, EyeOff, FileText, Folder, FolderPlus, Image as ImageIcon, MessageSquare, MoreVertical, Paperclip, Pencil, Plus, Smile, Trash2, UserPlus, Users, X } from 'lucide-react';
import { api, get, post, patch, del, download, newRequestKey } from '@/lib/api';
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
  const [newOpen, setNewOpen] = useState(false);
  const [nt, setNt] = useState({ kind: 'direct', title: '', member: null as number | null, departmentId: null as number | null, projectId: null as number | null });
  const [search, setSearch] = useState('');
  const results = useQuery({ queryKey: ['chat', 'search', search], queryFn: () => get<{ data: any[] }>('/chat/search', { q: search }), enabled: search.length >= 2 });
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); if (tid) post(`/chat/threads/${tid}/read`).then(() => qc.invalidateQueries({ queryKey: ['chat', 'threads'] })).catch(() => undefined); }, [msgs.data, tid, qc]);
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
              {msgs.data?.data.map((m) => <ChatMessageItem key={m.id} m={m} mine={m.userId === me?.id} onChanged={() => qc.invalidateQueries({ queryKey: ['chat'] })} />)}
              <div ref={end} />
            </div>
            <ChatComposer threadId={tid} onSent={() => qc.invalidateQueries({ queryKey: ['chat'] })} />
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

/* ------------------------------------------------------------------ chat messages */

type ChatFile = { id: number; filename: string; mime: string; sizeBytes: number };
const fileSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** An image attachment, loaded with the user's session (files are never public). */
function ChatImage({ file }: { file: ChatFile }) {
  const img = useQuery({ queryKey: ['media', file.id], staleTime: 600_000, queryFn: async () => URL.createObjectURL(await (await api<Response>(`/files/${file.id}/download`, { query: { inline: 1 }, raw: true })).blob()) });
  return (
    <button type="button" onClick={() => img.data && window.open(img.data, '_blank', 'noopener')} className="block overflow-hidden rounded-md border border-black/10 bg-black/5" title={file.filename}>
      {img.data ? <img src={img.data} alt={file.filename} className="max-h-56 max-w-full object-contain" /> : <div className="h-32 w-48 animate-pulse" />}
    </button>
  );
}

function ChatAttachments({ files, mine }: { files: ChatFile[]; mine: boolean }) {
  if (!files.length) return null;
  return (
    <div className="mt-1.5 space-y-1.5">
      {files.map((f) => f.mime.startsWith('image/') ? <ChatImage key={f.id} file={f} /> : (
        <button key={f.id} type="button" onClick={() => download(`/files/${f.id}/download`).catch((e) => toast.error((e as Error).message))}
          className={cn('flex w-full max-w-xs items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs', mine ? 'border-white/30 hover:bg-white/10' : 'border-border bg-surface hover:bg-muted')}>
          <FileText className="h-4 w-4 shrink-0" /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{f.filename}</span><span className="opacity-70">{fileSize(f.sizeBytes)}</span></span><Download className="h-3.5 w-3.5 shrink-0 opacity-70" />
        </button>
      ))}
    </div>
  );
}

function ChatMessageItem({ m, mine, onChanged }: { m: any; mine: boolean; onChanged: () => void }) {
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.body as string);
  const [confirmAll, setConfirmAll] = useState(false);
  const deleted = !!m.deletedAt;
  const act = async (fn: () => Promise<unknown>, ok: string) => { setMenu(false); try { await fn(); toast.success(ok); onChanged(); } catch (e) { toast.error((e as Error).message); } };
  const saveEdit = () => act(async () => { await patch(`/chat/messages/${m.id}`, { body: draft }); setEditing(false); }, 'Message edited');
  return (
    <div className={cn('group flex items-start gap-1', mine && 'flex-row-reverse')}>
      <div className={cn('max-w-[85%] break-words rounded-lg px-3 py-2 text-sm', deleted ? 'border border-dashed border-border bg-transparent text-subtle' : mine ? 'bg-primary text-primary-fg' : 'bg-muted')}>
        <p className="text-xs opacity-75">{m.user.name} · {fmtDateTime(m.createdAt)}{m.editedAt && !deleted ? ' · edited' : ''}</p>
        {deleted ? <p className="flex items-center gap-1 italic"><Ban className="h-3.5 w-3.5" />{mine ? 'You deleted this message' : 'This message was deleted'}</p> : editing ? (
          <div className="mt-1 space-y-1.5">
            <textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(6, Math.max(2, draft.split('\n').length))} className="w-full min-w-[220px] rounded border border-border bg-surface p-1.5 text-sm text-fg outline-none focus:border-primary"
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void saveEdit(); } if (e.key === 'Escape') { setEditing(false); setDraft(m.body); } }} />
            <div className="flex justify-end gap-1"><Button size="sm" variant="ghost" className={mine ? 'text-primary-fg hover:bg-white/10' : ''} onClick={() => { setEditing(false); setDraft(m.body); }}>Cancel</Button><Button size="sm" variant="outline" className="bg-surface text-fg" onClick={() => void saveEdit()}>Save</Button></div>
          </div>
        ) : <>{m.body && <p className="whitespace-pre-line">{m.body}</p>}<ChatAttachments files={m.files ?? []} mine={mine} /></>}
        {!deleted && m.reactions?.length > 0 && <p className="mt-1 text-xs">{[...new Set(m.reactions.map((r: any) => r.emoji))].map((e) => `${e} ${m.reactions.filter((r: any) => r.emoji === e).length}`).join('  ')}</p>}
      </div>
      <div className="relative shrink-0 self-center">
        <div className={cn('flex items-center gap-0.5 transition-opacity', menu ? 'opacity-100' : 'opacity-100 md:opacity-0 md:group-hover:opacity-100')}>
          {!deleted && <button type="button" aria-label="React with thumbs up" className="rounded p-1 text-subtle hover:bg-muted hover:text-fg" onClick={() => post(`/chat/messages/${m.id}/reactions`, { emoji: '👍' }).then(onChanged)}><Smile className="h-3.5 w-3.5" /></button>}
          <button type="button" aria-label="Message options" aria-expanded={menu} className="rounded p-1 text-subtle hover:bg-muted hover:text-fg" onClick={() => setMenu((v) => !v)}><MoreVertical className="h-3.5 w-3.5" /></button>
        </div>
        {menu && (<>
          <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
          <div role="menu" className={cn('absolute z-20 mt-1 w-48 overflow-hidden rounded-md border border-border bg-surface py-1 text-sm shadow-lg', mine ? 'right-0' : 'left-0')}>
            {mine && !deleted && m.body !== undefined && <button role="menuitem" className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted" onClick={() => { setMenu(false); setDraft(m.body); setEditing(true); }}><Pencil className="h-3.5 w-3.5" />Edit</button>}
            {!deleted && m.body && <button role="menuitem" className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted" onClick={() => { setMenu(false); void navigator.clipboard?.writeText(m.body).then(() => toast.success('Copied')); }}><Copy className="h-3.5 w-3.5" />Copy text</button>}
            <button role="menuitem" className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted" onClick={() => act(() => post(`/chat/messages/${m.id}/hide`), 'Deleted for you')}><EyeOff className="h-3.5 w-3.5" />Delete for me</button>
            {mine && !deleted && <button role="menuitem" className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-danger hover:bg-muted" onClick={() => { setMenu(false); setConfirmAll(true); }}><Trash2 className="h-3.5 w-3.5" />Delete for everyone</button>}
          </div>
        </>)}
      </div>
      <Confirm open={confirmAll} onOpenChange={setConfirmAll} danger title="Delete for everyone?" body="Everyone in this conversation will see “This message was deleted”. Attached files are removed too." confirmLabel="Delete for everyone" onConfirm={() => act(() => patch(`/chat/messages/${m.id}`, { delete: true }), 'Deleted for everyone')} />
    </div>
  );
}

/** Message box with attachments (documents and images, up to 10). */
function ChatComposer({ threadId, onSent }: { threadId: number; onSent: () => void }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<ChatFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { setText(''); setFiles([]); }, [threadId]);
  async function addFiles(list: FileList | File[]) {
    const arr = Array.from(list);
    if (!arr.length) return;
    if (files.length + arr.length > 10) { toast.error('Attach up to 10 files per message.'); return; }
    const fd = new FormData();
    for (const f of arr) fd.append('files', f);
    setUploading(true);
    try { const r = await post<{ data: ChatFile[] }>(`/chat/threads/${threadId}/attachments`, fd); setFiles((cur) => [...cur, ...r.data]); }
    catch (e) { toast.error((e as Error).message); } finally { setUploading(false); }
  }
  async function send() {
    if ((!text.trim() && !files.length) || sending || uploading) return;
    const body = text, sentFiles = files;
    setSending(true); setText(''); setFiles([]);
    try { await post(`/chat/threads/${threadId}/messages`, { body, fileIds: sentFiles.map((f) => f.id), requestKey: newRequestKey() }); onSent(); }
    catch (e) { toast.error((e as Error).message); setText(body); setFiles(sentFiles); } finally { setSending(false); }
  }
  return (
    <form className="border-t border-border p-2 md:p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void addFiles(e.dataTransfer.files); }}>
      {(files.length > 0 || uploading) && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {files.map((f) => <span key={f.id} className="flex max-w-[220px] items-center gap-1 rounded-md border border-border bg-muted px-2 py-1 text-xs">{f.mime.startsWith('image/') ? <ImageIcon className="h-3.5 w-3.5 shrink-0" /> : <FileText className="h-3.5 w-3.5 shrink-0" />}<span className="truncate">{f.filename}</span><button type="button" aria-label={`Remove ${f.filename}`} onClick={() => setFiles(files.filter((x) => x.id !== f.id))} className="rounded hover:text-danger"><X className="h-3 w-3" /></button></span>)}
          {uploading && <span className="animate-pulse rounded-md border border-dashed border-border px-2 py-1 text-xs text-subtle">Uploading…</span>}
        </div>
      )}
      <div className="flex items-end gap-2">
        <input ref={input} type="file" multiple className="hidden" accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.mp4,.webm,.mp3,.m4a,.wav,.ogg" onChange={(e) => { const l = e.target.files; if (l) void addFiles(l); e.target.value = ''; }} />
        <Button type="button" variant="ghost" size="icon" aria-label="Attach documents or images" title="Attach documents or images" disabled={uploading} onClick={() => input.current?.click()}><Paperclip className="h-4 w-4" /></Button>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} placeholder="Write a message…" aria-label="Message"
          onPaste={(e) => { const imgs = Array.from(e.clipboardData.files); if (imgs.length) { e.preventDefault(); void addFiles(imgs); } }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
          className="max-h-32 min-h-[38px] flex-1 resize-none rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary" />
        <Button type="submit" disabled={(!text.trim() && !files.length) || uploading} loading={sending}>Send</Button>
      </div>
      <p className="mt-1 hidden text-[11px] text-subtle md:block">Enter to send · Shift+Enter for a new line · drop or paste files to attach</p>
    </form>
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
