import { computeSalesMix, REFUND_CATEGORY } from '../src/utils/salesMix';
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

describe('computeSalesMix', () => {
    it('returns all zeros and anyPosSales false for no transactions', () => {
        const mix = computeSalesMix([]);
        expect(mix).toEqual({ retailRevenue: 0, serviceRevenue: 0, otherRevenue: 0, total: 0, anyPosSales: false });
    });

    it('buckets a retail sale by inventoryItemId', () => {
        const mix = computeSalesMix([makeTx({ amount: 5000, inventoryItemId: 'item1' })]);
        expect(mix.retailRevenue).toBe(5000);
        expect(mix.serviceRevenue).toBe(0);
        expect(mix.otherRevenue).toBe(0);
        expect(mix.anyPosSales).toBe(true);
    });

    it('buckets a service sale by serviceId', () => {
        const mix = computeSalesMix([makeTx({ amount: 3000, serviceId: 'svc1' })]);
        expect(mix.serviceRevenue).toBe(3000);
        expect(mix.retailRevenue).toBe(0);
        expect(mix.anyPosSales).toBe(true);
    });

    it('buckets everything else (invoices, manual entries) as other, and ignores expenses', () => {
        const mix = computeSalesMix([
            makeTx({ amount: 2000 }), // manual income, no tag
            makeTx({ amount: 9999, type: 'expense' }),
        ]);
        expect(mix.otherRevenue).toBe(2000);
        expect(mix.retailRevenue).toBe(0);
        expect(mix.serviceRevenue).toBe(0);
        expect(mix.total).toBe(2000);
        expect(mix.anyPosSales).toBe(false);
    });

    it('mixes retail, service and other revenue into a correct total', () => {
        const mix = computeSalesMix([
            makeTx({ amount: 5000, inventoryItemId: 'item1' }),
            makeTx({ amount: 3000, serviceId: 'svc1' }),
            makeTx({ amount: 1000 }),
        ]);
        expect(mix.retailRevenue).toBe(5000);
        expect(mix.serviceRevenue).toBe(3000);
        expect(mix.otherRevenue).toBe(1000);
        expect(mix.total).toBe(9000);
        expect(mix.anyPosSales).toBe(true);
    });

    it('prefers inventoryItemId over serviceId if somehow both were set', () => {
        const mix = computeSalesMix([makeTx({ amount: 1000, inventoryItemId: 'item1', serviceId: 'svc1' })]);
        expect(mix.retailRevenue).toBe(1000);
        expect(mix.serviceRevenue).toBe(0);
    });

    it('nets a tagged Checkout Returns refund back out of retailRevenue', () => {
        const mix = computeSalesMix([
            makeTx({ amount: 5000, inventoryItemId: 'item1' }),
            makeTx({ amount: 1200, type: 'expense', category: REFUND_CATEGORY, inventoryItemId: 'item1' }),
        ]);
        expect(mix.retailRevenue).toBe(3800);
    });

    it('does not net an untagged expense even with the same category label', () => {
        const mix = computeSalesMix([
            makeTx({ amount: 5000, inventoryItemId: 'item1' }),
            makeTx({ amount: 1200, type: 'expense', category: REFUND_CATEGORY }), // no inventoryItemId
        ]);
        expect(mix.retailRevenue).toBe(5000);
        expect(mix.otherRevenue).toBe(0); // the refund expense itself isn't counted as revenue either
    });

    it('floors retailRevenue at 0 rather than going negative', () => {
        const mix = computeSalesMix([
            makeTx({ amount: 1000, inventoryItemId: 'item1' }),
            makeTx({ amount: 1000, type: 'expense', category: REFUND_CATEGORY, inventoryItemId: 'item1' }),
            makeTx({ amount: 500, type: 'expense', category: REFUND_CATEGORY, inventoryItemId: 'item2' }),
        ]);
        expect(mix.retailRevenue).toBe(0);
    });
});
