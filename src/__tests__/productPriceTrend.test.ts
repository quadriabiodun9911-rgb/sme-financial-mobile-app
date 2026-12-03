import { computeProductPriceTrends } from '../utils/productPriceTrend';
import { InventoryItem, Transaction } from '../types';

function makeItem(overrides: Partial<InventoryItem> = {}): InventoryItem {
    return {
        id: 'i1',
        name: 'Bag of Rice',
        category: 'Grocery',
        quantity: 50,
        unit: 'pcs',
        costPrice: 1000,
        sellingPrice: 1200,
        lowStockThreshold: 5,
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
        ...overrides,
    };
}

function todayMinusDays(days: number): string {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.toISOString().slice(0, 10);
}

function makeSale(overrides: Partial<Transaction> = {}): Transaction {
    return {
        id: `t-${Math.random()}`,
        date: todayMinusDays(5),
        description: 'Sale: Bag of Rice',
        type: 'income',
        category: 'Sales',
        transactionCategory: 'sale',
        amount: 1200,
        status: 'paid',
        inventoryItemId: 'i1',
        unitsSold: 1,
        costOfGoodsSold: 1000,
        ...overrides,
    } as Transaction;
}

describe('computeProductPriceTrends', () => {
    it('flags cost-inflation-squeeze when cost rises faster than price and margin falls', () => {
        const item = makeItem();
        const transactions: Transaction[] = [
            // Prior window (31-60 days ago): cost 1000, price 1200 -> margin ~16.7%
            makeSale({ date: todayMinusDays(45), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            makeSale({ date: todayMinusDays(50), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            // Current window (last 30 days): cost rose to 1300, price only to 1250 -> margin falls
            makeSale({ date: todayMinusDays(5), amount: 1250, unitsSold: 1, costOfGoodsSold: 1300 }),
            makeSale({ date: todayMinusDays(10), amount: 1250, unitsSold: 1, costOfGoodsSold: 1300 }),
        ];

        const [signal] = computeProductPriceTrends([item], transactions);
        expect(signal.pattern).toBe('cost-inflation-squeeze');
        expect(signal.costChangePct).toBeCloseTo(30, 1);
        expect(signal.marginChangePct).toBeLessThan(0);
        expect(signal.summary).toMatch(/cost per unit rose/i);
    });

    it('flags demand-decline when volume drops sharply with no price move', () => {
        const item = makeItem();
        const transactions: Transaction[] = [
            makeSale({ date: todayMinusDays(40), amount: 1200, unitsSold: 1 }),
            makeSale({ date: todayMinusDays(45), amount: 1200, unitsSold: 1 }),
            makeSale({ date: todayMinusDays(50), amount: 1200, unitsSold: 1 }),
            makeSale({ date: todayMinusDays(55), amount: 1200, unitsSold: 1 }),
            // Only 1 sale in the current window vs 4 in the prior window -- same price.
            makeSale({ date: todayMinusDays(5), amount: 1200, unitsSold: 1 }),
        ];

        const [signal] = computeProductPriceTrends([item], transactions);
        expect(signal.pattern).toBe('demand-decline');
        expect(signal.volumeChangePct).toBeLessThan(-15);
        expect(signal.priceChangePct).toBeCloseTo(0, 5);
    });

    it('flags price-increase-drove-volume-down when a price rise coincides with a volume drop', () => {
        const item = makeItem();
        const transactions: Transaction[] = [
            makeSale({ date: todayMinusDays(40), amount: 1000, unitsSold: 1 }),
            makeSale({ date: todayMinusDays(45), amount: 1000, unitsSold: 1 }),
            makeSale({ date: todayMinusDays(50), amount: 1000, unitsSold: 1 }),
            makeSale({ date: todayMinusDays(55), amount: 1000, unitsSold: 1 }),
            // Current window: higher price, fewer sales
            makeSale({ date: todayMinusDays(5), amount: 1300, unitsSold: 1 }),
        ];

        const [signal] = computeProductPriceTrends([item], transactions);
        expect(signal.pattern).toBe('price-increase-drove-volume-down');
        expect(signal.priceChangePct).toBeGreaterThan(5);
        expect(signal.volumeChangePct).toBeLessThan(-15);
    });

    it('flags healthy-growth when volume rises without giving up margin', () => {
        const item = makeItem();
        const transactions: Transaction[] = [
            makeSale({ date: todayMinusDays(50), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            makeSale({ date: todayMinusDays(5), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            makeSale({ date: todayMinusDays(10), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            makeSale({ date: todayMinusDays(15), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
        ];

        const [signal] = computeProductPriceTrends([item], transactions);
        expect(signal.pattern).toBe('healthy-growth');
        expect(signal.volumeChangePct).toBeGreaterThan(5);
    });

    it('returns null volumeChangePct when there is no prior-window baseline, instead of +Infinity', () => {
        const item = makeItem();
        const transactions: Transaction[] = [
            makeSale({ date: todayMinusDays(5), amount: 1200, unitsSold: 1 }),
        ];
        const [signal] = computeProductPriceTrends([item], transactions);
        expect(signal.volumeChangePct).toBeNull();
        expect(signal.priorAvgSellingPrice).toBeNull();
    });

    it('excludes manual transactions with no inventoryItemId/unitsSold/costOfGoodsSold from the cost side', () => {
        const item = makeItem();
        const transactions: Transaction[] = [
            // A manual sale entry, not through Inventory's Sell button -- should not
            // contribute units/cost, matching the documented blind spot.
            { id: 'm1', date: todayMinusDays(5), description: 'Cash sale', type: 'income', category: 'Sales', transactionCategory: 'sale', amount: 5000, status: 'paid' } as Transaction,
        ];
        const result = computeProductPriceTrends([item], transactions);
        expect(result).toHaveLength(0); // nothing matches this item at all
    });

    it('skips an item with no sales in either window', () => {
        const item = makeItem({ id: 'i2', name: 'Untouched Item' });
        const result = computeProductPriceTrends([item], []);
        expect(result).toHaveLength(0);
    });

    it('anchors windows to the latest recorded transaction, not the real device clock, so stale data is still read correctly', () => {
        const item = makeItem();
        // Every transaction is already 45+ days stale relative to the real
        // device clock -- the account hasn't been touched recently. Two
        // sales cluster around "45 days ago" (the account's own most
        // recent activity) and two more around "80 days ago" (its prior
        // activity). Anchored to the real device clock, both of today's
        // actually-current sales would get miscategorized as "prior" (they're
        // more than 30 days before real-today) and the true prior-window
        // sales would be dropped entirely (more than 60 days before
        // real-today) -- producing a false "demand collapsed to zero"
        // reading. Anchored correctly to the latest transaction date, both
        // windows are populated and roughly stable.
        const transactions: Transaction[] = [
            makeSale({ date: todayMinusDays(45), amount: 1200, unitsSold: 1 }),
            makeSale({ date: todayMinusDays(50), amount: 1200, unitsSold: 1 }),
            makeSale({ date: todayMinusDays(80), amount: 1200, unitsSold: 1 }),
            makeSale({ date: todayMinusDays(85), amount: 1200, unitsSold: 1 }),
        ];
        const [signal] = computeProductPriceTrends([item], transactions);
        expect(signal.currentWindowUnitsSold).toBe(2);
        expect(signal.priorWindowUnitsSold).toBe(2);
        expect(signal.pattern).not.toBe('demand-decline');
    });

    it('sorts concerning patterns before healthy-growth and no-pattern items', () => {
        const squeezeItem = makeItem({ id: 'squeeze', name: 'Squeeze Item' });
        const growthItem = makeItem({ id: 'growth', name: 'Growth Item' });
        const transactions: Transaction[] = [
            makeSale({ inventoryItemId: 'squeeze', date: todayMinusDays(45), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            makeSale({ inventoryItemId: 'squeeze', date: todayMinusDays(50), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            makeSale({ inventoryItemId: 'squeeze', date: todayMinusDays(5), amount: 1250, unitsSold: 1, costOfGoodsSold: 1400 }),
            makeSale({ inventoryItemId: 'squeeze', date: todayMinusDays(10), amount: 1250, unitsSold: 1, costOfGoodsSold: 1400 }),
            makeSale({ inventoryItemId: 'growth', date: todayMinusDays(50), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            makeSale({ inventoryItemId: 'growth', date: todayMinusDays(5), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            makeSale({ inventoryItemId: 'growth', date: todayMinusDays(10), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
            makeSale({ inventoryItemId: 'growth', date: todayMinusDays(15), amount: 1200, unitsSold: 1, costOfGoodsSold: 1000 }),
        ];
        const result = computeProductPriceTrends([growthItem, squeezeItem], transactions);
        expect(result[0].itemName).toBe('Squeeze Item');
        expect(result[1].itemName).toBe('Growth Item');
    });
});
