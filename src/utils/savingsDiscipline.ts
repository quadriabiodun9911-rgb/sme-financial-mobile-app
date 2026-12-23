/**
 * Savings Discipline — turns "save money consistently" from a vague resolution
 * into a measured habit, using only data this app already has. Every number
 * below is derived from the business's own ledger (computeAllTimeMonthlyBuckets,
 * the same trusted month-bucketing Reports/Business Passport/Analysis already
 * use) or from an explicit owner-set figure (Settings' minReserve) — nothing
 * here is a fabricated streak, badge, or score with no real basis, matching
 * this codebase's own rule elsewhere (goals.ts, goalRiskLinkage.ts) against
 * inventing numbers a business hasn't actually earned.
 *
 * "Saved" is deliberately read as "kept more cash than it spent that month"
 * (that month's real profit, excluding loan principal and owner equity moves
 * — computeAllTimeMonthlyBuckets already excludes both, the same convention
 * Reports' P&L card uses), not a separate manually-logged "savings"
 * transaction type this app has no concept of. A business that consistently
 * runs profitable months IS the discipline this screen measures — the
 * Financial Sustainability screen's job is to make that visible day to day,
 * not to invent a second, parallel ledger.
 */
import { Transaction, Loan, Bill, Invoice, BusinessSettings, FinanceData, CashPocket } from '../types';
import { computeAllTimeMonthlyBuckets, computeMarginTrendDirection, MarginTrendDirection } from './trendAnalysis';
import { computeDiscretionaryCash } from './discretionaryCash';
import { getMonthlyExpenseAverage } from './finance';
import { totalMonthlyLoanBurden } from './loanMath';

// Same trailing-window size readinessHistory/healthScoreHistory use for
// "enough data to call it a trend" without going back so far that a
// business's current habits get diluted by how it operated years ago.
const CONSISTENCY_WINDOW_MONTHS = 6;

// How fast a reserve shortfall is paced out into a daily/weekly target --
// deliberately a fixed, modest horizon (not the goal-of-choice deadline a
// cash_reserve FinancialGoal lets the owner pick) so this screen always has
// *a* concrete number to show even before any goal exists.
const SAVINGS_HORIZON_DAYS = 90;

export type DisciplineBand = 'strong' | 'building' | 'at_risk';

export interface MonthlySavingsPoint {
    month: string;      // 'YYYY-MM'
    netSaved: number;   // that month's real profit (revenue - opex costs), same figure Reports shows
    positive: boolean;
}

export interface SavingsDisciplineResult {
    available: boolean;              // false when there's no transaction history at all yet

    // Reserve (cash buffer) coverage
    reserveTargetSet: boolean;       // whether the owner has set Settings > Minimum Reserve
    reserveTarget: number;           // settings.minReserve parsed; 0 when unset
    suggestedReserveTarget: number;  // ~3 months of avg expense + loan repayments -- a starting-point SUGGESTION only, never substituted for reserveTarget in the score
    cashBalance: number;
    reserveCoveragePct: number | null; // cashBalance / reserveTarget * 100, capped at 150; null when no target is set

    // Consistency -- the actual habit, read from the ledger
    monthlyHistory: MonthlySavingsPoint[]; // trailing up to 6 months that have any recorded activity
    monthsConsidered: number;
    positiveMonths: number;
    consistencyPct: number;           // positiveMonths / monthsConsidered * 100
    consistencyReliable: boolean;     // false when monthsConsidered < 3 -- too thin to call a real pattern yet
    currentStreak: number;            // consecutive most-recent months with netSaved > 0

    // Direction -- is the underlying habit getting better or worse
    marginTrend: MarginTrendDirection;

    // Where the savings actually sit
    totalInPockets: number;           // sum of cashPockets -- money the owner has already set aside/tagged
    discretionaryCash: number;        // computeDiscretionaryCash's result -- safe to move into savings RIGHT NOW without touching the reserve, debt service, pending bills, or near-term operating burn

    // A concrete daily/weekly pace to close the reserve gap -- paced
    // against the owner's own reserveTarget once set, otherwise against
    // suggestedReserveTarget so there's always something to show
    reserveGap: number;               // max(0, reserveTarget - cashBalance); 0 when no target set or already met
    dailySavingsTarget: number;
    weeklySavingsTarget: number;

    // One combined read
    score: number;                    // 0-100
    band: DisciplineBand;
}

function emptyResult(settings: Pick<BusinessSettings, 'minReserve'>, cashBalance: number): SavingsDisciplineResult {
    const reserveTarget = parseFloat(settings.minReserve || '') || 0;
    return {
        available: false,
        reserveTargetSet: reserveTarget > 0,
        reserveTarget,
        suggestedReserveTarget: 0,
        cashBalance,
        reserveCoveragePct: reserveTarget > 0 ? Math.min(150, (cashBalance / reserveTarget) * 100) : null,
        monthlyHistory: [],
        monthsConsidered: 0,
        positiveMonths: 0,
        consistencyPct: 0,
        consistencyReliable: false,
        currentStreak: 0,
        marginTrend: 'stable',
        totalInPockets: 0,
        discretionaryCash: 0,
        reserveGap: Math.max(0, reserveTarget - cashBalance),
        dailySavingsTarget: 0,
        weeklySavingsTarget: 0,
        score: 0,
        band: 'at_risk',
    };
}

export function computeSavingsDiscipline(
    transactions: Transaction[],
    finance: FinanceData,
    settings: Pick<BusinessSettings, 'minReserve'>,
    cashPockets: CashPocket[] = [],
    loans: Loan[] = [],
    bills: Bill[] = [],
    invoices: Invoice[] = [],
    now: Date = new Date(),
): SavingsDisciplineResult {
    const cashBalance = finance?.cashBalance ?? 0;
    if (!transactions || transactions.length === 0) return emptyResult(settings, cashBalance);

    const reserveTarget = parseFloat(settings.minReserve || '') || 0;
    const reserveTargetSet = reserveTarget > 0;

    // Same "3 months of average expense + scheduled loan repayments" rule of
    // thumb goals.ts's own cash_reserve goalDefaults falls back to when
    // minReserve is unset -- a suggested starting point, never silently
    // substituted for the owner's own real commitment anywhere the score or
    // the reserve-gap math below is concerned.
    const monthlyExpenseAvg = getMonthlyExpenseAverage(finance?.expense ?? 0, transactions);
    const monthlyLoanBurden = totalMonthlyLoanBurden(loans);
    const suggestedReserveTarget = Math.round((monthlyExpenseAvg + monthlyLoanBurden) * 3);

    const reserveCoveragePct = reserveTargetSet ? Math.min(150, (cashBalance / reserveTarget) * 100) : null;

    // Excludes the current, still-accumulating calendar month -- it hasn't
    // finished yet, so reading it as a loss (or counting it toward
    // consistency/the streak/marginTrend) would score the business on
    // incomplete data. A month that front-loads its expenses (rent,
    // payroll early in the month) looks like a loss for days or weeks
    // before revenue catches up, even for a business that closes every
    // month profitable.
    const currentMonthKey = now.toISOString().slice(0, 7);
    const completedBuckets = computeAllTimeMonthlyBuckets(transactions).filter(b => b.month !== currentMonthKey);
    const recentBuckets = completedBuckets.slice(-CONSISTENCY_WINDOW_MONTHS);
    const monthlyHistory: MonthlySavingsPoint[] = recentBuckets.map(b => ({
        month: b.month,
        netSaved: b.profit,
        positive: b.profit > 0,
    }));
    const monthsConsidered = monthlyHistory.length;
    const positiveMonths = monthlyHistory.filter(m => m.positive).length;
    const consistencyPct = monthsConsidered > 0 ? (positiveMonths / monthsConsidered) * 100 : 0;
    const consistencyReliable = monthsConsidered >= 3;

    let currentStreak = 0;
    for (let i = monthlyHistory.length - 1; i >= 0; i--) {
        if (monthlyHistory[i].positive) currentStreak++;
        else break;
    }

    // computeMarginTrendDirection reads the trailing 3 months of all
    // COMPLETED buckets (not the possibly-shorter 6-month consistency
    // window above, and not the in-progress current month either, for the
    // same reason it's excluded above) -- same function Business
    // Passport's own "Margin trend" field uses, so this screen's read of
    // "getting better/worse" can never disagree with that one.
    const marginTrend = computeMarginTrendDirection(completedBuckets);

    const totalInPockets = cashPockets.reduce((s, p) => s + (p.amount || 0), 0);

    const discretionary = computeDiscretionaryCash(transactions, cashBalance, loans, bills, invoices, 0, now, reserveTarget);
    const discretionaryCash = discretionary.discretionaryCash;

    const reserveGap = Math.max(0, reserveTarget - cashBalance);
    // Paces toward the owner's OWN target once they've set one in Settings;
    // otherwise toward suggestedReserveTarget instead, so This Week's Save
    // always has something concrete to show rather than silently reading
    // ₦0 for every business that hasn't visited Settings yet. reserveGap
    // itself stays "gap to the owner's real target, 0 when unset" for any
    // other caller/display that means that literally.
    const paceTarget = reserveTargetSet ? reserveTarget : suggestedReserveTarget;
    const paceGap = Math.max(0, paceTarget - cashBalance);
    const dailySavingsTarget = paceGap > 0 ? paceGap / SAVINGS_HORIZON_DAYS : 0;
    const weeklySavingsTarget = dailySavingsTarget * 7;

    // Score -- weighted blend of the one behavioral signal (consistency),
    // the one safety-net signal (reserve coverage, only when the owner has
    // actually set a target), and the one directional signal (margin trend).
    // Weights are renormalized, not just dropped, when there's no reserve
    // target yet, so a business with a perfect savings habit but no stated
    // target isn't penalized for a number it was never asked to set.
    const trendScore = marginTrend === 'improving' ? 100 : marginTrend === 'stable' ? 60 : 20;
    let score: number;
    if (reserveTargetSet) {
        score = consistencyPct * 0.5 + Math.min(100, reserveCoveragePct ?? 0) * 0.3 + trendScore * 0.2;
    } else {
        score = consistencyPct * 0.7 + trendScore * 0.3;
    }
    score = Math.round(Math.max(0, Math.min(100, score)));
    const band: DisciplineBand = score >= 70 ? 'strong' : score >= 40 ? 'building' : 'at_risk';

    return {
        available: true,
        reserveTargetSet,
        reserveTarget,
        suggestedReserveTarget,
        cashBalance,
        reserveCoveragePct,
        monthlyHistory,
        monthsConsidered,
        positiveMonths,
        consistencyPct,
        consistencyReliable,
        currentStreak,
        marginTrend,
        totalInPockets,
        discretionaryCash,
        reserveGap,
        dailySavingsTarget,
        weeklySavingsTarget,
        score,
        band,
    };
}

/**
 * ─── Weekly check-in layer ───────────────────────────────────────────────
 *
 * Everything above this line measures the real habit from the ledger --
 * deliberately with nothing self-reported, so the score/band can never be
 * gamed by tapping a button. What it can't do on its own is give the owner
 * something to actually DO this week: a score is a diagnosis, not an
 * activity. This section adds that activity layer on top, without feeding
 * anything back into the score above -- SavingsCheckIn (types/index.ts) is
 * a commitment/reminder ritual (did the owner acknowledge this week's
 * target), never a second, parallel source of truth for whether saving
 * actually happened. That's still judged the honest way, from
 * weeklySavingsTarget/dailySavingsTarget/discretionaryCash above.
 */
import { SavingsCheckIn } from '../types';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

function isoDate(d: Date): string {
    return d.toISOString().slice(0, 10);
}

// Monday (UTC) of the week containing `date` -- the canonical anchor every
// other function below builds on, so "which week is this" is answered
// exactly once.
export function mondayOf(date: Date): Date {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = (d.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
    d.setUTCDate(d.getUTCDate() - dayNum);
    return d;
}

// The value that uniquely identifies "this week" -- doubles as
// SavingsCheckIn.periodStart (see its own doc comment in types/index.ts).
export function currentPeriodStart(now: Date = new Date()): string {
    return isoDate(mondayOf(now));
}

export function periodEndFor(periodStart: string): string {
    return isoDate(new Date(Date.parse(`${periodStart}T00:00:00Z`) + 6 * DAY_MS));
}

export interface SavingsStreak {
    currentStreak: number;   // consecutive weeks up to and including the most recent check-in
    longestStreak: number;   // best run anywhere in the logged history
    hasCheckedInThisPeriod: boolean;
    totalSaved: number;      // sum of every logged check-in, all time
}

// Deliberately counts only logged check-ins -- a week with no check-in is
// simply not counted, never retroactively excused even if it would have
// been gated by low discretionary cash at the time. Reconstructing "was
// this week actually gated" for a past week would mean re-running
// discretionaryCash.ts against transactions as they stood back then, which
// no caller here has a reliable way to do; a slightly more conservative
// streak (one that only rewards weeks genuinely saved) is the honest
// trade-off, not a shortcut.
export function computeSavingsStreak(checkIns: SavingsCheckIn[], now: Date = new Date()): SavingsStreak {
    const totalSaved = checkIns.reduce((sum, c) => sum + c.amount, 0);
    const starts = new Set(checkIns.map(c => c.periodStart));
    const sorted = [...starts].sort();

    // Longest streak: walk the sorted, de-duplicated week-start dates and
    // count a run as long as each next one is exactly 7 days after the
    // last -- a gap of any other size (missed week, or a duplicate that
    // Set already collapsed) starts a new run.
    let longestStreak = 0;
    let running = 0;
    let prevTime: number | null = null;
    for (const s of sorted) {
        const t = Date.parse(`${s}T00:00:00Z`);
        running = prevTime !== null && t - prevTime === WEEK_MS ? running + 1 : 1;
        longestStreak = Math.max(longestStreak, running);
        prevTime = t;
    }

    const thisPeriod = currentPeriodStart(now);
    const hasCheckedInThisPeriod = starts.has(thisPeriod);
    // Current streak counts backward from this week if it's already
    // checked in, otherwise from last week -- a not-yet-answered current
    // week should never itself look like a broken streak while it's still
    // in progress.
    let cursor = Date.parse(`${thisPeriod}T00:00:00Z`) - (hasCheckedInThisPeriod ? 0 : WEEK_MS);
    let currentStreak = 0;
    while (starts.has(isoDate(new Date(cursor)))) {
        currentStreak++;
        cursor -= WEEK_MS;
    }

    return { currentStreak, longestStreak, hasCheckedInThisPeriod, totalSaved };
}

export interface SavingsMilestone {
    thresholdPct: number; // percent of reserveCoveragePct above, or of whatever progress metric the caller passes in
    achieved: boolean;
}

// Milestones against the SAME percent the caller already shows elsewhere
// (e.g. this file's own reserveCoveragePct) -- never a second, disconnected
// "1/3/6 months" scale, so a milestone badge can never disagree with the
// progress bar it sits next to.
export const MILESTONE_THRESHOLDS_PCT = [25, 50, 100] as const;

export function computeSavingsMilestones(progressPct: number): SavingsMilestone[] {
    return MILESTONE_THRESHOLDS_PCT.map(thresholdPct => ({ thresholdPct, achieved: progressPct >= thresholdPct }));
}
