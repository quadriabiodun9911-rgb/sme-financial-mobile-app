import {
    mondayOf, currentPeriodStart, periodEndFor,
    computeSavingsStreak, computeSavingsMilestones, computeSavingsDiscipline,
} from '../src/utils/savingsDiscipline';
import { SavingsCheckIn, Transaction, FinanceData, BusinessSettings } from '../src/types';

function finance(overrides: Partial<FinanceData> = {}): FinanceData {
    return {
        income: 0, expense: 0, profit: 0, margin: 0, cashBalance: 0,
        totalRevenue: 0, totalCosts: 0, assets: 0, liabilities: 0, equity: 0,
        totalTaxCollected: 0, totalTaxPaid: 0, netTaxPosition: 0,
        annualDepreciation: 0, depreciationAdjustedProfit: 0,
        ...overrides,
    } as FinanceData;
}

function tx(date: string, type: 'income' | 'expense', amount: number): Transaction {
    return { id: `${date}-${type}-${amount}`, date, description: '', type, category: 'general', amount };
}

// Two profitable months: Nov (income 100k/expense 60k -> +40k) and
// Dec (income 120k/expense 70k -> +50k).
const TWO_PROFITABLE_MONTHS: Transaction[] = [
    tx('2026-11-05', 'income', 100000), tx('2026-11-10', 'expense', 60000),
    tx('2026-12-05', 'income', 120000), tx('2026-12-10', 'expense', 70000),
];

// Safely after both fixture months so neither is ever excluded as
// "the current, still-in-progress month" by computeSavingsDiscipline.
const REFERENCE_NOW = new Date('2027-01-15T12:00:00Z');

// 2026-12-23 is a Wednesday; its week's Monday is 2026-12-21.
const WEDNESDAY = new Date('2026-12-23T12:00:00Z');

function weeksBefore(periodStart: string, n: number): string {
    const t = Date.parse(`${periodStart}T00:00:00Z`) - n * 7 * 24 * 60 * 60 * 1000;
    return new Date(t).toISOString().slice(0, 10);
}

function checkIn(periodStart: string, amount = 10000): SavingsCheckIn {
    return { id: `id-${periodStart}`, periodStart, amount, committedAt: `${periodStart}T09:00:00Z` };
}

describe('mondayOf / currentPeriodStart / periodEndFor', () => {
    it('anchors any day in the week to that week\'s Monday', () => {
        expect(mondayOf(WEDNESDAY).toISOString().slice(0, 10)).toBe('2026-12-21');
    });

    it('currentPeriodStart matches mondayOf for the same date', () => {
        expect(currentPeriodStart(WEDNESDAY)).toBe('2026-12-21');
    });

    it('periodEndFor returns the Sunday six days after periodStart', () => {
        expect(periodEndFor('2026-12-21')).toBe('2026-12-27');
    });
});

describe('computeSavingsStreak', () => {
    it('reports all zeros for no check-ins at all', () => {
        const s = computeSavingsStreak([], WEDNESDAY);
        expect(s).toEqual({ currentStreak: 0, longestStreak: 0, hasCheckedInThisPeriod: false, totalSaved: 0 });
    });

    it('counts a single check-in this week', () => {
        const s = computeSavingsStreak([checkIn('2026-12-21', 5000)], WEDNESDAY);
        expect(s.hasCheckedInThisPeriod).toBe(true);
        expect(s.currentStreak).toBe(1);
        expect(s.longestStreak).toBe(1);
        expect(s.totalSaved).toBe(5000);
    });

    it('counts three consecutive weeks ending this week as a streak of three', () => {
        const thisWeek = currentPeriodStart(WEDNESDAY);
        const checkIns = [thisWeek, weeksBefore(thisWeek, 1), weeksBefore(thisWeek, 2)].map(p => checkIn(p));
        const s = computeSavingsStreak(checkIns, WEDNESDAY);
        expect(s.currentStreak).toBe(3);
        expect(s.longestStreak).toBe(3);
    });

    it('breaks the current streak on a missed week, even with an older check-in further back', () => {
        const thisWeek = currentPeriodStart(WEDNESDAY);
        const checkIns = [checkIn(thisWeek), checkIn(weeksBefore(thisWeek, 2))]; // week -1 missing
        const s = computeSavingsStreak(checkIns, WEDNESDAY);
        expect(s.currentStreak).toBe(1);
        expect(s.longestStreak).toBe(1);
    });

    it('remembers a longer past streak even once the current one is shorter', () => {
        const thisWeek = currentPeriodStart(WEDNESDAY);
        // A 3-week streak well in the past, then a gap, then one check-in this week.
        const past = [weeksBefore(thisWeek, 10), weeksBefore(thisWeek, 9), weeksBefore(thisWeek, 8)];
        const checkIns = [...past.map(p => checkIn(p)), checkIn(thisWeek)];
        const s = computeSavingsStreak(checkIns, WEDNESDAY);
        expect(s.currentStreak).toBe(1);
        expect(s.longestStreak).toBe(3);
    });

    it('counts backward from last week when this week has not been checked in yet', () => {
        const thisWeek = currentPeriodStart(WEDNESDAY);
        const checkIns = [weeksBefore(thisWeek, 1), weeksBefore(thisWeek, 2)].map(p => checkIn(p));
        const s = computeSavingsStreak(checkIns, WEDNESDAY);
        expect(s.hasCheckedInThisPeriod).toBe(false);
        expect(s.currentStreak).toBe(2);
    });

    it('sums every logged amount regardless of streak continuity', () => {
        const thisWeek = currentPeriodStart(WEDNESDAY);
        const checkIns = [checkIn(thisWeek, 1000), checkIn(weeksBefore(thisWeek, 5), 2500)];
        const s = computeSavingsStreak(checkIns, WEDNESDAY);
        expect(s.totalSaved).toBe(3500);
    });
});

describe('computeSavingsMilestones', () => {
    it('marks nothing achieved at 0% progress', () => {
        const m = computeSavingsMilestones(0);
        expect(m.every(x => !x.achieved)).toBe(true);
    });

    it('marks only the 25% milestone at 30% progress', () => {
        const m = computeSavingsMilestones(30);
        expect(m.find(x => x.thresholdPct === 25)?.achieved).toBe(true);
        expect(m.find(x => x.thresholdPct === 50)?.achieved).toBe(false);
        expect(m.find(x => x.thresholdPct === 100)?.achieved).toBe(false);
    });

    it('marks every milestone achieved at or above 100% progress', () => {
        const m = computeSavingsMilestones(100);
        expect(m.every(x => x.achieved)).toBe(true);
    });
});

describe('computeSavingsDiscipline', () => {
    const settings: Pick<BusinessSettings, 'minReserve'> = { minReserve: '' };

    it('returns an unavailable result for a business with no transactions at all', () => {
        const r = computeSavingsDiscipline([], finance({ cashBalance: 5000 }), settings, [], [], [], [], REFERENCE_NOW);
        expect(r.available).toBe(false);
        expect(r.score).toBe(0);
        expect(r.band).toBe('at_risk');
    });

    it('reads monthly history straight from the real ledger, most recent last', () => {
        const r = computeSavingsDiscipline(TWO_PROFITABLE_MONTHS, finance({ cashBalance: 90000, expense: 130000 }), settings, [], [], [], [], REFERENCE_NOW);
        expect(r.available).toBe(true);
        expect(r.monthlyHistory.map(m => m.netSaved)).toEqual([40000, 50000]);
        expect(r.monthlyHistory.every(m => m.positive)).toBe(true);
        expect(r.positiveMonths).toBe(2);
    });

    it('marks consistency unreliable below three months of history, without zeroing the underlying score contribution', () => {
        const r = computeSavingsDiscipline(TWO_PROFITABLE_MONTHS, finance({ cashBalance: 90000, expense: 130000 }), settings, [], [], [], [], REFERENCE_NOW);
        expect(r.monthsConsidered).toBe(2);
        expect(r.consistencyReliable).toBe(false);
        expect(r.consistencyPct).toBe(100); // still computed -- only its DISPLAY is gated by consistencyReliable
    });

    it('reports no reserve target when Settings minReserve is unset', () => {
        const r = computeSavingsDiscipline(TWO_PROFITABLE_MONTHS, finance({ cashBalance: 90000 }), settings, [], [], [], [], REFERENCE_NOW);
        expect(r.reserveTargetSet).toBe(false);
        expect(r.reserveTarget).toBe(0);
        expect(r.reserveCoveragePct).toBeNull();
        expect(r.reserveGap).toBe(0); // reserveGap is against the OWNER'S target only -- 0 when there isn't one
    });

    it('paces weeklySavingsTarget against the suggested target when no reserve target is set, instead of silently reading zero', () => {
        const r = computeSavingsDiscipline(TWO_PROFITABLE_MONTHS, finance({ cashBalance: 0, expense: 130000 }), settings, [], [], [], [], REFERENCE_NOW);
        expect(r.reserveTargetSet).toBe(false);
        expect(r.suggestedReserveTarget).toBeGreaterThan(0);
        expect(r.weeklySavingsTarget).toBeGreaterThan(0);
        expect(r.weeklySavingsTarget).toBeCloseTo((r.suggestedReserveTarget / 90) * 7, 5);
    });

    it('paces weeklySavingsTarget against the owner\'s own target once one is set', () => {
        const withTarget: Pick<BusinessSettings, 'minReserve'> = { minReserve: '100000' };
        const r = computeSavingsDiscipline(TWO_PROFITABLE_MONTHS, finance({ cashBalance: 10000, expense: 130000 }), withTarget, [], [], [], [], REFERENCE_NOW);
        expect(r.reserveTargetSet).toBe(true);
        expect(r.reserveGap).toBe(90000);
        expect(r.weeklySavingsTarget).toBeCloseTo((90000 / 90) * 7, 5);
    });

    it('reports zero weekly target once the reserve target is already met', () => {
        const withTarget: Pick<BusinessSettings, 'minReserve'> = { minReserve: '50000' };
        const r = computeSavingsDiscipline(TWO_PROFITABLE_MONTHS, finance({ cashBalance: 200000, expense: 130000 }), withTarget, [], [], [], [], REFERENCE_NOW);
        expect(r.reserveGap).toBe(0);
        expect(r.weeklySavingsTarget).toBe(0);
    });

    it('bands a high score as strong', () => {
        const withTarget: Pick<BusinessSettings, 'minReserve'> = { minReserve: '50000' };
        const r = computeSavingsDiscipline(TWO_PROFITABLE_MONTHS, finance({ cashBalance: 200000, expense: 130000 }), withTarget, [], [], [], [], REFERENCE_NOW);
        expect(r.band).toBe('strong');
        expect(r.score).toBeGreaterThanOrEqual(70);
    });

    it('bands a business with losing months and no reserve as at_risk', () => {
        const losingMonths: Transaction[] = [
            tx('2026-11-05', 'income', 50000), tx('2026-11-10', 'expense', 90000),
            tx('2026-12-05', 'income', 40000), tx('2026-12-10', 'expense', 95000),
        ];
        const r = computeSavingsDiscipline(losingMonths, finance({ cashBalance: 1000, expense: 92500 }), settings, [], [], [], [], REFERENCE_NOW);
        expect(r.positiveMonths).toBe(0);
        expect(r.band).toBe('at_risk');
    });

    it('excludes the current, still-in-progress month from monthlyHistory/consistency so a front-loaded expense does not read as a loss', () => {
        // now is inside January 2027 -- a big rent payment already posted,
        // but the month's revenue hasn't caught up yet, same as any early
        // calendar day would look for a business with front-loaded costs.
        const now = new Date('2027-01-05T12:00:00Z');
        const withInProgressMonth: Transaction[] = [
            ...TWO_PROFITABLE_MONTHS,
            tx('2027-01-01', 'expense', 80000), // rent already posted
            tx('2027-01-03', 'income', 5000),   // revenue still trickling in
        ];
        const r = computeSavingsDiscipline(withInProgressMonth, finance({ cashBalance: 90000, expense: 130000 }), settings, [], [], [], [], now);
        expect(r.monthlyHistory.map(m => m.month)).toEqual(['2026-11', '2026-12']);
        expect(r.monthsConsidered).toBe(2);
        expect(r.positiveMonths).toBe(2);
    });
});
