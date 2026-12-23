/**
 * Macro-Adjusted DSCR Stress Test — the forward-looking companion to
 * computeDSCR and computeInterestRateShock (finance.ts): those answer
 * "where does DSCR stand right now" and "what if the loan's own rate
 * changes" -- this answers "given what's ALREADY happening to this
 * business's own cost categories, where does DSCR land N months from now,
 * before a covenant is actually tested."
 *
 * Deliberately driven by MacroAssumption (types/index.ts) -- a real,
 * owner-logged belief about a specific driver/category (the same one
 * externalFactorsPanel.ts corroborates against the business's own
 * transactions) -- never a hypothetical dial the way
 * computeInterestRateShock's shockPoints is. Only driver:'inflation'
 * assumptions apply here: a 'demand' assumption is a revenue-side belief,
 * out of scope for a cost-side covenant stress test.
 *
 * Same "a specific lever moves forward in time, show the consequence"
 * shape as supplierTermsShock.ts -- here the lever is "my linked cost
 * categories keep inflating at the rate I've already logged," not a
 * hypothetical the owner dials in on the spot.
 *
 * Deliberately a simple linear projection (exposedExpense * monthly rate
 * * horizonMonths), not a compounding model -- these rates are the
 * owner's own estimate, not a measured series, and compounding them would
 * dress up that estimate with a precision it doesn't have. Revenue is
 * held flat over the horizon, the same conservative "costs rarely fall as
 * fast as sales do" convention covenantTracking.ts's own headroomAsRevenuePct
 * already uses, mirrored here for the opposite direction: a forward cost
 * shock, holding revenue steady, is the conservative read for a lender.
 */
import { Transaction, MacroAssumption, Loan } from '../types';
import { computeDSCR, DSCRResult } from './finance';
import { localDateStr } from './localDate';

const STRESS_HORIZON_MONTHS = 6;

export type MacroDscrSeverity = 'breach' | 'at-risk' | 'safe';

export interface MacroAdjustedDscrResult {
    available: boolean;
    reason?: string;
    covenantMinDSCR: number;
    currentDSCR: number;
    currentStatus: DSCRResult['status'];
    currentNetOperatingIncome: number;
    totalDebtService: number;
    // What share of trailing expenses sits in a category linked to at
    // least one driver:'inflation' MacroAssumption -- 0 means the owner's
    // logged assumptions (if any) don't actually touch where this
    // business spends money, so there's nothing real to stress against.
    exposedCostPct: number;
    exposedExpense: number;
    // Blended monthly momentum across the relevant assumptions, weighted
    // by each one's own linked-category $ exposure -- a high-inflation
    // category the business barely spends in doesn't dominate the blend.
    monthlyMomentumPct: number;
    horizonMonths: number;
    projectedExtraCost: number;
    projectedNetOperatingIncome: number;
    projectedDSCR: number;
    willBreach: boolean; // passes today but projected to breach within the horizon
    severity: MacroDscrSeverity;
    narrative: string;
}

const UNAVAILABLE = (reason: string, covenantMinDSCR: number): MacroAdjustedDscrResult => ({
    available: false, reason, covenantMinDSCR, currentDSCR: 0, currentStatus: 'danger',
    currentNetOperatingIncome: 0, totalDebtService: 0, exposedCostPct: 0, exposedExpense: 0,
    monthlyMomentumPct: 0, horizonMonths: STRESS_HORIZON_MONTHS, projectedExtraCost: 0,
    projectedNetOperatingIncome: 0, projectedDSCR: 0, willBreach: false, severity: 'safe',
    narrative: reason,
});

// Same trailing-12-months window computeDSCR's own netOperatingIncome
// uses, and the same 'Loan Repayment' exclusion -- exposedExpense/
// totalExpense need to be measured against the identical base
// computeDSCR's own expense figure came from, or exposedCostPct would be
// comparing two different denominators without saying so.
function trailingExpensesByCategory(transactions: Transaction[]): { total: number; byCategory: Map<string, number> } {
    const cutoff = new Date();
    cutoff.setFullYear(cutoff.getFullYear() - 1);
    const cutoffStr = localDateStr(cutoff);
    const byCategory = new Map<string, number>();
    let total = 0;
    for (const t of transactions) {
        if (t.type !== 'expense' || t.category === 'Loan Repayment' || t.date < cutoffStr) continue;
        const amt = t.amount ?? 0;
        total += amt;
        byCategory.set(t.category, (byCategory.get(t.category) ?? 0) + amt);
    }
    return { total, byCategory };
}

export function computeMacroAdjustedDscrStressTest(
    transactions: Transaction[],
    loans: Loan[],
    covenantMinDSCR: number,
    macroAssumptions: MacroAssumption[],
): MacroAdjustedDscrResult {
    if (covenantMinDSCR <= 0) {
        return UNAVAILABLE('No DSCR covenant to stress-test against — this needs a minimum DSCR figure, either from an existing loan\'s facility letter or a lender\'s proposed terms.', covenantMinDSCR);
    }
    if (transactions.length === 0) {
        return UNAVAILABLE('No transaction history yet to measure cash flow from.', covenantMinDSCR);
    }

    const dscr = computeDSCR(transactions, loans);
    if (dscr.totalDebtService <= 0) {
        return UNAVAILABLE('No debt service to test a covenant against — this applies once there\'s an active loan or a proposed one.', covenantMinDSCR);
    }

    const inflationAssumptions = macroAssumptions.filter(a => a.driver === 'inflation' && a.linkedCategories.length > 0 && a.periodMonths > 0);
    if (inflationAssumptions.length === 0) {
        return UNAVAILABLE('No logged cost-inflation assumptions to project forward yet — log one (e.g. a supplier price change) in Macro Assumptions first.', covenantMinDSCR);
    }

    const { total: totalExpense, byCategory } = trailingExpensesByCategory(transactions);
    if (totalExpense <= 0) {
        return UNAVAILABLE('No trailing expense history to apply a cost-inflation assumption against.', covenantMinDSCR);
    }

    // Each assumption is weighted by the real $ it touches (summed once
    // per category even if more than one assumption happens to name the
    // same category, so that overlap is never double-counted toward
    // exposedExpense) -- a category named by two assumptions still only
    // loses the cash it actually represents once.
    const touchedCategories = new Set<string>();
    let weightedMonthlySum = 0; // Σ (category $ exposure × that assumption's monthly rate)
    let exposedExpense = 0;
    for (const a of inflationAssumptions) {
        const monthlyRatePct = a.changePct / a.periodMonths;
        for (const category of a.linkedCategories) {
            const categoryExpense = byCategory.get(category) ?? 0;
            if (categoryExpense <= 0) continue;
            weightedMonthlySum += categoryExpense * monthlyRatePct;
            if (!touchedCategories.has(category)) {
                touchedCategories.add(category);
                exposedExpense += categoryExpense;
            }
        }
    }

    if (exposedExpense <= 0) {
        return UNAVAILABLE('The logged cost-inflation assumptions don\'t link to any category this business actually spends in, so there\'s nothing real to project forward.', covenantMinDSCR);
    }

    const exposedCostPct = (exposedExpense / totalExpense) * 100;
    // Weighted by the SAME categories' own $ exposure (not a plain
    // average across assumptions), so a high-rate assumption linked to a
    // tiny cost category doesn't dominate the blended rate it shouldn't.
    const monthlyMomentumPct = weightedMonthlySum / exposedExpense;

    const projectedExtraCost = exposedExpense * (monthlyMomentumPct / 100) * STRESS_HORIZON_MONTHS;
    const projectedNetOperatingIncome = dscr.netOperatingIncome - projectedExtraCost;
    const projectedDSCR = dscr.totalDebtService > 0 ? projectedNetOperatingIncome / dscr.totalDebtService : 999;

    const alreadyInBreach = dscr.dscr < covenantMinDSCR;
    const willBreach = !alreadyInBreach && projectedDSCR < covenantMinDSCR;
    const severity: MacroDscrSeverity = alreadyInBreach ? 'breach' : willBreach ? 'at-risk' : 'safe';

    const categoryList = [...touchedCategories].join(', ');
    const narrative = alreadyInBreach
        ? `DSCR is already below the ${covenantMinDSCR.toFixed(2)}x covenant today (${dscr.dscr.toFixed(2)}x) -- the ${STRESS_HORIZON_MONTHS}-month projection from ${categoryList} cost pressure only widens that gap.`
        : willBreach
            ? `DSCR passes today at ${dscr.dscr.toFixed(2)}x, but ${exposedCostPct.toFixed(0)}% of costs sit in ${categoryList} -- categories logged at roughly ${monthlyMomentumPct.toFixed(1)}%/month. Holding revenue flat, that pressure alone would take DSCR to about ${projectedDSCR.toFixed(2)}x within ${STRESS_HORIZON_MONTHS} months, below the ${covenantMinDSCR.toFixed(2)}x covenant.`
            : `DSCR holds at roughly ${projectedDSCR.toFixed(2)}x even after ${STRESS_HORIZON_MONTHS} months of ${categoryList} cost pressure at the logged rate -- above the ${covenantMinDSCR.toFixed(2)}x covenant.`;

    return {
        available: true,
        covenantMinDSCR,
        currentDSCR: dscr.dscr,
        currentStatus: dscr.status,
        currentNetOperatingIncome: dscr.netOperatingIncome,
        totalDebtService: dscr.totalDebtService,
        exposedCostPct,
        exposedExpense,
        monthlyMomentumPct,
        horizonMonths: STRESS_HORIZON_MONTHS,
        projectedExtraCost,
        projectedNetOperatingIncome,
        projectedDSCR,
        willBreach,
        severity,
        narrative,
    };
}
