import { computeSupplierCreditOfferAssessment } from '../src/utils/supplierCreditOffer';
import { InventoryItem, Transaction } from '../src/types';

const today = new Date();
const d = (daysAgo: number) => {
    const date = new Date(today);
    date.setDate(date.getDate() - daysAgo);
    return date.toISOString().split('T')[0];
};

const makeItem = (overrides: Partial<InventoryItem> = {}): InventoryItem => ({
    id: 'item1',
    name: 'Ankara fabric',
    category: 'Fabric',
    quantity: 20,
    unit: 'yards',
    costPrice: 500,
    sellingPrice: 1000,
    lowStockThreshold: 5,
    createdAt: d(60),
    updatedAt: d(1),
    ...overrides,
});

const makeExpense = (amount: number, daysAgo: number): Transaction => ({
    id: `exp-${daysAgo}-${Math.random()}`,
    date: d(daysAgo),
    description: 'Rent',
    type: 'expense',
    category: 'Rent',
    amount,
    status: 'paid',
    isRecurring: false,
});

const makeSaleTx = (itemName: string, amount: number, unitsSold: number, daysAgo: number): Transaction => ({
    id: `sale-${daysAgo}-${Math.random()}`,
    date: d(daysAgo),
    description: `Sale: ${itemName}`,
    type: 'income',
    category: 'Sales',
    amount,
    unitsSold,
    status: 'paid',
    transactionCategory: 'sale',
});

describe('computeSupplierCreditOfferAssessment', () => {
    it('is safe when cash comfortably clears the safe-runway line at the due date', () => {
        // ~1000/day burn (30000 over 30 days), cash 500000 -> plenty of room for a 20000 offer due in 30 days.
        const expenses = [makeExpense(30000, 20)];
        const result = computeSupplierCreditOfferAssessment(
            { amount: 20000, dueInDays: 30 },
            expenses,
            500000,
            [],
            today,
        );
        expect(result.verdict).toBe('safe');
        expect(result.dailyBurn).toBeCloseTo(1000, 0);
    });

    it('is risky when the payment would drop runway below the safe line', () => {
        const expenses = [makeExpense(30000, 20)]; // ~1000/day burn
        const result = computeSupplierCreditOfferAssessment(
            { amount: 90000, dueInDays: 10 },
            expenses,
            100000,
            [],
            today,
        );
        // cash at due date = 100000 - 1000*10 - 90000 = 0 -> 0 days runway after, under the 60-day safe line
        expect(result.verdict).toBe('risky');
        expect(result.projectedRunwayAfterDueDate).toBeCloseTo(0, 0);
    });

    it('is risky when the payment alone would overdraw a business with no measured burn', () => {
        const result = computeSupplierCreditOfferAssessment(
            { amount: 50000, dueInDays: 30 },
            [],
            40000,
            [],
            today,
        );
        expect(result.verdict).toBe('risky');
    });

    it('falls back to a cash-only check when no item is given', () => {
        const result = computeSupplierCreditOfferAssessment(
            { amount: 20000, dueInDays: 30 },
            [],
            500000,
            [],
            today,
        );
        expect(result.daysToSellThrough).toBeUndefined();
        expect(result.marginPct).toBeUndefined();
        expect(result.reasons.some(r => r.includes('cash-only'))).toBe(true);
    });

    it('flags risky when the stock would not sell through before the payment is due', () => {
        const item = makeItem({ id: 'slow1', costPrice: 500, sellingPrice: 1000, quantity: 20 });
        // 1 unit sold every ~10 days over the 30-day window -> ~0.1 units/day pace
        const sales = [makeSaleTx(item.name, 1000, 1, 5)];
        const result = computeSupplierCreditOfferAssessment(
            { amount: 50000, dueInDays: 10, itemId: 'slow1' }, // 100 units at 500 cost/unit, far slower than the sales pace
            sales,
            5_000_000,
            [item],
            today,
        );
        expect(result.sellsThroughInTime).toBe(false);
        expect(result.verdict).toBe('risky');
    });

    it('flags tight when cash and sell-through are fine but margin is thin', () => {
        const item = makeItem({ id: 'thin1', costPrice: 900, sellingPrice: 950, quantity: 100 });
        // Fast-selling: 10 units/day pace over the window
        const sales = [makeSaleTx(item.name, 9500, 100, 5)];
        const result = computeSupplierCreditOfferAssessment(
            { amount: 9000, dueInDays: 30, itemId: 'thin1' }, // 10 units, sells through in ~1 day
            sales,
            5_000_000,
            [item],
            today,
        );
        expect(result.sellsThroughInTime).toBe(true);
        expect(result.marginPct).toBeLessThan(10);
        expect(result.verdict).toBe('tight');
    });

    it('is safe when cash is fine, stock sells through in time, and margin is healthy', () => {
        const item = makeItem({ id: 'fast1', costPrice: 500, sellingPrice: 1000, quantity: 100 });
        // 100 units sold in the trailing 30-day window -> ~3.33 units/day pace
        const sales = [makeSaleTx(item.name, 100000, 100, 5)];
        const result = computeSupplierCreditOfferAssessment(
            { amount: 10000, dueInDays: 10, itemId: 'fast1' }, // 20 units, sells through in ~6 days at that pace
            sales,
            5_000_000,
            [item],
            today,
        );
        expect(result.sellsThroughInTime).toBe(true);
        expect(result.marginPct).toBeCloseTo(50, 0);
        expect(result.verdict).toBe('safe');
    });
});
