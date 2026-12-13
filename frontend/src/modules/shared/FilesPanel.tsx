import { ReactNode, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Upload, Trash2, FileText } from 'lucide-react';
import { DocumentTile, fileSize } from './DocumentTile';
import { FilePreview, PreviewTarget } from './FilePreview';
import { api, get, del, download } from '@/lib/api';
import { Button, EmptyState, Spinner } from '@/components/ui';
import { fmtDate } from '@/lib/utils';

interface FileRow { id: number; filename: string; mime: string; sizeBytes: number; createdAt: string; uploadedBy?: { name: string } | null }

export function FilesPanel({ entityType, entityId, readOnly, leading, actions }: { entityType: string; entityId: number; readOnly?: boolean; leading?: (preview: (t: PreviewTarget) => void) => ReactNode; actions?: (f: FileRow) => ReactNode }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const key = ['files', entityType, entityId];
  const files = useQuery({ queryKey: key, queryFn: () => get<{ data: FileRow[] }>('/files', { entityType, entityId }) });
  async function upload(list: FileList | null) {
    if (!list?.length) return;
    const fd = new FormData();
    fd.set('entityType', entityType);
    fd.set('entityId', String(entityId));
    Array.from(list).forEach((f) => fd.append('files', f));
    setBusy(true);
    try { await api('/files', { method: 'POST', body: fd }); toast.success('Uploaded'); qc.invalidateQueries({ queryKey: key }); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); if (input.current) input.current.value = ''; }
  }
  return (
    <div>
      <FilePreview target={preview} onClose={() => setPreview(null)} />
      {!readOnly && <div className="mb-3"><input ref={input} type="file" multiple className="sr-only" id={`up-${entityType}-${entityId}`} onChange={(e) => upload(e.target.files)} /><Button variant="outline" size="sm" loading={busy} onClick={() => input.current?.click()}><Upload className="h-4 w-4" />Upload files</Button></div>}
      {(leading || files.isLoading || files.data?.data.length) ? (
        <div className="space-y-2">
          {leading?.(setPreview)}
          {files.isLoading ? <Spinner /> : files.data?.data.map((f) => (
            <DocumentTile key={f.id} name={f.filename} filename={f.filename} mime={f.mime}
              meta={[fileSize(f.sizeBytes), fmtDate(f.createdAt), f.uploadedBy?.name].filter(Boolean).join(' · ')}
              onPreview={() => setPreview({ title: f.filename, path: `/files/${f.id}/download`, query: { inline: 1 }, mime: f.mime })}
              onDownload={() => download(`/files/${f.id}/download`).catch((e) => toast.error((e as Error).message))}
              extra={!readOnly || actions ? <span className="flex">{actions?.(f)}{!readOnly && <button type="button" aria-label={`Delete ${f.filename}`} title="Delete" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-subtle transition-colors hover:bg-danger/10 hover:text-danger" onClick={async () => { await del(`/files/${f.id}`); qc.invalidateQueries({ queryKey: key }); }}><Trash2 className="h-4 w-4" /></button>}</span> : undefined} />
          ))}
        </div>
      ) : <EmptyState title="No files" icon={<FileText className="h-6 w-6" />} />}
    </div>
  );
}

/** Authenticated image/video preview (blob URL), used in approval and content views. */
export function AuthedMedia({ fileId, mime, className }: { fileId: number; mime: string; className?: string }) {
  const q = useQuery({ queryKey: ['media', fileId], staleTime: 600_000, queryFn: async () => URL.createObjectURL(await (await api<Response>(`/files/${fileId}/download`, { query: { inline: 1 }, raw: true })).blob()) });
  if (!q.data) return <div className={className} aria-busy="true" />;
  return mime.startsWith('video/') ? <video src={q.data} controls className={className} /> : mime.startsWith('image/') ? <img src={q.data} alt="" className={className} /> : <a href={q.data} target="_blank" rel="noopener noreferrer" className="text-primary underline">Open file</a>;
}
