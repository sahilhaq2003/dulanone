import { describe, it, expect } from 'vitest';
import { scopeFor, DEFAULT_ROLES, expandGrants } from '@dulan/domain';
import { NAVIGATION, allowed } from '@/routes/navigation';
import { money, hours, addDays, toLocalInput, fromLocalInput } from '@/lib/utils';

const canFor = (roleKey: string) => {
  const grants = expandGrants(DEFAULT_ROLES.find((r) => r.key === roleKey)!);
  return (p: string) => scopeFor({ id: 1, grants }, p) !== null;
};
const visible = (roleKey: string) => NAVIGATION.flatMap((g) => g.items).filter((i) => allowed(i, canFor(roleKey))).map((i) => i.label);

describe('role-based navigation', () => {
  it('shows finance only to finance roles', () => {
    expect(visible('finance_officer')).toContain('Invoices');
    expect(visible('graphic_designer')).not.toContain('Invoices');
    expect(visible('graphic_designer')).toContain('Content Calendar');
  });
  it('hides administration from non-admins', () => {
    expect(visible('employee')).not.toContain('Users');
    expect(visible('super_admin')).toContain('Users');
  });
  it('shows the salesperson leads report only to super administrators', () => {
    expect(DEFAULT_ROLES.map((r) => r.key).filter((k) => visible(k).includes('Salesperson Leads'))).toEqual(['super_admin']);
  });
});

describe('formatting helpers', () => {
  it('formats LKR and durations', () => {
    expect(money('50000')).toBe('LKR 50,000.00');
    expect(hours(135)).toBe('2h 15m');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('round-trips Colombo local datetimes', () => {
    const iso = '2026-12-07T04:30:00.000Z';
    expect(toLocalInput(iso)).toBe('2026-12-07T10:00');
    expect(fromLocalInput('2026-12-07T10:00')).toBe(iso);
  });
});

describe('targets side-panel button', () => {
  it('shows Targets to sales managers (sales.targets.manage) and admins, not to clients', () => {
    expect(visible('sales_manager')).toContain('Targets');
    expect(visible('director')).toContain('Targets');
    expect(visible('super_admin')).toContain('Targets');
    expect(NAVIGATION.flatMap((g) => g.items).find((i) => i.label === 'Targets')?.to).toBe('/targets');
    expect(allowed(NAVIGATION.flatMap((g) => g.items).find((i) => i.label === 'Targets')!, () => false)).toBe(false);
  });
});
