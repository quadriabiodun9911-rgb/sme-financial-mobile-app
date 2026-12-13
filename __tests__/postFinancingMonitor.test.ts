import { computePostFinancingMonitor } from '../src/utils/postFinancingMonitor';
import { Loan, Transaction, ReadinessSnapshot } from '../src/types';
import { DSCRResult } from '../src/utils/finance';

const now = new Date('2026-08-10');

function makeLoan(overrides: Partial<Loan> = {}): Loan {
    return {
        id: 'l1',
        lenderName: 'Sample Bank',
        purpose: 'Working capital',
        principal: 1_000_000,
        interestRate: 15,
        termMonths: 12,
        startDate: '2026-02-01',
        status: 'active',
        payments: [],
        createdAt: '2026-02-01',
        fromMarketplace: true,
        ...overrides,
    };
}

function healthyDscr(): DSCRResult {
    return { dscr: 2.0, netOperatingIncome: 500_000, totalDebtService: 250_000, status: 'healthy' };
}

function unhealthyDscr(): DSCRResult {
    return { dscr: 0.7, netOperatingIncome: 100_000, totalDebtService: 140_000, status: 'danger' };
}

function tx(date: string, type: 'income' | 'expense', amount: number): Transaction {
    return { id: `${date}-${amount}-${Math.random()}`, date, type, category: 'Sales', amount, description: '' } as Transaction;
}

describe('computePostFinancingMonitor', () => {
    it('reports healthy when DSCR is fine, revenue is not declining, and repayment is on pace', () => {
        const loan = makeLoan({ startDate: '2026-06-01', payments: [{ id: 'p1', date: '2026-07-01', amount: 200_000 }] });
        const transactions = [tx('2026-06-15', 'income', 300_000), tx('2026-07-15', 'income', 350_000), tx('2026-08-01', 'income', 400_000)];
        const monitor = computePostFinancingMonitor(loan, transactions, [], healthyDscr(), now);
        expect(monitor.status).toBe('healthy');
        expect(monitor.signals.every(s => !s.tripped)).toBe(true);
    });

    it('is at-risk whenever DSCR is below 1x, regardless of the other signals', () => {
        const loan = makeLoan({ startDate: '2026-06-01' });
        const transactions = [tx('2026-06-15', 'income', 300_000), tx('2026-07-15', 'income', 350_000)];
        const monitor = computePostFinancingMonitor(loan, transactions, [], unhealthyDscr(), now);
        expect(monitor.status).toBe('at-risk');
        expect(monitor.signals.find(s => s.label === 'Debt-service coverage')?.tripped).toBe(true);
    });

    it('flags a declining revenue trend across 3 consecutive months since funding', () => {
        const loan = makeLoan({ startDate: '2026-05-01' });
        const transactions = [
            tx('2026-05-10', 'income', 500_000),
            tx('2026-06-10', 'income', 400_000),
            tx('2026-07-10', 'income', 300_000),
        ];
        const monitor = computePostFinancingMonitor(loan, transactions, [], healthyDscr(), now);
        const revenueSignal = monitor.signals.find(s => s.label === 'Revenue trend since funding');
        expect(revenueSignal?.tripped).toBe(true);
    });

    it('ignores revenue months before the loan was funded', () => {
        const loan = makeLoan({ startDate: '2026-07-01' });
        // Declining trend entirely BEFORE funding -- shouldn't be blamed on this loan.
        const transactions = [
            tx('2026-02-10', 'income', 500_000),
            tx('2026-03-10', 'income', 400_000),
            tx('2026-04-10', 'income', 300_000),
            tx('2026-07-10', 'income', 350_000),
        ];
        const monitor = computePostFinancingMonitor(loan, transactions, [], healthyDscr(), now);
        const revenueSignal = monitor.signals.find(s => s.label === 'Revenue trend since funding');
        expect(revenueSignal?.tripped).toBe(false);
    });

    it('flags being meaningfully behind on repayment pace', () => {
        // 6 months into a 12-month term (50% elapsed) but almost nothing repaid.
        const loan = makeLoan({ startDate: '2026-02-01', termMonths: 12, principal: 1_000_000, payments: [{ id: 'p1', date: '2026-03-01', amount: 10_000 }] });
        const monitor = computePostFinancingMonitor(loan, [], [], healthyDscr(), now);
        const paceSignal = monitor.signals.find(s => s.label === 'Repayment pace');
        expect(paceSignal?.tripped).toBe(true);
    });

    it('does not flag repayment pace in the first month after funding', () => {
        const loan = makeLoan({ startDate: '2026-08-01', payments: [] });
        const monitor = computePostFinancingMonitor(loan, [], [], healthyDscr(), now);
        const paceSignal = monitor.signals.find(s => s.label === 'Repayment pace');
        expect(paceSignal?.tripped).toBe(false);
    });

    it('does not flag repayment pace while still within an agreed grace period', () => {
        // 3 months elapsed, 6-month grace period, nothing repaid -- a
        // straight-line check that ignored the grace period would see
        // 3/12 = 25% of the term elapsed against 0% repaid and trip
        // "behind," even though no payment is due yet under the agreed terms.
        const loan = makeLoan({ startDate: '2026-05-01', termMonths: 12, graceMonths: 6, payments: [] });
        const monitor = computePostFinancingMonitor(loan, [], [], healthyDscr(), now);
        const paceSignal = monitor.signals.find(s => s.label === 'Repayment pace');
        expect(paceSignal?.tripped).toBe(false);
        expect(paceSignal?.detail).toMatch(/grace period/);
    });

    it('still flags being behind on pace once the grace period has ended, measured from when it ended', () => {
        // 9 months elapsed, 3-month grace -- 6 effective months into a
        // 12-month repayment period (50% expected), but almost nothing repaid.
        const loan = makeLoan({ startDate: '2025-11-01', termMonths: 12, graceMonths: 3, principal: 1_000_000, payments: [{ id: 'p1', date: '2026-07-01', amount: 10_000 }] });
        const monitor = computePostFinancingMonitor(loan, [], [], healthyDscr(), now);
        const paceSignal = monitor.signals.find(s => s.label === 'Repayment pace');
        expect(paceSignal?.tripped).toBe(true);
    });

    it('does not flag pace when on track once the grace period is accounted for', () => {
        // Same 9 elapsed / 3-month grace / 12-month term as above (50%
        // expected from the grace-adjusted clock), but repaid roughly in
        // line with that expectation.
        const loan = makeLoan({ startDate: '2025-11-01', termMonths: 12, graceMonths: 3, principal: 1_000_000, payments: [{ id: 'p1', date: '2026-07-01', amount: 500_000 }] });
        const monitor = computePostFinancingMonitor(loan, [], [], healthyDscr(), now);
        const paceSignal = monitor.signals.find(s => s.label === 'Repayment pace');
        expect(paceSignal?.tripped).toBe(false);
    });

    it('reads as still within grace, not "too soon," in the exact month the grace period ends', () => {
        // Regression: elapsedMonths === graceMonths (3 elapsed, 3-month
        // grace) used to fall through to the generic "too soon since
        // funding" message instead of the more accurate grace-period one,
        // because the boundary check used a strict `<` instead of `<=`.
        const loan = makeLoan({ startDate: '2026-05-01', termMonths: 12, graceMonths: 3, payments: [] });
        const monitor = computePostFinancingMonitor(loan, [], [], healthyDscr(), now);
        const paceSignal = monitor.signals.find(s => s.label === 'Repayment pace');
        expect(paceSignal?.tripped).toBe(false);
        expect(paceSignal?.detail).toMatch(/grace period/);
    });

    it('computes a readiness delta scoped to snapshots since the loan was funded', () => {
        const loan = makeLoan({ startDate: '2026-05-01' });
        const history: ReadinessSnapshot[] = [
            { id: '1', date: '2026-01-01', score: 30, grade: 'F', band: 'Critical', factors: [] }, // before funding, excluded
            { id: '2', date: '2026-05-15', score: 60, grade: 'C', band: 'Moderate', factors: [] },
            { id: '3', date: '2026-08-01', score: 75, grade: 'B', band: 'Strong', factors: [] },
        ];
        const monitor = computePostFinancingMonitor(loan, [], history, healthyDscr(), now);
        expect(monitor.readinessSinceFunding?.fromScore).toBe(60);
        expect(monitor.readinessSinceFunding?.toScore).toBe(75);
    });

    it('is null for readinessSinceFunding when fewer than two snapshots exist since funding', () => {
        const loan = makeLoan({ startDate: '2026-08-01' });
        const monitor = computePostFinancingMonitor(loan, [], [], healthyDscr(), now);
        expect(monitor.readinessSinceFunding).toBeNull();
    });

    it('produces a matching tactic for each tripped signal', () => {
        const loan = makeLoan({ startDate: '2026-02-01', payments: [] });
        const monitor = computePostFinancingMonitor(loan, [], [], unhealthyDscr(), now);
        expect(monitor.tactics.length).toBeGreaterThan(0);
    });

    it('computes revenue growth since funding from the first to the latest complete month', () => {
        const loan = makeLoan({ startDate: '2026-05-01' });
        const transactions = [
            tx('2026-05-10', 'income', 200_000),
            tx('2026-06-10', 'income', 250_000),
            tx('2026-07-10', 'income', 300_000),
        ];
        const monitor = computePostFinancingMonitor(loan, transactions, [], healthyDscr(), now);
        expect(monitor.revenueSinceFunding?.firstMonthRevenue).toBe(200_000);
        expect(monitor.revenueSinceFunding?.latestMonthRevenue).toBe(300_000);
        expect(monitor.revenueSinceFunding?.pctChange).toBeCloseTo(50, 5);
    });

    it('is null for revenueSinceFunding when fewer than two months of history exist since funding', () => {
        const loan = makeLoan({ startDate: '2026-08-01' });
        const transactions = [tx('2026-08-05', 'income', 100_000)];
        const monitor = computePostFinancingMonitor(loan, transactions, [], healthyDscr(), now);
        expect(monitor.revenueSinceFunding).toBeNull();
    });

    it('ignores revenue months before the loan was funded when computing revenue growth', () => {
        const loan = makeLoan({ startDate: '2026-06-01' });
        const transactions = [
            tx('2026-01-10', 'income', 900_000), // before funding, excluded
            tx('2026-06-10', 'income', 100_000),
            tx('2026-07-10', 'income', 150_000),
        ];
        const monitor = computePostFinancingMonitor(loan, transactions, [], healthyDscr(), now);
        expect(monitor.revenueSinceFunding?.firstMonthRevenue).toBe(100_000);
        expect(monitor.revenueSinceFunding?.pctChange).toBeCloseTo(50, 5);
    });

    it('does not trip the revenue-decline signal when the 3-month dip matches this business\'s own known seasonal trough', () => {
        // 12 full months of history (2025) -- Oct/Nov/Dec are consistently
        // and substantially below this business's own average, a real,
        // detectable seasonal trough (computeSeasonalityPattern needs 12
        // months before it will say so).
        const loan = makeLoan({ startDate: '2025-01-01' });
        const transactions = [
            tx('2025-01-15', 'income', 500_000), tx('2025-02-15', 'income', 500_000), tx('2025-03-15', 'income', 500_000),
            tx('2025-04-15', 'income', 500_000), tx('2025-05-15', 'income', 500_000), tx('2025-06-15', 'income', 500_000),
            tx('2025-07-15', 'income', 500_000), tx('2025-08-15', 'income', 500_000), tx('2025-09-15', 'income', 500_000),
            tx('2025-10-15', 'income', 300_000), tx('2025-11-15', 'income', 250_000), tx('2025-12-15', 'income', 200_000),
        ];
        const monitor = computePostFinancingMonitor(loan, transactions, [], healthyDscr(), new Date('2026-01-10'));
        const revenueSignal = monitor.signals.find(s => s.label === 'Revenue trend since funding');
        expect(revenueSignal?.tripped).toBe(false);
        expect(revenueSignal?.detail).toMatch(/seasonal/i);
    });

    it('still trips a genuine decline with a full year of seasonality data, when the declining months are not this business\'s own trough', () => {
        // Same 12-month history length as above, but the real trough here is
        // Apr/May, not the Oct/Nov/Dec months the decline actually lands in --
        // those three sit close to or above this business's own average, so
        // the dip isn't explained by its seasonal pattern and should still trip.
        const loan = makeLoan({ startDate: '2025-01-01' });
        const transactions = [
            tx('2025-01-15', 'income', 400_000), tx('2025-02-15', 'income', 400_000), tx('2025-03-15', 'income', 400_000),
            tx('2025-04-15', 'income', 200_000), tx('2025-05-15', 'income', 220_000), tx('2025-06-15', 'income', 400_000),
            tx('2025-07-15', 'income', 420_000), tx('2025-08-15', 'income', 410_000), tx('2025-09-15', 'income', 430_000),
            tx('2025-10-15', 'income', 420_000), tx('2025-11-15', 'income', 400_000), tx('2025-12-15', 'income', 380_000),
        ];
        const monitor = computePostFinancingMonitor(loan, transactions, [], healthyDscr(), new Date('2026-01-10'));
        const revenueSignal = monitor.signals.find(s => s.label === 'Revenue trend since funding');
        expect(revenueSignal?.tripped).toBe(true);
    });

    it('excludes the current, still-in-progress month from revenue growth so the figure does not move mid-month', () => {
        const loan = makeLoan({ startDate: '2026-05-01' });
        const transactions = [
            tx('2026-05-10', 'income', 200_000),
            tx('2026-06-10', 'income', 250_000),
            tx('2026-07-10', 'income', 300_000),
            // now is 2026-08-10 -- this month is still in progress and
            // shouldn't be treated as the "latest" complete month.
            tx('2026-08-05', 'income', 999_999),
        ];
        const monitor = computePostFinancingMonitor(loan, transactions, [], healthyDscr(), now);
        expect(monitor.revenueSinceFunding?.latestMonthRevenue).toBe(300_000);
        expect(monitor.revenueSinceFunding?.pctChange).toBeCloseTo(50, 5);
    });
});
