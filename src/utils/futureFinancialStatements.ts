/**
 * Future Financial Statements — a forward-looking, month-by-month P&L, Cash
 * Flow, and Balance Sheet, driven by adjustments the user actually enters
 * (a price/volume change, a cost change, a new hire, a new loan). This is
 * deliberately separate from:
 *  - computeCashFlowForecast (finance.ts): an 8-week near-term cash view
 *    built from recurring transactions/invoices/budgets, not lever-driven.
 *  - ForecastEngine (forecastEngine.ts): a 3-scenario (base/optimistic/
 *    pessimistic) cash-only projection, not a full 3-statement one and not
 *    adjustable by specific operational levers.
 *  - analysis.ts's modelX functions: single-shot "what would this one
 *    lever do" estimates, not a multi-month projected statement set.
 *
 * Baseline run-rate uses the trailing (up to) 3 recorded months, not
 * finance.income/expense (all-time cumulative totals — established
 * earlier as the wrong figure for anything meant to represent "recent" or
 * "current" activity). Receivables/payables are estimated from the
 * business's own recent DSO/DPO, not invented. Loan balances amortize from
 * their real current outstanding balance (loanMath's outstandingLoanBalance),
 * not from an assumed-perfect origination schedule.
 *
 * Every number here is a projection built from stated assumptions, not a
 * guarantee — the UI must keep saying so.
 */

import { Transaction, Loan, FinanceData, StaffMember, MacroAssumption, FutureEvent } from '../types';
import { computeWorkingCapitalMetrics } from './finance';
import { computeAllTimeMonthlyBuckets } from './trendAnalysis';
import { monthlyPayment, outstandingLoanBalance, loanPayoffDate } from './loanMath';
import { monthlySalaryCost } from './structuralSnapshot';
import { computeCostExposure } from './costExposure';
import { computeExternalRiskInsights, ExternalRiskInsight } from './externalRiskInsights';
import { computeSeasonalityPattern, seasonalIndexForCalendarMonth, calendarMonthForOffset, SeasonalityResult } from './seasonality';
import { isFixedCost } from './profitability';

export interface ForecastAdjustments {
    revenueGrowthPctPerMonth: number;  // compounding, can be negative — from a price change, volume change, or new-customer push
    expenseGrowthPctPerMonth: number;  // compounding, can be negative — general cost inflation or a cost-cutting effort. Applied to VARIABLE costs (isFixedCost, profitability.ts) whenever fixedCostGrowthPctPerMonth is set; applied to the whole expense base unchanged when it isn't.
    // Optional, separate compounding rate for costs profitability.ts's
    // isFixedCost already classifies as fixed (rent, salaries, insurance,
    // utilities...) -- a stagflation-style scenario where supply/variable
    // costs ease (or even fall, as volume drops) while a lease or payroll
    // commitment keeps rising can't be expressed by one blended rate.
    // undefined (the default) means "move together with expenseGrowthPctPerMonth",
    // identical to this field not existing -- every existing caller that
    // never sets it keeps today's exact behavior.
    fixedCostGrowthPctPerMonth?: number;
    oneOffMonthlyCostAdd: number;      // a flat new monthly cost from month 1 onward, e.g. a new hire's salary
    newLoanAmount: number;             // drawn at month 1, 0 to skip
    newLoanAnnualRatePct: number;
    newLoanTermMonths: number;
    discountPctChange: number;         // percentage points added to (or, negative, subtracted from) the average discount rate — a flat haircut on revenue every month, distinct in shape from compounding revenue growth
    receivableDelayDays: number;       // extra days added to the business's own observed DSO — how much slower customers pay, can be negative to model faster collection
    oneOffInventoryPurchase: number;   // a one-time extra stock buy at month 1 — a cash-to-inventory swap, not an expense, so it doesn't touch P&L
    applySeasonality: boolean;         // scale each projected month's organic revenue by that calendar month's own historical index (see seasonality.ts) — off by default, same "show it, let the owner decide" principle as every other lever here
}

export const NO_ADJUSTMENTS: ForecastAdjustments = {
    revenueGrowthPctPerMonth: 0,
    expenseGrowthPctPerMonth: 0,
    oneOffMonthlyCostAdd: 0,
    newLoanAmount: 0,
    newLoanAnnualRatePct: 0,
    newLoanTermMonths: 0,
    discountPctChange: 0,
    receivableDelayDays: 0,
    oneOffInventoryPurchase: 0,
    applySeasonality: false,
};

export interface ProjectedMonth {
    monthLabel: string; // 'Month 1', 'Month 2', ...
    // Profit & Loss
    revenue: number;
    operatingExpenses: number;
    profit: number;
    profitMargin: number;
    // Cash Flow Statement
    operatingCashFlow: number;
    financingCashFlow: number;
    investingCashFlow: number; // the one-off inventory purchase, month 1 only — a cash-to-inventory swap, not an operating cost
    netCashChange: number;
    endingCash: number;
    // Balance Sheet
    receivables: number;
    payables: number;
    loanBalance: number;
    otherAssets: number;
    otherLiabilities: number;
    totalAssets: number;
    totalLiabilities: number;
    equity: number;
}

export interface FutureFinancialStatements {
    baselineMonthlyRevenue: number;
    baselineMonthlyExpense: number;
    // baselineMonthlyFixedExpense + baselineMonthlyVariableExpense ===
    // baselineMonthlyExpense exactly -- same isFixedCost split
    // profitability.ts's breakeven engine uses, over the same trailing
    // window, so a caller (e.g. the What If? planner's "Fixed cost
    // change" lever) can show the owner what each rate would actually
    // apply to in real money, not just an abstract percentage.
    baselineMonthlyFixedExpense: number;
    baselineMonthlyVariableExpense: number;
    baselineMonthsUsed: number; // how many recent months fed the baseline — fewer = less reliable
    startingCash: number;
    startingLoanBalance: number;
    // What's already recorded elsewhere in the app, folded into the
    // projection automatically rather than left for the user to re-enter.
    activePayrollMonthlyCost: number;   // current active staff, at today's salaries
    payrollGapIncluded: number;         // the slice of that not yet showing up in the recent expense run-rate — added to every projected month
    unpaidInventoryPurchases: number;   // pending/overdue supplier bills specifically from inventory purchases
    knownPayables: number;              // all pending/overdue expense transactions (accounts payable) — already driving month-to-month cash flow via the payables estimate
    knownReceivables: number;           // all pending/overdue income transactions (accounts receivable) — already driving month-to-month cash flow via the receivables estimate
    existingLoanMonthlyPayment: number; // current active loans' combined scheduled payment — already amortizing in the projection
    // Cost Exposure's fastest-growing category, if one is currently rising
    // fast enough to trigger its own "if this continues" projection — that
    // category is compounded forward at its own observed pace instead of
    // being blended into the flat expenseGrowthPctPerMonth adjustment, so
    // e.g. a business with rising energy costs sees that cost keep outpacing
    // the rest of its expenses here too, not just on the Cost Exposure tab.
    riskAdjustedCategory: string | null;
    riskAdjustedCategoryMonthlySpend: number;   // current baseline monthly spend for that category
    riskAdjustedCategoryGrowthPct: number;      // its observed growth rate over riskAdjustedCategoryWindowMonths
    riskAdjustedCategoryWindowMonths: number;   // the window that growth rate applies to, so a caller can recompute the projection at any horizon
    riskAdjustedCategoryInsight: ExternalRiskInsight | null; // set when a macro assumption is linked and corroborated
    includedFutureEvents: (FutureEvent & { startMonth: number })[]; // every Known Future Event that actually falls within this horizon, so the UI can show what's already baked in
    seasonality: SeasonalityResult; // the business's own detected month-of-year revenue pattern, gated on data sufficiency -- see seasonality.ts
    // The logged driver:'interestRate' MacroAssumption this projection is
    // modeling against EXISTING loans, if any (most-recently-updated one
    // wins when more than one is logged) -- an auto-detected fact fed in
    // from Macro Assumptions, same "not a lever the user sets" shape as
    // riskAdjustedCategory above, not a new ForecastAdjustments field.
    // Unlike newLoanAnnualRatePct (a brand-new facility's rate, dialed in
    // by the user), this is "what if my EXISTING loans reprice" -- the gap
    // computeInterestRateShock (finance.ts) only answers as a single
    // today-vs-shocked snapshot, never fed into a month-by-month P&L/cash
    // projection until now.
    interestRateDriftAssumption: MacroAssumption | null;
    // The cumulative point shift (e.g. 2 meaning +2 percentage points)
    // applied to existing loans' rates by the final projected month --
    // ramps linearly from 0 to interestRateDriftAssumption.changePct over
    // its periodMonths, then holds flat. 0 when there's no assumption.
    interestRateDriftPointsAtHorizon: number;
    months: ProjectedMonth[];
}

// How many months ahead of today an event's date falls -- month 1 is the
// nearest projected month (same convention forecastSummary.ts's
// calendarMonthLabel uses), clamped to at least 1 so a past-due or
// current-month event still lands somewhere in the projection rather than
// vanishing.
function monthsAheadFromToday(dateStr: string, today: Date = new Date()): number {
    const d = new Date(`${dateStr}T00:00:00`);
    const monthsAhead = (d.getFullYear() * 12 + d.getMonth()) - (today.getFullYear() * 12 + today.getMonth());
    return Math.max(1, monthsAhead);
}

// Calendar-month difference, `to` minus `from` -- same (year*12+month)
// arithmetic monthsAheadFromToday already uses, generalized to two Date
// objects instead of a date string vs. today.
function monthsBetween(from: Date, to: Date): number {
    return (to.getFullYear() * 12 + to.getMonth()) - (from.getFullYear() * 12 + from.getMonth());
}

// Most-recently-updated driver:'interestRate' assumption, if the owner has
// logged one -- same "pick the one signal, don't blend many" simplicity as
// macroAdjustedDscrStressTest.ts's inflation handling, but this driver
// doesn't need linkedCategories the way a cost-side assumption does (a rate
// rise reprices a loan directly, it doesn't act through an expense
// category) -- the same exception the MacroAssumption type comment already
// carves out for driver:'demand'.
function pickInterestRateDriftAssumption(macroAssumptions: MacroAssumption[]): MacroAssumption | null {
    const candidates = macroAssumptions.filter(a => a.driver === 'interestRate' && a.periodMonths > 0);
    if (candidates.length === 0) return null;
    return [...candidates].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

// Ramps linearly from 0 to the assumption's full point shift by periodMonths,
// then holds flat -- "rates are rising by N points over the next Y months"
// read literally, not compounded (changePct here means percentage POINTS of
// rate movement, the same convention computeInterestRateShock's own
// shockPoints uses, unlike every cost-side MacroDriver above where changePct
// means a relative % change in a $ expense category).
function rateShiftForMonth(assumption: MacroAssumption, month: number): number {
    return assumption.changePct * Math.min(month, assumption.periodMonths) / assumption.periodMonths;
}

// Standard amortizing-loan monthly step: interest on the balance, the rest
// goes to principal, and the payment (and interest) stop once the balance
// hits zero — starting from the loan's real current outstanding balance,
// not a recomputed-from-origination schedule that could disagree with it.
function amortizeStep(balance: number, annualRatePct: number, payment: number): { interest: number; newBalance: number; actualPayment: number } {
    if (balance <= 0) return { interest: 0, newBalance: 0, actualPayment: 0 };
    // A zero (or missing) scheduled payment — a loan record with no valid
    // term — would otherwise let interest accrue every month with nothing
    // ever paid toward it, growing the balance without bound. Freeze it
    // instead of projecting a runaway liability from bad input data.
    if (payment <= 0) return { interest: 0, newBalance: balance, actualPayment: 0 };
    const monthlyRate = annualRatePct / 100 / 12;
    const interest = balance * monthlyRate;
    const actualPayment = Math.min(payment, balance + interest);
    const newBalance = Math.max(0, balance + interest - actualPayment);
    return { interest, newBalance, actualPayment };
}

export function buildFutureFinancialStatements(
    transactions: Transaction[],
    loans: Loan[],
    finance: FinanceData,
    adjustments: ForecastAdjustments,
    horizonMonths: number = 12,
    staff: StaffMember[] = [],
    macroAssumptions: MacroAssumption[] = [],
    futureEvents: FutureEvent[] = [],
    // Off only for the "true zero" comparison baseline the Impact Analysis
    // waterfalls (forecastChangeExplanation.ts) build against -- everywhere
    // else this stays true, so the projection keeps reflecting a genuinely
    // rising category the same way it always has. See riskAdjustedCategory
    // above for why this can't just be modeled as another ForecastAdjustments
    // field: it isn't a lever the user sets, it's a fact the engine detects.
    includeRiskAdjustedCategoryTrend: boolean = true,
    // Same "true-zero comparison baseline" escape hatch as
    // includeRiskAdjustedCategoryTrend above, for the same reason -- an
    // existing loan's rate drift is auto-detected from macroAssumptions,
    // not a lever the user sets via ForecastAdjustments.
    includeInterestRateMacroDrift: boolean = true,
): FutureFinancialStatements {
    const monthly = computeAllTimeMonthlyBuckets(transactions);
    const recentMonths = monthly.slice(-3);
    const baselineMonthsUsed = recentMonths.length;
    const baselineMonthlyRevenue = baselineMonthsUsed > 0
        ? recentMonths.reduce((s, m) => s + m.revenue, 0) / baselineMonthsUsed
        : 0;
    const baselineMonthlyExpense = baselineMonthsUsed > 0
        ? recentMonths.reduce((s, m) => s + m.expense, 0) / baselineMonthsUsed
        : 0;

    // Only computed (and only matters) when fixedCostGrowthPctPerMonth is
    // actually set below -- same transaction-level categorization
    // (isFixedCost, profitability.ts) and the same exclusions
    // (equityMovement, principalPortion) computeAllTimeMonthlyBuckets'
    // own expense bucket already applies, so fixedBaseline + variableBaseline
    // always sums back to baselineMonthlyExpense exactly, never a second,
    // independently-rounded split that could silently disagree with it.
    const recentMonthKeys = new Set(recentMonths.map(m => m.month));
    const baselineMonthlyFixedExpense = baselineMonthsUsed > 0
        ? transactions
            .filter(t => t.type === 'expense' && !t.equityMovement && isFixedCost(t) && recentMonthKeys.has((t.date || '').slice(0, 7)))
            .reduce((s, t) => s + (t.amount ?? 0) - (t.principalPortion || 0), 0) / baselineMonthsUsed
        : 0;
    const baselineMonthlyVariableExpense = Math.max(0, baselineMonthlyExpense - baselineMonthlyFixedExpense);

    // Running payroll doesn't post a transaction until it's actually run —
    // so a staff member added this week (or a raise not yet paid out) is
    // invisible to the trailing-expense baseline above until the first
    // payroll run lands. This compares what's committed (active staff at
    // today's salaries) against what's actually shown up in recent
    // "Salaries"-category expenses, and folds the gap in automatically —
    // otherwise the forecast would keep understating costs for any
    // business that just hired someone.
    const activePayrollMonthlyCost = staff
        .filter(m => m.status === 'active')
        .reduce((s, m) => s + monthlySalaryCost(m), 0);
    const recentSalariesExpense = recentMonths.length > 0
        ? recentMonths.reduce((s, m) => {
            const salariesInMonth = transactions
                .filter(t => t.type === 'expense' && t.category === 'Salaries' && (t.date || '').slice(0, 7) === m.month)
                .reduce((sum, t) => sum + (t.amount ?? 0), 0);
            return s + salariesInMonth;
        }, 0) / recentMonths.length
        : 0;
    const payrollGapIncluded = Math.max(0, activePayrollMonthlyCost - recentSalariesExpense);

    const wc = computeWorkingCapitalMetrics(transactions);
    const unpaidInventoryPurchases = transactions
        .filter(t => t.type === 'expense' && t.transactionCategory === 'purchase' && (t.status === 'pending' || t.status === 'overdue'))
        .reduce((s, t) => s + (t.amount ?? 0), 0);
    const dsoMonths = Math.max(0, wc.dso + adjustments.receivableDelayDays) / 30;
    const dpoMonths = wc.dpo / 30;

    const activeLoans = loans.filter(l => (l.status ?? 'active') === 'active');
    const startingLoanBalance = activeLoans.reduce((s, l) => s + outstandingLoanBalance(l), 0);
    const interestRateDriftAssumption = includeInterestRateMacroDrift ? pickInterestRateDriftAssumption(macroAssumptions) : null;
    const todayForDrift = new Date();
    // Each existing loan keeps paying its own original scheduled payment
    // until its own balance is gone — matches totalMonthlyLoanBurden's
    // convention elsewhere in the app -- UNLESS a rate-drift assumption is
    // active, in which case `rate`/`payment` are recomputed each month
    // below (baseRate/originalPayment/remainingTermMonths stay fixed,
    // captured once here, as the reference point that recomputation
    // ramps away from).
    const loanStates = activeLoans.map(l => {
        const originalPayment = monthlyPayment(l.principal, l.interestRate, l.termMonths);
        return {
            balance: outstandingLoanBalance(l),
            baseRate: l.interestRate ?? 0,
            rate: l.interestRate ?? 0,
            payment: originalPayment,
            originalPayment,
            // Calendar months remaining until this loan's own payoff date --
            // reused rather than re-derived, so this never disagrees with
            // loanPayoffDate's own notion of when the loan ends. Floored at
            // 1 so an already-overdue/near-end loan still gets one more
            // repriced payment instead of a zero-month amortization.
            remainingTermMonths: Math.max(1, monthsBetween(todayForDrift, loanPayoffDate(l))),
        };
    });
    // Captured BEFORE the projection loop can mutate `payment` -- this
    // field means "today's real scheduled payment" to every existing
    // consumer (see FutureFinancialStatementsScreen.tsx's own comment on
    // it), not "whatever month the loop last computed."
    const existingLoanMonthlyPaymentToday = loanStates.reduce((s, l) => s + l.originalPayment, 0);

    const newLoanPayment = adjustments.newLoanAmount > 0
        ? monthlyPayment(adjustments.newLoanAmount, adjustments.newLoanAnnualRatePct, adjustments.newLoanTermMonths)
        : 0;
    let newLoanBalance = 0;

    const startingCash = finance.cashBalance;
    // finance.assets = openingAssets + cashBalance + registeredAssetsValue
    // (computeFinance) — it never includes receivables in the first place,
    // so subtracting wc.accountsReceivable here as well as adding it back
    // in as its own "receivables" line double-counted it, understating
    // total projected assets (and equity) by the full receivables amount
    // every month.
    const otherAssets = Math.max(0, finance.assets - finance.cashBalance);
    const otherLiabilities = Math.max(0, finance.liabilities - startingLoanBalance);

    let cash = startingCash;
    let prevReceivables = wc.accountsReceivable;
    let prevPayables = wc.accountsPayable;

    // Cost Exposure's own "if this continues" trigger (projectedImpact) is
    // reused here rather than re-deriving a threshold, so this forecast and
    // the Cost Exposure tab agree on when a category is rising fast enough
    // to be worth projecting on its own trajectory instead of blending into
    // the flat expense-growth adjustment.
    const costExposure = computeCostExposure(transactions);
    const riskImpact = costExposure.available ? costExposure.projectedImpact : null;
    const costExposureWindowMonths = costExposure.available ? costExposure.windowMonths : 3;
    const riskAdjustedCategory = riskImpact?.category ?? null;
    const riskAdjustedCategoryMonthlySpend = riskImpact?.currentMonthlySpend ?? 0;
    const riskAdjustedCategoryGrowthPct = riskImpact?.observedGrowthPct ?? 0;
    const restOfExpenseBaseline = Math.max(0, baselineMonthlyExpense - riskAdjustedCategoryMonthlySpend);
    // Same fixed/variable split as baselineMonthlyFixedExpense above, minus
    // whatever share of it the risk-adjusted category itself contributes --
    // keeps restOfVariableBase + restOfFixedBase === restOfExpenseBaseline
    // exactly, the same identity the un-adjusted baseline split holds.
    const riskAdjustedCategoryFixedSpend = riskAdjustedCategory && baselineMonthsUsed > 0
        ? transactions
            .filter(t => t.type === 'expense' && !t.equityMovement && isFixedCost(t) && t.category === riskAdjustedCategory && recentMonthKeys.has((t.date || '').slice(0, 7)))
            .reduce((s, t) => s + (t.amount ?? 0) - (t.principalPortion || 0), 0) / baselineMonthsUsed
        : 0;
    const restOfFixedBase = Math.max(0, baselineMonthlyFixedExpense - riskAdjustedCategoryFixedSpend);
    const restOfVariableBase = Math.max(0, restOfExpenseBaseline - restOfFixedBase);
    const riskAdjustedCategoryInsight = riskImpact
        ? computeExternalRiskInsights(transactions, macroAssumptions).insights.find(i => i.category === riskImpact.category) ?? null
        : null;

    const months: ProjectedMonth[] = [];

    // Each event's start month, computed once -- a recurring event applies
    // from that month onward, a one-time event applies only in that exact
    // month. Added on top of the compounding/discount-adjusted baseline
    // (not blended into it), since a known future contract or hire isn't
    // part of the organic trend those levers model.
    const eventsWithStartMonth = futureEvents.map(ev => ({ ...ev, startMonth: monthsAheadFromToday(ev.date) }));
    const includedFutureEvents = eventsWithStartMonth.filter(ev => ev.startMonth <= horizonMonths);
    let cumulativeOneOffEventOutflowAssets = 0;

    const seasonality = computeSeasonalityPattern(transactions);

    // A flatter haircut than the compounding growth rate above -- every
    // month's revenue takes the same proportional discount hit, rather than
    // one that widens (or narrows) over the horizon the way compounding
    // growth does. Clamped so an entered discount swing can't push revenue
    // negative.
    const discountMultiplier = Math.max(0, 1 - adjustments.discountPctChange / 100);

    // Fixed costs compound at their own rate when the caller sets one;
    // otherwise they move together with variable costs at
    // expenseGrowthPctPerMonth, identical to this lever not existing.
    const fixedGrowthPct = adjustments.fixedCostGrowthPctPerMonth ?? adjustments.expenseGrowthPctPerMonth;
    const growExpenseBase = (variableBase: number, fixedBase: number, month: number) =>
        variableBase * Math.pow(1 + adjustments.expenseGrowthPctPerMonth / 100, month)
        + fixedBase * Math.pow(1 + fixedGrowthPct / 100, month);

    for (let m = 1; m <= horizonMonths; m++) {
        // Known Future Events active this month -- a recurring event
        // contributes every month from its start month onward; a one-time
        // event contributes only in its exact start month.
        let eventRevenue = 0, eventExpense = 0, eventOneTimeInflow = 0, eventOneTimeOutflow = 0;
        for (const ev of eventsWithStartMonth) {
            if (ev.recurring) {
                if (m < ev.startMonth) continue;
                if (ev.direction === 'inflow') eventRevenue += ev.amount; else eventExpense += ev.amount;
            } else {
                if (m !== ev.startMonth) continue;
                if (ev.direction === 'inflow') eventOneTimeInflow += ev.amount; else eventOneTimeOutflow += ev.amount;
            }
        }
        cumulativeOneOffEventOutflowAssets += eventOneTimeOutflow;

        // Seasonality scales only the organic, growth/discount-adjusted
        // baseline -- a Known Future Event is a specific known amount, not
        // subject to the business's general month-of-year pattern.
        const seasonalMultiplier = adjustments.applySeasonality
            ? seasonalIndexForCalendarMonth(seasonality, calendarMonthForOffset(m))
            : 1;
        const revenue = baselineMonthlyRevenue * Math.pow(1 + adjustments.revenueGrowthPctPerMonth / 100, m) * discountMultiplier * seasonalMultiplier + eventRevenue;
        // The at-risk category compounds at its own observed pace (per
        // costExposureWindowMonths, not per single month — spendGrowthPct is
        // defined over that window) instead of being smoothed into the flat
        // adjustment, so a rising energy or FX-linked cost keeps outpacing
        // the rest of the business's expenses here the same way it does on
        // the Cost Exposure tab.
        const operatingExpenses = (riskAdjustedCategory && includeRiskAdjustedCategoryTrend)
            ? growExpenseBase(restOfVariableBase, restOfFixedBase, m)
                + riskAdjustedCategoryMonthlySpend * Math.pow(1 + riskAdjustedCategoryGrowthPct / 100, m / costExposureWindowMonths)
                + adjustments.oneOffMonthlyCostAdd + payrollGapIncluded + eventExpense
            : growExpenseBase(baselineMonthlyVariableExpense, baselineMonthlyFixedExpense, m)
                + adjustments.oneOffMonthlyCostAdd + payrollGapIncluded + eventExpense;
        const profit = revenue - operatingExpenses;
        const profitMargin = revenue > 0 ? (profit / revenue) * 100 : 0;

        const receivables = revenue * dsoMonths;
        const payables = operatingExpenses * dpoMonths;
        const operatingCashFlow = profit - (receivables - prevReceivables) + (payables - prevPayables);
        prevReceivables = receivables;
        prevPayables = payables;

        // Financing: existing loans' payments, a new loan drawn in month 1,
        // and the new loan's own payments from month 1 onward.
        if (interestRateDriftAssumption) {
            // Reprice each existing loan this month: the new effective rate
            // (base + this month's ramped point shift), and a payment
            // recomputed off the CURRENT balance and the term remaining
            // from here -- same "payment adjusts, payoff date holds" model
            // a real variable-rate facility reprices under, rather than
            // leaving the payment flat and letting the balance quietly
            // grow (or shrink) against it.
            const shift = rateShiftForMonth(interestRateDriftAssumption, m);
            for (const state of loanStates) {
                state.rate = Math.max(0, state.baseRate + shift);
                const remaining = Math.max(1, state.remainingTermMonths - (m - 1));
                state.payment = monthlyPayment(state.balance, state.rate, remaining);
            }
        }
        let existingLoanPaymentTotal = 0;
        for (const state of loanStates) {
            const step = amortizeStep(state.balance, state.rate, state.payment);
            state.balance = step.newBalance;
            existingLoanPaymentTotal += step.actualPayment;
        }
        let financingCashFlow = -existingLoanPaymentTotal;
        if (m === 1 && adjustments.newLoanAmount > 0) {
            financingCashFlow += adjustments.newLoanAmount;
            newLoanBalance = adjustments.newLoanAmount;
        }
        if (newLoanBalance > 0) {
            // Same month the loan is drawn, its first payment is also due —
            // the balance-reduction step and the cash outflow for that
            // payment must both happen in month 1, not just the balance
            // side (a prior version silently skipped deducting month 1's
            // payment from cash while still reducing the balance for it,
            // undercounting total interest paid by one payment).
            const step = amortizeStep(newLoanBalance, adjustments.newLoanAnnualRatePct, newLoanPayment);
            newLoanBalance = step.newBalance;
            financingCashFlow -= step.actualPayment;
        }

        // A one-time extra stock buy, drawn down at month 1 — cash converts
        // into inventory, so it leaves cash but isn't an operating expense
        // (unlike a recurring cost, it doesn't touch profit) and isn't loan
        // financing either, hence its own investingCashFlow line. One-time
        // Future Events share the same treatment: an outflow (e.g.
        // equipment) swaps cash for another asset rather than reducing
        // equity, so it accumulates into otherAssets from its own month
        // onward, not retroactively into earlier months. A one-time inflow
        // (e.g. a lump-sum contract payment) has no offsetting asset --
        // it's a genuine cash gain, so it's left to raise equity like any
        // other windfall this simplified model doesn't route through a P&L
        // line.
        const investingCashFlow = (m === 1 ? -adjustments.oneOffInventoryPurchase : 0) + eventOneTimeInflow - eventOneTimeOutflow;
        const monthOtherAssets = otherAssets + adjustments.oneOffInventoryPurchase + cumulativeOneOffEventOutflowAssets;

        const netCashChange = operatingCashFlow + financingCashFlow + investingCashFlow;
        cash += netCashChange;

        const loanBalance = loanStates.reduce((s, l) => s + l.balance, 0) + newLoanBalance;
        const totalAssets = cash + receivables + monthOtherAssets;
        const totalLiabilities = loanBalance + otherLiabilities;
        // Equity is the accounting identity (assets - liabilities), not
        // independently tracked — this forecast doesn't model owner draws,
        // dividends, or capital injections beyond the new loan, so retained
        // profit is the main thing moving it month to month.
        const equity = totalAssets - totalLiabilities;

        months.push({
            monthLabel: `Month ${m}`,
            revenue, operatingExpenses, profit, profitMargin,
            operatingCashFlow, financingCashFlow, investingCashFlow, netCashChange, endingCash: cash,
            receivables, payables, loanBalance, otherAssets: monthOtherAssets, otherLiabilities,
            totalAssets, totalLiabilities, equity,
        });
    }

    const interestRateDriftPointsAtHorizon = interestRateDriftAssumption
        ? rateShiftForMonth(interestRateDriftAssumption, horizonMonths)
        : 0;

    return {
        baselineMonthlyRevenue, baselineMonthlyExpense, baselineMonthlyFixedExpense, baselineMonthlyVariableExpense, baselineMonthsUsed, startingCash, startingLoanBalance,
        activePayrollMonthlyCost, payrollGapIncluded, unpaidInventoryPurchases,
        knownPayables: wc.accountsPayable, knownReceivables: wc.accountsReceivable, existingLoanMonthlyPayment: existingLoanMonthlyPaymentToday,
        riskAdjustedCategory, riskAdjustedCategoryMonthlySpend, riskAdjustedCategoryGrowthPct,
        riskAdjustedCategoryWindowMonths: costExposureWindowMonths, riskAdjustedCategoryInsight,
        includedFutureEvents,
        seasonality,
        interestRateDriftAssumption, interestRateDriftPointsAtHorizon,
        months,
    };
}
