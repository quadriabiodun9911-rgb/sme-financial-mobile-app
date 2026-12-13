import { nextLoanPaymentDueDate, daysUntilLoanPaymentDue, isLoanPaymentOverdue, isFullMonthlySchedule, scheduledInstallmentAmount, monthlyPayment, loanPayoffDate } from '../src/utils/loanMath';

function isoMonthsAgo(months: number): string {
    const d = new Date();
    d.setMonth(d.getMonth() - months);
    return d.toISOString().split('T')[0];
}

describe('nextLoanPaymentDueDate', () => {
    // Fixed calendar dates, not `isoMonthsAgo(0)` ("today") -- an exact-date
    // assertion must not depend on which day happens to be "today" when the
    // suite runs. isoMonthsAgo(0) landing on the 29th-31st of a month used
    // to fail these tests purely from the calendar date CI ran on, wholly
    // independent of whether nextLoanPaymentDueDate itself was correct.
    it('is one month after start when no payments have been logged', () => {
        expect(nextLoanPaymentDueDate({ startDate: '2025-01-15' }).toISOString().split('T')[0])
            .toBe('2025-02-15');
    });

    it('advances one month per payment logged, regardless of payment amount', () => {
        const withOnePayment = nextLoanPaymentDueDate({ startDate: '2025-01-15', payments: [{ amount: 1 }] });
        const withTwoPayments = nextLoanPaymentDueDate({ startDate: '2025-01-15', payments: [{ amount: 1 }, { amount: 999999 }] });
        expect(withOnePayment.toISOString().split('T')[0]).toBe('2025-03-15');
        expect(withTwoPayments.toISOString().split('T')[0]).toBe('2025-04-15');
    });

    it('clamps to the target month\'s last day for a loan that started on the 31st, instead of overflowing into the month after', () => {
        // Regression: Date.setMonth's default overflow behavior made +1
        // month from Aug 31 land on Oct 1 (September only has 30 days)
        // while +2 months landed cleanly on Oct 31 -- two different
        // "months added" collapsing into the same resulting month instead
        // of each advancing exactly one full month from the last.
        const noPayments = nextLoanPaymentDueDate({ startDate: '2025-08-31' });
        const onePayment = nextLoanPaymentDueDate({ startDate: '2025-08-31', payments: [{ amount: 1 }] });
        const twoPayments = nextLoanPaymentDueDate({ startDate: '2025-08-31', payments: [{ amount: 1 }, { amount: 1 }] });
        expect(noPayments.toISOString().split('T')[0]).toBe('2025-09-30');
        expect(onePayment.toISOString().split('T')[0]).toBe('2025-10-31');
        expect(twoPayments.toISOString().split('T')[0]).toBe('2025-11-30');
    });

    it('parses startDate as a local calendar date, not UTC midnight', () => {
        // Regression: `new Date('2025-01-31')` parses as UTC midnight; for
        // any negative UTC-offset timezone that reads back as Jan 30
        // locally, shifting the parsed start date (and every due date
        // computed from it) a day early.
        const due = nextLoanPaymentDueDate({ startDate: '2025-01-31' });
        expect(due.getFullYear()).toBe(2025);
        expect(due.getMonth()).toBe(1); // February, 0-indexed
        expect(due.getDate()).toBe(28); // clamped -- 2025 is not a leap year
    });
});

describe('daysUntilLoanPaymentDue', () => {
    it('is negative once the due date has passed', () => {
        const loan = { startDate: isoMonthsAgo(2) }; // due 1 month ago
        expect(daysUntilLoanPaymentDue(loan)).toBeLessThan(0);
    });

    it('is non-negative before the due date', () => {
        const loan = { startDate: isoMonthsAgo(0) }; // due in ~1 month
        expect(daysUntilLoanPaymentDue(loan)).toBeGreaterThan(0);
    });

    it('is 0, not negative, at any time of day on the due date itself', () => {
        // Regression: nextLoanPaymentDueDate returns local midnight of the
        // due date, but this used to diff it against the live `now`
        // timestamp instead of today's local midnight. Due 2026-02-05,
        // checked at 2026-02-05T10:00 -- `due - now` is a small negative
        // fraction of a day, and Math.floor used to round that down to -1,
        // flagging the payment overdue hours after it became due but before
        // the due date had actually elapsed.
        const loan = { startDate: '2026-01-05' }; // due 2026-02-05, no payments logged
        expect(daysUntilLoanPaymentDue(loan, new Date(2026, 1, 5, 0, 0, 0))).toBe(0);
        expect(daysUntilLoanPaymentDue(loan, new Date(2026, 1, 5, 10, 0, 0))).toBe(0);
        expect(daysUntilLoanPaymentDue(loan, new Date(2026, 1, 5, 23, 59, 59))).toBe(0);
        // The day before is still +1; the day after is -1 (genuinely overdue).
        expect(daysUntilLoanPaymentDue(loan, new Date(2026, 1, 4, 23, 59, 59))).toBe(1);
        expect(daysUntilLoanPaymentDue(loan, new Date(2026, 1, 6, 0, 0, 1))).toBe(-1);
    });
});

describe('isLoanPaymentOverdue', () => {
    it('is true for an active loan past its implied due date', () => {
        const loan = { status: 'active', startDate: isoMonthsAgo(2) };
        expect(isLoanPaymentOverdue(loan)).toBe(true);
    });

    it('is false for a paid-off loan even if the schedule would say overdue', () => {
        const loan = { status: 'paid_off', startDate: isoMonthsAgo(2) };
        expect(isLoanPaymentOverdue(loan)).toBe(false);
    });

    it('is false before the due date arrives', () => {
        const loan = { status: 'active', startDate: isoMonthsAgo(0) };
        expect(isLoanPaymentOverdue(loan)).toBe(false);
    });

    it('is false on the due date itself, even late in the day -- only true once the day after begins', () => {
        const loan = { status: 'active', startDate: '2026-01-05' }; // due 2026-02-05
        expect(isLoanPaymentOverdue(loan, new Date(2026, 1, 5, 23, 59, 59))).toBe(false);
        expect(isLoanPaymentOverdue(loan, new Date(2026, 1, 6, 0, 0, 1))).toBe(true);
    });

    it('is false during an unexpired grace period even though a plain monthly schedule would say overdue', () => {
        // Started 2 months ago with a 3-month grace period -- a plain
        // monthly schedule (no grace) would already consider this overdue
        // (isoMonthsAgo(2) regression case above), but the grace period
        // pushes the first due date a further 3 months out.
        const loan = { status: 'active', startDate: isoMonthsAgo(2), graceMonths: 3 };
        expect(isLoanPaymentOverdue(loan)).toBe(false);
    });
});

describe('isFullMonthlySchedule', () => {
    it('is true when scheduleMonths is unset', () => {
        expect(isFullMonthlySchedule(undefined)).toBe(true);
    });

    it('is true when scheduleMonths is empty', () => {
        expect(isFullMonthlySchedule([])).toBe(true);
    });

    it('is true when scheduleMonths lists all twelve months, in any order', () => {
        expect(isFullMonthlySchedule([12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])).toBe(true);
    });

    it('is false for a seasonal subset of months', () => {
        expect(isFullMonthlySchedule([3, 9])).toBe(false);
    });
});

describe('nextLoanPaymentDueDate with graceMonths', () => {
    it('pushes the first due date out by the grace period, then proceeds monthly', () => {
        const loan = { startDate: '2025-01-15', graceMonths: 3 };
        expect(nextLoanPaymentDueDate(loan).toISOString().split('T')[0]).toBe('2025-05-15'); // Jan + 3 grace + 1
        const afterOnePayment = { ...loan, payments: [{ amount: 1 }] };
        expect(nextLoanPaymentDueDate(afterOnePayment).toISOString().split('T')[0]).toBe('2025-06-15');
    });

    it('with graceMonths unset behaves exactly as a loan with no grace period at all', () => {
        const withGraceZero = nextLoanPaymentDueDate({ startDate: '2025-01-15', graceMonths: 0 });
        const withoutGraceField = nextLoanPaymentDueDate({ startDate: '2025-01-15' });
        expect(withGraceZero.toISOString()).toBe(withoutGraceField.toISOString());
    });
});

describe('nextLoanPaymentDueDate with scheduleMonths (seasonal/custom)', () => {
    it('only counts the listed calendar months, skipping the rest of the year', () => {
        // Scheduled for March and September only, starting January.
        const loan = { startDate: '2025-01-10', scheduleMonths: [3, 9] };
        expect(nextLoanPaymentDueDate(loan).toISOString().split('T')[0]).toBe('2025-03-10');
        const afterOne = { ...loan, payments: [{ amount: 1 }] };
        expect(nextLoanPaymentDueDate(afterOne).toISOString().split('T')[0]).toBe('2025-09-10');
        const afterTwo = { ...loan, payments: [{ amount: 1 }, { amount: 1 }] };
        // Wraps into the following year once the listed months in the
        // current year are exhausted.
        expect(nextLoanPaymentDueDate(afterTwo).toISOString().split('T')[0]).toBe('2026-03-10');
    });

    it('combines with graceMonths -- grace delays which scheduled month counts as first', () => {
        // Grace period runs through April; the next scheduled month after
        // that is September, not March (which falls inside the grace
        // window and so doesn't count as the first installment).
        const loan = { startDate: '2025-01-10', scheduleMonths: [3, 9], graceMonths: 3 };
        expect(nextLoanPaymentDueDate(loan).toISOString().split('T')[0]).toBe('2025-09-10');
    });

    it('one payment logged means one scheduled installment satisfied, not one calendar month', () => {
        // Matches the existing monthly-schedule regression test's
        // invariant ("advances one month per payment logged, regardless
        // of payment amount") for the seasonal case: the payment amount
        // never matters, and "paid" counts installments, not months.
        const loan = { startDate: '2025-01-10', scheduleMonths: [6] };
        const withOnePayment = nextLoanPaymentDueDate({ ...loan, payments: [{ amount: 999999 }] });
        expect(withOnePayment.toISOString().split('T')[0]).toBe('2026-06-10');
    });
});

describe('loanPayoffDate', () => {
    it('is startDate + termMonths when there is no grace period', () => {
        expect(loanPayoffDate({ startDate: '2025-01-15', termMonths: 12 }).toISOString().split('T')[0]).toBe('2026-01-15');
    });

    it('with graceMonths unset behaves exactly as a loan with no grace period at all', () => {
        const withGraceZero = loanPayoffDate({ startDate: '2025-01-15', termMonths: 12, graceMonths: 0 });
        const withoutGraceField = loanPayoffDate({ startDate: '2025-01-15', termMonths: 12 });
        expect(withGraceZero.toISOString()).toBe(withoutGraceField.toISOString());
    });

    it('pushes the payoff date out by the grace period -- the term runs after grace, not including it', () => {
        expect(loanPayoffDate({ startDate: '2025-01-15', termMonths: 12, graceMonths: 3 }).toISOString().split('T')[0]).toBe('2026-04-15');
    });
});

describe('scheduledInstallmentAmount', () => {
    const loan = { principal: 120000, interestRate: 12, termMonths: 12 };

    it('equals monthlyPayment for an unset/full-month schedule', () => {
        expect(scheduledInstallmentAmount(loan)).toBeCloseTo(monthlyPayment(loan.principal, loan.interestRate, loan.termMonths));
        expect(scheduledInstallmentAmount({ ...loan, scheduleMonths: [1,2,3,4,5,6,7,8,9,10,11,12] }))
            .toBeCloseTo(monthlyPayment(loan.principal, loan.interestRate, loan.termMonths));
    });

    it('is proportionally larger for a seasonal schedule, same total cost per year', () => {
        const base = monthlyPayment(loan.principal, loan.interestRate, loan.termMonths);
        const seasonal = scheduledInstallmentAmount({ ...loan, scheduleMonths: [3, 9] }); // twice a year
        expect(seasonal).toBeCloseTo(base * 6); // 12 months' worth / 2 installments
        expect(seasonal * 2).toBeCloseTo(base * 12); // same annual total either way
    });
});
