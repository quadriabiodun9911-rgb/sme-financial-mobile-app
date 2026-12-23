import { Transaction } from '../types';
import { localDateStr } from './localDate';

// Same two numbers as financialDiagnosisEngine.ts's own INDUSTRY_BENCHMARKS
// -- duplicated here rather than imported from there to avoid a module
// cycle (financialDiagnosisEngine.ts -> finance.ts -> this file). Safe to
// duplicate because that module's own comment documents these two as
// industry-invariant real-cash-safety-margin numbers, never touched by its
// per-industry overrides: "a 30-day critical runway is just as true for a
// restaurant as a consultancy."
const RUNWAY_DAYS_CRITICAL = 30;
const RUNWAY_DAYS_SAFE = 60;

// Beyond this, the exact year count reads as spurious precision, not good
// news -- a business genuinely doesn't have meaningfully-verified visibility
// into "14.2 years" of runway. In practice a number this large almost always
// means recorded expenses are incomplete (not that burn is really near
// zero), so it's capped and flagged rather than printed at face value.
export const PLAUSIBLE_RUNWAY_YEARS_CEILING = 10;

export interface RunwayDisplay {
    value: string;
    unit: 'yrs' | 'days' | '';
    // True only for a FINITE runway past the plausibility ceiling (e.g. 261
    // years because expenses are clearly under-recorded) -- never true for
    // the genuine no-measurable-burn case below, which is a real "nothing to
    // report" state, not a suspicious one.
    implausible: boolean;
}

/**
 * One shared "how do we show this runway number" -- StickyMetricsHeader and
 * DashboardScreen's Vital Signs gauge each used to format and cap
 * runwayDays independently, which is how the Vital Signs gauge ended up
 * showing a literal "261.0 YRS" with no cap or warning while the metrics
 * header right above it correctly capped the same kind of figure at
 * "10+yrs" with a "check this" flag. Both now call this -- a long runway
 * reads the same way everywhere it's shown.
 */
export function describeRunwayForDisplay(runwayDays: number | null, hasCashCushion: boolean): RunwayDisplay {
    if (runwayDays === null || !Number.isFinite(runwayDays)) {
        // No measurable burn in the window at all -- a real "nothing to
        // report" floor, not a suspiciously-long figure, so it gets its own
        // modest "5+" rather than the 10-year implausibility ceiling below.
        return hasCashCushion ? { value: '5+', unit: 'yrs', implausible: false } : { value: '—', unit: '', implausible: false };
    }
    const years = runwayDays / 365;
    if (years > PLAUSIBLE_RUNWAY_YEARS_CEILING) {
        return { value: `${PLAUSIBLE_RUNWAY_YEARS_CEILING}+`, unit: 'yrs', implausible: true };
    }
    if (runwayDays >= 365) {
        return { value: years.toFixed(1), unit: 'yrs', implausible: false };
    }
    return { value: String(Math.floor(runwayDays)), unit: 'days', implausible: false };
}

export interface CashRunway {
    // Infinity when dailyBurn <= 0 (cash isn't shrinking) — genuinely
    // unlimited runway, not a magnitude sentinel. Previously this used the
    // literal number 999 as an "effectively infinite" stand-in, which
    // collided with any real business whose ACTUAL computed runway (real
    // burn, just very low relative to a large cash balance) happened to
    // reach 999+ days — e.g. a business with a huge cash balance and small
    // daily burn genuinely computes to tens of thousands of days, which is
    // a real, finite number, not "infinite". Callers should check
    // `Number.isFinite(runwayDays)` rather than a magnitude threshold.
    runwayDays: number;
    dailyBurn: number;
    cashBalance: number;
}

/**
 * The one place "how many days of cash are left" gets computed. Previously
 * CashFlowScreen's Runway tab and WeeklyDashboardScreen's "Build Cash
 * Reserves" priority each derived this independently — different burn-rate
 * windows (trailing-30-day paid expenses vs a cruder fallback), so the two
 * screens could disagree about the same business's runway. Both now call
 * this.
 */
// Converts a recurring transaction's own amount into a daily rate, so a
// monthly rent payment logged 45 days ago still counts as ongoing burn even
// though its own date has aged out of the trailing-30-day window below.
function recurringDailyAmount(amount: number, frequency: Transaction['recurringFrequency']): number {
    switch (frequency) {
        case 'weekly': return (amount * 52) / 365;
        case 'monthly': return (amount * 12) / 365;
        case 'quarterly': return (amount * 4) / 365;
        case 'yearly': return amount / 365;
        default: return 0;
    }
}

// Fallback used only when burn30 + the recurring projection together find
// literally nothing -- averages ALL paid expenses (recurring or not) over
// the trailing 3 calendar months that actually have data. Without this, a
// business that simply didn't log a NEW non-recurring expense in the 30
// days before its own latest transaction (e.g. rent paid on the 1st via a
// one-off entry, latest recorded transaction a sale three weeks later)
// reports a false ₦0 burn / "5+ years" runway, even while the exact same
// paid expenses are correctly averaged into a real, nonzero monthly cost
// elsewhere on the same screen (burnRateAnalysis.ts's grossBurn).
function trailingPaidExpenseDailyAvg(transactions: Transaction[]): number {
    const byMonth = new Map<string, number>();
    for (const t of transactions) {
        if (t.type !== 'expense' || t.status !== 'paid') continue;
        const month = (t.date || '').slice(0, 7);
        if (month.length !== 7) continue;
        byMonth.set(month, (byMonth.get(month) ?? 0) + (t.amount ?? 0));
    }
    const months = Array.from(byMonth.keys()).sort().slice(-3);
    if (months.length === 0) return 0;
    const total = months.reduce((s, m) => s + (byMonth.get(m) ?? 0), 0);
    return total / months.length / 30;
}

export function computeCashRunway(
    transactions: Transaction[],
    cashBalance: number,
    referenceDate: Date = new Date(),
): CashRunway {
    const last30 = new Date(referenceDate);
    last30.setDate(last30.getDate() - 30);
    const last30Str = localDateStr(last30);
    const todayStr = localDateStr(referenceDate);

    // Ordinary (non-recurring) paid expenses in the trailing 30 days.
    // isRecurring transactions are deliberately excluded here and projected
    // separately below -- a business that logs its rent every month with
    // "recurring" checked would otherwise have that same payment averaged
    // into this window AND projected forward, double-counting it.
    const burn30 = transactions
        .filter(t => t.type === 'expense' && t.status === 'paid' && !t.isRecurring && t.date >= last30Str && t.date <= todayStr)
        .reduce((s, t) => s + (t.amount ?? 0), 0);

    // Recurring paid expenses project forward at their frequency-implied
    // daily rate regardless of how long ago the record itself was dated --
    // previously these only counted if they happened to also fall inside
    // the 30-day window, so a business whose recurring bills all cleared
    // more than 30 days ago (or that only logs them once, on the day they
    // start) showed a false 0 burn / infinite runway despite having real,
    // ongoing recurring expenses.
    const recurringDailyBurn = transactions
        .filter(t => t.type === 'expense' && t.status === 'paid' && t.isRecurring && t.recurringFrequency)
        .reduce((s, t) => s + recurringDailyAmount(t.amount ?? 0, t.recurringFrequency), 0);

    const dailyBurn = (burn30 / 30 + recurringDailyBurn) || trailingPaidExpenseDailyAvg(transactions);
    const runwayDays = dailyBurn > 0 ? Math.floor(cashBalance / dailyBurn) : Infinity;

    return { runwayDays, dailyBurn, cashBalance };
}

export interface CashImpact {
    before: CashRunway;
    after: CashRunway;
    // How much runway spending this amount costs, in days -- before.runwayDays
    // minus after.runwayDays, when both are finite; null when either side
    // has no burn to measure against (Infinity - Infinity is meaningless).
    runwayDaysLost: number | null;
    risk: 'low' | 'medium' | 'high';
}

/**
 * What paying out `amount` in full, right now, out of current cash would do
 * to the business's runway -- current runway vs. runway with cashBalance
 * reduced by that amount, burn rate held constant. An honest "what-if", not
 * a prediction of when it'll actually be paid. Generic over any single
 * outgoing amount -- a Bill (billIntelligence.ts's computeBillCashImpact)
 * and a manually-entered expense (TransactionsScreen.tsx) both reduce to
 * this same question, so both call this one computation rather than each
 * inventing their own.
 */
export function computeCashImpact(
    amount: number,
    transactions: Transaction[],
    cashBalance: number,
    now: Date = new Date(),
): CashImpact {
    const before = computeCashRunway(transactions, cashBalance, now);
    const after = computeCashRunway(transactions, cashBalance - (amount ?? 0), now);

    const runwayDaysLost = Number.isFinite(before.runwayDays) && Number.isFinite(after.runwayDays)
        ? before.runwayDays - after.runwayDays
        : null;

    const risk: CashImpact['risk'] = !Number.isFinite(after.runwayDays)
        ? 'low'
        : after.runwayDays < RUNWAY_DAYS_CRITICAL
            ? 'high'
            : after.runwayDays < RUNWAY_DAYS_SAFE
                ? 'medium'
                : 'low';

    return { before, after, runwayDaysLost, risk };
}
