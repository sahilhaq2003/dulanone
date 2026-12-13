/**
 * Documents assigned to individual users. Super admins upload, assign and
 * reassign them; every other user sees only the documents assigned to them.
 */
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2, Upload, UserPlus, FileText } from 'lucide-react';
import { api, get, post, del, download } from '@/lib/api';
import { Button, EmptyState, Field, Modal, Spinner } from '@/components/ui';
import { RefSelect } from '@/modules/resources/ResourceForm';
import { DocumentTile, fileSize } from './DocumentTile';
import { FilePreview, PreviewTarget } from './FilePreview';
import { fmtDate } from '@/lib/utils';

export const USER_DOCUMENT = 'user_document';

interface UserDoc { id: number; entityId: number | null; filename: string; mime: string; sizeBytes: number; createdAt: string; uploadedBy?: { name: string } | null; assignedTo?: { id: number; name: string; email: string } | null }

/** Uploads files as documents assigned to one user. */
export async function uploadUserDocuments(userId: number, files: File[] | FileList) {
  const list = Array.from(files);
  if (!list.length) return;
  const fd = new FormData();
  fd.set('entityType', USER_DOCUMENT);
  fd.set('entityId', String(userId));
  list.forEach((f) => fd.append('files', f));
  await api('/files', { method: 'POST', body: fd });
}

/** Modal to pick the user a document is assigned to. */
export function AssignDocumentModal({ fileId, filename, onClose, onDone }: { fileId: number | null; filename?: string; onClose: () => void; onDone?: () => void }) {
  const [userId, setUserId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (!fileId || !userId) return;
    setBusy(true);
    try { await post(`/files/${fileId}/assign`, { userId }); toast.success('Document assigned'); setUserId(null); onDone?.(); onClose(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }
  return (
    <Modal open={!!fileId} onOpenChange={(o) => !o && onClose()} title={`Assign ${filename ?? 'document'}`} footer={<Button loading={busy} disabled={!userId} onClick={submit}>Assign</Button>}>
      <Field label="Assign to"><RefSelect resource="users" value={userId} onChange={setUserId} /></Field>
    </Modal>
  );
}

/**
 * List of assigned documents. `userId` limits it to one user (and uploads go to that user);
 * without it, super admins see every assignment and pick the user when uploading.
 */
export function UserDocumentsPanel({ userId, isAdmin }: { userId?: number; isAdmin: boolean }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [filterUser, setFilterUser] = useState<number | null>(null);
  const [uploadUser, setUploadUser] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [assigning, setAssigning] = useState<UserDoc | null>(null);
  const shownUser = userId ?? filterUser ?? undefined;
  const key = ['user-documents', shownUser ?? 'all'];
  const docs = useQuery({ queryKey: key, queryFn: () => get<{ data: UserDoc[] }>('/files/user-documents', { userId: shownUser }) });
  const refresh = () => qc.invalidateQueries({ queryKey: ['user-documents'] });
  const target = userId ?? uploadUser;

  async function upload(list: FileList | null) {
    if (!list?.length || !target) return;
    setBusy(true);
    try { await uploadUserDocuments(target, list); toast.success('Document assigned'); refresh(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); if (input.current) input.current.value = ''; }
  }

  return (
    <div className="space-y-3">
      <FilePreview target={preview} onClose={() => setPreview(null)} />
      <AssignDocumentModal fileId={assigning?.id ?? null} filename={assigning?.filename} onClose={() => setAssigning(null)} onDone={refresh} />
      {isAdmin && (
        <div className="flex flex-wrap items-end gap-3">
          {!userId && <Field label="Show documents for"><RefSelect resource="users" value={filterUser} onChange={setFilterUser} placeholder="All users" /></Field>}
          {!userId && <Field label="Assign new document to"><RefSelect resource="users" value={uploadUser} onChange={setUploadUser} /></Field>}
          <input ref={input} type="file" multiple className="sr-only" onChange={(e) => upload(e.target.files)} />
          <Button variant="outline" size="sm" loading={busy} disabled={!target} onClick={() => input.current?.click()}><Upload className="h-4 w-4" />Upload and assign</Button>
        </div>
      )}
      {docs.isLoading ? <Spinner /> : docs.data?.data.length ? (
        <div className="space-y-2">
          {docs.data.data.map((f) => (
            <DocumentTile key={f.id} name={f.filename} filename={f.filename} mime={f.mime}
              meta={[isAdmin && !userId && f.assignedTo ? `Assigned to ${f.assignedTo.name}` : null, fileSize(f.sizeBytes), fmtDate(f.createdAt), f.uploadedBy?.name].filter(Boolean).join(' · ')}
              onPreview={() => setPreview({ title: f.filename, path: `/files/${f.id}/download`, query: { inline: 1 }, mime: f.mime })}
              onDownload={() => download(`/files/${f.id}/download`).catch((e) => toast.error((e as Error).message))}
              extra={isAdmin ? <span className="flex">
                <button type="button" aria-label={`Reassign ${f.filename}`} title="Reassign" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-subtle transition-colors hover:bg-muted hover:text-fg" onClick={() => setAssigning(f)}><UserPlus className="h-4 w-4" /></button>
                <button type="button" aria-label={`Delete ${f.filename}`} title="Delete" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-subtle transition-colors hover:bg-danger/10 hover:text-danger" onClick={async () => { try { await del(`/files/${f.id}`); refresh(); } catch (e) { toast.error((e as Error).message); } }}><Trash2 className="h-4 w-4" /></button>
              </span> : undefined} />
          ))}
        </div>
      ) : <EmptyState icon={<FileText className="h-6 w-6" />} title={isAdmin ? 'No assigned documents' : 'No documents assigned to you yet'} />}
    </div>
  );
}
