import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), get, post }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ can: () => true, me: { id: 1 } }) }));
vi.mock('@/modules/resources/ResourcePages', () => ({ ResourceListPage: () => null }));
import { LeavePage } from '@/pages/time';

const leave = { id: 3, approvalId: 9, startDate: '2027-01-04', endDate: '2027-01-05', days: '2', reason: 'Family event', employee: { name: 'Test Employee' }, leaveType: { name: 'Annual' } };
const show = (rows: unknown[]) => {
  get.mockImplementation(async (url: string) => ({ data: url === '/time/leave/to-review' ? rows : [] }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><LeavePage /></MemoryRouter></QueryClientProvider>);
};
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('reviewing leave', () => {
  it('accepts a request from the Leave page', async () => {
    show([leave]);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/approvals/9/decision', { decision: 'APPROVED', comment: undefined }));
  });

  it('needs a reason to reject', async () => {
    show([leave]);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    const dialog = within(await screen.findByRole('dialog'));
    const confirm = dialog.getByRole('button', { name: 'Reject leave' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Busy week' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/approvals/9/decision', { decision: 'REJECTED', comment: 'Busy week' }));
  });

  it('shows no review buttons when there is nothing to decide', async () => {
    show([]);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/time/leave/to-review'));
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });
});
