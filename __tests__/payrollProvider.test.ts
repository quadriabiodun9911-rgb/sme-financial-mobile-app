import { ManualPayrollProvider, UnimplementedPayrollProvider, getPayrollProvider, PayrollProviderNotConfiguredError, AVAILABLE_PAYROLL_PROVIDERS } from '../src/utils/payrollProvider';
import { StaffMember } from '../src/types';

const makeStaff = (overrides: Partial<StaffMember>): StaffMember => ({
    id: 's1', name: 'Ada', role: 'Developer', salary: 1000, salaryType: 'monthly',
    startDate: '2024-01-01', status: 'active',
    createdAt: '2024-01-01',
    ...overrides,
});

describe('ManualPayrollProvider', () => {
    it('is always configured and clearly marked as not real', () => {
        const p = new ManualPayrollProvider();
        expect(p.isConfigured()).toBe(true);
        expect(p.info.isReal).toBe(false);
    });

    it('applies a flat deduction rate to gross salary, matching the original PayrollScreen behavior', async () => {
        const p = new ManualPayrollProvider();
        const { run } = await p.runPayroll('2024-06', [makeStaff({ salary: 2000 })], 10);
        expect(run.items[0].grossSalary).toBe(2000);
        expect(run.items[0].deductions).toBe(200);
        expect(run.items[0].netSalary).toBe(1800);
        expect(run.status).toBe('draft');
    });

    it('sums totals across all staff', async () => {
        const p = new ManualPayrollProvider();
        const { run } = await p.runPayroll('2024-06', [makeStaff({ salary: 1000 }), makeStaff({ id: 's2', salary: 2000 })], 5);
        expect(run.totalGross).toBe(3000);
        expect(run.totalNet).toBe(2850);
    });

    it('converts weekly and daily rates to a monthly gross instead of reading salary raw', async () => {
        // Regression: this used to read m.salary directly as gross, which is
        // only correct for salaryType: 'monthly' -- a weekly/daily rate is a
        // per-week/per-day figure, silently understating a weekly staffer's
        // monthly pay ~4.3x and a daily staffer's ~22x.
        const p = new ManualPayrollProvider();
        const { run } = await p.runPayroll('2024-06', [
            makeStaff({ id: 'w1', salaryType: 'weekly', salary: 10000 }),
            makeStaff({ id: 'd1', salaryType: 'daily', salary: 5000 }),
        ], 0);
        expect(run.items.find(i => i.staffId === 'w1')!.grossSalary).toBeCloseTo(10000 * 4.33);
        expect(run.items.find(i => i.staffId === 'd1')!.grossSalary).toBeCloseTo(5000 * 22);
    });

    it('caps a deduction rate above 100% instead of letting netSalary go negative', async () => {
        // Regression: a typo like 150 meant as 15.0 used to make netSalary
        // negative, and that negative figure becomes the amount of a stored
        // expense Transaction -- every downstream cash-balance/profit/runway
        // calculation then reads it as a negative expense, silently
        // inflating reported profit and cash balance.
        const p = new ManualPayrollProvider();
        const { run } = await p.runPayroll('2024-06', [makeStaff({ salary: 2000 })], 150);
        expect(run.items[0].deductions).toBe(2000);
        expect(run.items[0].netSalary).toBe(0);
    });
});

describe('UnimplementedPayrollProvider', () => {
    it('reports unconfigured without an API key', () => {
        const info = AVAILABLE_PAYROLL_PROVIDERS.find(p => p.id === 'gusto')!;
        const p = new UnimplementedPayrollProvider(info);
        expect(p.isConfigured()).toBe(false);
    });

    it('throws rather than silently pretending to run real payroll', async () => {
        const info = AVAILABLE_PAYROLL_PROVIDERS.find(p => p.id === 'gusto')!;
        const p = new UnimplementedPayrollProvider(info, 'fake-key');
        await expect(p.runPayroll('2024-06', [], 0)).rejects.toThrow(PayrollProviderNotConfiguredError);
    });
});

describe('getPayrollProvider', () => {
    it('defaults to manual for unknown or empty provider ids', () => {
        expect(getPayrollProvider('').info.id).toBe('manual');
        expect(getPayrollProvider('nonsense').info.id).toBe('manual');
    });

    it('returns an unimplemented stub for known real providers', () => {
        const p = getPayrollProvider('gusto');
        expect(p.info.id).toBe('gusto');
        expect(p.info.isReal).toBe(true);
        expect(p.isConfigured()).toBe(false);
    });
});
