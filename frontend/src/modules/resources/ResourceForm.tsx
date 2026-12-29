/** Create/edit form rendered from the shared resource definition and validated with the same Zod schema the API uses. */
import { useMemo, useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ResourceDef, FieldDef, buildSchema } from '@dulan/domain';
import { get, post, patch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Button, Field, Input, SearchableSelect, Select, Textarea } from '@/components/ui';
import { toLocalInput, fromLocalInput, titleCase } from '@/lib/utils';

export function RefSelect({ resource, value, onChange, id, disabled, placeholder = 'Select…' }: { resource: string; value: number | null | undefined; onChange: (v: number | null) => void; id?: string; disabled?: boolean; placeholder?: string }) {
  const [q, setQ] = useState('');
  const opts = useQuery({ queryKey: ['lookup', resource, q], queryFn: () => get<{ data: { id: number; label: string }[] }>(`/lookup/${resource}`, { q }), staleTime: 60_000 });
  const current = useQuery({ queryKey: ['lookup', resource, 'id', value], queryFn: () => get<{ data: { id: number; label: string }[] }>(`/lookup/${resource}`, { ids: value }), enabled: !!value, staleTime: 300_000 });
  const list = [...(current.data?.data ?? []), ...(opts.data?.data ?? []).filter((o) => o.id !== value)];
  return (
    <SearchableSelect
      id={id}
      disabled={disabled}
      placeholder={placeholder}
      searchPlaceholder={`Search ${resource.replace(/-/g, ' ')}…`}
      value={value ? String(value) : ''}
      onChange={(v) => onChange(v ? Number(v) : null)}
      onSearch={setQ}
      loading={opts.isLoading}
      options={list.map((o) => ({ value: String(o.id), label: o.label }))}
    />
  );
}

function toFormValue(fd: FieldDef, v: unknown): unknown {
  if (v === null || v === undefined) return fd.type === 'boolean' ? false : fd.type === 'tags' ? [] : '';
  if (fd.type === 'date') return String(v).slice(0, 10);
  if (fd.type === 'datetime') return toLocalInput(String(v));
  if (fd.type === 'json') return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
  return v;
}

export function ResourceForm({ def, record, onSaved, onCancel, presets }: { def: ResourceDef; record?: Record<string, unknown> | null; onSaved: (r: Record<string, unknown>) => void; onCancel?: () => void; presets?: Record<string, unknown> }) {
  const { can } = useAuth();
  const editing = !!record;
  const fields = def.fields.filter((f) => !f.readOnly && (editing || !f.editOnly) && (!f.sensitive || can(f.sensitive)));
  const schema = useMemo(() => buildSchema(def, editing ? 'update' : 'create'), [def, editing]);
  const defaults = Object.fromEntries(fields.map((f) => [f.name, toFormValue(f, record?.[f.name] ?? presets?.[f.name] ?? f.default)]));
  const form = useForm({ defaultValues: defaults });
  const [busy, setBusy] = useState(false);

  async function submit(values: Record<string, unknown>) {
    const payload: Record<string, unknown> = {};
    for (const f of fields) {
      let v = values[f.name];
      if (f.type === 'datetime') v = v ? fromLocalInput(String(v)) : null;
      if (f.type === 'json' && typeof v === 'string') { try { v = v.trim() ? JSON.parse(v) : null; } catch { form.setError(f.name, { message: 'Invalid JSON' }); return; } }
      if (f.type === 'tags' && typeof v === 'string') v = v.split(',').map((s) => s.trim()).filter(Boolean);
      if (editing && JSON.stringify(v ?? '') === JSON.stringify(toFormValue(f, record?.[f.name]) ?? '') && f.type !== 'datetime' && f.type !== 'json') continue;
      payload[f.name] = v;
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      for (const [k, msgs] of Object.entries(parsed.error.flatten().fieldErrors)) form.setError(k, { message: (msgs as string[])[0] });
      return;
    }
    setBusy(true);
    try {
      const path = def.createVia && !editing ? def.createVia : `/r/${def.key}${editing ? `/${record!.id ?? record!.employeeId}` : ''}`;
      const body = parsed.data as Record<string, unknown>;
      const create = (p: string) => post<{ data: Record<string, unknown> }>(p, body);
      const r = editing ? await patch<{ data: Record<string, unknown> }>(path, body) : await create(path).catch((e: ApiError) => {
        if (e.code !== 'DUPLICATE_LEAD' || !window.confirm(`${e.message}\n\nCreate this lead anyway?`)) throw e;
        return create(`${path}?allowDuplicate=1`);
      });
      toast.success(`${def.label} ${editing ? 'updated' : 'created'}`);
      onSaved(r.data);
    } catch (e) {
      const err = e as ApiError;
      const fe = (err.details as { fieldErrors?: Record<string, string[]> } | undefined)?.fieldErrors;
      if (fe) for (const [k, m] of Object.entries(fe)) form.setError(k, { message: m[0] });
      toast.error(err.message);
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={form.handleSubmit(submit)} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        {fields.map((f) => {
          const err = form.formState.errors[f.name]?.message as string | undefined;
          const id = `f-${def.key}-${f.name}`;
          const wide = f.type === 'textarea' || f.type === 'json';
          return (
            <div key={f.name} className={wide ? 'sm:col-span-2' : undefined}>
              <Field label={f.label} required={f.required && !editing} error={err} help={f.help} htmlFor={id}>
                {f.type === 'ref' ? <Controller control={form.control} name={f.name} render={({ field }) => <RefSelect id={id} resource={f.ref!.resource} value={(field.value as number) || null} onChange={field.onChange} />} />
                  : f.type === 'select' && (f.options?.length ?? 0) > 6 ? (
                    <Controller
                      control={form.control}
                      name={f.name}
                      render={({ field }) => (
                        <SearchableSelect
                          id={id}
                          value={String(field.value ?? '')}
                          onChange={field.onChange}
                          placeholder="Select…"
                          searchPlaceholder={`Search ${f.label.toLowerCase()}…`}
                          options={f.options!.filter(Boolean).map((o) => ({ value: o, label: titleCase(o) }))}
                        />
                      )}
                    />
                  )
                  : f.type === 'select' ? <Select id={id} {...form.register(f.name)}><option value="">—</option>{f.options!.filter(Boolean).map((o) => <option key={o} value={o}>{titleCase(o)}</option>)}</Select>
                  : f.type === 'textarea' || f.type === 'json' ? <Textarea id={id} rows={f.type === 'json' ? 6 : 3} className={f.type === 'json' ? 'font-mono text-xs' : undefined} {...form.register(f.name)} />
                  : f.type === 'boolean' ? <div className="flex h-9 items-center"><input id={id} type="checkbox" className="h-4 w-4 accent-[rgb(var(--primary))]" {...form.register(f.name)} /></div>
                  : f.type === 'color' ? <Controller control={form.control} name={f.name} render={({ field }) => {
                    const v = String(field.value ?? '');
                    return (
                      <div className="flex items-center gap-2">
                        <input type="color" aria-label={`${f.label} picker`} className="h-9 w-12 shrink-0 cursor-pointer rounded-md border border-border bg-surface p-1" value={/^#[0-9a-f]{6}$/i.test(v) ? v : '#2563eb'} onChange={(e) => field.onChange(e.target.value)} />
                        <Input id={id} value={v} onChange={(e) => field.onChange(e.target.value)} placeholder="Automatic" maxLength={9} className="font-mono" />
                        {v && <Button type="button" variant="ghost" size="sm" onClick={() => field.onChange('')}>Clear</Button>}
                      </div>
                    );
                  }} />
                  : f.type === 'tags' ?<Controller control={form.control} name={f.name} render={({ field }) => <Input id={id} value={Array.isArray(field.value) ? (field.value as string[]).join(', ') : String(field.value ?? '')} onChange={(e) => field.onChange(e.target.value)} placeholder="Comma-separated" />} />
                  : <Input id={id} type={f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : f.type === 'email' ? 'email' : f.type === 'url' ? 'url' : f.type === 'number' || f.type === 'percent' ? 'number' : 'text'} inputMode={f.type === 'money' ? 'decimal' : undefined} step={f.type === 'number' ? 'any' : undefined} {...form.register(f.name)} />}
              </Field>
            </div>
          );
        })}
      </div>
      <div className="flex justify-end gap-2 border-t border-border pt-4">
        {onCancel && <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>}
        <Button type="submit" loading={busy}>{editing ? 'Save changes' : `Create ${def.label.toLowerCase()}`}</Button>
      </div>
    </form>
  );
}
