/**
 * Internal Financing Estimator -- before a business applies for external
 * financing (slow, collateral-heavy, and often simply unavailable to an
 * SME with thin credit history), this estimates how much cash and ongoing
 * savings the business could realistically unlock from what it ALREADY
 * HAS, so borrowing only covers a genuine remaining gap rather than a
 * problem better-managed cash would have solved on its own.
 *
 * Every opportunity here distinguishes a POTENTIAL figure (the full,
 * best-case number) from a REALISTIC one (haircut-adjusted for how these
 * things actually play out), with the haircut's own reasoning stated
 * alongside it -- never presenting the full potential as if it were
 * already-realized cash. The haircut percentages are illustrative,
 * commonly-reasoned assumptions (same discipline computeLendingCapacityEstimate's
 * own comment already applies to its ranges), not figures from a specific
 * cited study:
 *  - Slow-moving stock (60% recovery): clearing stock that isn't selling
 *    at a healthy pace typically means a discount or bundle to move it
 *    quickly, not a sale at full carrying cost.
 *  - Overdue receivables (70% / 40% / 15% by age bucket): the older a
 *    receivable gets, the less likely it is ever collected in full --
 *    the SAME aging logic the Aging Report's own bucket thresholds
 *    already use, just paired with a collection-probability instead of
 *    just a total. The 0-30 day bucket is deliberately EXCLUDED here --
 *    that money is already counted in computeDiscretionaryCash's
 *    "expected near-term receivables," and double-counting it as a
 *    second, separate source of cash would overstate what's really
 *    available.
 *  - Expense-category concentration (70% of the diagnosis's own 10%
 *    estimate): financialDiagnosisEngine.ts already estimates 10% of the
 *    top expense category as a renegotiation opportunity; not every
 *    category is actually renegotiable, so this takes a further haircut
 *    on an already-conservative number rather than compounding
 *    optimism on optimism.
 *  - A widening discount pattern (80% recovery): discountForecast.ts's
 *    own margin-risk trend, reframed as "what reining discounting back
 *    to its earlier rate would keep" -- a real, recent, already-measured
 *    behavior, not a projection, so the haircut here is smaller.
 *  - Supplier cost pressure (50% of the per-reorder gap):
 *    supplierPricePressure.ts's own cost-vs-price gap, applied to the
 *    item's typical reorder size -- renegotiating or switching suppliers
 *    doesn't reliably close the whole gap, so only half is counted as
 *    realistic, and this is clearly framed as ONGOING savings on future
 *    reorders, never a lump sum available today.
 *
 * Nothing here is computed twice: slow-moving stock and receivables both
 * read from data this app already computes elsewhere (financialDiagnosisEngine's
 * diagnoses, computeAgingBuckets, computeDiscountTrend, detectSupplierPricePressure)
 * rather than a fresh, independent estimate that could silently disagree
 * with what the rest of the app already says about the same numbers.
 */
import { InventoryItem, Transaction, Invoice } from '../types';
import { DiagnosisResult } from './financialDiagnosisEngine';
import { computeAgingBuckets } from './finance';
import { computeDiscountTrend, computeMarginRiskWarning } from './discountForecast';
import { detectSupplierPricePressure } from './supplierPricePressure';
import { localDateStr } from './localDate';

export type InternalOpportunityCategory =
    | 'slow-moving-stock'
    | 'receivables-collection'
    | 'expense-concentration'
    | 'discount-creep'
    | 'supplier-cost-pressure';

export type RealizationType = 'one-time-cash' | 'recurring-monthly-savings';

export interface InternalFinancingOpportunity {
    category: InternalOpportunityCategory;
    realizationType: RealizationType;
    title: string;
    potentialAmount: number; // the full, best-case figure before any haircut
    realisticAmount: number; // haircut-adjusted -- the honest number to plan around
    haircutNote: string; // why realistic < potential, in plain language
    actionNeeded: string; // what the owner would actually have to do to realize it
}

export interface InternalFinancingEstimate {
    // What's already free to spend today, before acting on anything below
    // -- computeDiscretionaryCash's own result, passed through rather than
    // recomputed, so this screen's headline number can never disagree with
    // Margin Watch's.
    discretionaryCashToday: number;
    oneTimeCashOpportunities: InternalFinancingOpportunity[];
    recurringMonthlySavingsOpportunities: InternalFinancingOpportunity[];
    totalAdditionalOneTimeCash: number; // sum of realisticAmount, one-time category
    totalRecurringMonthlySavings: number; // sum of realisticAmount, recurring category
    // discretionaryCashToday + totalAdditionalOneTimeCash -- the one-time
    // figure to compare against "how much financing do I actually need,"
    // deliberately NOT adding the recurring monthly figure (a monthly
    // saving isn't a lump sum, even though it helps serviceability).
    totalInternalCapacity: number;
    summary: string;
}

export interface InternalFinancingEstimatorInput {
    discretionaryCashToday: number;
    diagnosis: DiagnosisResult;
    transactions: Transaction[];
    invoices: Invoice[];
    inventory: InventoryItem[];
    now?: Date;
}

const SLOW_STOCK_RECOVERY_RATE = 0.6;
const RECEIVABLES_PROBABILITY: Record<'31-60' | '61-90' | '90+', number> = {
    '31-60': 0.7,
    '61-90': 0.4,
    '90+': 0.15,
};
const EXPENSE_CONCENTRATION_HAIRCUT = 0.7;
const DISCOUNT_CREEP_RECOVERY_RATE = 0.8;
const SUPPLIER_PRESSURE_HAIRCUT = 0.5;

function findDiagnosis(diagnosis: DiagnosisResult, id: string) {
    return diagnosis.diagnoses.find(d => d.id === id) ?? null;
}

export function computeInternalFinancingEstimate(input: InternalFinancingEstimatorInput): InternalFinancingEstimate {
    const { discretionaryCashToday, diagnosis, transactions, invoices, inventory, now = new Date() } = input;

    const oneTime: InternalFinancingOpportunity[] = [];
    const recurring: InternalFinancingOpportunity[] = [];

    // -- Slow-moving stock --
    const slowMoving = findDiagnosis(diagnosis, 'slow-moving-inventory');
    if (slowMoving && slowMoving.financialImpact > 0) {
        const potential = slowMoving.financialImpact;
        oneTime.push({
            category: 'slow-moving-stock',
            realizationType: 'one-time-cash',
            title: 'Clear slow-moving stock',
            potentialAmount: potential,
            realisticAmount: potential * SLOW_STOCK_RECOVERY_RATE,
            haircutNote: `Clearing stock that isn't selling well usually needs a discount or bundle to move quickly -- realistic recovery is estimated at ${Math.round(SLOW_STOCK_RECOVERY_RATE * 100)}% of its carrying value, not the full amount.`,
            actionNeeded: 'Discount, bundle, or return these specific items to the supplier rather than holding and hoping they sell.',
        });
    }

    // -- Overdue receivables, excluding the 0-30 day bucket (already
    // counted in discretionaryCashToday) --
    const buckets = computeAgingBuckets(transactions, 'income', invoices);
    const bucket3160 = buckets.find(b => b.label === '31–60 days');
    const bucket6190 = buckets.find(b => b.label === '61–90 days');
    const bucket90plus = buckets.find(b => b.label === '90+ days');
    const overdueTotal = (bucket3160?.total ?? 0) + (bucket6190?.total ?? 0) + (bucket90plus?.total ?? 0);
    if (overdueTotal > 0) {
        const realistic =
            (bucket3160?.total ?? 0) * RECEIVABLES_PROBABILITY['31-60'] +
            (bucket6190?.total ?? 0) * RECEIVABLES_PROBABILITY['61-90'] +
            (bucket90plus?.total ?? 0) * RECEIVABLES_PROBABILITY['90+'];
        oneTime.push({
            category: 'receivables-collection',
            realizationType: 'one-time-cash',
            title: 'Collect overdue receivables',
            potentialAmount: overdueTotal,
            realisticAmount: realistic,
            haircutNote: 'The older a receivable gets, the less likely it is to be collected in full -- weighted here at roughly 70% for 31-60 days overdue, 40% for 61-90 days, and 15% for 90+ days overdue.',
            actionNeeded: 'Follow up directly with the slowest-paying customers, starting with the largest overdue balances; consider a deposit or shorter terms on future sales to them.',
        });
    }

    // -- Expense category concentration --
    const expenseConcentration = findDiagnosis(diagnosis, 'expense-category-concentration');
    if (expenseConcentration && expenseConcentration.financialImpact > 0) {
        const potential = expenseConcentration.financialImpact;
        recurring.push({
            category: 'expense-concentration',
            realizationType: 'recurring-monthly-savings',
            title: 'Renegotiate your largest expense category',
            potentialAmount: potential,
            realisticAmount: potential * EXPENSE_CONCENTRATION_HAIRCUT,
            haircutNote: 'Not every expense category can actually be renegotiated or reduced -- this takes a further discount on an already-conservative estimate.',
            actionNeeded: expenseConcentration.opportunity,
        });
    }

    // -- A recent, widening discount pattern --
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
                realizationType: 'recurring-monthly-savings',
                title: 'Rein in a widening discount pattern',
                potentialAmount: marginRisk.estimatedProfitImpact,
                realisticAmount: marginRisk.estimatedProfitImpact * DISCOUNT_CREEP_RECOVERY_RATE,
                haircutNote: `Your discount rate has climbed from ${discountTrend.priorRatePct.toFixed(0)}% to ${discountTrend.recentRatePct.toFixed(0)}% of gross sales in the last 30 days -- returning closer to the earlier rate keeps most, but not all, of that margin back.`,
                actionNeeded: 'Review which recent discounts were actually necessary to close a sale, versus given out of habit; tighten discount approval for the next sales cycle.',
            });
        }
    }

    // -- Supplier cost pressure, ongoing per future reorder --
    const pressureFlags = detectSupplierPricePressure(inventory);
    const supplierSavingsPerReorder = pressureFlags.reduce((sum, flag) => {
        const item = inventory.find(i => i.id === flag.itemId);
        const latestBatch = (item?.batches ?? [])
            .filter(b => b.costPrice === flag.latestCost)
            .sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate))[0];
        const typicalReorderQty = latestBatch?.quantity ?? 0;
        const impliedCostAtPricePace = flag.earliestCost * (1 + flag.priceGrowthPct / 100);
        const perUnitGap = Math.max(0, flag.latestCost - impliedCostAtPricePace);
        return sum + perUnitGap * typicalReorderQty;
    }, 0);
    if (supplierSavingsPerReorder > 0) {
        recurring.push({
            category: 'supplier-cost-pressure',
            realizationType: 'recurring-monthly-savings',
            title: 'Renegotiate supplier costs that have outrun your prices',
            potentialAmount: supplierSavingsPerReorder,
            realisticAmount: supplierSavingsPerReorder * SUPPLIER_PRESSURE_HAIRCUT,
            haircutNote: 'Renegotiating or switching suppliers rarely closes the full cost gap -- this is a per-reorder estimate, not a one-time amount, and only about half of it is realistic to expect.',
            actionNeeded: `Get a comparison quote for ${pressureFlags.slice(0, 2).map(f => f.itemName).join(', ')}${pressureFlags.length > 2 ? ', and others' : ''} before the next reorder.`,
        });
    }

    const totalAdditionalOneTimeCash = oneTime.reduce((s, o) => s + o.realisticAmount, 0);
    const totalRecurringMonthlySavings = recurring.reduce((s, o) => s + o.realisticAmount, 0);
    const totalInternalCapacity = discretionaryCashToday + totalAdditionalOneTimeCash;

    const summary = (oneTime.length === 0 && recurring.length === 0)
        ? 'No significant additional internal cash opportunities flagged right now beyond what you already have free to spend.'
        : `Beyond what's already free to spend today, there's a realistic ${oneTime.length > 0 ? 'one-time cash opportunity' : ''}${oneTime.length > 0 && recurring.length > 0 ? ' and ' : ''}${recurring.length > 0 ? 'ongoing monthly saving' : ''} worth looking at before applying for external financing.`;

    return {
        discretionaryCashToday,
        oneTimeCashOpportunities: oneTime.sort((a, b) => b.realisticAmount - a.realisticAmount),
        recurringMonthlySavingsOpportunities: recurring.sort((a, b) => b.realisticAmount - a.realisticAmount),
        totalAdditionalOneTimeCash,
        totalRecurringMonthlySavings,
        totalInternalCapacity,
        summary,
    };
}
