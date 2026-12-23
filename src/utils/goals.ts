import {
    FinancialGoal, GoalType, GoalStatus, GoalStrategy,
    StrategyAction, FinanceData, Transaction, BusinessSettings, Loan,
} from '../types';
import { getTopCategories, getMonthlyExpenseAverage, computeCustomerConcentration, computeSupplierConcentration } from './finance';
import { isOverdueIncomeTransaction } from './overdueTransactions';
import { computeMonthlyBaseline } from './analysis';
import { computeHistoricalMonthlyTrend } from './trendAnalysis';
import { totalMonthlyLoanBurden } from './loanMath';
import { computeCustomerFrequencyTrend, computeLatestCustomerFrequency } from './customerMetrics';

// ─── Deadline math ─────────────────────────────────────────────────────────
//
// goal.deadline is a bare "YYYY-MM-DD" string. `new Date(goal.deadline)`
// parses that as UTC midnight, not local midnight -- in any positive-UTC
// -offset timezone (Nigeria, UAE, etc.) that shifts the reference point
// within the day, under/over-counting how many days remain by up to a full
// day. Same fix already proven in invoiceReminders.ts. Every place in this
// codebase that needs "time left until a goal's deadline" should go through
// these two functions rather than re-parsing/re-deriving it independently --
// three separate reimplementations of this (in goalForecastGap.ts and twice
// in goalAlignment.ts) used to disagree with each other, most visibly right
// around month boundaries and when the deadline was only days away.
export function parseDeadlineLocal(deadline: string): Date {
    return new Date(deadline + 'T00:00:00');
}

// Whole days remaining (negative if the deadline has passed), measured
// midnight-to-midnight in local time on both sides so the result isn't
// skewed by what time of day `anchor` happens to carry.
export function daysUntilDeadline(deadline: string, anchor: Date = new Date()): number {
    const due = parseDeadlineLocal(deadline);
    const anchorMidnight = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
    return Math.round((due.getTime() - anchorMidnight.getTime()) / 86400000);
}

// Continuous (not rounded-to-nearest-integer) months remaining. Rounding to
// the nearest whole month used to mean a deadline just 10-15 days out
// rounded down to "0 months left" and got treated as "deadline has
// arrived" -- a continuous fraction (e.g. 0.33 months) fixes that at the
// source for every caller instead of each one needing its own guard.
export function monthsUntilDeadline(deadline: string, anchor: Date = new Date()): number {
    return daysUntilDeadline(deadline, anchor) / 30;
}

// ─── Goal progress computation ────────────────────────────────────────────────

export function computeGoalCurrent(
    goal: FinancialGoal,
    finance: FinanceData,
    transactions: Transaction[],
): number {
    switch (goal.type) {
        case 'revenue_growth': return finance.income;
        case 'margin_improvement': return parseFloat(finance.margin.toFixed(2));
        case 'cost_reduction': return finance.expense;
        case 'cash_reserve': return finance.cashBalance;
        case 'reduce_overdue_ar': {
            // isOverdueIncomeTransaction, not a raw status check -- nothing
            // ever writes status: 'overdue' onto a real transaction, so this
            // goal's progress read 0 (and could never move) regardless of
            // how much AR was genuinely overdue.
            const overdue = transactions.filter(t => t.type === 'income' && isOverdueIncomeTransaction(t));
            return overdue.reduce((s, t) => s + (t.amount ?? 0), 0);
        }
        case 'customer_concentration': return computeCustomerConcentration(transactions)[0]?.percentage ?? 0;
        case 'supplier_concentration': return computeSupplierConcentration(transactions)[0]?.percentage ?? 0;
        case 'customer_frequency': return parseFloat(computeLatestCustomerFrequency(transactions).toFixed(2));
        case 'custom': return goal.currentValue;
        default: return 0;
    }
}

export function computeGoalProgress(goal: FinancialGoal): number {
    const { type, baselineValue, targetValue, currentValue } = goal;

    if (type === 'cost_reduction' || type === 'reduce_overdue_ar' || type === 'customer_concentration' || type === 'supplier_concentration') {
        const needed = baselineValue - targetValue;
        if (!isFinite(needed) || needed <= 0) return currentValue <= targetValue ? 100 : 0;
        const achieved = baselineValue - currentValue;
        const pct = (achieved / needed) * 100;
        return isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
    }

    const needed = targetValue - baselineValue;
    if (!isFinite(needed) || needed <= 0) return currentValue >= targetValue ? 100 : 0;
    const achieved = currentValue - baselineValue;
    const pct = (achieved / needed) * 100;
    return isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
}

export function computeGoalStatus(goal: FinancialGoal): GoalStatus {
    const { progress, deadline } = goal;
    if (progress >= 100) return 'achieved';

    const today = new Date();
    const due = parseDeadlineLocal(deadline);
    const created = new Date(goal.createdAt);

    const totalDays = Math.max(1, (due.getTime() - created.getTime()) / 86400000);
    const elapsedDays = (today.getTime() - created.getTime()) / 86400000;
    const expectedProgress = Math.min(100, (elapsedDays / totalDays) * 100);

    const lag = expectedProgress - progress;
    if (lag <= 10) return 'on_track';
    if (lag <= 30) return 'at_risk';
    return 'off_track';
}

export function refreshGoal(
    goal: FinancialGoal,
    finance: FinanceData,
    transactions: Transaction[],
): FinancialGoal {
    const currentValue = computeGoalCurrent(goal, finance, transactions);
    const updated = { ...goal, currentValue };
    const progress = computeGoalProgress(updated);
    const status = computeGoalStatus({ ...updated, progress });
    return { ...updated, progress, status };
}

// True for goal types where LOWER is progress (cost, overdue AR,
// concentration) -- same direction computeGoalProgress already uses, kept
// here as one named check instead of repeating the same four-type list
// wherever a goal's direction matters.
export function isReductionGoal(type: GoalType): boolean {
    return type === 'cost_reduction' || type === 'reduce_overdue_ar'
        || type === 'customer_concentration' || type === 'supplier_concentration';
}

// ─── Goal checkpoints -- calendar-anchored progress tracking ─────────────────
//
// The Goal Bridge's own "Milestones" are deliberately a forward-looking
// "what to aim for from today" plan, recomputed fresh every time it's
// viewed -- which means their month numbers are relative to "now," not
// fixed calendar dates, so there's nothing to check a past one against.
// This is the other half: FIXED checkpoints anchored to the goal's real
// createdAt/deadline (set once, never shifting), so a checkpoint whose date
// has already passed can honestly be compared against where the goal
// actually stands today -- "ahead of this checkpoint" / "behind this
// checkpoint" -- not just a list of future targets with no feedback.
//
// Deliberately NOT a claim about what the goal's value WAS on that past
// date (this app keeps no historical snapshot of goal.currentValue over
// time) -- every checkpoint still compares against TODAY's real
// currentValue, worded as "as of today" rather than implying a historical
// read it doesn't have.
export interface GoalCheckpoint {
    month: number;           // months since goal.createdAt
    date: string;            // ISO date this checkpoint falls on
    targetValue: number;     // interpolated baseline -> target at this fraction of the timeline
    isFinal: boolean;
    state: 'upcoming' | 'ahead' | 'behind';
    // How far today's real currentValue is from this checkpoint's target --
    // 0 for 'upcoming' (nothing to compare yet).
    varianceValue: number;
}

export function computeGoalCheckpoints(goal: FinancialGoal): GoalCheckpoint[] {
    const created = new Date(goal.createdAt);
    const due = parseDeadlineLocal(goal.deadline);
    const totalDays = Math.max(1, (due.getTime() - created.getTime()) / 86400000);
    const totalMonths = Math.max(1, totalDays / 30);
    // Same "~4-5 checkpoints" cadence calculateGoalBridge's own milestones
    // use, so the two never disagree about how granular a goal's plan
    // should feel.
    const stepSize = Math.max(1, Math.ceil(totalMonths / 4));
    const todayDays = (Date.now() - created.getTime()) / 86400000;
    const reducing = isReductionGoal(goal.type);

    const checkpointAt = (month: number, isFinal: boolean): GoalCheckpoint => {
        const frac = Math.min(1, month / totalMonths);
        const targetValue = goal.baselineValue + (goal.targetValue - goal.baselineValue) * frac;
        const date = new Date(created);
        date.setDate(date.getDate() + Math.round(month * 30));
        const hasPassed = todayDays >= month * 30;
        const met = reducing ? goal.currentValue <= targetValue : goal.currentValue >= targetValue;
        return {
            month,
            date: date.toISOString().slice(0, 10),
            targetValue: Math.round(targetValue * 100) / 100,
            isFinal,
            state: !hasPassed ? 'upcoming' : met ? 'ahead' : 'behind',
            varianceValue: hasPassed ? Math.abs(goal.currentValue - targetValue) : 0,
        };
    };

    const checkpoints: GoalCheckpoint[] = [];
    for (let month = stepSize; month < totalMonths; month += stepSize) {
        checkpoints.push(checkpointAt(month, false));
    }
    checkpoints.push(checkpointAt(totalMonths, true));
    return checkpoints;
}

// ─── Strategy generation ──────────────────────────────────────────────────────

export function generateStrategy(
    goal: FinancialGoal,
    finance: FinanceData,
    transactions: Transaction[],
    settings: BusinessSettings,
): GoalStrategy {
    const { currency } = settings;
    const actions: StrategyAction[] = [];
    const topExpenses = getTopCategories(transactions, 'expense', 3);
    const topIncome = getTopCategories(transactions, 'income', 3);
    const overdueAR = transactions.filter(t => t.type === 'income' && isOverdueIncomeTransaction(t));
    const overdueARTotal = overdueAR.reduce((s, t) => s + (t.amount ?? 0), 0);

    switch (goal.type) {

        case 'revenue_growth': {
            const gap = goal.targetValue - finance.income;
            actions.push({
                priority: 'high',
                title: 'Close the revenue gap',
                detail: `You need ${currency}${Math.max(0, gap).toLocaleString()} more in revenue to hit your target. Focus efforts on your top income category first.`,
                metric: `Current: ${currency}${finance.income.toLocaleString()} / Target: ${currency}${goal.targetValue.toLocaleString()}`,
            });
            if (topIncome.length > 0) {
                actions.push({
                    priority: 'high',
                    title: `Double down on "${topIncome[0].category}"`,
                    detail: `This is your highest-revenue category (${currency}${topIncome[0].amount.toLocaleString()}). Expand capacity, upsell, or acquire new customers in this segment.`,
                    metric: `Top revenue source`,
                });
            }
            if (topIncome.length < 3) {
                actions.push({
                    priority: 'medium',
                    title: 'Diversify income sources',
                    detail: 'You have fewer than 3 active income categories. Adding new revenue streams reduces concentration risk and opens growth paths.',
                });
            }
            {
                // Repeat vs one-off customers, from the business's own
                // income transactions (computeCustomerConcentration's
                // txCount per customer) -- the closest real signal this app
                // has to "customer retention," never a fabricated
                // satisfaction or churn number it has no data for.
                const customers = computeCustomerConcentration(transactions);
                const repeatCustomers = customers.filter(c => c.txCount >= 2).length;
                const repeatPct = customers.length > 0 ? (repeatCustomers / customers.length) * 100 : 0;
                actions.push({
                    priority: repeatPct < 30 && customers.length >= 3 ? 'high' : 'medium',
                    title: 'Grow revenue from repeat customers',
                    detail: customers.length >= 3
                        ? `${repeatCustomers} of ${customers.length} customers (${repeatPct.toFixed(0)}%) have bought more than once. Winning repeat business is cheaper than acquiring new customers -- follow up after every sale and consider a standing offer for regulars.`
                        : 'Too few distinct customers logged yet to measure repeat-purchase behaviour. As more sales come in, Quad360 will show what share of revenue comes from returning customers.',
                    metric: customers.length >= 3 ? `${repeatPct.toFixed(0)}% repeat customers` : undefined,
                });
            }
            {
                // Grounded in the business's own expense categories -- never
                // a fabricated "marketing ROI" figure Quad360 has no data to
                // support. If nothing is tagged as marketing, the honest
                // answer is that this can't be assessed yet, not a made-up
                // recommendation.
                const marketingSpend = topExpenses.find(e => /market|advert|promo/i.test(e.category));
                actions.push({
                    priority: 'low',
                    title: marketingSpend ? 'Review marketing spend effectiveness' : 'Start tracking marketing spend',
                    detail: marketingSpend
                        ? `You spent ${currency}${marketingSpend.amount.toLocaleString()} on "${marketingSpend.category}". Compare which channel or campaign brought in new customers this period before spending more there.`
                        : 'No transactions are currently tagged as marketing or advertising spend. Categorising that spend separately lets Quad360 show whether it\'s actually driving new revenue.',
                    metric: marketingSpend ? `Spend: ${currency}${marketingSpend.amount.toLocaleString()}` : undefined,
                });
            }
            actions.push({
                priority: 'medium',
                title: 'Accelerate invoicing and collections',
                detail: overdueARTotal > 0
                    ? `You have ${currency}${overdueARTotal.toLocaleString()} in overdue receivables. Collecting these immediately counts toward your revenue target.`
                    : 'Send invoices within 24 hours of delivery and follow up on any outstanding payments weekly.',
                metric: overdueARTotal > 0 ? `Overdue AR: ${currency}${overdueARTotal.toLocaleString()}` : undefined,
            });
            actions.push({
                priority: 'low',
                title: 'Review pricing',
                detail: `Your current profit margin is ${finance.margin.toFixed(1)}%. If margin is healthy, consider modest price increases (5–10%) to grow revenue without adding volume.`,
                metric: `Margin: ${finance.margin.toFixed(1)}%`,
            });
            break;
        }

        case 'margin_improvement': {
            const marginGap = goal.targetValue - finance.margin;
            actions.push({
                priority: 'high',
                title: 'Identify your largest cost levers',
                detail: `Your margin needs to improve by ${marginGap.toFixed(1)} percentage points. The fastest path is reducing your top expense categories.`,
                metric: `Current margin: ${finance.margin.toFixed(1)}% / Target: ${goal.targetValue}%`,
            });
            topExpenses.forEach((exp, i) => {
                const reductionNeeded = exp.amount * (marginGap / 100);
                actions.push({
                    priority: i === 0 ? 'high' : 'medium',
                    title: `Reduce "${exp.category}" costs`,
                    detail: `This category costs ${currency}${exp.amount.toLocaleString()}. A 10% reduction saves ${currency}${(exp.amount * 0.1).toLocaleString()} and adds ~${((exp.amount * 0.1 / Math.max(1, finance.income)) * 100).toFixed(1)} pts to margin.`,
                    metric: `Spend: ${currency}${exp.amount.toLocaleString()}`,
                });
            });
            actions.push({
                priority: 'medium',
                title: 'Increase revenue without increasing costs',
                detail: 'Adding revenue on your existing cost base directly expands margin. Focus on digital or scalable delivery channels if available.',
            });
            actions.push({
                priority: 'low',
                title: 'Audit fixed vs variable costs',
                detail: 'Reclassify costs into fixed and variable. Eliminate or reduce underperforming fixed costs — they drag margin regardless of revenue.',
            });
            break;
        }

        case 'cost_reduction': {
            const savingNeeded = finance.expense - goal.targetValue;
            actions.push({
                priority: 'high',
                title: 'Set a spending budget per category',
                detail: `You need to cut ${currency}${Math.max(0, savingNeeded).toLocaleString()} in total costs. Assign monthly caps to each expense category and review weekly.`,
                metric: `Current expenses: ${currency}${finance.expense.toLocaleString()} / Target: ${currency}${goal.targetValue.toLocaleString()}`,
            });
            topExpenses.forEach((exp, i) => {
                actions.push({
                    priority: i === 0 ? 'high' : 'medium',
                    title: `Cut "${exp.category}" by 15%`,
                    detail: `A 15% reduction saves ${currency}${(exp.amount * 0.15).toLocaleString()}. Renegotiate contracts, reduce frequency, or find cheaper alternatives.`,
                    metric: `Current: ${currency}${exp.amount.toLocaleString()}`,
                });
            });
            actions.push({
                priority: 'medium',
                title: 'Eliminate recurring low-value expenses',
                detail: 'Review all subscriptions and recurring expenses. Cancel anything that doesn\'t directly contribute to revenue or operations.',
            });
            actions.push({
                priority: 'low',
                title: 'Negotiate supplier terms',
                detail: 'Request extended payment terms (net 60 vs net 30) and volume discounts from your top 3 suppliers.',
            });
            break;
        }

        case 'cash_reserve': {
            const shortfall = goal.targetValue - finance.cashBalance;
            actions.push({
                priority: 'high',
                title: 'Build cash from operations first',
                detail: shortfall > 0
                    ? `You need ${currency}${shortfall.toLocaleString()} more in cash. Prioritise collecting outstanding receivables before seeking external funding.`
                    : `Your cash balance (${currency}${finance.cashBalance.toLocaleString()}) already meets the target.`,
                metric: `Cash balance: ${currency}${finance.cashBalance.toLocaleString()} / Target: ${currency}${goal.targetValue.toLocaleString()}`,
            });
            if (overdueARTotal > 0) {
                actions.push({
                    priority: 'high',
                    title: 'Collect overdue receivables immediately',
                    detail: `You have ${currency}${overdueARTotal.toLocaleString()} in overdue AR across ${overdueAR.length} invoice(s). Recovering even half would materially boost your cash reserve.`,
                    metric: `Overdue AR: ${currency}${overdueARTotal.toLocaleString()}`,
                });
            }
            {
                // finance.expense is all-time cumulative, not a monthly
                // figure — this text claimed it was the "current monthly
                // expense," which would overstate it more the longer a
                // business had been recording transactions.
                const monthlyExpense = computeMonthlyBaseline(transactions, finance).expense;
                actions.push({
                    priority: 'medium',
                    title: 'Reduce your monthly expense run rate',
                    detail: `Your current monthly expense is ${currency}${Math.round(monthlyExpense).toLocaleString()}. Each ${currency} saved flows directly into your cash reserve.`,
                    metric: `Monthly expenses: ${currency}${Math.round(monthlyExpense).toLocaleString()}`,
                });
            }
            actions.push({
                priority: 'medium',
                title: 'Set up automated cash sweeping',
                detail: 'Each time your operating account balance exceeds your target reserve, automatically sweep the surplus into a dedicated savings buffer.',
            });
            actions.push({
                priority: 'low',
                title: 'Consider a revolving credit facility',
                detail: 'A pre-approved credit line (not used regularly) acts as a safety net without diluting equity or creating fixed repayment obligations.',
            });
            break;
        }

        case 'reduce_overdue_ar': {
            actions.push({
                priority: 'high',
                title: 'Contact all overdue customers this week',
                detail: `You have ${currency}${overdueARTotal.toLocaleString()} outstanding across ${overdueAR.length} invoice(s). Personal outreach (call, not just email) recovers 2–3× more than automated reminders.`,
                metric: `Overdue AR: ${currency}${overdueARTotal.toLocaleString()}`,
            });
            actions.push({
                priority: 'high',
                title: 'Implement a payment terms policy',
                detail: 'Enforce net-30 terms by default. Require deposits (30–50%) for new clients and send automated payment reminders 7, 3, and 1 day before due dates.',
            });
            actions.push({
                priority: 'medium',
                title: 'Offer early payment incentives',
                detail: 'A 2% discount for payment within 10 days (2/10 net 30) accelerates cash collection and is often cheaper than chasing overdue invoices.',
            });
            actions.push({
                priority: 'medium',
                title: 'Stop delivery to chronic late-payers',
                detail: 'Identify customers with a pattern of late payment. Pause new work until outstanding balances are cleared.',
            });
            actions.push({
                priority: 'low',
                title: 'Review credit terms for high-risk clients',
                detail: 'For clients with a history of delays, switch to upfront payment or shorter net terms (net 15 or net 7).',
            });
            break;
        }

        case 'customer_frequency': {
            // Same trailing-window comparison diagnoseCustomerBehavior and
            // this goal's own baseline/target use -- grounds the headline
            // tactic in the real number this goal is tracking instead of
            // generic advice.
            const trend = computeCustomerFrequencyTrend(transactions);
            const freqDropPct = trend.hasEnoughData && trend.priorFreq > 0
                ? ((trend.priorFreq - trend.recentFreq) / trend.priorFreq) * 100
                : null;
            actions.push({
                priority: 'high',
                title: 'Win back lapsed regulars',
                detail: freqDropPct !== null && freqDropPct > 0
                    ? `Returning customers are ordering about ${freqDropPct.toFixed(0)}% less often than they were (${trend.recentFreq.toFixed(1)} vs ${trend.priorFreq.toFixed(1)} orders per customer per month). Reach out directly to regulars who haven't ordered recently -- a personal message outperforms a blanket promotion here.`
                    : "Identify your most frequent customers and reach out directly to anyone who's gone quiet recently.",
                metric: trend.hasEnoughData ? `${trend.recentFreq.toFixed(1)} orders/customer/mo (was ${trend.priorFreq.toFixed(1)})` : undefined,
            });
            actions.push({
                priority: 'high',
                title: 'Test a smaller pack size or a bundle',
                detail: "If customers are buying less often rather than stopping outright, a smaller pack size or a bundle that fits their new buying rhythm can restore frequency without discounting your core price.",
            });
            actions.push({
                priority: 'medium',
                title: 'Rule out a stockout or price change as the cause',
                detail: 'Check whether an item regulars used to buy was out of stock, or a price change landed, around when the slowdown started -- fixing a concrete cause is faster than a generic win-back campaign.',
            });
            actions.push({
                priority: 'medium',
                title: 'Set up a standing offer for regulars',
                detail: 'A simple loyalty mechanic (every 5th order discounted, or a small running credit) gives repeat customers a reason to keep the same buying rhythm rather than drift to buying only when they happen to think of it.',
            });
            actions.push({
                priority: 'low',
                title: 'Track this monthly, not just at goal creation',
                detail: 'Order frequency can keep slipping quietly for months before it shows up in total revenue -- review it on its own rather than only when revenue growth stalls.',
            });
            break;
        }

        case 'custom':
        default: {
            actions.push({
                priority: 'high',
                title: 'Define measurable milestones',
                detail: `Break your goal into monthly checkpoints. With ${Math.max(0, Math.ceil(monthsUntilDeadline(goal.deadline)))} months remaining, set one sub-target per month.`,
            });
            actions.push({
                priority: 'medium',
                title: 'Review your top financial levers',
                detail: `Revenue is ${currency}${finance.income.toLocaleString()}, expenses are ${currency}${finance.expense.toLocaleString()}, and margin is ${finance.margin.toFixed(1)}%. Identify which lever most directly impacts your goal.`,
            });
            actions.push({
                priority: 'low',
                title: 'Track weekly — not monthly',
                detail: 'Custom goals drift when reviewed infrequently. Log progress weekly and adjust your tactics if you fall behind the pace needed.',
            });
            break;
        }
    }

    return { goalId: goal.id, actions, generatedAt: new Date().toISOString() };
}

// ─── New goal construction ─────────────────────────────────────────────────────

export interface NewGoalInput {
    type: GoalType;
    title: string;
    description: string;
    targetValue: number;
    deadline: string;
    percentTarget?: number;
}

// Builds a complete, valid FinancialGoal from a creation-form input. Exists so
// there is exactly one place that assembles a new goal — a screen previously
// called addGoal(type, {...}) with two arguments instead of passing a single
// complete object, which silently corrupted every goal created through the
// UI (see GoalsScreen regression tests). Centralising construction here means
// that class of bug can't recur independently on another screen.
export function buildNewGoal(
    input: NewGoalInput,
    finance: FinanceData,
    settings: BusinessSettings,
    transactions: Transaction[] = [],
    loans: Loan[] = [],
): FinancialGoal {
    const defaults = goalDefaults(input.type, finance, settings, transactions, loans);
    const baselineValue = defaults.baselineValue ?? 0;
    const unit = defaults.unit ?? settings.currency;
    return {
        id: '',
        type: input.type,
        title: input.title,
        description: input.description,
        targetValue: input.targetValue,
        unit,
        baselineValue,
        currentValue: baselineValue,
        deadline: input.deadline,
        createdAt: new Date().toISOString(),
        status: 'on_track',
        progress: 0,
        percentTarget: input.percentTarget,
    };
}

// Filters out goals corrupted by the historical addGoal(type, {...}) bug
// (see buildNewGoal above) — records missing title/targetValue/deadline/type
// are unrecoverable garbage, not partial data, so they're dropped rather than
// guarded against forever at every render site. Goals that are fixable
// (missing only status/progress/createdAt) are backfilled instead of dropped.
export function sanitizeStoredGoals(goals: FinancialGoal[]): FinancialGoal[] {
    return goals
        .filter((goal) =>
            typeof goal?.title === 'string' &&
            typeof goal?.targetValue === 'number' &&
            typeof goal?.deadline === 'string' &&
            typeof goal?.type === 'string'
        )
        .map((goal) => ({
            ...goal,
            status: goal.status || 'on_track',
            progress: typeof goal.progress === 'number' ? goal.progress : 0,
            createdAt: goal.createdAt || new Date().toISOString(),
        }));
}

// ─── Goal template defaults ───────────────────────────────────────────────────

export function goalDefaults(
    type: GoalType,
    finance: FinanceData,
    settings: BusinessSettings,
    transactions: Transaction[] = [],
    loans: Loan[] = [],
): Partial<FinancialGoal> {
    const { currency } = settings;
    // The business's own trailing revenue/expense/margin pattern -- what
    // turns "increase revenue by 20%" from a flat, identical-for-everyone
    // template into a target actually informed by how this business has
    // been moving. `available` is false (and every *Pct/PtsPerMonth field
    // null) for a business without enough history yet
    // (computeHistoricalMonthlyTrend's own MIN_TREND_MONTH_PAIRS); every
    // case below falls back to the original flat default in that case, same
    // as before this trend data existed.
    const trend = computeHistoricalMonthlyTrend(transactions);
    switch (type) {
        case 'revenue_growth': {
            // Only lean on the real trend when it's actually growing --
            // extrapolating a declining or flat trend would turn a
            // "growth" goal into "stay the same" or worse, which isn't
            // what this goal type means. Capped at 15%/month before
            // compounding so one unusually strong month can't suggest an
            // unreachable target.
            const hasTrend = trend.available && trend.revenueMoMPct !== null && trend.revenueMoMPct > 0;
            const monthlyPct = hasTrend ? Math.min(15, trend.revenueMoMPct!) : null;
            // Compounded over 3 months -- a reasonable near-term goal
            // horizon (goals.ts has no deadline yet at this point; the
            // owner sets the real one on the form).
            const percentTarget = monthlyPct !== null ? Math.round((Math.pow(1 + monthlyPct / 100, 3) - 1) * 100) : 20;
            return {
                title: `Increase Revenue by ${percentTarget}%`,
                description: hasTrend
                    ? `Grow total income by ${percentTarget}% within the goal period -- continuing your own recent pace of about ${monthlyPct!.toFixed(1)}% a month.`
                    : 'Grow total income by at least 20% within the goal period.',
                targetValue: Math.round(finance.income * (1 + percentTarget / 100)),
                baselineValue: finance.income,
                unit: currency,
                percentTarget,
            };
        }
        case 'margin_improvement': {
            // Same reasoning as revenue_growth: only extrapolate a margin
            // trend that's actually improving. Capped at 3 points/month
            // before projecting forward 3 months, floored at 3 points so a
            // barely-positive trend doesn't suggest a goal too small to be
            // worth tracking.
            const hasTrend = trend.available && trend.marginPtsPerMonth !== null && trend.marginPtsPerMonth > 0;
            const monthlyPts = hasTrend ? Math.min(3, trend.marginPtsPerMonth!) : null;
            const pts = monthlyPts !== null ? Math.max(3, Math.round(monthlyPts * 3)) : 10;
            return {
                title: `Improve Profit Margin by ${pts} pts`,
                description: hasTrend
                    ? `Raise profit margin by ${pts} percentage points -- continuing your own recent margin trend of about +${monthlyPts!.toFixed(1)} pts a month.`
                    : 'Raise profit margin by 10 percentage points through revenue growth and cost discipline.',
                targetValue: parseFloat((finance.margin + pts).toFixed(1)),
                baselineValue: parseFloat(finance.margin.toFixed(1)),
                unit: '%',
                percentTarget: pts,
            };
        }
        case 'cost_reduction': {
            // Costs that have recently been CLIMBING suggest more real fat
            // to trim (a more ambitious target is realistic); costs already
            // flat or falling suggest the easy savings are already gone (a
            // gentler target is realistic). Adjustment is capped at
            // ±10 points either way so one volatile month can't swing the
            // suggestion wildly, and the final target stays within a
            // sane 8%-25% band regardless.
            const hasTrend = trend.available && trend.expenseMoMPct !== null;
            const adjustment = hasTrend ? Math.max(-10, Math.min(10, trend.expenseMoMPct!)) : 0;
            const pct = hasTrend ? Math.round(Math.max(8, Math.min(25, 15 + adjustment))) : 15;
            return {
                title: `Reduce Operating Costs by ${pct}%`,
                description: hasTrend
                    ? (adjustment > 1
                        ? `Cut total business expenses by ${pct}% without impacting revenue -- your costs have been rising about ${adjustment.toFixed(1)}% a month recently, so there's real room to trim.`
                        : adjustment < -1
                            ? `Cut total business expenses by ${pct}% without impacting revenue -- a lighter target since your costs are already trending down about ${Math.abs(adjustment).toFixed(1)}% a month.`
                            : `Cut total business expenses by ${pct}% without impacting revenue.`)
                    : 'Cut total business expenses by 15% without impacting revenue.',
                targetValue: Math.round(finance.expense * (1 - pct / 100)),
                baselineValue: finance.expense,
                unit: currency,
                percentTarget: pct,
            };
        }
        case 'cash_reserve': {
            const minReserveNum = parseFloat(settings.minReserve) || 0;
            // minReserve defaults to '0' until a user visits Settings and
            // sets one -- 2x-of-nothing produced a nonsensical "Build Cash
            // Reserve to ₦0" title with an empty Target Value field (0 is
            // falsy, so the form's `defaults.targetValue ? ... : ''` never
            // prefilled it either), for what's likely to be a brand new
            // user's very first goal. Falls back to 3 months of average
            // expenses PLUS monthly loan repayments -- the same rule of
            // thumb Cash Runway is built on, extended to cover committed
            // debt service too (a business paying down a loan needs a
            // bigger buffer than one that isn't) -- until they set a real
            // Minimum Reserve.
            const monthlyLoanBurden = totalMonthlyLoanBurden(loans);
            const fallbackTarget = Math.round((getMonthlyExpenseAverage(finance.expense, transactions) + monthlyLoanBurden) * 3);
            const target = minReserveNum > 0 ? minReserveNum * 2 : fallbackTarget;
            return {
                title: `Build Cash Reserve to ${currency}${target.toLocaleString()}`,
                description: minReserveNum > 0
                    ? 'Grow the cash buffer to twice the minimum reserve threshold.'
                    : monthlyLoanBurden > 0
                        ? 'Grow the cash buffer to about 3 months of average expenses plus loan repayments. Set a Minimum Reserve in Settings for a target tailored to your own number.'
                        : 'Grow the cash buffer to about 3 months of average expenses. Set a Minimum Reserve in Settings for a target tailored to your own number.',
                targetValue: target,
                baselineValue: finance.cashBalance,
                unit: currency,
            };
        }
        case 'reduce_overdue_ar': {
            const overdueAR = transactions
                .filter(t => t.type === 'income' && isOverdueIncomeTransaction(t))
                .reduce((s, t) => s + (t.amount ?? 0), 0);
            return {
                title: 'Eliminate Overdue Receivables',
                description: 'Collect all outstanding overdue invoices and keep AR current.',
                targetValue: 0,
                baselineValue: overdueAR,
                unit: currency,
            };
        }
        case 'customer_concentration': {
            // Same 40% "resolves" threshold diagnoseConcentration itself
            // fires on (financialDiagnosisEngine.ts) -- never a second,
            // independently-chosen cutoff.
            const current = computeCustomerConcentration(transactions)[0]?.percentage ?? 0;
            return {
                title: 'Cap Top Customer at 40% of Revenue',
                description: "Diversify the customer base so no single customer's share of revenue exceeds 40%.",
                targetValue: 40,
                baselineValue: parseFloat(current.toFixed(1)),
                unit: '%',
            };
        }
        case 'supplier_concentration': {
            const current = computeSupplierConcentration(transactions)[0]?.percentage ?? 0;
            return {
                title: 'Cap Top Supplier at 40% of Spend',
                description: "Qualify a second supplier so no single vendor's share of spend exceeds 40%.",
                targetValue: 40,
                baselineValue: parseFloat(current.toFixed(1)),
                unit: '%',
            };
        }
        case 'customer_frequency': {
            // Grounded in this business's own trend: recover to the
            // pre-decline frequency diagnoseCustomerBehavior compared
            // against (financialDiagnosisEngine.ts), the same two windows,
            // never a second, independently-chosen cutoff. If there's no
            // detectable decline (e.g. the goal was picked manually rather
            // than from that finding), aim for a modest 15% lift instead of
            // a target equal to the baseline.
            const { recentFreq, priorFreq, hasEnoughData } = computeCustomerFrequencyTrend(transactions);
            const baseline = hasEnoughData ? recentFreq : 0;
            const target = hasEnoughData && priorFreq > baseline ? priorFreq : baseline * 1.15;
            return {
                title: 'Rebuild Repeat-Customer Frequency',
                description: 'Get returning customers back to buying as often as they used to.',
                targetValue: parseFloat(target.toFixed(2)),
                baselineValue: parseFloat(baseline.toFixed(2)),
                unit: 'orders/customer/mo',
            };
        }
        case 'custom':
        default:
            return {
                title: 'Custom Goal',
                description: 'Define your own financial goal.',
                targetValue: 0,
                baselineValue: 0,
                // The Add Goal form's own Target Value label reads
                // "Target Value (<currency>)" for every type except
                // margin_improvement (GoalsScreen.tsx) -- a custom goal's
                // own unit must match that, not the flat '%' this
                // previously defaulted to, which rendered every custom
                // goal's real currency amount with a '%' suffix instead
                // (e.g. "25000.0%").
                unit: currency,
            };
    }
}
