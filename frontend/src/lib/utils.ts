import { clsx, ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export const cn = (...v: ClassValue[]) => twMerge(clsx(v));

const lkr = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const money = (v: unknown, currency = 'LKR') => (v === null || v === undefined || v === '' ? '—' : `${currency} ${lkr.format(Number(v))}`);
export const num = (v: unknown, digits = 0) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-LK', { maximumFractionDigits: digits }));
export const TZ = 'Asia/Colombo';
export const fmtDate = (v: unknown) => (v ? new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: TZ }).format(new Date(String(v))) : '—');
export const fmtDateTime = (v: unknown) => (v ? new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(String(v))) : '—');
export const hours = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(Math.round(minutes % 60)).padStart(2, '0')}m`;
export const duration = (seconds: number) => `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
/** Today's date in Asia/Colombo as YYYY-MM-DD. */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
/** Calendar day in Asia/Colombo (YYYY-MM-DD) of a timestamp. */
export const localDay = (v: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(v));
export const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
/** datetime-local input value (Colombo) ↔ ISO */
export const toLocalInput = (iso?: string | null) => (iso ? new Date(new Date(iso).getTime() + 330 * 60000).toISOString().slice(0, 16) : '');
export const fromLocalInput = (v: string) => (v ? new Date(`${v}:00+05:30`).toISOString() : null);
export const titleCase = (s: string) => s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
