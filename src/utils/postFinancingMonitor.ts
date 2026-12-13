/**
 * Post-Financing Monitor — Phase 1 of Post-Financing Intelligence.
 *
 * Quad360 has no integration with any lender's approval process, so it can
 * never know a match became a real loan on its own -- a business has to say
 * so (Loan.fromMarketplace, set from the Loan Register's add/edit form).
 * Once it does, this asks the one question a marketplace never sticks
 * around to answer: is this loan actually working out for the business.
 *
 * Every signal here is business-facing only (Phase 1) -- nothing is shared
 * with the lender that funded it. That's a deliberate, separate decision
 * (Phase 2), not an oversight.
 */

import { Loan, Transaction, ReadinessSnapshot } from '../types';
import { DSCRResult } from './finance';
import { computeAllTimeMonthlyBuckets } from './trendAnalysis';
import { computeReadinessDelta, ReadinessDelta } from './readinessHistory';
import { localMonthStr } from './localDate';
import { computeSeasonalityPattern } from './seasonality';

export type PostFinancingStatus = 'healthy' | 'watch' | 'at-risk';

export interface PostFinancingSignal {
    label: string;
    tripped: boolean;
    detail: string;
}

export interface RevenueSinceFunding {
    firstMonthRevenue: number;
    latestMonthRevenue: number;
    pctChange: number;
}

export interface PostFinancingMonitor {
    status: PostFinancingStatus;
    signals: PostFinancingSignal[];
    // null when there aren't yet two readiness snapshots recorded since the
    // loan's start date -- same "not enough history" honesty as everywhere
    // else readiness trend is shown.
    readinessSinceFunding: ReadinessDelta | null;
    // Real-economic-impact signal: revenue in the most recent complete month
    // vs. the first month on or after funding, using the same
    // monthsSinceFunding buckets Signal 2 already computes -- null before
    // there are at least two distinct months of history since the loan
    // started, same "not enough data yet" honesty as readinessSinceFunding.
    revenueSinceFunding: RevenueSinceFunding | null;
    tactics: string[];
}

// A straight-line approximation, not a real amortization schedule (interest
// is front-loaded on most loans, so actual expected-balance curves aren't
// linear) -- deliberately simple and clearly framed as approximate, same
// discipline as lendingCapacity.ts's illustrative ranges. Good enough to
// catch "meaningfully behind," not precise enough to state as fact.
const REPAYMENT_PACE_TOLERANCE = 0.7;

function monthsBetween(from: string, to: Date): number {
    // Parsed as local calendar-date components, not `new Date(from)` (UTC
    // midnight) -- reading that back with local getFullYear()/getMonth()
    // shifts the result by a month for negative UTC offsets, the same
    // round-trip bug already fixed elsewhere in this app.
    const [y, m, d] = from.split('-').map(Number);
    const start = new Date(y, (m || 1) - 1, d || 1);
    return (to.getFullYear() - start.getFullYear()) * 12 + (to.getMonth() - start.getMonth());
}

export function computePostFinancingMonitor(
    loan: Loan,
    transactions: Transaction[],
    readinessHistory: ReadinessSnapshot[],
    dscr: DSCRResult,
    now: Date = new Date(),
): PostFinancingMonitor {
    const signals: PostFinancingSignal[] = [];

    // Signal 1: current DSCR -- the same hard "not ready for more debt" gate
    // used across Credit-Worthiness, the Financing Marketplace and Merchant
    // Financing, just checked again after the fact.
    const dscrTripped = dscr.dscr < 1;
    signals.push({
        label: 'Debt-service coverage',
        tripped: dscrTripped,
        detail: dscrTripped
            ? `Current income doesn't fully cover total debt service (${dscr.dscr.toFixed(2)}x) — this covers all active loans, not just this one.`
            : `Income covers total debt service (${dscr.dscr >= 900 ? 'no scheduled payments currently due' : `${dscr.dscr.toFixed(2)}x`}).`,
    });

    // Signal 2: revenue trend since this loan started -- 3 consecutive
    // declining months, using only months on or after the funded date so an
    // old slow patch before the loan doesn't get blamed on it.
    //
    // A raw 3-month decline alone can't tell a real risk apart from an
    // entirely normal seasonal dip -- a wedding photographer's December
    // lull, a back-to-school retailer's post-rush quiet months. Before
    // calling it a risk signal, checks whether this business has ENOUGH OF
    // ITS OWN HISTORY (computeSeasonalityPattern, seasonality.ts -- the same
    // engine the Decide tab's "Repayment vs. Sales Pattern" check already
    // reuses) to say these exact calendar months are historically its own
    // trough months. If so, this doesn't trip the signal -- it explains it
    // instead, so an expected seasonal low never gets mislabeled as credit
    // deterioration (and never pushes this loan's status to watch/at-risk,
    // or, once shared via Phase 2b, a lender's view of it) on the strength
    // of a pattern the business repeats every year.
    const monthsSinceFunding = computeAllTimeMonthlyBuckets(transactions).filter(m => m.month >= loan.startDate.slice(0, 7));
    const seasonality = computeSeasonalityPattern(transactions);
    const troughCalendarMonths = new Set(seasonality.troughMonths.map(tm => tm.month));
    let revenueDeclining = false;
    let seasonalExplanation: string | null = null;
    if (monthsSinceFunding.length >= 3) {
        const last3 = monthsSinceFunding.slice(-3);
        const rawDecline = last3[0].revenue > last3[1].revenue && last3[1].revenue > last3[2].revenue;
        if (rawDecline) {
            const declineCalendarMonths = last3.map(m => parseInt(m.month.slice(5, 7), 10) - 1);
            const looksSeasonal = seasonality.available && declineCalendarMonths.every(cm => troughCalendarMonths.has(cm));
            if (looksSeasonal) {
                seasonalExplanation = 'this lines up with months this business has historically run below its own average';
            } else {
                revenueDeclining = true;
            }
        }
    }
    signals.push({
        label: 'Revenue trend since funding',
        tripped: revenueDeclining,
        detail: revenueDeclining
            ? 'Revenue has declined for 3 consecutive months since this loan was funded.'
            : seasonalExplanation
                ? `Revenue dipped for 3 consecutive months, but ${seasonalExplanation} — may be a normal seasonal pattern rather than a new risk. Still worth confirming with the owner.`
                : monthsSinceFunding.length < 3
                    ? 'Not enough months recorded since funding yet to read a trend.'
                    : 'No sustained revenue decline since this loan was funded.',
    });

    // Signal 3: repayment pace vs. a straight-line expectation. A
    // graceMonths-bearing loan (see Loan.graceMonths, types/index.ts) isn't
    // expected to have paid anything during its grace window -- the
    // straight-line clock below starts counting only once grace ends,
    // matching loanMath.ts's nextLoanPaymentDueDate (first installment due
    // at startDate + graceMonths + 1), so a business honoring an agreed
    // grace period is never flagged "behind" for doing exactly that.
    const elapsedMonths = monthsBetween(loan.startDate, now);
    const graceMonths = loan.graceMonths ?? 0;
    const effectiveElapsedMonths = Math.max(0, elapsedMonths - graceMonths);
    const principalPaid = (loan.payments ?? []).reduce((s, p) => s + p.amount, 0);
    const expectedPct = loan.termMonths > 0 ? Math.min(1, Math.max(0, effectiveElapsedMonths / loan.termMonths)) : 0;
    const actualPct = loan.principal > 0 ? principalPaid / loan.principal : 0;
    // <= , not < -- the month grace ends is still within it (no installment
    // has become due yet even in that exact month; see nextLoanPaymentDueDate,
    // whose first due date is startDate + graceMonths + 1), so it should
    // read as "still in grace," not fall through to "too soon since funding."
    const withinGracePeriod = graceMonths > 0 && elapsedMonths <= graceMonths;
    const behindOnPace = !withinGracePeriod && effectiveElapsedMonths >= 2 && expectedPct > 0 && actualPct < expectedPct * REPAYMENT_PACE_TOLERANCE;
    signals.push({
        label: 'Repayment pace',
        tripped: behindOnPace,
        detail: behindOnPace
            ? `About ${(expectedPct * 100).toFixed(0)}% of the repayment period has elapsed but only ${(actualPct * 100).toFixed(0)}% of principal is repaid (illustrative straight-line comparison, not this loan's real amortization schedule).`
            : withinGracePeriod
                ? `Still within the agreed ${graceMonths}-month grace period — no repayment pace to assess yet.`
                : effectiveElapsedMonths < 2
                    ? 'Too soon since funding to read repayment pace.'
                    : 'Roughly on pace with an illustrative straight-line schedule.',
    });

    const trippedCount = signals.filter(s => s.tripped).length;
    const status: PostFinancingStatus = dscrTripped ? 'at-risk' : trippedCount >= 2 ? 'at-risk' : trippedCount === 1 ? 'watch' : 'healthy';

    const tactics: string[] = [];
    if (dscrTripped) tactics.push('Review every active loan\'s payment schedule together — a repayment plan across all of them, not just this one, is what closes a DSCR gap.');
    if (revenueDeclining) tactics.push('Reach out to top customers to understand the slowdown before assuming it\'s a trend.');
    if (behindOnPace) tactics.push('If cash is tight, talk to the lender before a payment is missed — most lenders have more flexibility before a default than after one.');

    const sinceFundingHistory = readinessHistory.filter(h => h.date >= loan.startDate.slice(0, 10));
    const readinessSinceFunding = computeReadinessDelta(sinceFundingHistory);

    // First vs. latest COMPLETE month on or after funding -- not first vs.
    // last of an arbitrary window, so a loan funded mid-history still
    // measures growth from ITS OWN starting point, not the business's
    // all-time first month. Excludes the current, still-in-progress
    // calendar month (and any future-dated transaction's month) so the
    // reported figure doesn't move mid-month or reflect revenue that
    // hasn't happened yet.
    const currentMonth = localMonthStr(now);
    const completeMonthsSinceFunding = monthsSinceFunding.filter(m => m.month < currentMonth);
    let revenueSinceFunding: RevenueSinceFunding | null = null;
    if (completeMonthsSinceFunding.length >= 2) {
        const firstMonthRevenue = completeMonthsSinceFunding[0].revenue;
        const latestMonthRevenue = completeMonthsSinceFunding[completeMonthsSinceFunding.length - 1].revenue;
        const pctChange = firstMonthRevenue > 0 ? ((latestMonthRevenue - firstMonthRevenue) / firstMonthRevenue) * 100 : 0;
        revenueSinceFunding = { firstMonthRevenue, latestMonthRevenue, pctChange };
    }

    return { status, signals, readinessSinceFunding, revenueSinceFunding, tactics };
}
