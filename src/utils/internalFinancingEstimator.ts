/**
 * Internal Financing Estimator -- the two genuinely NEW recurring-savings
 * opportunities for Business Resilience's "stay stable before you borrow"
 * section, layered on top of the real, already-existing
 * computeInternalFundingAssessment (internalFundingAssessment.ts), never a
 * second parallel estimate of the same one-time cash sources it already
 * covers (available cash today, slow-moving stock, overdue receivables).
 *
 * This file does NOT estimate supplier cost pressure as a currency figure --
 * internalFundingAssessment.ts's own header comment already explains why:
 * "there's no trustworthy way to turn 'a cost is rising' into a firm
 * currency saving without the owner actually acting on it; inventing one
 * would be exactly the kind of fabricated precision this app's other
 * engines... go out of their way to avoid." The qualitative flags are
 * already available on InternalFundingAssessment.costPressureFlags for a
 * caller that wants to show them as-is, without a number attached.
 *
 * The two opportunities added here use the SAME confidence vocabulary
 * InternalFundingSource already uses ('identified' | 'estimate'), not a
 * separate haircut-percentage system, so a business owner reads one
 * consistent confidence language across both the existing Internal Funding
 * screen and this one.
 */
import { Transaction } from '../types';
import { DiagnosisResult, findDiagnosisById } from './financialDiagnosisEngine';
import { InternalFundingAssessment } from './internalFundingAssessment';
import { computeDiscountTrend, computeMarginRiskWarning } from './discountForecast';
import { latestTransactionDate } from './finance';
import { localDateStr } from './localDate';

export type InternalOpportunityCategory = 'expense-concentration' | 'discount-creep';

export interface InternalFinancingOpportunity {
    category: InternalOpportunityCategory;
    title: string;
    amount: number;
    // Same vocabulary as InternalFundingSource: 'identified' = a real, dated
    // amount already measured from actual behavior; 'estimate' = inferred
    // from a modeled figure (financialDiagnosisEngine's own 10%-of-category
    // estimate), not a booked number.
    confidence: 'identified' | 'estimate';
    note: string;
    actionNeeded: string;
}

export interface InternalFinancingEstimate {
    // The real, existing assessment -- available cash, slow-moving stock,
    // overdue receivables, the stability warning, and the qualitative
    // supplier cost-pressure flags -- passed through, never recomputed.
    fundingAssessment: InternalFundingAssessment;
    recurringMonthlySavingsOpportunities: InternalFinancingOpportunity[];
    totalRecurringMonthlySavings: number;
    summary: string;
}

export interface InternalFinancingEstimatorInput {
    fundingAssessment: InternalFundingAssessment;
    diagnosis: DiagnosisResult;
    transactions: Transaction[];
}

const EXPENSE_CONCENTRATION_HAIRCUT = 0.7;

export function computeInternalFinancingEstimate(input: InternalFinancingEstimatorInput): InternalFinancingEstimate {
    const { fundingAssessment, diagnosis, transactions } = input;
    const now = latestTransactionDate(transactions) ?? new Date();

    const recurring: InternalFinancingOpportunity[] = [];

    // -- Expense category concentration --
    const expenseConcentration = findDiagnosisById(diagnosis, 'expense-category-concentration');
    if (expenseConcentration && expenseConcentration.financialImpact > 0) {
        recurring.push({
            category: 'expense-concentration',
            title: 'Renegotiate your largest expense category',
            amount: expenseConcentration.financialImpact * EXPENSE_CONCENTRATION_HAIRCUT,
            confidence: 'estimate',
            note: 'Not every expense category can actually be renegotiated or reduced -- this takes a further discount on an already-conservative modeled estimate, not a booked figure.',
            actionNeeded: expenseConcentration.opportunity,
        });
    }

    // -- A recent, widening discount pattern -- anchored to the latest
    // recorded transaction date, not the device clock, so an account whose
    // data lags real-world today doesn't silently find zero sales in both
    // comparison windows (same fix forecastSummary.ts already applies to
    // this identical call).
    const discountTrend = computeDiscountTrend(transactions, now);
    if (discountTrend.hasEnoughData) {
        const cutoff = new Date(now);
        cutoff.setDate(cutoff.getDate() - 30);
        const cutoffStr = localDateStr(cutoff);
        const recentRevenue = transactions
            .filter(t => t.type === 'income' && t.transactionCategory === 'sale' && t.date >= cutoffStr)
            .reduce((s, t) => s + (t.amount ?? 0), 0);
        const marginRisk = computeMarginRiskWarning(discountTrend, recentRevenue);
        if (marginRisk.show && marginRisk.estimatedProfitImpact > 0) {
            recurring.push({
                category: 'discount-creep',
                title: 'Rein in a widening discount pattern',
                amount: marginRisk.estimatedProfitImpact,
                confidence: 'identified',
                note: `Your discount rate has climbed from ${discountTrend.priorRatePct.toFixed(0)}% to ${discountTrend.recentRatePct.toFixed(0)}% of gross sales in the last 30 days -- a real, already-measured amount, though returning to the earlier rate isn't guaranteed.`,
                actionNeeded: 'Review which recent discounts were actually necessary to close a sale, versus given out of habit; tighten discount approval for the next sales cycle.',
            });
        }
    }

    const totalRecurringMonthlySavings = recurring.reduce((s, o) => s + o.amount, 0);

    const summary = recurring.length === 0
        ? 'No additional recurring savings opportunities flagged right now beyond the internal funding sources above.'
        : `Beyond the internal funding sources above, there's an ongoing monthly saving worth looking at before applying for external financing.`;

    return {
        fundingAssessment,
        recurringMonthlySavingsOpportunities: recurring.sort((a, b) => b.amount - a.amount),
        totalRecurringMonthlySavings,
        summary,
    };
}
