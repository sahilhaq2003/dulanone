import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const { get, post, auth } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), auth: { can: () => true, me: { id: 1, name: 'Test' } } }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), get, post }));
vi.mock('@/lib/auth', () => ({ useAuth: () => auth }));
import { PipelinePage } from '@/pages/sales';
import { NotificationsPage } from '@/pages/notifications';
import { FollowUpActions, FollowUpBadge, OutreachActions } from '@/modules/leads/LeadParts';

const none = { whatsapp: null, email: null, contact_form: null };
const lead = (id: number, name: string, extra: object = {}) => ({ id, name, referenceNo: `L-${id}`, stageId: 1, estimatedValue: '0', winProbability: 10, nextFollowUpAt: null, followUpStatus: null, priority: null, campaign: null, owner: null, source: null, createdAt: '2026-12-01T05:00:00.000Z', comm: none, ...extra });
const leads = [
  lead(1, 'Alpha Hotel', { campaign: { id: 7, name: 'Hotels' }, owner: { id: 2, name: 'Rep Two' }, comm: { ...none, whatsapp: '2026-12-02T05:00:00.000Z' } }),
  lead(2, 'Beta Shop', { nextFollowUpAt: '2020-01-01T05:00:00.000Z' }),
];
const choose = async (field: string, option: RegExp) => { fireEvent.click(screen.getByRole('button', { name: field })); fireEvent.click(await screen.findByRole('option', { name: option })); };
const wrap = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);

beforeEach(() => {
  // Node's own localStorage hides the browser one in tests.
  const store = new Map<string, string>();
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
  auth.me.id = 1; post.mockResolvedValue({ data: { duplicate: false } }); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('pipeline filters', () => {
  const open = () => {
    get.mockImplementation(async (url: string) => (url === '/sales/pipeline' ? { data: { stages: [{ id: 1, name: 'New', probability: 10, isWon: false, isLost: false, position: 1 }], leads }, metrics: { winRate: 0, openValue: '0', weightedValue: '0', count: 2 } } : { data: [] }));
    return wrap(<PipelinePage />);
  };
  it('stay after leaving the page, belong to one user, and can be reset', async () => {
    const first = open();
    await screen.findByText('Beta Shop');
    await choose('Communication status', /^WhatsApp/);
    expect(screen.queryByText('Beta Shop')).toBeNull();
    expect(screen.getByText('Alpha Hotel')).toBeTruthy();
    first.unmount();

    const again = open();
    await screen.findByText('Alpha Hotel');
    expect(screen.queryByText('Beta Shop')).toBeNull();
    again.unmount();

    auth.me.id = 2;
    const other = open();
    expect(await screen.findByText('Beta Shop')).toBeTruthy();
    other.unmount();

    auth.me.id = 1;
    open();
    fireEvent.click((await screen.findAllByRole('button', { name: /Reset filters/ }))[0]!);
    expect(screen.getByText('Beta Shop')).toBeTruthy();
  });

  it('shows campaign, owner and overdue follow-ups', async () => {
    open();
    expect((await screen.findAllByText('Hotels')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Rep Two').length).toBeGreaterThan(0);
    await choose('Follow-up status', /^Overdue$/);
    expect(screen.queryByText('Alpha Hotel')).toBeNull();
    expect(screen.getByText(/^Overdue \d+ days/)).toBeTruthy();
  });
});

describe('stage search', () => {
  it('filters only its own column and can be cleared', async () => {
    const stage = (id: number, name: string) => ({ id, name, probability: 10, isWon: false, isLost: false, position: id });
    get.mockImplementation(async (url: string) => (url === '/sales/pipeline' ? { data: { stages: [stage(1, 'New'), stage(2, 'Contacted')], leads: [...leads, lead(3, 'Gamma Cafe', { stageId: 2 })] }, metrics: { winRate: 0, openValue: '0', weightedValue: '0', count: 3 } } : { data: [] }));
    wrap(<PipelinePage />);
    const box = await screen.findByRole('textbox', { name: 'Search in New' });
    fireEvent.change(box, { target: { value: ' ALPHA ' } });
    expect(screen.getByText('Alpha Hotel')).toBeTruthy();
    expect(screen.queryByText('Beta Shop')).toBeNull();
    expect(screen.getByText('Gamma Cafe')).toBeTruthy();
    expect(screen.getByText('1 of 2')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('No matching deals')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search in New' }));
    expect(screen.getByText('Beta Shop')).toBeTruthy();
  });
});

describe('outreach and follow-up actions', () => {
  it('opening WhatsApp is logged as opened; a message counts only after confirming', async () => {
    wrap(<OutreachActions basePath="/research/5" whatsapp="0771234567" comm={none} onChange={() => undefined} />);
    fireEvent.click(screen.getByRole('link', { name: 'Open WhatsApp' }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/research/5/communications', { method: 'whatsapp', status: 'opened' });
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, record it' }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith('/research/5/communications', { method: 'whatsapp', status: 'confirmed', notes: undefined }));
  });

  it('completes a follow-up without a next date and needs a reason to cancel', async () => {
    wrap(<FollowUpActions lead={{ id: 5, nextFollowUpAt: '2030-01-01T05:00:00.000Z' }} onDone={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Complete follow-up' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/sales/leads/5/follow-up', { action: 'complete', at: undefined, note: undefined }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel follow-up' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('does not call a closed deal overdue', () => {
    wrap(<FollowUpBadge lead={{ nextFollowUpAt: '2020-01-01T05:00:00.000Z' }} closed />);
    expect(screen.getByText('Closed')).toBeTruthy();
  });
});

describe('notification centre', () => {
  it('filters by category, keeps the filter and marks one as read', async () => {
    const n = { id: 4, type: 'lead.followup_overdue', category: 'followup_overdue', title: 'Overdue: Alpha', body: 'Call them', link: null, readAt: null, createdAt: '2026-12-01T05:00:00.000Z', priority: 'high' };
    get.mockImplementation(async (url: string) => (url === '/notifications' ? { data: [n], unread: 1, unreadBy: { followup_overdue: 1 }, total: 1, page: 1, pages: 1 } : { data: [] }));
    const view = wrap(<NotificationsPage />);
    await screen.findByText('1 unread');
    await choose('Category', /\(1 unread\)/);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/notifications', expect.objectContaining({ category: 'followup_overdue' })));
    fireEvent.click(await screen.findByRole('button', { name: /^Mark “Overdue: Alpha” as read/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/notifications/read', { ids: [4] }));
    view.unmount();
    wrap(<NotificationsPage />);
    expect(screen.getByRole('button', { name: 'Category' }).textContent).toMatch(/^Overdue/);
  });
});
