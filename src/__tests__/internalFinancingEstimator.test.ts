import { computeInternalFinancingEstimate } from '../utils/internalFinancingEstimator';
import { DiagnosisResult, RootCauseAnalysis } from '../utils/financialDiagnosisEngine';
import { InventoryItem, Transaction, Invoice } from '../types';

const diag = (overrides: Partial<RootCauseAnalysis>): RootCauseAnalysis => ({
    id: 'test-diagnosis',
    problem: 'Test problem',
    severity: 'warning',
    rootCause: 'Test root cause',
    impact: 'Test impact',
    financialImpact: 1000,
    opportunity: 'Test opportunity',
    dimension: 'profitability',
    ...overrides,
});

function makeDiagnosisResult(diagnoses: RootCauseAnalysis[]): DiagnosisResult {
    return {
        overallHealth: 60,
        healthStatus: 'warning',
        band: 'Moderate',
        categories: [],
        metrics: {} as any,
        diagnoses,
        topOpportunities: [],
        topActionImpacts: [],
        improvementProjection: null,
        narrativeSummary: '',
        healthSummary: { overallInterpretation: '', biggestConcern: null, biggestStrength: null },
    } as unknown as DiagnosisResult;
}

function todayMinusDays(days: number): string {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.toISOString().slice(0, 10);
}

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
    return {
        id: `inv-${Math.random()}`,
        invoiceNumber: 'INV-1',
        customerName: 'Test Customer',
        issueDate: todayMinusDays(70),
        dueDate: todayMinusDays(45), // 45 days overdue -> 31-60 bucket
        items: [],
        subtotal: 100000,
        total: 100000,
        status: 'sent',
        ...overrides,
    } as Invoice;
}

describe('computeInternalFinancingEstimate', () => {
    it('reports only discretionary cash when nothing is flagged', () => {
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 500000,
            diagnosis: makeDiagnosisResult([]),
            transactions: [],
            invoices: [],
            inventory: [],
        });
        expect(result.discretionaryCashToday).toBe(500000);
        expect(result.oneTimeCashOpportunities).toHaveLength(0);
        expect(result.recurringMonthlySavingsOpportunities).toHaveLength(0);
        expect(result.totalInternalCapacity).toBe(500000);
    });

    it('applies a 60% recovery haircut to slow-moving stock', () => {
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 0,
            diagnosis: makeDiagnosisResult([diag({ id: 'slow-moving-inventory', financialImpact: 450000, dimension: 'inventory' })]),
            transactions: [], invoices: [], inventory: [],
        });
        const opp = result.oneTimeCashOpportunities.find(o => o.category === 'slow-moving-stock');
        expect(opp).toBeDefined();
        expect(opp!.potentialAmount).toBe(450000);
        expect(opp!.realisticAmount).toBeCloseTo(270000, 5);
    });

    it('weights overdue receivables by age bucket and excludes the 0-30 day bucket entirely', () => {
        const invoices: Invoice[] = [
            makeInvoice({ dueDate: todayMinusDays(45), total: 100000 }), // 31-60 -> 70%
            makeInvoice({ dueDate: todayMinusDays(75), total: 100000 }), // 61-90 -> 40%
            makeInvoice({ dueDate: todayMinusDays(120), total: 100000 }), // 90+ -> 15%
            makeInvoice({ dueDate: todayMinusDays(10), total: 999999 }), // current -- must be excluded
        ];
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 0,
            diagnosis: makeDiagnosisResult([]),
            transactions: [],
            invoices,
            inventory: [],
        });
        const opp = result.oneTimeCashOpportunities.find(o => o.category === 'receivables-collection');
        expect(opp).toBeDefined();
        expect(opp!.potentialAmount).toBe(300000); // excludes the current 999999 invoice
        expect(opp!.realisticAmount).toBeCloseTo(100000 * 0.7 + 100000 * 0.4 + 100000 * 0.15, 5);
    });

    it('does not report a receivables opportunity when everything owed is current (0-30 days)', () => {
        const invoices: Invoice[] = [makeInvoice({ dueDate: todayMinusDays(10), total: 50000 })];
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 0, diagnosis: makeDiagnosisResult([]), transactions: [], invoices, inventory: [],
        });
        expect(result.oneTimeCashOpportunities.find(o => o.category === 'receivables-collection')).toBeUndefined();
    });

    it('applies a 70% haircut to the expense-concentration diagnosis as a recurring monthly saving', () => {
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 0,
            diagnosis: makeDiagnosisResult([diag({ id: 'expense-category-concentration', financialImpact: 20000, opportunity: 'Negotiate better rent', dimension: 'efficiency' })]),
            transactions: [], invoices: [], inventory: [],
        });
        const opp = result.recurringMonthlySavingsOpportunities.find(o => o.category === 'expense-concentration');
        expect(opp).toBeDefined();
        expect(opp!.realizationType).toBe('recurring-monthly-savings');
        expect(opp!.realisticAmount).toBeCloseTo(14000, 5);
        expect(opp!.actionNeeded).toBe('Negotiate better rent');
    });

    it('flags discount creep as a recurring saving when the discount rate is climbing', () => {
        const transactions: Transaction[] = [];
        // Prior window (31-60 days ago): 0% discount rate
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `p${i}`, date: todayMinusDays(40 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 10000, status: 'paid', discountAmount: 0 } as Transaction);
        }
        // Recent window: heavy discounting
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `r${i}`, date: todayMinusDays(5 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 8000, status: 'paid', discountAmount: 2000 } as Transaction);
        }
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 0, diagnosis: makeDiagnosisResult([]), transactions, invoices: [], inventory: [],
        });
        const opp = result.recurringMonthlySavingsOpportunities.find(o => o.category === 'discount-creep');
        expect(opp).toBeDefined();
        expect(opp!.potentialAmount).toBeGreaterThan(0);
        expect(opp!.realisticAmount).toBeCloseTo(opp!.potentialAmount * 0.8, 5);
    });

    it('does not flag discount creep when the discount rate is stable or falling', () => {
        const transactions: Transaction[] = [];
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `p${i}`, date: todayMinusDays(40 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 9000, status: 'paid', discountAmount: 1000 } as Transaction);
            transactions.push({ id: `r${i}`, date: todayMinusDays(5 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 9000, status: 'paid', discountAmount: 1000 } as Transaction);
        }
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 0, diagnosis: makeDiagnosisResult([]), transactions, invoices: [], inventory: [],
        });
        expect(result.recurringMonthlySavingsOpportunities.find(o => o.category === 'discount-creep')).toBeUndefined();
    });

    it('flags supplier cost pressure as an ongoing per-reorder saving, not a one-time amount', () => {
        const item: InventoryItem = {
            id: 'i1', name: 'Bag of Rice', category: 'Grocery', quantity: 10, unit: 'pcs',
            costPrice: 1150, sellingPrice: 1050, lowStockThreshold: 5,
            createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z',
            batches: [
                { id: 'b1', quantity: 10, remainingQuantity: 0, costPrice: 1000, supplier: 'Acme', purchaseDate: '2025-01-01', createdAt: '2025-01-01T00:00:00.000Z' },
                { id: 'b2', quantity: 20, remainingQuantity: 10, costPrice: 1150, supplier: 'Acme', purchaseDate: '2025-06-01', createdAt: '2025-06-01T00:00:00.000Z' },
            ],
            priceHistory: [{ date: '2025-01-01', sellingPrice: 1000, costPrice: 1000 }],
        };
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 0, diagnosis: makeDiagnosisResult([]), transactions: [], invoices: [], inventory: [item],
        });
        const opp = result.recurringMonthlySavingsOpportunities.find(o => o.category === 'supplier-cost-pressure');
        expect(opp).toBeDefined();
        expect(opp!.realizationType).toBe('recurring-monthly-savings');
        expect(opp!.realisticAmount).toBeCloseTo(opp!.potentialAmount * 0.5, 5);
    });

    it('totalInternalCapacity adds discretionary cash plus one-time opportunities only, never recurring savings', () => {
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 100000,
            diagnosis: makeDiagnosisResult([
                diag({ id: 'slow-moving-inventory', financialImpact: 100000, dimension: 'inventory' }),
                diag({ id: 'expense-category-concentration', financialImpact: 50000, dimension: 'efficiency' }),
            ]),
            transactions: [], invoices: [], inventory: [],
        });
        expect(result.totalAdditionalOneTimeCash).toBeCloseTo(60000, 5);
        expect(result.totalRecurringMonthlySavings).toBeCloseTo(35000, 5);
        expect(result.totalInternalCapacity).toBeCloseTo(160000, 5); // 100000 + 60000, NOT +35000
    });

    it('sorts opportunities within each group by realisticAmount descending', () => {
        const result = computeInternalFinancingEstimate({
            discretionaryCashToday: 0,
            diagnosis: makeDiagnosisResult([
                diag({ id: 'slow-moving-inventory', financialImpact: 50000, dimension: 'inventory' }),
            ]),
            transactions: [],
            invoices: [
                makeInvoice({ dueDate: todayMinusDays(100), total: 500000 }), // 90+ * 0.15 = 75000, bigger realistic than slow stock's 30000
            ],
            inventory: [],
        });
        expect(result.oneTimeCashOpportunities[0].category).toBe('receivables-collection');
        expect(result.oneTimeCashOpportunities[1].category).toBe('slow-moving-stock');
    });
});
