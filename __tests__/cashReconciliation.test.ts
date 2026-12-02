import { computeCashReconciliation } from '../src/utils/cashReconciliation';
import { Transaction } from '../src/types';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
    id: `tx-${Math.random()}`,
    date: '2026-12-02',
    description: 'tx',
    type: 'income',
    category: 'Sales',
    amount: 1000,
    status: 'paid',
    paymentMethod: 'cash',
    ...overrides,
});

describe('computeCashReconciliation', () => {
    it('returns zeros when there is no cash activity today', () => {
        const result = computeCashReconciliation([], '2026-12-02');
        expect(result).toEqual({ cashIn: 0, cashOut: 0, expectedNetChange: 0, anyCashActivity: false, byStaff: [] });
    });

    it('sums paid cash income and expense for the given date only', () => {
        const txs = [
            makeTx({ amount: 5000, type: 'income' }),
            makeTx({ amount: 2000, type: 'expense' }),
            makeTx({ amount: 9999, date: '2026-12-01' }), // different day, excluded
        ];
        const result = computeCashReconciliation(txs, '2026-12-02');
        expect(result.cashIn).toBe(5000);
        expect(result.cashOut).toBe(2000);
        expect(result.expectedNetChange).toBe(3000);
        expect(result.anyCashActivity).toBe(true);
    });

    it('ignores non-cash payment methods', () => {
        const txs = [makeTx({ amount: 5000, paymentMethod: 'bank' })];
        expect(computeCashReconciliation(txs, '2026-12-02').anyCashActivity).toBe(false);
    });

    it('excludes a pending credit/deposit sale tagged cash -- nothing actually came in yet', () => {
        const txs = [makeTx({ amount: 28000, status: 'pending' })];
        const result = computeCashReconciliation(txs, '2026-12-02');
        expect(result.cashIn).toBe(0);
        expect(result.anyCashActivity).toBe(false);
    });

    it('treats a transaction with no status as paid, matching the rest of the app', () => {
        const txs = [makeTx({ amount: 1000, status: undefined })];
        expect(computeCashReconciliation(txs, '2026-12-02').cashIn).toBe(1000);
    });

    it('includes a cash loan-repayment expense in full, principal included -- real cash left the drawer', () => {
        const txs = [makeTx({ amount: 5000, type: 'expense', category: 'Loan Repayment', principalPortion: 4000 })];
        expect(computeCashReconciliation(txs, '2026-12-02').cashOut).toBe(5000);
    });

    it('leaves byStaff empty when no transaction carries a staffId', () => {
        const txs = [makeTx({ amount: 5000 })];
        expect(computeCashReconciliation(txs, '2026-12-02').byStaff).toEqual([]);
    });

    it('breaks cash activity down per staff member, sorted by |net change| descending', () => {
        const txs = [
            makeTx({ amount: 5000, staffId: 'staff1', staffNameLabel: 'Ngozi' }),
            makeTx({ amount: 1000, type: 'expense', staffId: 'staff1', staffNameLabel: 'Ngozi' }),
            makeTx({ amount: 9000, staffId: 'staff2', staffNameLabel: 'Femi' }),
            makeTx({ amount: 2000 }), // untagged, still counted in the aggregate totals
        ];
        const result = computeCashReconciliation(txs, '2026-12-02');
        expect(result.cashIn).toBe(16000);
        expect(result.cashOut).toBe(1000);
        expect(result.byStaff).toHaveLength(2);
        expect(result.byStaff[0]).toEqual({ staffId: 'staff2', name: 'Femi', cashIn: 9000, cashOut: 0, expectedNetChange: 9000 });
        expect(result.byStaff[1]).toEqual({ staffId: 'staff1', name: 'Ngozi', cashIn: 5000, cashOut: 1000, expectedNetChange: 4000 });
    });
});
