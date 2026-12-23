import { computeQualityOfGrowth } from '../src/utils/qualityOfGrowth';
import { Transaction, Asset, Loan, MacroAssumption } from '../src/types';

const makeAssumption = (overrides: Partial<MacroAssumption>): MacroAssumption => ({
    id: `a-${Math.random()}`,
    driver: 'inflation',
    label: 'General inflation',
    changePct: 24,
    periodMonths: 12,
    linkedCategories: [],
    updatedAt: '2025-06-01T00:00:00.000Z',
    ...overrides,
});

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
    id: `tx-${Math.random()}`,
    date: '2024-01-01',
    description: 'Test',
    type: 'income',
    category: 'Sales',
    amount: 1000,
    status: 'paid',
    ...overrides,
});

const makeLoan = (overrides: Partial<Loan>): Loan => ({
    id: 'l1',
    lenderName: 'Bank',
    purpose: 'Working capital',
    principal: 5000,
    interestRate: 10,
    termMonths: 12,
    startDate: '2024-01-01',
    status: 'active',
    payments: [],
    createdAt: '2024-01-01',
    ...overrides,
});

const NO_ASSETS: Asset[] = [];

describe('computeQualityOfGrowth', () => {
    it('is unavailable with no transactions', () => {
        const result = computeQualityOfGrowth([], NO_ASSETS, []);
        expect(result.available).toBe(false);
        expect(result.reason).toMatch(/no transaction history/i);
    });

    it('is unavailable with only one calendar month of data', () => {
        const txs = [
            makeTx({ date: '2025-03-01', type: 'income', amount: 10000 }),
            makeTx({ date: '2025-03-15', type: 'expense', amount: 5000 }),
        ];
        const result = computeQualityOfGrowth(txs, NO_ASSETS, []);
        expect(result.available).toBe(false);
        expect(result.reason).toMatch(/two months/i);
    });

    it('falls back to a month-over-month comparison with less than two full years of data', () => {
        const txs = [
            makeTx({ date: '2025-03-01', type: 'income', amount: 10000 }),
            makeTx({ date: '2025-04-01', type: 'expense', amount: 5000 }),
        ];
        const result = computeQualityOfGrowth(txs, NO_ASSETS, []);
        expect(result.available).toBe(true);
        expect(result.periodLabel).toMatch(/Apr 2025 vs Mar 2025/i);
    });

    it('scores healthy growth highly with no flags', () => {
        const txs = [
            // 2024: revenue 100k, expense 70k, profit 30k
            makeTx({ id: '2024-inc', date: '2024-06-01', type: 'income', amount: 100000, status: 'paid' }),
            makeTx({ id: '2024-exp', date: '2024-06-01', type: 'expense', amount: 70000, status: 'paid' }),
            // 2025: revenue 130k (+30%), expense 88k, profit 42k (+40%, ahead of revenue)
            makeTx({ id: '2025-inc', date: '2025-06-01', type: 'income', amount: 130000, status: 'paid' }),
            makeTx({ id: '2025-exp', date: '2025-06-01', type: 'expense', amount: 88000, status: 'paid' }),
        ];
        const result = computeQualityOfGrowth(txs, NO_ASSETS, []);
        expect(result.available).toBe(true);
        expect(result.periodLabel).toBe('2025 vs 2024');
        expect(result.score).toBeGreaterThanOrEqual(70);
        expect(['Strong', 'Excellent']).toContain(result.band);
        expect(result.flags.length).toBe(0);
        // Profit (+40%) outgrew revenue (+30%) -- full credit, improving.
        expect(result.signals.find(s => s.key === 'profit')?.direction).toBe('improving');
        expect(result.signals.find(s => s.key === 'revenue')?.direction).toBe('improving');
    });

    it('scores fragile growth low and explains why', () => {
        const txs = [
            // 2024: revenue 100k, expense 70k, profit 30k, cash reserves built via paid income
            makeTx({ id: '2024-inc', date: '2024-03-01', type: 'income', amount: 100000, status: 'paid' }),
            makeTx({ id: '2024-exp', date: '2024-03-01', type: 'expense', amount: 70000, status: 'paid' }),
            // 2025: revenue 130k (+30%) but profit falls, driven by unpaid receivables and heavy spend
            makeTx({ id: '2025-inc-paid', date: '2025-03-01', type: 'income', amount: 40000, status: 'paid' }),
            makeTx({ id: '2025-inc-pending', date: '2025-06-01', type: 'income', amount: 90000, status: 'pending' }),
            makeTx({ id: '2025-exp', date: '2025-03-01', type: 'expense', amount: 125000, status: 'paid' }),
        ];
        const loans: Loan[] = [
            makeLoan({ id: 'old-loan', principal: 10000, startDate: '2024-01-01', payments: [] }),
            makeLoan({ id: 'new-loan', principal: 40000, startDate: '2025-02-01', payments: [] }),
        ];
        const result = computeQualityOfGrowth(txs, NO_ASSETS, loans);
        expect(result.available).toBe(true);
        expect(result.score).toBeLessThan(50);
        expect(['Weak', 'Critical']).toContain(result.band);
        expect(result.flags.length).toBeGreaterThan(0);
        // profit fell while revenue grew — should be flagged
        expect(result.flags.some(f => /profit fell/i.test(f))).toBe(true);
        // debt roughly quadrupled while revenue grew 30% — should be flagged
        expect(result.flags.some(f => /debt grew/i.test(f))).toBe(true);
        // Profit fell while revenue grew -- deteriorating, not a naive
        // "profit went down" sign check that a plain pctChange would give
        // the same result for anyway; this asserts it uses the scored
        // branch, not a duplicate threshold.
        expect(result.signals.find(s => s.key === 'profit')?.direction).toBe('deteriorating');
        // Debt roughly quadrupled while revenue grew only 30% -- flagged
        // above as unsustainable leverage growth, so direction must agree.
        expect(result.signals.find(s => s.key === 'debt')?.direction).toBe('deteriorating');
    });

    it('gives receivables and debt a null direction (no baseline), not a fabricated one, when the prior-period value was zero', () => {
        const txs = [
            makeTx({ id: '2024-inc', date: '2024-06-01', type: 'income', amount: 100000, status: 'paid' }),
            makeTx({ id: '2024-exp', date: '2024-06-01', type: 'expense', amount: 70000, status: 'paid' }),
            makeTx({ id: '2025-inc', date: '2025-06-01', type: 'income', amount: 100000, status: 'paid' }),
            makeTx({ id: '2025-exp', date: '2025-06-01', type: 'expense', amount: 70000, status: 'paid' }),
            // Receivable created only in 2025 -- 2024 had none outstanding.
            makeTx({ id: '2025-inc-pending', date: '2025-09-01', type: 'income', amount: 20000, status: 'pending' }),
        ];
        // Loan taken out only in 2025 -- 2024 had no debt at all (not taken
        // out yet, so excluded from that year's balance-sheet snapshot).
        const loans: Loan[] = [makeLoan({ id: 'new-2025', principal: 10000, startDate: '2025-02-01', payments: [] })];
        const result = computeQualityOfGrowth(txs, NO_ASSETS, loans);
        expect(result.available).toBe(true);
        expect(result.signals.find(s => s.key === 'receivables')?.growthPct).toBeNull();
        expect(result.signals.find(s => s.key === 'receivables')?.direction).toBeNull();
        expect(result.signals.find(s => s.key === 'debt')?.growthPct).toBeNull();
        expect(result.signals.find(s => s.key === 'debt')?.direction).toBeNull();
    });

    it('flags the classic earnings-quality red flag: profit holding/growing while operating cash flow falls', () => {
        const txs = [
            // 2024: fully collected — profit and operating cash flow both 30k
            makeTx({ id: '2024-inc', date: '2024-06-01', type: 'income', amount: 100000, status: 'paid' }),
            makeTx({ id: '2024-exp', date: '2024-06-01', type: 'expense', amount: 70000, status: 'paid' }),
            // 2025: profit grows to 35k on paper, but 60k of that revenue is
            // still uncollected — operating cash flow actually goes negative
            makeTx({ id: '2025-inc-paid', date: '2025-03-01', type: 'income', amount: 50000, status: 'paid' }),
            makeTx({ id: '2025-inc-pending', date: '2025-06-01', type: 'income', amount: 60000, status: 'pending' }),
            makeTx({ id: '2025-exp', date: '2025-06-01', type: 'expense', amount: 75000, status: 'paid' }),
        ];
        const result = computeQualityOfGrowth(txs, NO_ASSETS, []);
        expect(result.available).toBe(true);
        const ocfSignal = result.signals.find(s => s.key === 'cash');
        expect(ocfSignal?.label).toBe('Operating Cash Flow');
        expect(ocfSignal?.priorValue).toBe(30000);
        expect(ocfSignal?.currentValue).toBe(-25000);
        expect(result.flags.some(f => /profit grew 17%.*operating cash flow fell 183%.*isn't converting into real cash/i.test(f))).toBe(true);
    });

    it("does not apply a current-year asset's depreciation add-back to the prior year's operating cash flow", () => {
        // Regression: computeProperCashFlow's depreciation add-back was
        // computed from the FULL, un-scoped assets array for both years,
        // so an asset bought during the current year still inflated the
        // PRIOR year's operating cash flow (it didn't exist yet). Identical
        // profit both years with no asset would show 0% OCF growth (flat);
        // an unscoped bug instead shows a fabricated swing driven purely by
        // when the asset happens to appear in the array, not by anything
        // that actually happened in the prior year.
        const txs = [
            makeTx({ id: '2024-inc', date: '2024-06-01', type: 'income', amount: 100000, status: 'paid' }),
            makeTx({ id: '2024-exp', date: '2024-06-01', type: 'expense', amount: 70000, status: 'paid' }),
            makeTx({ id: '2025-inc', date: '2025-06-01', type: 'income', amount: 100000, status: 'paid' }),
            makeTx({ id: '2025-exp', date: '2025-06-01', type: 'expense', amount: 70000, status: 'paid' }),
        ];
        const assets: Asset[] = [{
            id: 'a1', name: 'New Equipment', category: 'equipment', description: '',
            purchaseDate: '2025-03-01', purchaseCost: 120000, usefulLifeYears: 5, residualValue: 0,
            status: 'active', createdAt: '2025-03-01',
        }];
        const result = computeQualityOfGrowth(txs, assets, []);
        expect(result.available).toBe(true);
        const ocfSignal = result.signals.find(s => s.key === 'cash');
        // Prior year (2024) predates the asset entirely -- its OCF must
        // equal that year's own profit, not profit + a depreciation
        // add-back for an asset that didn't exist yet.
        expect(ocfSignal?.priorValue).toBe(30000);
        // Current year (2025) does own the asset, so its OCF gets the
        // depreciation add-back (30000 profit + 24000 depreciation).
        expect(ocfSignal?.currentValue).toBe(54000);
    });

    it('frames flat/declining revenue as a resilience check, not a growth-quality failure', () => {
        const txs = [
            makeTx({ id: '2024-inc', date: '2024-06-01', type: 'income', amount: 100000, status: 'paid' }),
            makeTx({ id: '2024-exp', date: '2024-06-01', type: 'expense', amount: 70000, status: 'paid' }),
            makeTx({ id: '2025-inc', date: '2025-06-01', type: 'income', amount: 80000, status: 'paid' }),
            makeTx({ id: '2025-exp', date: '2025-06-01', type: 'expense', amount: 65000, status: 'paid' }),
        ];
        const result = computeQualityOfGrowth(txs, NO_ASSETS, []);
        expect(result.available).toBe(true);
        expect(result.verdict).toMatch(/resilience check/i);
    });

    it('does not call genuinely new revenue (zero prior-period base) "held flat"', () => {
        // Regression: pctChange(current, 0) correctly returns null (no base
        // to rate a % change against), but the verdict previously coerced
        // that null to 0 via `rg = revenueGrowth ?? 0` and then described
        // rg === 0 as "held flat" -- indistinguishable from genuinely flat
        // revenue, when this business actually went from no revenue at all
        // to a real 80000.
        const txs = [
            makeTx({ id: '2024-exp', date: '2024-06-01', type: 'expense', amount: 20000, status: 'paid' }),
            makeTx({ id: '2025-inc', date: '2025-06-01', type: 'income', amount: 80000, status: 'paid' }),
            makeTx({ id: '2025-exp', date: '2025-06-01', type: 'expense', amount: 65000, status: 'paid' }),
        ];
        const result = computeQualityOfGrowth(txs, NO_ASSETS, []);
        expect(result.available).toBe(true);
        expect(result.signals.find(s => s.key === 'revenue')?.growthPct).toBeNull();
        expect(result.verdict).not.toMatch(/held flat/i);
        expect(result.verdict).toMatch(/no prior revenue/i);
    });
});

describe('computeQualityOfGrowth realRevenueGrowth', () => {
    // 2024 revenue 100k -> 2025 revenue 130k = +30% nominal, matching the
    // "scores healthy growth highly" fixture above.
    const healthyGrowthTxs = [
        makeTx({ id: '2024-inc', date: '2024-06-01', type: 'income', amount: 100000, status: 'paid' }),
        makeTx({ id: '2024-exp', date: '2024-06-01', type: 'expense', amount: 70000, status: 'paid' }),
        makeTx({ id: '2025-inc', date: '2025-06-01', type: 'income', amount: 130000, status: 'paid' }),
        makeTx({ id: '2025-exp', date: '2025-06-01', type: 'expense', amount: 88000, status: 'paid' }),
    ];

    it('is null when no inflation assumption has ever been logged', () => {
        const result = computeQualityOfGrowth(healthyGrowthTxs, NO_ASSETS, [], []);
        expect(result.realRevenueGrowth).toBeNull();
    });

    it('is null when only a demand-driver assumption exists -- never mistaken for an inflation rate', () => {
        const assumptions = [makeAssumption({ driver: 'demand', changePct: 50 })];
        const result = computeQualityOfGrowth(healthyGrowthTxs, NO_ASSETS, [], assumptions);
        expect(result.realRevenueGrowth).toBeNull();
    });

    it('subtracts the period-normalized inflation rate from nominal growth, linearly', () => {
        // 24%/12mo = 2%/mo, normalized to a 12-month comparison = 24%.
        const assumptions = [makeAssumption({ changePct: 24, periodMonths: 12 })];
        const result = computeQualityOfGrowth(healthyGrowthTxs, NO_ASSETS, [], assumptions);
        expect(result.realRevenueGrowth).not.toBeNull();
        expect(result.realRevenueGrowth!.nominalGrowthPct).toBeCloseTo(30, 5);
        expect(result.realRevenueGrowth!.inflationMomentumPct).toBeCloseTo(24, 5);
        expect(result.realRevenueGrowth!.realGrowthPct).toBeCloseTo(6, 5);
        expect(result.realRevenueGrowth!.periodMonths).toBe(12);
    });

    it('normalizes a shorter-logged period up to the full comparison window, not just reused as-is', () => {
        // 12%/3mo = 4%/mo, normalized to 12 months = 48%, not the raw 12%.
        const assumptions = [makeAssumption({ changePct: 12, periodMonths: 3 })];
        const result = computeQualityOfGrowth(healthyGrowthTxs, NO_ASSETS, [], assumptions);
        expect(result.realRevenueGrowth!.inflationMomentumPct).toBeCloseTo(48, 5);
    });

    it('flags when nominal growth is positive but real growth turns negative', () => {
        const assumptions = [makeAssumption({ changePct: 48, periodMonths: 12 })]; // 48% inflation vs 30% nominal growth
        const result = computeQualityOfGrowth(healthyGrowthTxs, NO_ASSETS, [], assumptions);
        expect(result.realRevenueGrowth!.realGrowthPct).toBeLessThan(0);
        expect(result.flags.some(f => /real growth is actually negative/i.test(f))).toBe(true);
    });

    it('does not flag when real growth stays healthily positive', () => {
        const assumptions = [makeAssumption({ changePct: 6, periodMonths: 12 })]; // 6% inflation vs 30% nominal growth
        const result = computeQualityOfGrowth(healthyGrowthTxs, NO_ASSETS, [], assumptions);
        expect(result.realRevenueGrowth!.realGrowthPct).toBeCloseTo(24, 5);
        expect(result.flags.some(f => /real growth/i.test(f))).toBe(false);
    });

    it('picks the most recently updated inflation assumption, matching MacroShieldSimulator\'s own latestOf()', () => {
        const assumptions = [
            makeAssumption({ id: 'old', changePct: 10, periodMonths: 12, updatedAt: '2024-01-01T00:00:00.000Z', label: 'Old estimate' }),
            makeAssumption({ id: 'new', changePct: 24, periodMonths: 12, updatedAt: '2025-06-01T00:00:00.000Z', label: 'Latest estimate' }),
        ];
        const result = computeQualityOfGrowth(healthyGrowthTxs, NO_ASSETS, [], assumptions);
        expect(result.realRevenueGrowth!.assumptionLabel).toBe('Latest estimate');
        expect(result.realRevenueGrowth!.inflationMomentumPct).toBeCloseTo(24, 5);
    });

    it('is null when revenue growth itself has no baseline (new revenue from zero)', () => {
        const txs = [
            makeTx({ id: '2024-exp', date: '2024-06-01', type: 'expense', amount: 20000, status: 'paid' }),
            makeTx({ id: '2025-inc', date: '2025-06-01', type: 'income', amount: 80000, status: 'paid' }),
            makeTx({ id: '2025-exp', date: '2025-06-01', type: 'expense', amount: 65000, status: 'paid' }),
        ];
        const assumptions = [makeAssumption({})];
        const result = computeQualityOfGrowth(txs, NO_ASSETS, [], assumptions);
        expect(result.realRevenueGrowth).toBeNull();
    });
});
