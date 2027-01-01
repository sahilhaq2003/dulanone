import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { nextStages } from '@dulan/domain';

const { get, post, auth } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), auth: { can: () => true, me: { id: 1, name: 'Test' } } }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), get, post }));
vi.mock('@/lib/auth', () => ({ useAuth: () => auth }));
import { ApiError } from '@/lib/api';
import { ResearchForm, ResearchHome } from '@/pages/research';
import { PipelinePage } from '@/pages/sales';
import { CallDialog, LostDialog } from '@/modules/sales/LeadSales';

const wrap = (node: React.ReactNode, at = '/') => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[at]}>{node}</MemoryRouter></QueryClientProvider>);
const options = { industries: ['Hotels'], services: ['Website'], campaigns: [], salespeople: [{ id: 5, name: 'Sales One' }], researchers: [], stages: [], platforms: ['Google Maps'], opportunities: ['No website found'] };
const row = { id: 1, referenceNo: 'LR-1', companyName: 'City Hotel', industry: 'Hotels', businessType: 'Hotel', city: 'Kandy', district: null, phone: '0812223344', services: ['Website'], sourcePlatform: 'Google Maps', sourceUrls: ['javascript:alert(1)'], priority: 'High', status: 'Active', assignment: 'Unassigned', legacy: false, researchedAt: '2026-12-02T05:00:00.000Z', researcher: 'R', campaign: null, leadId: null, ownerId: null, assignedTo: null, stage: null };
beforeEach(() => {
  const store = new Map<string, string>();
  Element.prototype.scrollIntoView = () => undefined; window.scrollTo = (() => undefined) as never;
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
  get.mockImplementation(async (url: string) => (url === '/research/options' ? { data: options } : url === '/sales/salespeople' ? { data: options.salespeople } : url === '/research' ? { data: [row], counts: { drafts: 0, total: 1, assigned: 0, unassigned: 1 }, campaigns: [], reviewer: true, total: 1, page: 1, pages: 1, can: { create: true, assign: true, bulkAssign: true, reassign: true, bulkReassign: true } } : url.startsWith('/research/') ? new Promise(() => undefined) : { data: [] }));
  post.mockResolvedValue({ data: [] });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** The dropdowns are the app's own list boxes. */
const choose = async (label: RegExp, option: string) => { fireEvent.click(screen.getAllByLabelText(label).find((e) => e.tagName === 'BUTTON')!); fireEvent.click(await waitFor(() => { const o = screen.getAllByRole('option', { name: option, hidden: true }).find((e) => e.tagName !== 'OPTION'); if (!o) throw new Error(`No option ${option}`); return o; })); };

describe('research form', () => {
  const open = () => wrap(<Routes><Route path="/research/:id" element={<ResearchForm />} /></Routes>, '/research/new');
  const fill = async () => {
    await screen.findByLabelText('Website');
    type(/^Business name/, 'City Hotel'); type(/^Industry/, 'Hotels'); type(/^Business type/, 'Hotel'); type(/^City/, 'Kandy'); type(/^Phone/, '0812223344'); type(/^Short research notes/, 'Busy hotel without a booking page.');
    fireEvent.click(screen.getByRole('checkbox', { name: /Same as phone/ })); fireEvent.click(screen.getByRole('checkbox', { name: 'Website' })); await choose(/^Source platform/, 'Google Maps');
  };
  it('has no approval or removed fields and refuses a lead without a source URL', async () => {
    open(); await fill();
    expect(screen.queryByText(/submit for approval|competitor|recommended method/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save lead' }));
    expect((await screen.findAllByText('Source URL is required.')).length).toBeGreaterThan(0);
    expect(post).not.toHaveBeenCalledWith('/research', expect.anything());
  });
  it('sends the phone as WhatsApp and asks before saving a possible duplicate', async () => {
    open(); await fill(); type(/^Source URLs 1/, 'https://maps.google.com/?cid=1');
    const match = { kind: 'research', referenceNo: 'LR-9', name: 'City Hotel', location: 'Galle', owner: null, status: 'Active', strength: 'possible', reasons: ['same business name'] };
    post.mockImplementation(async (url: string, body: any) => { if (url !== '/research') return { data: [] }; if (!body.acknowledgeDuplicates) throw new ApiError(409, 'POSSIBLE_DUPLICATE', 'x', { matches: [match], canOverride: false }); return { data: { id: 2, referenceNo: 'LR-2' } }; });
    fireEvent.click(screen.getByRole('button', { name: 'Save lead' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Different business, save it' }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith('/research', expect.objectContaining({ submit: true, acknowledgeDuplicates: true, whatsapp: '0812223344', sourceUrls: ['https://maps.google.com/?cid=1'] })));
  });
});

describe('research list', () => {
  it('assigns selected leads and never links an unsafe source', async () => {
    wrap(<ResearchHome />);
    await screen.findAllByText('City Hotel');
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all on this page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(screen.getAllByLabelText(/^Salesperson/)[0]!);
    fireEvent.click(await screen.findByText('Sales One'));
    post.mockResolvedValue({ data: { assigned: 1, failed: [] } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/research/assign', { ids: [1], ownerId: 5, reason: undefined }));
  });
});

describe('pipeline rules on screen', () => {
  const stage = (id: number, key: string, name: string, main = true) => ({ id, key, name, main, next: nextStages(key), probability: 10, isWon: key === 'won', isLost: key === 'lost', position: id });
  const none = { whatsapp: null, email: null, contact_form: null };
  it('offers only allowed moves, hides empty operational stages and explains a refusal', async () => {
    const lead = { id: 1, name: 'Alpha', referenceNo: 'L-1', stageId: 1, winProbability: 10, comm: none, createdAt: '2026-12-01T05:00:00.000Z', contactState: 'Line busy', clock: { state: 'exceeded', daysInStage: 3, overdueDays: 1 } };
    get.mockImplementation(async () => ({ data: { stages: [stage(1, 'new', 'New'), stage(2, 'contacted', 'Contacted'), stage(3, 'follow_up_2', 'Follow-up 02'), stage(4, 'trial', 'Trial', false)], leads: [lead] }, metrics: { won: 0, lost: 0, openLeads: 1, weightedValue: '0', conversionPct: null } }));
    wrap(<PipelinePage />);
    await screen.findByText('Alpha');
    expect(screen.getByText('Line busy')).toBeTruthy(); expect(screen.getByText('Stage overdue 1d')).toBeTruthy();
    expect(screen.queryByLabelText('Trial column')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    await screen.findAllByLabelText('Stage for Alpha');
    fireEvent.click(screen.getByRole('button', { name: /Stage for Alpha/ }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['New', 'Contacted']);
    post.mockRejectedValue(new ApiError(422, 'STAGE_REQUIREMENTS', 'x', { issues: [{ field: 'call', message: 'Call screenshot is required.' }, { field: 'form', message: 'Customer calling form is incomplete.' }] }));
    fireEvent.click(screen.getByRole('option', { name: 'Contacted' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Call screenshot is required.')).toBeTruthy(); expect(within(dialog).getByText('Customer calling form is incomplete.')).toBeTruthy();
  });
  it('needs a category and an explanation before Lost', async () => {
    const done = vi.fn();
    wrap(<LostDialog lead={{ id: 3, name: 'Alpha' }} open onOpenChange={() => undefined} onDone={done} />);
    const go = screen.getByRole('button', { name: 'Mark as lost' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await choose(/^Lost reason/, 'Budget limitation'); type(/^Explanation/, 'Owner postponed it to June');
    fireEvent.click(go);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/sales/leads/3/stage', { stageKey: 'lost', lostCategory: 'Budget limitation', lostReason: 'Owner postponed it to June' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
  });
  it('an answered call needs its duration', async () => {
    wrap(<CallDialog open onOpenChange={() => undefined} lead={{ id: 3, phone: '077', stage: { key: 'new' } }} onDone={() => undefined} />);
    await choose(/^Call outcome/, 'Answered');
    fireEvent.click(screen.getByRole('button', { name: 'Save call' }));
    expect(await screen.findByText('Call duration is required.')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
    type(/^Minutes/, '2'); type(/^Seconds/, '5');
    post.mockResolvedValue({ data: { id: 1 } });
    fireEvent.click(screen.getByRole('button', { name: 'Save call' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/sales/leads/3/calls', expect.objectContaining({ outcome: 'Answered', durationSeconds: 125 })));
  });
});
