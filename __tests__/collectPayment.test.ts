import { splitTransactionPayment, CollectPaymentError } from '../src/utils/collectPayment';
import { Transaction } from '../src/types';

const makeTx = (overrides: Partial<Transaction> = {}): Transaction => ({
    id: 'tx1',
    date: '2026-11-01',
    description: 'Sale: Ankara fabric',
    type: 'income',
    category: 'Sales',
    amount: 5000,
    status: 'pending',
    vendorCustomer: 'Chidi',
    transactionCategory: 'sale',
    ...overrides,
});

describe('splitTransactionPayment', () => {
    it('throws for a non-positive amount', () => {
        expect(() => splitTransactionPayment(makeTx(), 0, 'cash', '2026-11-10')).toThrow(CollectPaymentError);
        expect(() => splitTransactionPayment(makeTx(), -100, 'cash', '2026-11-10')).toThrow(CollectPaymentError);
    });

    it('throws for an expense transaction', () => {
        expect(() => splitTransactionPayment(makeTx({ type: 'expense' }), 100, 'cash', '2026-11-10')).toThrow(CollectPaymentError);
    });

    it('settles the original transaction in full when the amount collected covers it', () => {
        const result = splitTransactionPayment(makeTx({ amount: 5000 }), 5000, 'cash', '2026-11-10');
        expect(result.updatedOriginal).toEqual({ amount: 5000, status: 'paid', reference: undefined });
        expect(result.newPaidTransaction).toBeUndefined();
    });

    it('clamps an overpayment and still settles in full', () => {
        const result = splitTransactionPayment(makeTx({ amount: 5000 }), 9000, 'cash', '2026-11-10');
        expect(result.updatedOriginal.amount).toBe(5000);
        expect(result.updatedOriginal.status).toBe('paid');
        expect(result.newPaidTransaction).toBeUndefined();
    });

    it('splits a partial payment into a shrunk pending remainder and a new paid transaction', () => {
        const tx = makeTx({ amount: 5000, status: 'overdue' });
        const result = splitTransactionPayment(tx, 2000, 'bank', '2026-11-10');

        expect(result.updatedOriginal.amount).toBe(3000);
        // Stays whatever status it already was -- still overdue, not reset to pending.
        expect(result.updatedOriginal.status).toBe('overdue');

        expect(result.newPaidTransaction).toBeDefined();
        const paidTx = result.newPaidTransaction!;
        expect(paidTx.amount).toBe(2000);
        expect(paidTx.status).toBe('paid');
        expect(paidTx.paymentMethod).toBe('bank');
        expect(paidTx.vendorCustomer).toBe('Chidi');
        expect(paidTx.reference).toBe(result.updatedOriginal.reference);
        expect(paidTx.reference).toBeTruthy();
    });

    it('carries staffId/staffNameLabel onto the new paid transaction, matching checkoutCart.ts\'s own deposit split', () => {
        // Regression: the paid-now half of a split used to drop staffId
        // entirely, so it silently fell out of salesByStaff.ts's
        // attribution and cashReconciliation.ts's per-staff cash total --
        // even though checkoutCart.ts's "Deposit received" transaction
        // (the pattern this reuses) always carries it.
        const tx = makeTx({ amount: 5000, staffId: 'staff-1', staffNameLabel: 'Ada' });
        const result = splitTransactionPayment(tx, 2000, 'cash', '2026-11-10');
        expect(result.newPaidTransaction!.staffId).toBe('staff-1');
        expect(result.newPaidTransaction!.staffNameLabel).toBe('Ada');
    });

    it('does not carry inventoryItemId/costOfGoodsSold/unitsSold/serviceId onto the new paid transaction', () => {
        // Those describe what was sold, not how much cash came in just now --
        // they stay on updatedOriginal (never touched above) so COGS/units
        // aren't double-counted across both halves of the split.
        const tx = makeTx({ amount: 5000, inventoryItemId: 'item-1', costOfGoodsSold: 1500, unitsSold: 3, serviceId: 'svc-1' });
        const result = splitTransactionPayment(tx, 2000, 'cash', '2026-11-10');
        expect(result.newPaidTransaction!.inventoryItemId).toBeUndefined();
        expect(result.newPaidTransaction!.costOfGoodsSold).toBeUndefined();
        expect(result.newPaidTransaction!.unitsSold).toBeUndefined();
        expect(result.newPaidTransaction!.serviceId).toBeUndefined();
    });

    it('reuses an existing reference instead of generating a new one', () => {
        const tx = makeTx({ amount: 5000, reference: 'sale-abc123' });
        const result = splitTransactionPayment(tx, 1000, 'cash', '2026-11-10');
        expect(result.updatedOriginal.reference).toBe('sale-abc123');
        expect(result.newPaidTransaction!.reference).toBe('sale-abc123');
    });
});
