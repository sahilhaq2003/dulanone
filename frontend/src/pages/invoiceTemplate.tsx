/**
 * Invoice template editor (System Settings → Invoice template).
 *
 * A WYSIWYG A4 canvas: the page shows real invoice data and is edited directly.
 * Drag to move, use the handles to resize, double-click text to type on the page.
 * The PDF is drawn by the API from the same template (backend/src/modules/finance/pdf.ts).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowUp, Bold, Braces, Copy, Download, Eye, Grid3x3, Image as ImageIcon, Italic, Lock, Magnet, Minus,
  Redo2, RotateCcw, Save, Square, Table2, Trash2, Type, Undo2, Unlock, Upload, Calculator, ZoomIn, ZoomOut, Maximize2, Pin, Layers, MousePointer2, FileText,
} from 'lucide-react';
import {
  PAGE, INVOICE_FIELDS, InvoiceTemplate, TemplateBlock, InvoiceRenderContext, ItemsBlock, TotalsBlock, TextBlock,
  fillTemplateText, fieldHasValue, isBelowTable, itemsColumns, itemsHeaderHeight, itemsRowMinHeight, itemsRowPadding, defaultTemplateWithLogo, templateLogo, totalsRows, totalsRowHeight, ITEMS_CELL_PAD, TEMPLATE_FONTS,
} from '@dulan/domain';
import { api, get, post, put, del } from '@/lib/api';
import { Button, ErrorState, Skeleton, Select } from '@/components/ui';
import { cn } from '@/lib/utils';

/* ------------------------------------------------------------------ helpers */

const CSS_FONT: Record<InvoiceTemplate['font'], string> = { Helvetica: 'Helvetica, Arial, "Liberation Sans", sans-serif', Times: '"Times New Roman", Times, "Liberation Serif", serif', Courier: '"Courier New", Courier, "Liberation Mono", monospace' };
/** pdfkit line heights for the standard fonts ((ascender − descender + gap) / 1000). */
const FONT_LH: Record<InvoiceTemplate['font'], number> = { Helvetica: 1.156, Times: 1.116, Courier: 1.055 };
const uid = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const round = (n: number) => Math.round(n * 2) / 2;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const TYPE_LABEL: Record<TemplateBlock['type'], string> = { text: 'Text', image: 'Image', rect: 'Shape', line: 'Line', items: 'Items table', totals: 'Totals' };
const TYPE_ICON: Record<TemplateBlock['type'], typeof Type> = { text: Type, image: ImageIcon, rect: Square, line: Minus, items: Table2, totals: Calculator };
const blockName = (b: TemplateBlock) => b.name || (b.type === 'text' ? (b.text.replace(/\{\{|\}\}/g, '').split('\n')[0]!.slice(0, 28) || 'Text') : TYPE_LABEL[b.type]);

/** Undo/redo. Rapid edits with the same key (typing in a field) become one step. */
function useHistory(initial: InvoiceTemplate) {
  const [h, setH] = useState({ past: [] as InvoiceTemplate[], present: initial, future: [] as InvoiceTemplate[] });
  const last = useRef<{ key: string; at: number } | null>(null);
  const set = useCallback((fn: (t: InvoiceTemplate) => InvoiceTemplate, opts: { commit?: boolean; key?: string } = {}) => {
    setH((s) => {
      const next = fn(s.present);
      if (next === s.present) return s;
      if (opts.commit === false) return { ...s, present: next };
      const now = Date.now();
      const coalesce = opts.key && last.current?.key === opts.key && now - last.current.at < 800;
      last.current = opts.key ? { key: opts.key, at: now } : null;
      return coalesce ? { ...s, present: next, future: [] } : { past: [...s.past.slice(-100), s.present], present: next, future: [] };
    });
  }, []);
  const checkpoint = useCallback(() => { last.current = null; setH((s) => ({ past: [...s.past.slice(-100), s.present], present: s.present, future: [] })); }, []);
  const undo = useCallback(() => setH((s) => (s.past.length ? { past: s.past.slice(0, -1), present: s.past[s.past.length - 1]!, future: [s.present, ...s.future] } : s)), []);
  const redo = useCallback(() => setH((s) => (s.future.length ? { past: [...s.past, s.present], present: s.future[0]!, future: s.future.slice(1) } : s)), []);
  const reset = useCallback((t: InvoiceTemplate) => setH({ past: [], present: t, future: [] }), []);
  return { template: h.present, canUndo: h.past.length > 0, canRedo: h.future.length > 0, set, checkpoint, undo, redo, reset };
}

function useAuthedImage(fileId: number | null) {
  return useQuery({
    queryKey: ['media', fileId], enabled: !!fileId, staleTime: 600_000,
    queryFn: async () => URL.createObjectURL(await (await api<Response>(`/files/${fileId}/download`, { query: { inline: 1 }, raw: true })).blob()),
  });
}

/* ------------------------------------------------------------------ block rendering (in points; the page layer is scaled) */

function TextContent({ b, t, ctx, raw }: { b: TextBlock; t: InvoiceTemplate; ctx: InvoiceRenderContext; raw: boolean }) {
  let text = raw ? b.text : fillTemplateText(b.text, ctx.fields);
  if (b.uppercase) text = text.toUpperCase();
  const pad = b.padding ?? 0;
  return (
    <div style={{ width: '100%', height: '100%', background: b.background ?? undefined, padding: pad, boxSizing: 'border-box' }}>
      <div style={{ fontSize: b.fontSize, lineHeight: FONT_LH[t.font], fontWeight: b.bold ? 700 : 400, fontStyle: b.italic ? 'italic' : 'normal', color: b.color, textAlign: b.align, letterSpacing: b.letterSpacing ?? 0, whiteSpace: 'pre-wrap', overflowWrap: 'break-word' }}>
        {raw ? text.split(/(\{\{[^}]+\}\})/g).map((part, i) => (/^\{\{/.test(part) ? <span key={i} style={{ background: 'rgba(83,105,220,.14)', color: '#3a4aa8', borderRadius: 2 }}>{part}</span> : part)) : text || ' '}
      </div>
    </div>
  );
}

function ImageContent({ b, onPick }: { b: Extract<TemplateBlock, { type: 'image' }>; onPick: () => void }) {
  const img = useAuthedImage(b.fileId);
  if (!b.fileId) {
    return (
      <div onDoubleClick={onPick} style={{ width: '100%', height: '100%', border: '1.5px dashed #9aa6c0', borderRadius: 4, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2, color: '#6b7891', fontSize: Math.max(6, Math.min(10, b.h / 6)), textAlign: 'center', background: 'rgba(83,105,220,.04)' }}>
        <ImageIcon style={{ width: Math.min(22, b.h / 3), height: Math.min(22, b.h / 3) }} />
        <span>{b.name === 'Company logo' ? 'Upload logo' : 'Upload image'}</span>
      </div>
    );
  }
  return img.data ? <img src={img.data} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: b.fit, display: 'block' }} /> : <div style={{ width: '100%', height: '100%', background: '#f1f3f8' }} />;
}

function ItemsContent({ b, ctx }: { b: ItemsBlock; ctx: InvoiceRenderContext }) {
  const cols = itemsColumns(b);
  const hh = itemsHeaderHeight(b);
  const cell = (align: 'left' | 'right', w: number): CSSProperties => ({ width: w, padding: `0 ${ITEMS_CELL_PAD}px`, boxSizing: 'border-box', textAlign: align, flexShrink: 0 });
  const rows = ctx.items.length ? ctx.items : [{ description: 'No items', quantity: '', unitPrice: '', amount: '' }];
  return (
    <div style={{ width: '100%', height: '100%', overflow: 'hidden', fontSize: b.fontSize, lineHeight: 1.16, position: 'relative' }}>
      <div style={{ display: 'flex', alignItems: 'center', height: hh, background: b.headerBg, color: b.headerColor, fontWeight: 700 }}>
        {cols.map((c) => <div key={c.key} style={cell(c.align, c.w)}>{c.key === 'amount' ? `${b.labels.amount} (${ctx.currency})` : b.labels[c.key]}</div>)}
      </div>
      {rows.map((it, i) => (
        <div key={i} style={{ display: 'flex', minHeight: itemsRowMinHeight(b), paddingTop: itemsRowPadding(b), paddingBottom: itemsRowPadding(b) - 1, boxSizing: 'border-box', borderBottom: `0.5px solid ${b.borderColor}`, background: b.stripe && i % 2 === 1 ? b.stripe : undefined, color: b.textColor }}>
          {cols.map((c) => <div key={c.key} style={{ ...cell(c.align, c.w), whiteSpace: 'pre-wrap' }}>{(it as Record<string, string>)[c.key]}</div>)}
        </div>
      ))}
      <div style={{ position: 'absolute', inset: 'auto 0 0 0', height: 18, background: 'linear-gradient(to bottom, rgba(255,255,255,0), rgba(255,255,255,.95))' }} />
    </div>
  );
}

function TotalsContent({ b, ctx, t }: { b: TotalsBlock; ctx: InvoiceRenderContext; t: InvoiceTemplate }) {
  const rh = totalsRowHeight(b);
  return (
    <div style={{ width: '100%', fontSize: b.fontSize, lineHeight: FONT_LH[t.font] }}>
      {totalsRows(b, ctx.totals, ctx.currency).map((r) => (
        <div key={r.key} style={{ display: 'flex', alignItems: 'center', height: rh, borderTop: r.key === 'total' ? `0.75px solid ${b.accent}` : undefined, background: r.highlight ? b.accent : undefined, color: r.highlight ? '#fff' : b.color, fontWeight: r.strong ? 700 : 400, boxSizing: 'border-box', margin: r.highlight ? '1px 0' : undefined }}>
          <div style={{ width: '55%', textAlign: 'right', paddingLeft: 6, boxSizing: 'border-box', whiteSpace: 'nowrap' }}>{r.label}</div>
          <div style={{ width: '45%', textAlign: 'right', paddingRight: 6, boxSizing: 'border-box', whiteSpace: 'nowrap' }}>{r.value}</div>
        </div>
      ))}
    </div>
  );
}

function BlockContent({ b, t, ctx, raw, onPickImage }: { b: TemplateBlock; t: InvoiceTemplate; ctx: InvoiceRenderContext; raw: boolean; onPickImage: () => void }) {
  switch (b.type) {
    case 'text': return <TextContent b={b} t={t} ctx={ctx} raw={raw} />;
    case 'image': return <ImageContent b={b} onPick={onPickImage} />;
    case 'rect': return <div style={{ width: '100%', height: '100%', background: b.fill ?? 'transparent', border: b.stroke && b.strokeWidth ? `${b.strokeWidth}px solid ${b.stroke}` : undefined, borderRadius: b.radius, boxSizing: 'border-box' }} />;
    case 'line': return <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><div style={b.w >= b.h ? { width: '100%', height: b.thickness, background: b.color } : { height: '100%', width: b.thickness, background: b.color }} /></div>;
    case 'items': return <ItemsContent b={b} ctx={ctx} />;
    case 'totals': return <TotalsContent b={b} ctx={ctx} t={t} />;
  }
}

/* ------------------------------------------------------------------ small form controls */

const PanelTitle = ({ children }: { children: ReactNode }) => <p className="mb-2 mt-4 text-[11px] font-semibold uppercase tracking-wide text-subtle first:mt-0">{children}</p>;
function Row({ label, children }: { label: string; children: ReactNode }) {
  return <label className="mb-2 grid grid-cols-[84px_1fr] items-center gap-2 text-xs"><span className="text-subtle">{label}</span><div className="min-w-0">{children}</div></label>;
}
const inputCls = 'h-8 w-full rounded-md border border-border bg-surface px-2 text-xs outline-none focus:border-primary focus:ring-1 focus:ring-primary';
function Num({ value, onChange, step = 1, min, max }: { value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  return <input type="number" className={inputCls} value={Number.isFinite(value) ? round(value) : ''} step={step} min={min} max={max} onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(min !== undefined ? Math.max(min, max !== undefined ? Math.min(max, v) : v) : v); }} />;
}
function ColorInput({ value, onChange, allowNone }: { value: string | null | undefined; onChange: (v: string | null) => void; allowNone?: boolean }) {
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);
  return (
    <div className="flex items-center gap-1.5">
      <input type="color" value={value ?? '#ffffff'} onChange={(e) => onChange(e.target.value)} className="h-8 w-9 shrink-0 cursor-pointer rounded border border-border bg-surface p-0.5" aria-label="Pick colour" />
      <input className={inputCls} value={text} placeholder={allowNone ? 'None' : '#000000'} onChange={(e) => { setText(e.target.value); if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) onChange(e.target.value); }} />
      {allowNone && value && <button type="button" onClick={() => onChange(null)} className="shrink-0 rounded px-1.5 text-[11px] text-subtle hover:bg-muted hover:text-fg" title="No colour">None</button>}
    </div>
  );
}
function Toggle({ on, onClick, title, children }: { on: boolean; onClick: () => void; title: string; children: ReactNode }) {
  return <button type="button" title={title} aria-pressed={on} onClick={onClick} className={cn('flex h-8 w-8 items-center justify-center rounded-md border text-xs transition-colors', on ? 'border-primary bg-primary/10 text-primary' : 'border-border text-subtle hover:bg-muted hover:text-fg')}>{children}</button>;
}
function Check({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <label className="mb-2 flex cursor-pointer items-center gap-2 text-xs"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-3.5 w-3.5 accent-[rgb(var(--primary))]" />{label}</label>;
}
function ToolBtn({ onClick, title, disabled, children, active }: { onClick: () => void; title: string; disabled?: boolean; children: ReactNode; active?: boolean }) {
  return <button type="button" onClick={onClick} disabled={disabled} title={title} aria-label={title} aria-pressed={active} className={cn('flex h-8 min-w-8 items-center justify-center gap-1 rounded-md px-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40', active ? 'bg-primary/10 text-primary' : 'text-subtle hover:bg-muted hover:text-fg')}>{children}</button>;
}

/* ------------------------------------------------------------------ editor */

type Drag =
  | { kind: 'move'; id: string; startX: number; startY: number; orig: { x: number; y: number }; moved: boolean }
  | { kind: 'resize'; id: string; handle: string; startX: number; startY: number; orig: { x: number; y: number; w: number; h: number }; moved: boolean };
type Guide = { axis: 'x' | 'y'; pos: number };
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
const HANDLE_CURSOR: Record<string, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };

export function InvoiceTemplateEditor() {
  const qc = useQueryClient();
  const tq = useQuery({ queryKey: ['invoice-template'], queryFn: () => get<{ data: InvoiceTemplate; isDefault: boolean; default: InvoiceTemplate }>('/admin/invoice-template') });
  const [invoiceQ, setInvoiceQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  useEffect(() => { const h = setTimeout(() => setDebouncedQ(invoiceQ.trim()), 300); return () => clearTimeout(h); }, [invoiceQ]);
  const invoices = useQuery({ queryKey: ['invoice-template', 'invoices', debouncedQ], queryFn: () => get<{ data: { id: number; number: string; client: string; items: number }[] }>('/admin/invoice-template/invoices', { q: debouncedQ || undefined }), placeholderData: (prev) => prev });
  const [invoiceId, setInvoiceId] = useState<number | null>(null);
  const cq = useQuery({ queryKey: ['invoice-template', 'context', invoiceId], queryFn: () => get<{ data: InvoiceRenderContext }>('/admin/invoice-template/context', { invoiceId: invoiceId ?? undefined }) });

  if (tq.isError) return <ErrorState error={tq.error} retry={() => tq.refetch()} />;
  if (!tq.data || !cq.data) return <div className="grid gap-3 lg:grid-cols-[230px_1fr_290px]"><Skeleton className="h-[640px]" /><Skeleton className="h-[640px]" /><Skeleton className="h-[640px]" /></div>;
  return <Editor initial={tq.data.data} isDefault={tq.data.isDefault} defaults={tq.data.default} ctx={cq.data.data} invoices={invoices.data?.data ?? []} invoiceQ={invoiceQ} setInvoiceQ={setInvoiceQ} invoiceId={invoiceId} setInvoiceId={setInvoiceId} onSaved={() => qc.invalidateQueries({ queryKey: ['invoice-template'] })} />;
}

function Editor({ initial, isDefault, defaults, ctx, invoices, invoiceQ, setInvoiceQ, invoiceId, setInvoiceId, onSaved }: {
  initial: InvoiceTemplate; isDefault: boolean; defaults: InvoiceTemplate; ctx: InvoiceRenderContext; invoices: { id: number; number: string; client: string; items: number }[];
  invoiceQ: string; setInvoiceQ: (q: string) => void;
  invoiceId: number | null; setInvoiceId: (id: number | null) => void; onSaved: () => void;
}) {
  const hist = useHistory(initial);
  const t = hist.template;
  const [savedJson, setSavedJson] = useState(() => JSON.stringify(initial));
  const [usingDefault, setUsingDefault] = useState(isDefault);
  const dirty = JSON.stringify(t) !== savedJson;
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [autoFit, setAutoFit] = useState(true);
  const [showGrid, setShowGrid] = useState(false);
  const [snap, setSnap] = useState(true);
  const [raw, setRaw] = useState(false);
  const [pdfMode, setPdfMode] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const drag = useRef<Drag | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<string | null>(null);

  const sel = t.blocks.find((b) => b.id === selected) ?? null;
  const items = t.blocks.find((b): b is ItemsBlock => b.type === 'items')!;

  // ---- fit page to the available width
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !autoFit) return;
    const fit = () => setZoom(Math.max(0.4, Math.min(1.5, (el.clientWidth - 64) / PAGE.width)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [autoFit]);

  // ---- live PDF preview: the API renders the unsaved template with the chosen invoice (exactly what clients receive)
  useEffect(() => {
    if (!pdfMode) return;
    let cancelled = false;
    let url: string | null = null;
    const h = setTimeout(async () => {
      setPdfBusy(true);
      try {
        const res = await api<Response>('/admin/invoice-template/preview', { method: 'POST', body: { template: t, invoiceId }, raw: true });
        url = URL.createObjectURL(await res.blob());
        if (!cancelled) { setPdfUrl((old) => { if (old) URL.revokeObjectURL(old); return url; }); setPdfError(null); }
      } catch (e) { if (!cancelled) setPdfError((e as Error).message); }
      finally { if (!cancelled) setPdfBusy(false); }
    }, 600);
    return () => { cancelled = true; clearTimeout(h); };
  }, [pdfMode, t, invoiceId]);
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl); }, [pdfUrl]);

  // ---- warn before leaving with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const update = useCallback((id: string, patch: Partial<TemplateBlock>, opts: { commit?: boolean; key?: string } = {}) => {
    hist.set((tt) => ({ ...tt, blocks: tt.blocks.map((b) => (b.id === id ? ({ ...b, ...patch } as TemplateBlock) : b)) }), opts);
  }, [hist]);
  const updateSel = (patch: Record<string, unknown>, key?: string) => sel && update(sel.id, patch as Partial<TemplateBlock>, { key: key ? `${sel.id}:${key}` : undefined });

  const addBlock = (b: TemplateBlock) => { hist.set((tt) => ({ ...tt, blocks: [...tt.blocks, b] })); setSelected(b.id); };
  const removeBlock = (id: string) => {
    const b = t.blocks.find((x) => x.id === id);
    if (!b) return;
    if (b.type === 'items') { toast.error('The items table is required. You can move, resize or restyle it.'); return; }
    hist.set((tt) => ({ ...tt, blocks: tt.blocks.filter((x) => x.id !== id) }));
    setSelected(null); setEditing(null);
  };
  const duplicate = (id: string) => {
    const b = t.blocks.find((x) => x.id === id);
    if (!b || b.type === 'items' || b.type === 'totals') return;
    addBlock({ ...clone(b), id: uid(), x: b.x + 12, y: b.y + 12, name: b.name ? `${b.name} copy` : undefined, locked: false });
  };
  const reorder = (id: string, dir: 'front' | 'back' | 'up' | 'down') => hist.set((tt) => {
    const i = tt.blocks.findIndex((b) => b.id === id);
    if (i < 0) return tt;
    const arr = [...tt.blocks];
    const [b] = arr.splice(i, 1);
    const j = dir === 'front' ? arr.length : dir === 'back' ? 0 : dir === 'up' ? Math.min(arr.length, i + 1) : Math.max(0, i - 1);
    arr.splice(j, 0, b!);
    return { ...tt, blocks: arr };
  });

  // ---- new blocks, placed in view
  const center = () => {
    const el = scroller.current;
    const y = el ? (el.scrollTop + el.clientHeight / 2 - 32) / zoom : 300;
    return { x: PAGE.width / 2, y: Math.max(PAGE.margin, Math.min(PAGE.height - 80, y)) };
  };
  const addText = (text = 'Double-click to edit text', opts: Partial<TextBlock> = {}) => { const c = center(); addBlock({ id: uid(), type: 'text', x: round(c.x - 110), y: round(c.y - 10), w: 220, h: 20, text, fontSize: 10, color: '#1c2b42', align: 'left', ...opts }); };
  const addImage = (logo = false) => { const c = center(); const b: TemplateBlock = { id: uid(), type: 'image', name: logo ? 'Company logo' : undefined, x: round(c.x - 40), y: round(c.y - 40), w: 80, h: 80, fileId: null, fit: 'contain' }; addBlock(b); uploadTarget.current = b.id; setTimeout(() => fileInput.current?.click(), 50); };
  const addRect = () => { const c = center(); addBlock({ id: uid(), type: 'rect', x: round(c.x - 80), y: round(c.y - 30), w: 160, h: 60, fill: '#eef1f7', stroke: null, strokeWidth: 0, radius: 4 }); };
  const addLine = () => { const c = center(); addBlock({ id: uid(), type: 'line', x: PAGE.margin, y: round(c.y), w: PAGE.width - PAGE.margin * 2, h: 4, color: '#e4e9f1', thickness: 1 }); };
  const addTotals = () => { const d = defaults.blocks.find((b) => b.type === 'totals')!; addBlock({ ...clone(d), id: uid(), y: items.y + items.h + 12 }); };
  const addField = (key: string) => {
    if (sel?.type === 'text') { updateSel({ text: `${sel.text}${sel.text && !sel.text.endsWith('\n') ? ' ' : ''}{{${key}}}` }); return; }
    addText(`{{${key}}}`);
  };

  // ---- uploads (logo / images)
  async function uploadImage(file: File) {
    const id = uploadTarget.current ?? sel?.id;
    if (!id) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) { toast.error('Use a PNG or JPEG image.'); return; }
    if (file.size > 5 * 1024 * 1024) { toast.error('Use an image smaller than 5 MB.'); return; }
    const fd = new FormData();
    fd.append('entityType', 'invoice_template');
    fd.append('files', file);
    setUploading(true);
    try {
      const r = await post<{ data: { id: number }[] }>('/files', fd);
      update(id, { fileId: r.data[0]!.id } as Partial<TemplateBlock>);
      toast.success('Image added');
    } catch (e) { toast.error((e as Error).message); }
    finally { setUploading(false); uploadTarget.current = null; }
  }
  const pickImage = (id: string) => { uploadTarget.current = id; fileInput.current?.click(); };

  // ---- pointer: move / resize with snapping and guides
  const snapTargets = useCallback((exclude: string) => {
    const xs = [PAGE.margin, PAGE.width / 2, PAGE.width - PAGE.margin, 0, PAGE.width];
    const ys = [PAGE.margin, PAGE.height / 2, PAGE.height - PAGE.margin];
    for (const b of t.blocks) if (b.id !== exclude) { xs.push(b.x, b.x + b.w / 2, b.x + b.w); ys.push(b.y, b.y + b.h / 2, b.y + b.h); }
    return { xs, ys };
  }, [t.blocks]);

  function startMove(e: React.PointerEvent, b: TemplateBlock) {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelected(b.id);
    if (editing === b.id) return;
    if (editing) setEditing(null);
    if (b.locked) return;
    drag.current = { kind: 'move', id: b.id, startX: e.clientX, startY: e.clientY, orig: { x: b.x, y: b.y }, moved: false };
  }
  function startResize(e: React.PointerEvent, b: TemplateBlock, handle: string) {
    e.stopPropagation(); e.preventDefault();
    drag.current = { kind: 'resize', id: b.id, handle, startX: e.clientX, startY: e.clientY, orig: { x: b.x, y: b.y, w: b.w, h: b.h }, moved: false };
  }

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const dx = (e.clientX - d.startX) / zoom, dy = (e.clientY - d.startY) / zoom;
      if (!d.moved) { if (Math.abs(dx) + Math.abs(dy) < 1.5 / zoom) return; d.moved = true; hist.checkpoint(); }
      const b = t.blocks.find((x) => x.id === d.id);
      if (!b) return;
      const useSnap = snap && !e.altKey;
      const thr = 5 / zoom;
      const { xs, ys } = snapTargets(d.id);
      const g: Guide[] = [];
      if (d.kind === 'move') {
        let x = d.orig.x + dx, y = d.orig.y + dy;
        if (useSnap) {
          const bestX = [0, b.w / 2, b.w].flatMap((off) => xs.map((tx) => ({ d: tx - (x + off), tx }))).sort((a, c) => Math.abs(a.d) - Math.abs(c.d))[0];
          if (bestX && Math.abs(bestX.d) < thr) { x += bestX.d; g.push({ axis: 'x', pos: bestX.tx }); } else x = Math.round(x);
          const bestY = [0, b.h / 2, b.h].flatMap((off) => ys.map((ty) => ({ d: ty - (y + off), ty }))).sort((a, c) => Math.abs(a.d) - Math.abs(c.d))[0];
          if (bestY && Math.abs(bestY.d) < thr) { y += bestY.d; g.push({ axis: 'y', pos: bestY.ty }); } else y = Math.round(y);
        }
        if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) y = d.orig.y; else x = d.orig.x; }
        update(d.id, { x: round(x), y: round(y) }, { commit: false });
      } else {
        let { x, y, w, h } = d.orig;
        const minW = b.type === 'line' ? 4 : 12, minH = b.type === 'line' ? 1 : 8;
        const snapV = (v: number, list: number[], axis: 'x' | 'y') => { if (!useSnap) return v; const best = list.map((tv) => ({ dd: tv - v, tv })).sort((a, c) => Math.abs(a.dd) - Math.abs(c.dd))[0]; if (best && Math.abs(best.dd) < thr) { g.push({ axis, pos: best.tv }); return best.tv; } return Math.round(v); };
        if (d.handle.includes('e')) w = Math.max(minW, snapV(x + w + dx, xs, 'x') - x);
        if (d.handle.includes('s')) h = Math.max(minH, snapV(y + h + dy, ys, 'y') - y);
        if (d.handle.includes('w')) { const nx = Math.min(x + w - minW, snapV(x + dx, xs, 'x')); w = x + w - nx; x = nx; }
        if (d.handle.includes('n')) { const ny = Math.min(y + h - minH, snapV(y + dy, ys, 'y')); h = y + h - ny; y = ny; }
        update(d.id, { x: round(x), y: round(y), w: round(w), h: round(h) }, { commit: false });
      }
      setGuides(g);
    };
    const onUp = () => { drag.current = null; setGuides([]); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onUp); };
  }, [zoom, t.blocks, snap, snapTargets, update, hist]);

  // ---- keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); return; }
      if (typing) return;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) hist.redo(); else hist.undo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); hist.redo(); return; }
      if (!sel) return;
      if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicate(sel.id); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeBlock(sel.id); return; }
      if (e.key === 'Escape') { setSelected(null); return; }
      if (e.key === 'Enter' && sel.type === 'text') { e.preventDefault(); setEditing(sel.id); return; }
      const step = e.shiftKey ? 10 : 1;
      const mv: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (mv[e.key] && !sel.locked) { e.preventDefault(); update(sel.id, { x: sel.x + mv[e.key]![0], y: sel.y + mv[e.key]![1] }, { key: `${sel.id}:nudge` }); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---- save / reset / test PDF
  async function save() {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      const r = await put<{ data: InvoiceTemplate }>('/admin/invoice-template', { template: t });
      setSavedJson(JSON.stringify(r.data)); setUsingDefault(false);
      toast.success('Invoice template saved. New and existing invoice PDFs now use it.');
      onSaved();
    } catch (e) { toast.error((e as Error).message); }
    finally { setSaving(false); }
  }
  async function resetToDefault() {
    if (!window.confirm('Replace the current design with the built-in default template? You can undo this until you save.')) return;
    // Keep the uploaded logo.
    const logo = templateLogo(t);
    hist.set(() => clone(logo ? defaultTemplateWithLogo(logo) : defaults));
    setSelected(null);
    toast.message('Default template loaded. Save to apply it.');
  }
  async function revertSaved() {
    if (usingDefault) { await del('/admin/invoice-template'); }
    hist.reset(JSON.parse(savedJson)); setSelected(null);
  }
  async function testPdf() {
    try {
      const res = await api<Response>('/admin/invoice-template/preview', { method: 'POST', body: { template: t, invoiceId }, raw: true });
      const url = URL.createObjectURL(await res.blob());
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { toast.error((e as Error).message === 'Download failed.' ? 'The PDF could not be created. Check the template for errors.' : (e as Error).message); }
  }

  const setZoomManual = (z: number) => { setAutoFit(false); setZoom(Math.max(0.3, Math.min(2.5, z))); };
  const fieldGroups = useMemo(() => [...new Set(INVOICE_FIELDS.map((f) => f.group))], []);
  const tableBottom = items.y + items.h;
  const pageStyle: CSSProperties = { width: PAGE.width, height: PAGE.height, transform: `scale(${zoom})`, transformOrigin: '0 0', fontFamily: CSS_FONT[t.font], position: 'absolute', left: 0, top: 0 };
  const gridBg = showGrid ? { backgroundImage: 'linear-gradient(to right, rgba(83,105,220,.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(83,105,220,.08) 1px, transparent 1px)', backgroundSize: '10px 10px' } : {};

  return (
    <div className="flex flex-col gap-3">
      <input ref={fileInput} type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadImage(f); }} />

      {/* ------------------------------------------------ toolbar */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border bg-surface px-2 py-1.5 shadow-sm">
        <ToolBtn onClick={hist.undo} disabled={!hist.canUndo} title="Undo (Ctrl+Z)"><Undo2 className="h-4 w-4" /></ToolBtn>
        <ToolBtn onClick={hist.redo} disabled={!hist.canRedo} title="Redo (Ctrl+Shift+Z)"><Redo2 className="h-4 w-4" /></ToolBtn>
        <span className="mx-1 h-5 w-px bg-border" />
        <ToolBtn onClick={() => setZoomManual(zoom - 0.1)} title="Zoom out"><ZoomOut className="h-4 w-4" /></ToolBtn>
        <button type="button" onClick={() => setZoomManual(1)} className="w-12 rounded-md py-1 text-center text-xs font-medium tabular text-subtle hover:bg-muted" title="Actual size">{Math.round(zoom * 100)}%</button>
        <ToolBtn onClick={() => setZoomManual(zoom + 0.1)} title="Zoom in"><ZoomIn className="h-4 w-4" /></ToolBtn>
        <ToolBtn onClick={() => setAutoFit(true)} active={autoFit} title="Fit to width"><Maximize2 className="h-4 w-4" /></ToolBtn>
        <span className="mx-1 h-5 w-px bg-border" />
        <ToolBtn onClick={() => setShowGrid((v) => !v)} active={showGrid} title="Show grid"><Grid3x3 className="h-4 w-4" /></ToolBtn>
        <ToolBtn onClick={() => setSnap((v) => !v)} active={snap} title="Snap to guides (hold Alt to move freely)"><Magnet className="h-4 w-4" /></ToolBtn>
        <ToolBtn onClick={() => setRaw((v) => !v)} active={raw} title="Show field names instead of data"><Braces className="h-4 w-4" /><span className="hidden xl:inline">Fields</span></ToolBtn>
        <ToolBtn onClick={() => setPdfMode((v) => !v)} active={pdfMode} title="Show the real PDF (page breaks, growing text) next to the design"><FileText className="h-4 w-4" /><span className="hidden xl:inline">Live PDF</span></ToolBtn>
        <span className="mx-1 h-5 w-px bg-border" />
        <label className="flex items-center gap-1.5 text-xs text-subtle"><Eye className="h-4 w-4" aria-hidden /><span className="hidden lg:inline">Preview with</span>
          <input className={cn(inputCls, 'w-32')} placeholder="Find invoice no." value={invoiceQ} onChange={(e) => setInvoiceQ(e.target.value)} aria-label="Find an invoice to preview with" />
          <Select className={cn(inputCls, 'w-48')} value={invoiceId ?? ''} onChange={(e) => setInvoiceId(e.target.value ? Number(e.target.value) : null)} aria-label="Preview data">
            <option value="">Sample invoice</option>
            {invoiceId && !invoices.some((i) => i.id === invoiceId) && <option value={invoiceId}>{ctx.fields['invoice.number'] || `Invoice #${invoiceId}`}</option>}
            {invoices.map((i) => <option key={i.id} value={i.id}>{i.number} · {i.client} ({i.items} items)</option>)}
          </Select>
        </label>
        <div className="ml-auto flex items-center gap-1.5">
          {dirty ? <span className="hidden items-center gap-1.5 text-xs text-warning sm:flex"><span className="h-1.5 w-1.5 rounded-full bg-warning" />Unsaved changes</span> : <span className="hidden text-xs text-subtle sm:inline">{usingDefault ? 'Using the default template' : 'All changes saved'}</span>}
          <Button variant="ghost" size="sm" onClick={resetToDefault} title="Load the built-in design"><RotateCcw className="h-4 w-4" aria-hidden /><span className="hidden lg:inline">Default</span></Button>
          {dirty && <Button variant="ghost" size="sm" onClick={revertSaved}>Discard</Button>}
          <Button variant="outline" size="sm" onClick={testPdf}><Download className="h-4 w-4" aria-hidden />Test PDF</Button>
          <Button size="sm" onClick={save} loading={saving} disabled={!dirty}><Save className="h-4 w-4" aria-hidden />Save</Button>
        </div>
      </div>

      <div className={cn('grid gap-3', pdfMode ? 'lg:grid-cols-[220px_minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)_minmax(0,1fr)_290px]' : 'lg:grid-cols-[220px_minmax(0,1fr)_290px]')}>
        {/* ------------------------------------------------ left: add + layers */}
        <aside className="scrollbar-thin flex max-h-[calc(100vh-15rem)] flex-col overflow-y-auto rounded-xl border border-border bg-surface p-3">
          <PanelTitle>Add to page</PanelTitle>
          <div className="grid grid-cols-2 gap-1.5">
            {([
              ['Text', Type, () => addText()], ['Heading', Type, () => addText('Heading', { fontSize: 16, bold: true, color: '#111d34', h: 22 })],
              ['Logo', ImageIcon, () => addImage(true)], ['Image', ImageIcon, () => addImage(false)],
              ['Shape', Square, addRect], ['Line', Minus, addLine],
            ] as const).map(([label, Icon, fn]) => (
              <button key={label} type="button" onClick={fn} className="flex flex-col items-center gap-1 rounded-lg border border-border px-2 py-2.5 text-xs font-medium transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:bg-primary/5 hover:text-primary"><Icon className="h-4 w-4" aria-hidden />{label}</button>
            ))}
            {!t.blocks.some((b) => b.type === 'totals') && <button type="button" onClick={addTotals} className="col-span-2 flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-primary/50 px-2 py-2 text-xs font-medium text-primary hover:bg-primary/5"><Calculator className="h-4 w-4" />Add totals</button>}
          </div>

          <PanelTitle>Insert field</PanelTitle>
          <p className="mb-2 text-[11px] leading-snug text-subtle">{sel?.type === 'text' ? 'Click a field to add it to the selected text.' : 'Click a field to place it on the page.'} Lines whose fields are empty are hidden automatically.</p>
          <div className="space-y-2">
            {fieldGroups.map((g) => (
              <details key={g} className="group rounded-md border border-border" open={g === 'Company'}>
                <summary className="cursor-pointer select-none px-2 py-1.5 text-xs font-medium marker:text-subtle">{g}</summary>
                <div className="flex flex-wrap gap-1 px-2 pb-2">
                  {INVOICE_FIELDS.filter((f) => f.group === g).map((f) => <button key={f.key} type="button" onClick={() => addField(f.key)} title={`{{${f.key}}}`} className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary hover:text-white">{f.label}</button>)}
                </div>
              </details>
            ))}
          </div>

          <PanelTitle><span className="flex items-center gap-1"><Layers className="h-3 w-3" />Layers</span></PanelTitle>
          <ul className="space-y-0.5">
            {[...t.blocks].reverse().map((b) => {
              const Icon = TYPE_ICON[b.type];
              return (
                <li key={b.id}>
                  <div onClick={() => setSelected(b.id)} className={cn('group flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs', selected === b.id ? 'bg-primary/10 text-primary' : 'hover:bg-muted')}>
                    <Icon className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{blockName(b)}</span>
                    {b.pinned && <Pin className="h-3 w-3 shrink-0 opacity-60" aria-label="Pinned" />}
                    <button type="button" onClick={(e) => { e.stopPropagation(); update(b.id, { locked: !b.locked }); }} className={cn('rounded p-0.5', b.locked ? 'opacity-100' : 'opacity-0 group-hover:opacity-60 hover:!opacity-100')} title={b.locked ? 'Unlock' : 'Lock'}>{b.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </aside>

        {/* ------------------------------------------------ canvas */}
        <div ref={scroller} className="scrollbar-thin relative max-h-[calc(100vh-15rem)] min-h-[520px] overflow-auto rounded-xl border border-border bg-[repeating-conic-gradient(rgb(var(--muted))_0%_25%,transparent_0%_50%)] bg-[length:16px_16px]" onPointerDown={() => { setSelected(null); setEditing(null); }}>
          <div className="mx-auto my-8" style={{ width: PAGE.width * zoom, height: PAGE.height * zoom, position: 'relative' }}>
            {/* page */}
            <div className="shadow-[0_8px_30px_rgba(17,29,52,.18)]" style={{ ...pageStyle, background: '#fff', ...gridBg }}>
              {/* margin guide */}
              <div style={{ position: 'absolute', left: PAGE.margin, top: PAGE.margin, right: PAGE.margin, bottom: PAGE.margin, border: '1px dashed rgba(83,105,220,.22)', pointerEvents: 'none' }} />
              {/* flow line under the items table */}
              <div style={{ position: 'absolute', left: 0, right: 0, top: tableBottom, borderTop: '1px dashed rgba(40,166,150,.45)', pointerEvents: 'none' }}>
                <span style={{ position: 'absolute', right: 4, top: 1, fontSize: 7, color: '#28a696', fontFamily: 'Arial, sans-serif', background: 'rgba(255,255,255,.85)', padding: '0 3px' }}>▼ below this line moves with the items table</span>
              </div>
              {t.blocks.map((b) => (
                <div key={b.id} onPointerDown={(e) => startMove(e, b)} onDoubleClick={(e) => { e.stopPropagation(); if (b.type === 'text' && !b.locked) setEditing(b.id); if (b.type === 'image') pickImage(b.id); }}
                  style={{ position: 'absolute', left: b.x, top: b.y, width: b.w, height: b.type === 'totals' || (b.type === 'text' && b.autoHeight !== false) ? undefined : b.h, minHeight: b.type === 'totals' || b.type === 'text' ? b.h : undefined, overflow: b.type === 'text' && b.autoHeight === false ? 'hidden' : undefined, cursor: b.locked ? 'default' : editing === b.id ? 'text' : 'move', opacity: b.showIf && !raw && !fieldHasValue(ctx.fields, b.showIf) ? 0.3 : undefined, outline: selected !== b.id ? undefined : 'none' }}
                  className={cn(selected !== b.id && editing !== b.id && 'hover:outline hover:outline-1 hover:outline-[rgba(83,105,220,.55)]')}>
                  {editing === b.id && b.type === 'text' ? (
                    <InlineText b={b} t={t} onChange={(text) => update(b.id, { text }, { key: `${b.id}:text` })} onDone={() => setEditing(null)} />
                  ) : <BlockContent b={b} t={t} ctx={ctx} raw={raw} onPickImage={() => pickImage(b.id)} />}
                  {b.type === 'text' && b.autoHeight !== false && <GrowMarker h={b.h} />}
                </div>
              ))}
            </div>

            {/* overlay (screen pixels): selection, handles, guides */}
            <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
              {guides.map((g, i) => <div key={i} style={g.axis === 'x' ? { position: 'absolute', left: g.pos * zoom, top: 0, bottom: 0, width: 1, background: '#e11d74' } : { position: 'absolute', top: g.pos * zoom, left: 0, right: 0, height: 1, background: '#e11d74' }} />)}
              {sel && (
                <div style={{ position: 'absolute', left: sel.x * zoom - 1, top: sel.y * zoom - 1, width: sel.w * zoom + 2, height: sel.h * zoom + 2, border: `1.5px solid ${sel.locked ? '#9aa6c0' : 'rgb(var(--primary))'}` }}>
                  <span className="absolute -top-5 left-0 whitespace-nowrap rounded bg-primary px-1.5 py-px text-[10px] font-medium text-white" style={{ background: sel.locked ? '#9aa6c0' : undefined }}>
                    {blockName(sel)} · {Math.round(sel.w)}×{Math.round(sel.h)}{sel.locked ? ' · locked' : ''}
                  </span>
                  {!sel.locked && editing !== sel.id && HANDLES.filter((h) => sel.type !== 'line' || (sel.w >= sel.h ? h === 'e' || h === 'w' : h === 'n' || h === 's')).map((h) => (
                    <span key={h} onPointerDown={(e) => startResize(e, sel, h)}
                      style={{ position: 'absolute', width: 9, height: 9, background: '#fff', border: '1.5px solid rgb(var(--primary))', borderRadius: 2, pointerEvents: 'auto', cursor: HANDLE_CURSOR[h], left: h.includes('w') ? -5 : h.includes('e') ? 'calc(100% - 4px)' : 'calc(50% - 4.5px)', top: h.includes('n') ? -5 : h.includes('s') ? 'calc(100% - 4px)' : 'calc(50% - 4.5px)' }} />
                  ))}
                </div>
              )}
            </div>
          </div>
          {uploading && <div className="absolute inset-0 flex items-center justify-center bg-surface/50 text-sm font-medium">Uploading image…</div>}
        </div>

        {pdfMode && (
          <div className="relative flex max-h-[calc(100vh-15rem)] min-h-[520px] flex-col overflow-hidden rounded-xl border border-border bg-muted/40">
            <div className="flex items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs text-subtle">
              <FileText className="h-3.5 w-3.5" />Generated PDF{invoiceId ? ` · ${ctx.fields['invoice.number'] ?? ''}` : ' · sample invoice'}
              {pdfBusy && <span className="ml-auto animate-pulse">Updating…</span>}
            </div>
            {pdfError ? <p className="p-4 text-sm text-danger">{pdfError}</p> : pdfUrl ? <iframe title="Generated invoice PDF" src={`${pdfUrl}#toolbar=0&view=FitH`} className="h-full min-h-[480px] w-full flex-1 bg-white" /> : <Skeleton className="m-3 flex-1" />}
          </div>
        )}

        {/* ------------------------------------------------ right: properties */}
        <aside className={cn('scrollbar-thin max-h-[calc(100vh-15rem)] overflow-y-auto rounded-xl border border-border bg-surface p-3', pdfMode && 'lg:col-span-3 xl:col-span-1')}>
          {!sel ? (
            <>
              <PanelTitle>Page</PanelTitle>
              <Row label="Font"><Select className={inputCls} value={t.font} onChange={(e) => hist.set((tt) => ({ ...tt, font: e.target.value as InvoiceTemplate['font'] }))}>{TEMPLATE_FONTS.map((f) => <option key={f}>{f}</option>)}</Select></Row>
              <Row label="Brand colour">
                <ColorInput value={t.accent} onChange={(v) => v && hist.set((tt) => {
                  // Recolour everything that used the old brand colour.
                  const old = tt.accent.toLowerCase();
                  const swap = (c: unknown) => (typeof c === 'string' && c.toLowerCase() === old ? v : c);
                  return { ...tt, accent: v, blocks: tt.blocks.map((b) => Object.fromEntries(Object.entries(b).map(([k, val]) => [k, swap(val)])) as TemplateBlock) };
                }, { key: 'accent' })} />
              </Row>
              <div className="mt-4 rounded-lg bg-muted/50 p-3 text-[11px] leading-relaxed text-subtle">
                <p className="mb-1.5 flex items-center gap-1.5 font-semibold text-fg"><MousePointer2 className="h-3.5 w-3.5" />How to edit</p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>Click an element to select it; drag to move; drag the handles to resize.</li>
                  <li>Double-click text to type directly on the page.</li>
                  <li>Arrow keys nudge (Shift for 10 pt). Delete removes. Ctrl+D duplicates.</li>
                  <li>Hold Alt while dragging to turn snapping off; Shift keeps a straight line.</li>
                  <li>Text boxes grow to fit their text (striped area). Everything that starts below a growing box moves down with it, so sections never overlap; content that does not fit continues on the next page.</li>
                  <li>Everything below the green line moves with the items table. Pin the footer to keep it at the bottom of the last page.</li>
                  <li><b>Live PDF</b> shows the generated PDF beside the design while you edit. Pick a real invoice under <b>Preview with</b> to test long addresses, terms and many lines.</li>
                  <li><b>Test PDF</b> shows exactly what clients will receive.</li>
                </ul>
              </div>
            </>
          ) : (
            <Props key={sel.id} b={sel} items={items} updateSel={updateSel} onUpload={() => pickImage(sel.id)} onDelete={() => removeBlock(sel.id)} onDuplicate={() => duplicate(sel.id)} onReorder={(d) => reorder(sel.id, d)} />
          )}
        </aside>
      </div>
    </div>
  );
}

/** Striped area showing how far a text box grows past its designed height for this invoice. */
function GrowMarker({ h }: { h: number }) {
  return <div aria-hidden style={{ position: 'absolute', left: 0, right: 0, top: h, bottom: 0, pointerEvents: 'none', borderTop: '1px dashed rgba(40,166,150,.7)', background: 'repeating-linear-gradient(135deg, rgba(40,166,150,.10) 0 4px, transparent 4px 8px)' }} />;
}

/** Text typed directly on the canvas, in the block's own font and size. */
function InlineText({ b, t, onChange, onDone }: { b: TextBlock; t: InvoiceTemplate; onChange: (v: string) => void; onDone: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ref.current; if (el) { el.focus(); el.select(); } }, []);
  useLayoutEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.max(el.scrollHeight, b.h - (b.padding ?? 0) * 2)}px`; } });
  return (
    <div style={{ width: '100%', minHeight: '100%', background: b.background ?? 'rgba(255,255,255,.96)', padding: b.padding ?? 0, boxSizing: 'border-box', outline: '1.5px solid rgb(var(--primary))', boxShadow: '0 0 0 4px rgba(83,105,220,.15)' }} onPointerDown={(e) => e.stopPropagation()}>
      <textarea ref={ref} value={b.text} onChange={(e) => onChange(e.target.value)} onBlur={onDone} onKeyDown={(e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); onDone(); } }} spellCheck
        style={{ display: 'block', width: '100%', resize: 'none', border: 0, outline: 0, padding: 0, margin: 0, background: 'transparent', overflow: 'hidden', fontFamily: 'inherit', fontSize: b.fontSize, lineHeight: FONT_LH[t.font], fontWeight: b.bold ? 700 : 400, fontStyle: b.italic ? 'italic' : 'normal', color: b.color, textAlign: b.align, letterSpacing: b.letterSpacing ?? 0, textTransform: b.uppercase ? 'uppercase' : undefined }} />
    </div>
  );
}

/* ------------------------------------------------------------------ properties panel */

function Props({ b, items, updateSel, onUpload, onDelete, onDuplicate, onReorder }: {
  b: TemplateBlock; items: ItemsBlock; updateSel: (p: Record<string, unknown>, key?: string) => void;
  onUpload: () => void; onDelete: () => void; onDuplicate: () => void; onReorder: (d: 'front' | 'back' | 'up' | 'down') => void;
}) {
  const Icon = TYPE_ICON[b.type];
  const below = isBelowTable(b, items);
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary"><Icon className="h-4 w-4" /></span>
        <input className={cn(inputCls, 'h-7 flex-1 font-medium')} value={b.name ?? ''} placeholder={TYPE_LABEL[b.type]} onChange={(e) => updateSel({ name: e.target.value || undefined }, 'name')} aria-label="Element name" />
      </div>
      <div className="mb-3 flex flex-wrap gap-1">
        <ToolBtn onClick={() => onReorder('front')} title="Bring to front"><ArrowUp className="h-3.5 w-3.5" />Front</ToolBtn>
        <ToolBtn onClick={() => onReorder('back')} title="Send to back"><ArrowDown className="h-3.5 w-3.5" />Back</ToolBtn>
        {b.type !== 'items' && b.type !== 'totals' && <ToolBtn onClick={onDuplicate} title="Duplicate (Ctrl+D)"><Copy className="h-3.5 w-3.5" /></ToolBtn>}
        <ToolBtn onClick={() => updateSel({ locked: !b.locked })} active={!!b.locked} title={b.locked ? 'Unlock' : 'Lock position'}>{b.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}</ToolBtn>
        {b.type !== 'items' && <ToolBtn onClick={onDelete} title="Delete (Del)"><Trash2 className="h-3.5 w-3.5 text-danger" /></ToolBtn>}
      </div>

      {b.type === 'text' && (<>
        <PanelTitle>Text</PanelTitle>
        <textarea className="mb-1 min-h-[84px] w-full rounded-md border border-border bg-surface p-2 font-mono text-[11px] outline-none focus:border-primary focus:ring-1 focus:ring-primary" value={b.text} onChange={(e) => updateSel({ text: e.target.value }, 'text')} />
        <p className="mb-2 text-[11px] text-subtle">Tip: double-click the text on the page to edit it in place.</p>
        <Row label="Size"><Num value={b.fontSize} min={5} max={72} step={0.5} onChange={(v) => updateSel({ fontSize: v }, 'fontSize')} /></Row>
        <Row label="Style">
          <div className="flex gap-1">
            <Toggle on={!!b.bold} onClick={() => updateSel({ bold: !b.bold })} title="Bold"><Bold className="h-3.5 w-3.5" /></Toggle>
            <Toggle on={!!b.italic} onClick={() => updateSel({ italic: !b.italic })} title="Italic"><Italic className="h-3.5 w-3.5" /></Toggle>
            <Toggle on={!!b.uppercase} onClick={() => updateSel({ uppercase: !b.uppercase })} title="Uppercase"><span className="text-[10px] font-bold">AA</span></Toggle>
            <span className="mx-0.5" />
            {(['left', 'center', 'right'] as const).map((a) => <Toggle key={a} on={b.align === a} onClick={() => updateSel({ align: a })} title={`Align ${a}`}>{a === 'left' ? <AlignLeft className="h-3.5 w-3.5" /> : a === 'center' ? <AlignCenter className="h-3.5 w-3.5" /> : <AlignRight className="h-3.5 w-3.5" />}</Toggle>)}
          </div>
        </Row>
        <Row label="Colour"><ColorInput value={b.color} onChange={(v) => v && updateSel({ color: v }, 'color')} /></Row>
        <Row label="Background"><ColorInput value={b.background} allowNone onChange={(v) => updateSel({ background: v }, 'bg')} /></Row>
        <Row label="Padding"><Num value={b.padding ?? 0} min={0} max={40} onChange={(v) => updateSel({ padding: v }, 'padding')} /></Row>
        <Row label="Spacing"><Num value={b.letterSpacing ?? 0} min={0} max={10} step={0.25} onChange={(v) => updateSel({ letterSpacing: v }, 'ls')} /></Row>
        <Check checked={b.autoHeight !== false} onChange={(v) => updateSel({ autoHeight: v ? undefined : false })} label="Grow to fit text" />
        <p className="mb-2 text-[11px] leading-snug text-subtle">{b.autoHeight !== false ? 'The box gets taller for long text and pushes everything below it down.' : 'The box keeps its height; extra text is cut off in the editor and may overlap in the PDF.'}</p>
      </>)}

      {b.type === 'image' && (<>
        <PanelTitle>Image</PanelTitle>
        <div className="mb-2 flex gap-1.5">
          <Button size="sm" variant="outline" onClick={onUpload}><Upload className="h-4 w-4" />{b.fileId ? 'Replace' : 'Upload'}</Button>
          {b.fileId && <Button size="sm" variant="ghost" onClick={() => updateSel({ fileId: null })}>Remove</Button>}
        </div>
        <p className="mb-2 text-[11px] text-subtle">PNG or JPEG, up to 5 MB. A transparent PNG works best for logos.</p>
        <Row label="Fit"><Select className={inputCls} value={b.fit} onChange={(e) => updateSel({ fit: e.target.value })}><option value="contain">Fit inside (keep whole image)</option><option value="cover">Fill box (crop edges)</option></Select></Row>
      </>)}

      {b.type === 'rect' && (<>
        <PanelTitle>Shape</PanelTitle>
        <Row label="Fill"><ColorInput value={b.fill} allowNone onChange={(v) => updateSel({ fill: v }, 'fill')} /></Row>
        <Row label="Border"><ColorInput value={b.stroke} allowNone onChange={(v) => updateSel({ stroke: v, strokeWidth: v && !b.strokeWidth ? 1 : b.strokeWidth }, 'stroke')} /></Row>
        <Row label="Border width"><Num value={b.strokeWidth} min={0} max={20} step={0.25} onChange={(v) => updateSel({ strokeWidth: v }, 'sw')} /></Row>
        <Row label="Corners"><Num value={b.radius} min={0} max={100} onChange={(v) => updateSel({ radius: v }, 'radius')} /></Row>
      </>)}

      {b.type === 'line' && (<>
        <PanelTitle>Line</PanelTitle>
        <Row label="Colour"><ColorInput value={b.color} onChange={(v) => v && updateSel({ color: v }, 'color')} /></Row>
        <Row label="Thickness"><Num value={b.thickness} min={0.25} max={20} step={0.25} onChange={(v) => updateSel({ thickness: v }, 'th')} /></Row>
        <Row label="Direction"><Select className={inputCls} value={b.w >= b.h ? 'h' : 'v'} onChange={(e) => updateSel(e.target.value === 'h' ? { w: Math.max(b.w, b.h), h: 4 } : { h: Math.max(b.w, b.h), w: 4 })}><option value="h">Horizontal</option><option value="v">Vertical</option></Select></Row>
      </>)}

      {b.type === 'items' && (<>
        <PanelTitle>Items table</PanelTitle>
        <p className="mb-2 rounded-md bg-accent/10 p-2 text-[11px] leading-snug text-accent">The table grows with the number of invoice lines and continues on the next page when needed. The height here is only how much room it takes in the design.</p>
        <Row label="Text size"><Num value={b.fontSize} min={6} max={16} step={0.5} onChange={(v) => updateSel({ fontSize: v }, 'fs')} /></Row>
        <Row label="Header fill"><ColorInput value={b.headerBg} onChange={(v) => v && updateSel({ headerBg: v }, 'hb')} /></Row>
        <Row label="Header text"><ColorInput value={b.headerColor} onChange={(v) => v && updateSel({ headerColor: v }, 'hc')} /></Row>
        <Row label="Row text"><ColorInput value={b.textColor} onChange={(v) => v && updateSel({ textColor: v }, 'tc')} /></Row>
        <Row label="Row lines"><ColorInput value={b.borderColor} onChange={(v) => v && updateSel({ borderColor: v }, 'bc')} /></Row>
        <Row label="Row spacing"><Num value={itemsRowPadding(b)} min={2} max={20} onChange={(v) => updateSel({ rowPadding: v }, 'rp')} /></Row>
        <Row label="Stripes"><ColorInput value={b.stripe} allowNone onChange={(v) => updateSel({ stripe: v }, 'st')} /></Row>
        <Check checked={b.showQuantity} onChange={(v) => updateSel({ showQuantity: v })} label="Show quantity column" />
        <Check checked={b.showUnitPrice} onChange={(v) => updateSel({ showUnitPrice: v })} label="Show unit price column" />
        <PanelTitle>Column titles</PanelTitle>
        {(['description', 'quantity', 'unitPrice', 'amount'] as const).map((k) => <Row key={k} label={{ description: 'Description', quantity: 'Quantity', unitPrice: 'Unit price', amount: 'Amount' }[k]}><input className={inputCls} value={b.labels[k]} onChange={(e) => updateSel({ labels: { ...b.labels, [k]: e.target.value } }, `l-${k}`)} /></Row>)}
      </>)}

      {b.type === 'totals' && (<>
        <PanelTitle>Totals</PanelTitle>
        <Row label="Text size"><Num value={b.fontSize} min={6} max={18} step={0.5} onChange={(v) => updateSel({ fontSize: v }, 'fs')} /></Row>
        <Row label="Text colour"><ColorInput value={b.color} onChange={(v) => v && updateSel({ color: v }, 'c')} /></Row>
        <Row label="Accent"><ColorInput value={b.accent} onChange={(v) => v && updateSel({ accent: v }, 'a')} /></Row>
        <Check checked={b.highlightBalance} onChange={(v) => updateSel({ highlightBalance: v })} label="Highlight balance due" />
        <Check checked={b.showPaid} onChange={(v) => updateSel({ showPaid: v })} label="Show amount paid" />
        <p className="mb-2 text-[11px] text-subtle">Discount and VAT rows appear only when the invoice has them.</p>
        <PanelTitle>Row labels</PanelTitle>
        {(['subtotal', 'discount', 'tax', 'total', 'paid', 'balance'] as const).map((k) => <Row key={k} label={{ subtotal: 'Subtotal', discount: 'Discount', tax: 'Tax', total: 'Total', paid: 'Paid', balance: 'Balance' }[k]}><input className={inputCls} value={b.labels[k]} onChange={(e) => updateSel({ labels: { ...b.labels, [k]: e.target.value } }, `l-${k}`)} /></Row>)}
      </>)}

      {b.type !== 'items' && (<>
        <PanelTitle>Visibility</PanelTitle>
        <Row label="Show only if">
          <Select className={inputCls} value={b.showIf ?? ''} onChange={(e) => updateSel({ showIf: e.target.value || undefined })}>
            <option value="">Always shown</option>
            {[...new Set(INVOICE_FIELDS.map((f) => f.key.split('.')[0]!))].map((g) => <option key={g} value={`${g}.*`}>Any {INVOICE_FIELDS.find((f) => f.key.startsWith(`${g}.`))?.group.toLowerCase()} detail has a value</option>)}
            {INVOICE_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.group}: {f.label} has a value</option>)}
          </Select>
        </Row>
        {b.showIf && <p className="mb-2 text-[11px] leading-snug text-subtle">Hidden (and takes no room) when the invoice has no {b.showIf.endsWith('.*') ? `${b.showIf.slice(0, -2)} details` : INVOICE_FIELDS.find((f) => f.key === b.showIf)?.label.toLowerCase() ?? b.showIf}. Faded on the page when the preview invoice has none.</p>}
      </>)}

      <PanelTitle>Position & size (pt)</PanelTitle>
      <div className="grid grid-cols-2 gap-x-2">
        {(['x', 'y', 'w', 'h'] as const).map((k) => <Row key={k} label={{ x: 'X', y: 'Y', w: 'Width', h: 'Height' }[k]}><Num value={b[k]} step={1} min={k === 'w' ? 4 : k === 'h' ? 1 : undefined} onChange={(v) => updateSel({ [k]: v }, `pos-${k}`)} /></Row>)}
      </div>
      {below && b.type !== 'totals' && (
        <div className="mt-1 rounded-md border border-border p-2">
          <Check checked={!!b.pinned} onChange={(v) => updateSel({ pinned: v })} label="Pin to the bottom of the last page" />
          <p className="text-[11px] leading-snug text-subtle">{b.pinned ? 'Stays exactly here on the last page (good for footers). The table never runs into it.' : 'Moves down with the items table when an invoice has more lines.'}</p>
        </div>
      )}
      {!below && b.type !== 'items' && (
        <div className="mt-1 rounded-md border border-border p-2">
          <Check checked={!!b.fixed} onChange={(v) => updateSel({ fixed: v || undefined })} label="Fixed position" />
          <p className="text-[11px] leading-snug text-subtle">{b.fixed ? 'Printed exactly here on the first page, even when text above it grows (use for logos and backgrounds).' : 'Printed here on the first page; moves down if a text box above it grows, so nothing overlaps.'}</p>
        </div>
      )}
    </div>
  );
}
