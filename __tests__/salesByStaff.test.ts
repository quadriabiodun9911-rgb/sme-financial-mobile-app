import { computeSalesByStaff } from '../src/utils/salesByStaff';
import { Transaction } from '../src/types';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
    id: `tx-${Math.random()}`,
    date: '2026-01-10',
    description: 'Sale',
    type: 'income',
    category: 'Sales',
    amount: 1000,
    status: 'paid',
    ...overrides,
});

describe('computeSalesByStaff', () => {
    it('returns an empty, untagged result for no transactions', () => {
        const result = computeSalesByStaff([]);
        expect(result).toEqual({ entries: [], totalTagged: 0, anyTagged: false });
    });

    it('ignores income with no staffId, and expenses entirely', () => {
        const result = computeSalesByStaff([
            makeTx({ amount: 5000 }),
            makeTx({ amount: 9999, type: 'expense', staffId: 'staff1', staffNameLabel: 'Ngozi' }),
        ]);
        expect(result.anyTagged).toBe(false);
    });

    it('groups and sums revenue per staff member, sorted by revenue descending', () => {
        const txs = [
            makeTx({ amount: 3000, staffId: 'staff1', staffNameLabel: 'Ngozi' }),
            makeTx({ amount: 2000, staffId: 'staff1', staffNameLabel: 'Ngozi' }),
            makeTx({ amount: 8000, staffId: 'staff2', staffNameLabel: 'Femi' }),
        ];
        const result = computeSalesByStaff(txs);
        expect(result.anyTagged).toBe(true);
        expect(result.entries).toHaveLength(2);
        expect(result.entries[0]).toEqual({ staffId: 'staff2', name: 'Femi', revenue: 8000, saleCount: 1 });
        expect(result.entries[1]).toEqual({ staffId: 'staff1', name: 'Ngozi', revenue: 5000, saleCount: 2 });
        expect(result.totalTagged).toBe(13000);
    });

    it('falls back to "Unknown" when staffNameLabel is missing', () => {
        const result = computeSalesByStaff([makeTx({ amount: 1000, staffId: 'staff1' })]);
        expect(result.entries[0].name).toBe('Unknown');
    });
});
