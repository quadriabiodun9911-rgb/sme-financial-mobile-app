import { computeExpensesByStaff } from '../src/utils/expensesByStaff';
import { Transaction } from '../src/types';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
    id: `tx-${Math.random()}`,
    date: '2026-01-10',
    description: 'Expense',
    type: 'expense',
    category: 'Office & Admin',
    amount: 1000,
    status: 'paid',
    ...overrides,
});

describe('computeExpensesByStaff', () => {
    it('returns an empty, untagged result for no transactions', () => {
        const result = computeExpensesByStaff([]);
        expect(result).toEqual({ entries: [], totalTagged: 0, anyTagged: false });
    });

    it('ignores expenses with no staffId, and income entirely', () => {
        const result = computeExpensesByStaff([
            makeTx({ amount: 5000 }),
            makeTx({ amount: 9999, type: 'income', staffId: 'staff1', staffNameLabel: 'Ngozi' }),
        ]);
        expect(result.anyTagged).toBe(false);
    });

    it('groups and sums expenses per staff member, sorted by amount descending', () => {
        const txs = [
            makeTx({ amount: 3000, staffId: 'staff1', staffNameLabel: 'Ngozi' }),
            makeTx({ amount: 2000, staffId: 'staff1', staffNameLabel: 'Ngozi' }),
            makeTx({ amount: 8000, staffId: 'staff2', staffNameLabel: 'Femi' }),
        ];
        const result = computeExpensesByStaff(txs);
        expect(result.anyTagged).toBe(true);
        expect(result.entries).toHaveLength(2);
        expect(result.entries[0]).toEqual({ staffId: 'staff2', name: 'Femi', amount: 8000, expenseCount: 1 });
        expect(result.entries[1]).toEqual({ staffId: 'staff1', name: 'Ngozi', amount: 5000, expenseCount: 2 });
        expect(result.totalTagged).toBe(13000);
    });

    it('falls back to "Unknown" when staffNameLabel is missing', () => {
        const result = computeExpensesByStaff([makeTx({ amount: 1000, staffId: 'staff1' })]);
        expect(result.entries[0].name).toBe('Unknown');
    });
});
