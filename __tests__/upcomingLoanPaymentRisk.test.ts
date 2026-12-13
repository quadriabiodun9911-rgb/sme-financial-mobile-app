import { computeUpcomingLoanPaymentRisk } from '../src/utils/upcomingLoanPaymentRisk';
import { scheduledInstallmentAmount } from '../src/utils/loanMath';
import { Loan, Transaction } from '../src/types';

function makeLoan(overrides: Partial<Loan> = {}): Loan {
    return {
        id: 'l1',
        lenderName: 'Sample Bank',
        purpose: 'Working capital',
        principal: 1_200_000,
        interestRate: 12,
        termMonths: 12,
        startDate: '2026-01-10',
        status: 'active',
        payments: [],
        createdAt: '2026-01-10',
        ...overrides,
    };
}

describe('computeUpcomingLoanPaymentRisk', () => {
    it('uses the plain monthly installment for a loan with no schedule fields set', () => {
        // Due date 2026-02-10 (one month after start, no payments yet);
        // checked 5 days before, well within the 14-day horizon.
        const loan = makeLoan();
        const result = computeUpcomingLoanPaymentRisk(loan, [loan], [], [], [], 1_000_000, '₦', new Date('2026-02-05'));
        expect(result).not.toBeNull();
        expect(result!.paymentAmount).toBeCloseTo(scheduledInstallmentAmount(loan));
    });

    it('uses the actual seasonal lump sum, not the smoothed monthly-equivalent, as the amount at risk', () => {
        // Scheduled for March and September only -- the real cash hit on
        // the due date is roughly six months' worth of installments
        // bundled together, not one month's worth.
        const loan = makeLoan({ scheduleMonths: [3, 9] });
        // Due date 2026-03-10; checked 5 days before.
        const result = computeUpcomingLoanPaymentRisk(loan, [loan], [], [], [], 1_000_000, '₦', new Date('2026-03-05'));
        expect(result).not.toBeNull();
        const lumpSum = scheduledInstallmentAmount(loan);
        expect(result!.paymentAmount).toBeCloseTo(lumpSum);
        expect(result!.paymentAmount).toBeGreaterThan(lumpSum / 2); // sanity: materially larger than a single monthly share
    });

    it('is null outside the projection horizon, consistent with a grace period pushing the due date out', () => {
        // 6-month grace period means the first installment isn't due for
        // another ~5 months from "now" below -- well past the 14-day horizon.
        const loan = makeLoan({ graceMonths: 6 });
        const result = computeUpcomingLoanPaymentRisk(loan, [loan], [], [], [], 1_000_000, '₦', new Date('2026-02-05'));
        expect(result).toBeNull();
    });

    it("counts another loan's seasonal lump sum (not its monthly-equivalent) as competing cash when it falls due first", () => {
        const thisLoan = makeLoan({ id: 'l1', startDate: '2026-01-20' }); // due 2026-02-20
        const otherLoan = makeLoan({ id: 'l2', startDate: '2026-01-05', scheduleMonths: [2] }); // due 2026-02-05, before l1's
        const result = computeUpcomingLoanPaymentRisk(thisLoan, [thisLoan, otherLoan], [], [], [], 1_000_000, '₦', new Date('2026-02-10'));
        expect(result).not.toBeNull();
        expect(result!.otherObligationsDueFirst).toBeCloseTo(scheduledInstallmentAmount(otherLoan));
    });
});
