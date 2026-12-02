import { buildCheckoutResult, CartLine, CheckoutValidationError } from '../src/utils/checkoutCart';
import { InventoryItem } from '../src/types';

const makeItem = (overrides: Partial<InventoryItem> = {}): InventoryItem => ({
    id: 'item1',
    name: 'Soap bar',
    category: 'Toiletries',
    quantity: 20,
    unit: 'pcs',
    costPrice: 300,
    sellingPrice: 500,
    lowStockThreshold: 5,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    ...overrides,
});

const productLine = (item: InventoryItem, quantity: number): CartLine => ({
    kind: 'product',
    id: item.id,
    name: item.name,
    quantity,
    unitPrice: item.sellingPrice,
    category: 'Sales',
});

const serviceLine = (overrides: Partial<CartLine> = {}): CartLine => ({
    kind: 'service',
    id: 'svc1',
    name: 'Haircut',
    quantity: 1,
    unitPrice: 5000,
    category: 'Grooming',
    ...overrides,
});

describe('buildCheckoutResult', () => {
    it('throws when the cart is empty', () => {
        expect(() => buildCheckoutResult({
            cart: [], discountType: 'fixed', discountValue: 0, paymentMethod: 'cash',
            saleType: 'full', date: '2026-01-10', inventory: [],
        })).toThrow(CheckoutValidationError);
    });

    it('throws when a product line exceeds available stock', () => {
        const item = makeItem({ quantity: 2 });
        expect(() => buildCheckoutResult({
            cart: [productLine(item, 5)], discountType: 'fixed', discountValue: 0, paymentMethod: 'cash',
            saleType: 'full', date: '2026-01-10', inventory: [item],
        })).toThrow(/Only 2 pcs/);
    });

    it('records a full-payment product sale as paid, with FIFO cost and inventory consumed', () => {
        const item = makeItem({ quantity: 20, costPrice: 300, sellingPrice: 500 });
        const result = buildCheckoutResult({
            cart: [productLine(item, 3)], discountType: 'fixed', discountValue: 0, paymentMethod: 'cash',
            saleType: 'full', date: '2026-01-10', inventory: [item],
        });

        expect(result.subtotal).toBe(1500);
        expect(result.total).toBe(1500);
        expect(result.transactions).toHaveLength(1);
        const tx = result.transactions[0];
        expect(tx.status).toBe('paid');
        expect(tx.amount).toBe(1500);
        expect(tx.inventoryItemId).toBe('item1');
        expect(tx.unitsSold).toBe(3);
        expect(tx.costOfGoodsSold).toBeCloseTo(900, 0); // 3 units * 300 cost
        expect(tx.serviceId).toBeUndefined();
        expect(result.inventoryUpdates).toEqual([
            expect.objectContaining({ id: 'item1', quantity: 17 }),
        ]);
    });

    it('records a service sale with no inventory update and no COGS fields', () => {
        const result = buildCheckoutResult({
            cart: [serviceLine()], discountType: 'fixed', discountValue: 0, paymentMethod: 'cash',
            saleType: 'full', date: '2026-01-10', inventory: [],
        });
        expect(result.inventoryUpdates).toHaveLength(0);
        const tx = result.transactions[0];
        expect(tx.amount).toBe(5000);
        expect(tx.inventoryItemId).toBeUndefined();
        expect(tx.costOfGoodsSold).toBeUndefined();
        expect(tx.serviceId).toBe('svc1');
    });

    it('allocates a cart-level discount proportionally across mixed lines', () => {
        const item = makeItem({ quantity: 20, sellingPrice: 500 }); // line = 1000 (qty 2)
        const result = buildCheckoutResult({
            cart: [productLine(item, 2), serviceLine({ unitPrice: 4000, quantity: 1 })], // lines: 1000 + 4000 = 5000
            discountType: 'fixed', discountValue: 500, paymentMethod: 'cash',
            saleType: 'full', date: '2026-01-10', inventory: [item],
        });
        expect(result.subtotal).toBe(5000);
        expect(result.discountAmount).toBe(500);
        expect(result.total).toBe(4500);
        // Line amounts should sum exactly to total (rounding remainder absorbed on the last line).
        const sum = result.transactions.reduce((s, t) => s + t.amount, 0);
        expect(sum).toBeCloseTo(4500, 2);
    });

    it('marks a credit sale pending with the full amount owed and a vendorCustomer', () => {
        const item = makeItem({ quantity: 20, sellingPrice: 500 });
        const result = buildCheckoutResult({
            cart: [productLine(item, 2)], discountType: 'fixed', discountValue: 0, paymentMethod: 'cash',
            saleType: 'credit', customerName: 'Chidi', date: '2026-01-10', inventory: [item],
        });
        const tx = result.transactions[0];
        expect(tx.status).toBe('pending');
        expect(tx.amount).toBe(1000);
        expect(tx.vendorCustomer).toBe('Chidi');
    });

    it('splits a deposit sale into a paid deposit transaction and a reduced pending balance, summing to the total', () => {
        const item = makeItem({ quantity: 20, sellingPrice: 500 });
        const result = buildCheckoutResult({
            cart: [productLine(item, 4)], // total = 2000
            discountType: 'fixed', discountValue: 0, paymentMethod: 'cash',
            saleType: 'deposit', depositAmount: 500, customerName: 'Amaka', date: '2026-01-10', inventory: [item],
        });
        expect(result.total).toBe(2000);
        expect(result.transactions).toHaveLength(2);

        const paid = result.transactions.find(t => t.status === 'paid')!;
        const pending = result.transactions.find(t => t.status === 'pending')!;
        expect(paid.amount).toBe(500);
        expect(pending.amount).toBeCloseTo(1500, 2);
        expect(paid.reference).toBe(pending.reference);
        expect(paid.vendorCustomer).toBe('Amaka');

        // The pending line still carries the real COGS/unitsSold for the
        // physical stock that left the shelf -- only its recognized revenue
        // (amount) is scaled down, not what was actually sold.
        expect(pending.unitsSold).toBe(4);

        const totalRecognized = result.transactions.reduce((s, t) => s + t.amount, 0);
        expect(totalRecognized).toBeCloseTo(2000, 2);
    });

    it('clamps an over-large deposit to the sale total', () => {
        const result = buildCheckoutResult({
            cart: [serviceLine({ unitPrice: 1000, quantity: 1 })],
            discountType: 'fixed', discountValue: 0, paymentMethod: 'cash',
            saleType: 'deposit', depositAmount: 5000, customerName: 'Tunde', date: '2026-01-10', inventory: [],
        });
        const paid = result.transactions.find(t => t.status === 'paid')!;
        expect(paid.amount).toBe(1000);
    });

    it('tags every transaction (including the deposit split) with the picked cashier', () => {
        const item = makeItem({ quantity: 20, sellingPrice: 500 });
        const result = buildCheckoutResult({
            cart: [productLine(item, 2)], discountType: 'fixed', discountValue: 0, paymentMethod: 'cash',
            saleType: 'deposit', depositAmount: 200, customerName: 'Femi', date: '2026-01-10', inventory: [item],
            staffId: 'staff1', staffNameLabel: 'Ngozi',
        });
        for (const tx of result.transactions) {
            expect(tx.staffId).toBe('staff1');
            expect(tx.staffNameLabel).toBe('Ngozi');
        }
    });

    it('leaves staffId unset when no cashier was picked', () => {
        const result = buildCheckoutResult({
            cart: [serviceLine()], discountType: 'fixed', discountValue: 0, paymentMethod: 'cash',
            saleType: 'full', date: '2026-01-10', inventory: [],
        });
        expect(result.transactions[0].staffId).toBeUndefined();
    });
});
