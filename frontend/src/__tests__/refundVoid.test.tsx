import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), get, post }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ can: () => true, user: { id: 1 } }) }));
vi.mock('@/modules/shared/FilesPanel', () => ({ FilesPanel: () => null }));
import { InvoiceDetail } from '@/pages/finance';

const show = async (paid: string, status: string) => {
  const inv = { id: 7, number: 'INV-7', status, client: { name: 'Client' }, issueDate: '2026-12-01', dueDate: '2026-12-10', total: '1000.00', paid, balance: '0.00', taxAmount: '0.00', items: [], receipts: [], submissions: [], details: {} };
  get.mockImplementation(async (url: string) => ({ data: url.startsWith('/finance/invoices/') ? inv : [] }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={['/finance/invoices/7']}><Routes><Route path="/finance/invoices/:id" element={<InvoiceDetail />} /></Routes></MemoryRouter></QueryClientProvider>);
  await screen.findByRole('heading', { name: 'Invoice INV-7' });
};
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('voiding invoices', () => {
  it('offers Refund & void on a paid invoice and needs an account and reason', async () => {
    await show('1000.00', 'PAID');
    fireEvent.click(screen.getByRole('button', { name: 'Refund & void' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/full refund of/)).toBeTruthy();
    expect((dialog.getByRole('button', { name: 'Refund & void' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('hides Refund & void when nothing was paid', async () => {
    await show('0.00', 'ISSUED');
    expect(screen.queryByRole('button', { name: 'Refund & void' })).toBeNull();
  });

  it('shows the server message in the Void dialog', async () => {
    await show('1000.00', 'PAID');
    post.mockRejectedValue(new Error('Void the receipts on this invoice first.'));
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Refunded' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Void invoice' }));
    expect((await dialog.findByRole('alert')).textContent).toBe('Void the receipts on this invoice first.');
  });
});