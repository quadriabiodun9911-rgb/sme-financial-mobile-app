// Regression coverage for the invoice double-booking bug: a customer
// paying an invoice through an online gateway (Paystack/Korapay/
// Flutterwave) must settle the invoice's OWN linked transaction via
// markInvoiceStatus, never ALSO get recorded as a second, brand-new "paid"
// income transaction under the gateway's own tx_ref -- see
// src/utils/incomingPayments.ts's own comment on claimIncomingPayments.
let mockRows: any[] = [];
let mockDeletedIds: string[] = [];

jest.mock('../src/utils/supabase', () => ({
    supabase: {
        from: jest.fn(() => ({
            select: () => ({
                eq: () => Promise.resolve({ data: mockRows, error: null }),
            }),
            delete: () => ({
                eq: (_col: string, id: string) => {
                    mockDeletedIds.push(id);
                    return Promise.resolve({ data: null, error: null });
                },
            }),
        })),
    },
}));

import { claimIncomingPayments } from '../src/utils/incomingPayments';
import { Transaction } from '../src/types';

function makeRow(overrides: Partial<{
    id: string; provider: 'paystack' | 'korapay' | 'flutterwave'; tx_ref: string;
    amount: number; currency: string | null; customer_name: string | null;
    description: string | null; invoice_id: string | null; created_at: string;
}> = {}) {
    return {
        id: 'row-1',
        provider: 'paystack' as const,
        tx_ref: 'QD360-1700000000',
        amount: 5000,
        currency: 'NGN',
        customer_name: 'Jane Doe',
        description: null,
        invoice_id: null,
        created_at: '2026-01-01T10:00:00.000Z',
        ...overrides,
    };
}

beforeEach(() => {
    mockRows = [];
    mockDeletedIds = [];
});

describe('claimIncomingPayments -- invoice-linked payments', () => {
    it('settles the invoice\'s own linked transaction via markInvoiceStatus instead of also recording a brand-new transaction under the gateway reference', async () => {
        // The invoice's own linked transaction -- created by addInvoice/
        // updateInvoice (OptimizedContexts.tsx), reference === invoiceNumber,
        // a DIFFERENT string than the gateway's own tx_ref below.
        const invoiceLinkedTx: Transaction = {
            id: 'tx-invoice-1',
            date: '2026-01-01',
            description: 'Invoice INV-100: Jane Doe',
            type: 'income',
            category: 'Sales',
            amount: 5000,
            status: 'pending',
            reference: 'INV-100',
            vendorCustomer: 'Jane Doe',
        };

        mockRows = [makeRow({ invoice_id: 'inv-100', tx_ref: 'QD360-1700000000', amount: 5000 })];

        const addTransaction = jest.fn();
        const updateTransaction = jest.fn();
        const markInvoiceStatus = jest.fn();

        const claimed = await claimIncomingPayments(
            'owner-1',
            new Set<string>(),
            addTransaction,
            markInvoiceStatus,
            [invoiceLinkedTx],
            updateTransaction,
        );

        expect(claimed).toBe(1);
        // The whole point of the fix: no second "paid" income transaction
        // for the same payment, under either path.
        expect(addTransaction).not.toHaveBeenCalled();
        expect(updateTransaction).not.toHaveBeenCalled();
        // The real invoice-linked transaction is the one and only thing
        // settled, by invoice id -- markInvoiceStatus (the caller's own
        // function, e.g. OptimizedContexts.tsx's) is what actually updates
        // or backfills that transaction.
        expect(markInvoiceStatus).toHaveBeenCalledTimes(1);
        expect(markInvoiceStatus).toHaveBeenCalledWith('inv-100', 'paid');
        // The staging row is still claimed (deleted) exactly once.
        expect(mockDeletedIds).toEqual(['row-1']);
    });

    it('still settles a non-invoice payment against its own pre-tagged pending transaction by gateway reference (Checkout "Pay Online")', async () => {
        // Checkout's "Pay Online" tags a PENDING sale with the gateway
        // reference up front -- see incomingPayments.ts's own header
        // comment. No invoice_id here at all.
        const pendingSaleTx: Transaction = {
            id: 'tx-sale-1',
            date: '2026-01-01',
            description: 'Sale',
            type: 'income',
            category: 'Sales',
            amount: 2000,
            status: 'pending',
            reference: 'QD360-1700000001',
        };

        mockRows = [makeRow({ id: 'row-2', invoice_id: null, tx_ref: 'QD360-1700000001', amount: 2000 })];

        const addTransaction = jest.fn();
        const updateTransaction = jest.fn();
        const markInvoiceStatus = jest.fn();

        const claimed = await claimIncomingPayments(
            'owner-1',
            new Set<string>(),
            addTransaction,
            markInvoiceStatus,
            [pendingSaleTx],
            updateTransaction,
        );

        expect(claimed).toBe(1);
        expect(updateTransaction).toHaveBeenCalledWith('tx-sale-1', expect.objectContaining({ status: 'paid' }));
        expect(addTransaction).not.toHaveBeenCalled();
        expect(markInvoiceStatus).not.toHaveBeenCalled();
    });

    it('still records a brand-new transaction for a non-invoice payment with no pre-existing pending transaction (e.g. a shared payment link)', async () => {
        mockRows = [makeRow({ id: 'row-3', invoice_id: null, tx_ref: 'QD360-1700000002', amount: 1500 })];

        const addTransaction = jest.fn();
        const updateTransaction = jest.fn();
        const markInvoiceStatus = jest.fn();

        const claimed = await claimIncomingPayments(
            'owner-1',
            new Set<string>(),
            addTransaction,
            markInvoiceStatus,
            [],
            updateTransaction,
        );

        expect(claimed).toBe(1);
        expect(addTransaction).toHaveBeenCalledTimes(1);
        expect(addTransaction).toHaveBeenCalledWith(expect.objectContaining({
            type: 'income', amount: 1500, status: 'paid', reference: 'QD360-1700000002',
        }));
        expect(updateTransaction).not.toHaveBeenCalled();
        expect(markInvoiceStatus).not.toHaveBeenCalled();
    });
});
