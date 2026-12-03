import { computeInternalFinancingEstimate } from '../utils/internalFinancingEstimator';
import { computeInternalFundingAssessment } from '../utils/internalFundingAssessment';
import { DiagnosisResult, RootCauseAnalysis } from '../utils/financialDiagnosisEngine';
import { Transaction } from '../types';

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

// A real, minimal InternalFundingAssessment via the actual engine, so
// these tests exercise the real pass-through rather than a hand-built fake
// that could silently drift from the real shape.
function makeFundingAssessment(cashBalance = 200000) {
    return computeInternalFundingAssessment([], [], [], [], [], cashBalance);
}

describe('computeInternalFinancingEstimate', () => {
    it('passes the funding assessment through unchanged', () => {
        const fundingAssessment = makeFundingAssessment(500000);
        const result = computeInternalFinancingEstimate({
            fundingAssessment, diagnosis: makeDiagnosisResult([]), transactions: [],
        });
        expect(result.fundingAssessment).toBe(fundingAssessment);
    });

    it('does not estimate a currency figure for supplier cost pressure at all', () => {
        const result = computeInternalFinancingEstimate({
            fundingAssessment: makeFundingAssessment(),
            diagnosis: makeDiagnosisResult([]),
            transactions: [],
        });
        expect(result.recurringMonthlySavingsOpportunities.find(o => (o.category as string) === 'supplier-cost-pressure')).toBeUndefined();
    });

    it('applies a 70% haircut to the expense-concentration diagnosis as a recurring monthly saving', () => {
        const result = computeInternalFinancingEstimate({
            fundingAssessment: makeFundingAssessment(),
            diagnosis: makeDiagnosisResult([diag({ id: 'expense-category-concentration', financialImpact: 20000, opportunity: 'Negotiate better rent', dimension: 'efficiency' })]),
            transactions: [],
        });
        const opp = result.recurringMonthlySavingsOpportunities.find(o => o.category === 'expense-concentration');
        expect(opp).toBeDefined();
        expect(opp!.confidence).toBe('estimate');
        expect(opp!.amount).toBeCloseTo(14000, 5);
        expect(opp!.actionNeeded).toBe('Negotiate better rent');
    });

    it('flags discount creep as a recurring saving when the discount rate is climbing, anchored to the latest transaction date', () => {
        const transactions: Transaction[] = [];
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `p${i}`, date: todayMinusDays(40 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 10000, status: 'paid', discountAmount: 0 } as Transaction);
        }
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `r${i}`, date: todayMinusDays(5 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 8000, status: 'paid', discountAmount: 2000 } as Transaction);
        }
        const result = computeInternalFinancingEstimate({
            fundingAssessment: makeFundingAssessment(), diagnosis: makeDiagnosisResult([]), transactions,
        });
        const opp = result.recurringMonthlySavingsOpportunities.find(o => o.category === 'discount-creep');
        expect(opp).toBeDefined();
        expect(opp!.confidence).toBe('identified');
        expect(opp!.amount).toBeGreaterThan(0);
    });

    it('still detects discount creep when the account\'s most recent transaction is well behind the real device clock', () => {
        // Everything anchored to "30 days before today" as the effective
        // latest transaction date, not real today -- this must still work
        // because computeInternalFinancingEstimate anchors on
        // latestTransactionDate(transactions), not new Date().
        const base = 30;
        const transactions: Transaction[] = [];
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `p${i}`, date: todayMinusDays(base + 40 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 10000, status: 'paid', discountAmount: 0 } as Transaction);
        }
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `r${i}`, date: todayMinusDays(base + 5 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 8000, status: 'paid', discountAmount: 2000 } as Transaction);
        }
        const result = computeInternalFinancingEstimate({
            fundingAssessment: makeFundingAssessment(), diagnosis: makeDiagnosisResult([]), transactions,
        });
        const opp = result.recurringMonthlySavingsOpportunities.find(o => o.category === 'discount-creep');
        expect(opp).toBeDefined();
    });

    it('does not flag discount creep when the discount rate is stable or falling', () => {
        const transactions: Transaction[] = [];
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `p${i}`, date: todayMinusDays(40 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 9000, status: 'paid', discountAmount: 1000 } as Transaction);
            transactions.push({ id: `r${i}`, date: todayMinusDays(5 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 9000, status: 'paid', discountAmount: 1000 } as Transaction);
        }
        const result = computeInternalFinancingEstimate({
            fundingAssessment: makeFundingAssessment(), diagnosis: makeDiagnosisResult([]), transactions,
        });
        expect(result.recurringMonthlySavingsOpportunities.find(o => o.category === 'discount-creep')).toBeUndefined();
    });

    it('sorts recurring opportunities by amount descending', () => {
        const transactions: Transaction[] = [];
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `p${i}`, date: todayMinusDays(40 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 10000, status: 'paid', discountAmount: 0 } as Transaction);
        }
        for (let i = 0; i < 3; i++) {
            transactions.push({ id: `r${i}`, date: todayMinusDays(5 + i), description: 'Sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 8000, status: 'paid', discountAmount: 2000 } as Transaction);
        }
        const result = computeInternalFinancingEstimate({
            fundingAssessment: makeFundingAssessment(),
            diagnosis: makeDiagnosisResult([diag({ id: 'expense-category-concentration', financialImpact: 1, dimension: 'efficiency' })]), // tiny -- should sort last
            transactions,
        });
        expect(result.recurringMonthlySavingsOpportunities[0].category).toBe('discount-creep');
    });

    it('totalRecurringMonthlySavings sums only the recurring opportunities, never the funding assessment total', () => {
        const result = computeInternalFinancingEstimate({
            fundingAssessment: makeFundingAssessment(),
            diagnosis: makeDiagnosisResult([diag({ id: 'expense-category-concentration', financialImpact: 50000, dimension: 'efficiency' })]),
            transactions: [],
        });
        expect(result.totalRecurringMonthlySavings).toBeCloseTo(35000, 5);
    });

    it('returns a positive-baseline summary when nothing is flagged', () => {
        const result = computeInternalFinancingEstimate({
            fundingAssessment: makeFundingAssessment(), diagnosis: makeDiagnosisResult([]), transactions: [],
        });
        expect(result.recurringMonthlySavingsOpportunities).toHaveLength(0);
        expect(result.summary).toMatch(/no additional recurring savings/i);
    });
});
