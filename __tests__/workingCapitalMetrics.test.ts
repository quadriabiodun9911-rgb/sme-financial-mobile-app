import { computeWorkingCapitalMetrics } from '../src/utils/finance';
import { Transaction } from '../src/types';

const paidExpense = (date: string, amount: number): Transaction =>
    ({ id: `exp-${date}-${amount}`, date, type: 'expense', category: 'Purchases', amount, status: 'paid', description: '' } as Transaction);

describe('computeWorkingCapitalMetrics', () => {
    it('defaults DIO to 0 and CCC to dso - dpo when no inventoryValue is supplied (backward compatible)', () => {
        const wc = computeWorkingCapitalMetrics([]);
        expect(wc.dio).toBe(0);
        expect(wc.ccc).toBe(wc.dso - wc.dpo);
    });

    // Regression: the Cash Conversion Cycle used to be dso - dpo with no
    // inventory term at all -- a business with cash genuinely trapped in
    // slow-moving stock read as having a SHORTER cycle than it really did.
    // cfoMetrics.ts's own computeCashConversionCycle (CFO Questions Q2, the
    // Financial Ratios dashboard) already included DIO independently;
    // this brings computeWorkingCapitalMetrics -- the figure that actually
    // feeds the Business Health Score's Working Capital pillar -- in line.
    it('includes DIO in the cash conversion cycle when inventoryValue is supplied', () => {
        // 90-day trailing paid expenses = 900,000 -> dailyCost = 10,000/day.
        const txs = Array.from({ length: 90 }, (_, i) => {
            const d = new Date();
            d.setDate(d.getDate() - i);
            return paidExpense(d.toISOString().split('T')[0], 10_000);
        });
        const inventoryValue = 150_000; // -> dio = 150,000 / 10,000 = 15 days
        const wc = computeWorkingCapitalMetrics(txs, [], [], inventoryValue);
        expect(wc.dio).toBe(15);
        expect(wc.ccc).toBe(wc.dso + wc.dio - wc.dpo);
    });

    it('matches cfoMetrics.ts\'s own CCC = dso + dio - dpo formula exactly', () => {
        const txs = Array.from({ length: 90 }, (_, i) => {
            const d = new Date();
            d.setDate(d.getDate() - i);
            return paidExpense(d.toISOString().split('T')[0], 5_000);
        });
        const wc = computeWorkingCapitalMetrics(txs, [], [], 100_000);
        expect(wc.ccc).toBe(wc.dso + wc.dio - wc.dpo);
    });
});
