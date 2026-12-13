/**
 * Shared loan repayment math.
 * Amortized (equal-payment) monthly repayment for a principal at an annual
 * interest rate over a term in months. Used by the Loans screen preview and by
 * the Budget strategy card so both agree on the numbers.
 */

import { addMonthsClamped } from './localDate';

export function monthlyPayment(principal: number, annualRate: number, termMonths: number): number {
  if (!termMonths || termMonths <= 0) return 0;
  if (!principal || principal <= 0) return 0;
  // annualRate can arrive as `undefined` at runtime for a loan whose
  // interestRate field failed to decrypt (see ENCRYPTED_FIELDS in
  // encryption.ts) even though the type says it's always a number --
  // treat that the same as a 0% rate rather than propagating NaN.
  const safeRate = annualRate || 0;
  if (safeRate === 0) return principal / termMonths;
  const r = safeRate / 100 / 12;
  const factor = Math.pow(1 + r, termMonths);
  return (principal * r * factor) / (factor - 1);
}

export function totalInterest(principal: number, annualRate: number, termMonths: number): number {
  return monthlyPayment(principal, annualRate, termMonths) * termMonths - principal;
}

/**
 * Total monthly repayment burden across a set of active loans. Each active
 * loan's scheduled monthly payment (computed once at origination from its
 * original principal and term) is constant for the life of a standard
 * amortizing loan, so it doesn't change as the balance is paid down —
 * `payments` isn't a factor here, only used to detect an early payoff via
 * loan.status flipping to non-'active'.
 *
 * Deliberately ignores Loan.graceMonths/scheduleMonths (a seasonal/custom
 * schedule bundles the same total obligation into fewer, larger
 * installments timed to the business's cash cycle -- see
 * scheduledInstallmentAmount for that lump sum -- it never changes the
 * *average* monthly cost, which is exactly what this function, and every
 * capacity/DSCR consumer of it, needs). A grace period delays *when* the
 * first installment falls due, not the average burden either, in this
 * Phase 1 model. Don't add schedule-awareness here; it would double-count
 * against scheduledInstallmentAmount for no benefit to DSCR/capacity math.
 */
export function totalMonthlyLoanBurden(
  loans: Array<{ principal: number; interestRate: number; termMonths: number; status?: string; payments?: Array<{ amount: number }> }>
): number {
  return loans
    .filter(l => (l.status ?? 'active') === 'active')
    .reduce((sum, l) => sum + monthlyPayment(l.principal, l.interestRate, l.termMonths), 0);
}

/**
 * True when a loan's scheduleMonths covers every calendar month (or is
 * unset) -- i.e. today's only behavior, a plain monthly schedule. The one
 * place both nextLoanPaymentDueDate and scheduledInstallmentAmount check
 * before treating a loan as seasonal/custom, so the two can never disagree
 * about which kind of schedule a given loan has.
 */
export function isFullMonthlySchedule(scheduleMonths?: number[]): boolean {
  if (!scheduleMonths || scheduleMonths.length === 0) return true;
  const months = new Set(scheduleMonths);
  for (let m = 1; m <= 12; m++) if (!months.has(m)) return false;
  return true;
}

/**
 * The actual lump sum due at each scheduled installment. Equal to the plain
 * monthlyPayment() for an unset/full schedule (today's only case), and
 * proportionally larger for a seasonal/custom schedule that bundles several
 * months' worth of the same total obligation into fewer, larger
 * installments timed to when the business actually has cash (e.g. twice a
 * year instead of twelve times) -- the *total* amortized cost
 * (monthlyPayment() * termMonths, see totalInterest) is identical either
 * way. A seasonal schedule changes *when* money is owed, never how much, in
 * this Phase 1 model (see Loan.graceMonths/scheduleMonths in types/index.ts
 * for the grace-period interest accrual this does NOT yet model).
 */
export function scheduledInstallmentAmount(
  loan: { principal: number; interestRate: number; termMonths: number; scheduleMonths?: number[] }
): number {
  const base = monthlyPayment(loan.principal, loan.interestRate, loan.termMonths);
  // isFullMonthlySchedule already returning false here guarantees
  // scheduleMonths is a non-empty array (that's the only way it returns
  // false), so paymentsPerYear below is always at least 1 -- no zero-divide
  // guard needed.
  if (isFullMonthlySchedule(loan.scheduleMonths)) return base;
  const paymentsPerYear = new Set(loan.scheduleMonths).size;
  return base * (12 / paymentsPerYear);
}

/**
 * Outstanding balance = original principal minus everything paid so far.
 * A simplification (doesn't separate the principal vs. interest portion of
 * each payment) but it's the one the Loans screen has always shown as
 * "Total Outstanding" — kept here as the single canonical version instead
 * of duplicated locally, so a future forecast or export never disagrees
 * with what the Loans screen itself displays.
 */
export function outstandingLoanBalance(loan: { principal: number; payments?: Array<{ amount: number }> }): number {
  const totalPaid = (loan.payments ?? []).reduce((s, p) => s + p.amount, 0);
  return Math.max(0, loan.principal - totalPaid);
}

interface LoanScheduleInput {
  startDate: string;
  payments?: Array<{ amount: number }>;
  // Both optional; unset (the only case before this Phase 1 addition)
  // means a plain monthly schedule with no grace period -- see the
  // matching Loan fields in types/index.ts for what each one means and
  // what it deliberately doesn't model.
  graceMonths?: number;
  scheduleMonths?: number[];
}

/**
 * Implied next payment date. For a plain monthly loan (scheduleMonths unset
 * or covering all twelve months -- Loan has no explicit paymentFrequency
 * field, this is the one assumption the Loans screen made before Phase 1),
 * one payment logged means one month has been satisfied, regardless of the
 * payment's actual amount, so a partial or extra payment doesn't skew the
 * schedule -- it just means the balance itself (see outstandingLoanBalance)
 * is ahead of or behind what a pure amortization schedule would show.
 *
 * For a seasonal/custom schedule, "one payment logged" instead means one
 * *scheduled* installment satisfied -- so this counts forward through only
 * the calendar months in scheduleMonths (starting after any graceMonths),
 * not every month, to find the (paid + 1)-th one.
 */
export function nextLoanPaymentDueDate(loan: LoanScheduleInput): Date {
  // Parsed as local calendar-date components, not `new Date(string)` (UTC
  // midnight) -- the same round-trip bug already fixed elsewhere in this
  // app (computeRecurringDates, computeAgingBuckets): for a negative UTC
  // offset it silently shifts the parsed start date back a day.
  const [y, m, d] = loan.startDate.split('-').map(Number);
  const start = new Date(y, (m || 1) - 1, d || 1);
  const paid = (loan.payments ?? []).length;
  const grace = loan.graceMonths ?? 0;

  if (isFullMonthlySchedule(loan.scheduleMonths)) {
    return addMonthsClamped(start, grace + paid + 1);
  }

  const months = new Set(loan.scheduleMonths);
  const target = paid + 1;
  let cursor = addMonthsClamped(start, grace);
  let count = 0;
  // Bounded well past any realistic loan term (100 years of monthly steps)
  // so a malformed scheduleMonths can never spin forever -- isFullMonthlySchedule
  // above already treats an empty array as "every month," so `months` here
  // is never empty, but the bound stays as a second line of defense.
  for (let i = 0; i < 1200; i++) {
    cursor = addMonthsClamped(cursor, 1);
    if (months.has(cursor.getMonth() + 1)) {
      count++;
      if (count === target) return cursor;
    }
  }
  return addMonthsClamped(start, grace + paid + 1); // unreachable in practice
}

/**
 * Whole days between today and the next due date -- negative once overdue.
 *
 * `nextLoanPaymentDueDate` always returns local midnight of the due date, so
 * this must diff it against today's local midnight, not the live `now`
 * timestamp -- otherwise, at any time after midnight on the due date itself,
 * `due - now` is a small negative fraction of a day and `Math.floor` rounds
 * it down to -1, flagging the payment "1 day overdue" hours after it became
 * due but before the due date has actually elapsed. Same fix already applied
 * to invoice aging in getInvoicesDueForReminder (invoiceReminders.ts): anchor
 * both sides to local midnight so a payment only goes overdue starting the
 * day after it was due.
 */
export function daysUntilLoanPaymentDue(loan: LoanScheduleInput, now: Date = new Date()): number {
  const due = nextLoanPaymentDueDate(loan);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export function isLoanPaymentOverdue(loan: { status: string } & LoanScheduleInput, now: Date = new Date()): boolean {
  if (loan.status !== 'active') return false;
  return daysUntilLoanPaymentDue(loan, now) < 0;
}

/**
 * Final scheduled payoff date. termMonths of installments run AFTER any
 * grace period (see Loan.graceMonths, types/index.ts), so the loan's full
 * life is graceMonths + termMonths, not termMonths alone -- unset/0 grace
 * reproduces exactly what this always computed. Parsed and added the same
 * local-calendar-date, clamped way as nextLoanPaymentDueDate so the two can
 * never quietly disagree about when this loan's schedule starts and ends
 * (this was previously duplicated locally in LoansScreen.tsx without the
 * grace-period term; centralized here instead of fixed in two places).
 */
export function loanPayoffDate(loan: { startDate: string; graceMonths?: number; termMonths: number }): Date {
  const [y, m, d] = loan.startDate.split('-').map(Number);
  const start = new Date(y, (m || 1) - 1, d || 1);
  return addMonthsClamped(start, (loan.graceMonths ?? 0) + loan.termMonths);
}
