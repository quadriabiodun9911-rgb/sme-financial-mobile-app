import { computeMacroAdjustedDscrStressTest } from '../src/utils/macroAdjustedDscrStressTest';
import { computeDSCR } from '../src/utils/finance';
import { Transaction, Loan, MacroAssumption } from '../src/types';

const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };

const makeLoan = (overrides: Partial<Loan> = {}): Loan => ({
    id: 'loan', lenderName: 'Lender', purpose: '', principal: 1_000_000,
    interestRate: 15, termMonths: 24, startDate: daysAgo(300),
    status: 'active', payments: [], createdAt: daysAgo(300),
    ...overrides,
});

const makeAssumption = (overrides: Partial<MacroAssumption> = {}): MacroAssumption => ({
    id: 'assumption', driver: 'inflation', label: 'Diesel price',
    changePct: 30, periodMonths: 3, linkedCategories: ['Fuel'],
    updatedAt: daysAgo(10),
    ...overrides,
});

// 10 months of steady income/expense, split across two categories, so
// DSCR and category exposure are both predictable rather than dominated
// by a single noisy month.
const steadyTransactions: Transaction[] = Array.from({ length: 10 }, (_, i) => [
    { id: `inc-${i}`, date: daysAgo(300 - i * 30), description: 'Sales', type: 'income' as const, category: 'Sales', amount: 1_000_000, status: 'paid' as const },
    { id: `fuel-${i}`, date: daysAgo(300 - i * 30), description: 'Diesel', type: 'expense' as const, category: 'Fuel', amount: 200_000, status: 'paid' as const },
    { id: `rent-${i}`, date: daysAgo(300 - i * 30), description: 'Rent', type: 'expense' as const, category: 'Rent', amount: 100_000, status: 'paid' as const },
]).flat();

describe('computeMacroAdjustedDscrStressTest', () => {
    it('reports unavailable with no covenant to test against', () => {
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 0, [makeAssumption()]);
        expect(r.available).toBe(false);
    });

    it('reports unavailable with no transaction history', () => {
        const r = computeMacroAdjustedDscrStressTest([], [makeLoan()], 1.25, [makeAssumption()]);
        expect(r.available).toBe(false);
    });

    it('reports unavailable with no active debt service', () => {
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [], 1.25, [makeAssumption()]);
        expect(r.available).toBe(false);
    });

    it('reports unavailable with no logged inflation assumptions', () => {
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 1.25, []);
        expect(r.available).toBe(false);
    });

    it('ignores a demand-driver assumption -- only inflation drivers apply to a cost-side stress test', () => {
        const demandOnly = [makeAssumption({ driver: 'demand', linkedCategories: [] })];
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 1.25, demandOnly);
        expect(r.available).toBe(false);
    });

    it('reports unavailable when the assumption links to a category this business never spends in', () => {
        const unrelated = [makeAssumption({ linkedCategories: ['Imported Packaging'] })];
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 1.25, unrelated);
        expect(r.available).toBe(false);
    });

    it('matches computeDSCR exactly for the current (unstressed) figures', () => {
        const loans = [makeLoan()];
        const dscr = computeDSCR(steadyTransactions, loans);
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, loans, 1.25, [makeAssumption()]);
        expect(r.currentDSCR).toBeCloseTo(dscr.dscr);
        expect(r.currentNetOperatingIncome).toBeCloseTo(dscr.netOperatingIncome);
        expect(r.totalDebtService).toBeCloseTo(dscr.totalDebtService);
    });

    it('computes exposedCostPct as the linked category\'s real share of trailing expenses', () => {
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 1.25, [makeAssumption()]);
        expect(r.available).toBe(true);
        // Fuel 200k vs total 300k (Fuel + Rent) per period -> 66.7%
        expect(r.exposedCostPct).toBeCloseTo((200_000 / 300_000) * 100, 0);
    });

    it('projects extra cost linearly over the 6-month horizon at the assumption\'s monthly rate', () => {
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 1.25, [makeAssumption({ changePct: 30, periodMonths: 3 })]);
        expect(r.available).toBe(true);
        expect(r.monthlyMomentumPct).toBeCloseTo(10, 5); // 30% / 3 months
        expect(r.horizonMonths).toBe(6);
        // exposedExpense * 10% * 6 months
        expect(r.projectedExtraCost).toBeCloseTo(r.exposedExpense * 0.10 * 6, 0);
        expect(r.projectedNetOperatingIncome).toBeCloseTo(r.currentNetOperatingIncome - r.projectedExtraCost, 0);
    });

    it('blends two assumptions weighted by their own category\'s $ exposure, not a plain average', () => {
        const assumptions = [
            makeAssumption({ id: 'fuel', changePct: 30, periodMonths: 3, linkedCategories: ['Fuel'] }), // 10%/mo, 200k exposure
            makeAssumption({ id: 'rent', changePct: 2, periodMonths: 1, linkedCategories: ['Rent'] }),   // 2%/mo, 100k exposure
        ];
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 1.25, assumptions);
        expect(r.available).toBe(true);
        // weighted = (200k*10 + 100k*2) / 300k = 7.33, NOT the plain average (10+2)/2 = 6
        expect(r.monthlyMomentumPct).toBeCloseTo((200_000 * 10 + 100_000 * 2) / 300_000, 5);
        expect(r.monthlyMomentumPct).not.toBeCloseTo(6, 1);
    });

    it('never double-counts a category named by more than one assumption', () => {
        const assumptions = [
            makeAssumption({ id: 'a', linkedCategories: ['Fuel'] }),
            makeAssumption({ id: 'b', linkedCategories: ['Fuel'] }),
        ];
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 1.25, assumptions);
        expect(r.available).toBe(true);
        expect(r.exposedExpense).toBeCloseTo(200_000 * 10, 0); // 10 months of Fuel only, not doubled
    });

    it('flags severity "breach" when DSCR is already below covenant today, independent of the projection', () => {
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 999, [makeAssumption()]);
        expect(r.severity).toBe('breach');
        expect(r.willBreach).toBe(false); // already in breach -- not a NEW projected breach
    });

    it('flags severity "at-risk" when DSCR passes today but the projection crosses the covenant', () => {
        // A large loan sized so current DSCR is just above a high covenant,
        // but a steep logged inflation rate pushes it under within 6 months.
        const loans = [makeLoan({ principal: 1_000_000, interestRate: 2, termMonths: 60 })];
        const dscr = computeDSCR(steadyTransactions, loans);
        const tightCovenant = dscr.dscr - 0.01; // passes today by a hair
        const steepAssumption = [makeAssumption({ changePct: 200, periodMonths: 1, linkedCategories: ['Fuel'] })];
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, loans, tightCovenant, steepAssumption);
        expect(r.available).toBe(true);
        expect(r.severity).toBe('at-risk');
        expect(r.willBreach).toBe(true);
        expect(r.projectedDSCR).toBeLessThan(r.currentDSCR);
    });

    it('flags severity "safe" when DSCR holds above covenant through the full horizon', () => {
        const r = computeMacroAdjustedDscrStressTest(steadyTransactions, [makeLoan()], 0.5, [makeAssumption({ changePct: 1, periodMonths: 12 })]);
        expect(r.available).toBe(true);
        expect(r.severity).toBe('safe');
        expect(r.willBreach).toBe(false);
    });
});
