import { computeCustomerLedger } from '../src/utils/customerLedger';
import { Invoice, Transaction } from '../src/types';

const NOW = new Date('2026-09-15T00:00:00.000Z');

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
    return {
        id: `inv-${Math.random()}`,
        invoiceNumber: 'INV-0001',
        clientName: 'Acme Corp',
        clientEmail: '',
        clientAddress: '',
        issueDate: '2026-08-01',
        dueDate: '2026-08-31',
        lineItems: [],
        notes: '',
        status: 'sent',
        subtotal: 0,
        taxTotal: 0,
        total: 100000,
        createdAt: '2026-08-01T00:00:00.000Z',
        ...overrides,
    };
}

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
    return {
        id: `tx-${Math.random()}`,
        date: '2026-08-01',
        description: 'Sale on credit',
        type: 'income',
        category: 'Sales',
        amount: 10000,
        ...overrides,
    };
}

describe('computeCustomerLedger', () => {
    it('sums an unpaid invoice as money owed', () => {
        const ledger = computeCustomerLedger([], [makeInvoice({ clientName: 'Acme Corp', total: 50000, status: 'sent' })], NOW);
        expect(ledger.customerCount).toBe(1);
        expect(ledger.entries[0].displayName).toBe('Acme Corp');
        expect(ledger.entries[0].totalOwed).toBe(50000);
        expect(ledger.totalOutstanding).toBe(50000);
    });

    it('ignores draft and paid invoices', () => {
        const ledger = computeCustomerLedger([], [
            makeInvoice({ clientName: 'Acme Corp', status: 'draft', total: 50000 }),
            makeInvoice({ clientName: 'Acme Corp', status: 'paid', total: 70000 }),
        ], NOW);
        expect(ledger.customerCount).toBe(0);
    });

    it('treats a sent invoice past its due date as overdue, even though its stored status never changed', () => {
        const ledger = computeCustomerLedger([], [
            makeInvoice({ clientName: 'Acme Corp', status: 'sent', dueDate: '2026-08-01', total: 50000 }),
        ], NOW);
        expect(ledger.entries[0].overdueTotal).toBe(50000);
        expect(ledger.entries[0].oldestDaysOutstanding).toBeGreaterThan(0);
        expect(ledger.totalOverdue).toBe(50000);
    });

    it('sums an unpaid income transaction (a credit sale logged with no invoice) as money owed', () => {
        const ledger = computeCustomerLedger([
            makeTx({ vendorCustomer: 'Mrs. Adaeze', status: 'pending', dueDate: '2026-09-30', amount: 5000 }),
        ], [], NOW);
        expect(ledger.customerCount).toBe(1);
        expect(ledger.entries[0].displayName).toBe('Mrs. Adaeze');
        expect(ledger.entries[0].totalOwed).toBe(5000);
        expect(ledger.entries[0].overdueTotal).toBe(0); // due date hasn't passed yet
    });

    it('never double-counts an invoice and its own linked transaction', () => {
        const ledger = computeCustomerLedger([
            makeTx({ vendorCustomer: 'Acme Corp', status: 'pending', amount: 100000, reference: 'INV-0001' }),
        ], [
            makeInvoice({ clientName: 'Acme Corp', invoiceNumber: 'INV-0001', total: 100000, status: 'sent' }),
        ], NOW);
        expect(ledger.customerCount).toBe(1);
        expect(ledger.entries[0].totalOwed).toBe(100000); // not 200000
        expect(ledger.entries[0].items.length).toBe(1);
    });

    it('merges the same real customer across Invoice.clientName and Transaction.vendorCustomer, case/whitespace-insensitively', () => {
        const ledger = computeCustomerLedger([
            makeTx({ vendorCustomer: '  ACME corp  ', status: 'pending', amount: 15000 }),
        ], [
            makeInvoice({ clientName: 'Acme Corp', total: 50000, status: 'sent' }),
        ], NOW);
        expect(ledger.customerCount).toBe(1);
        expect(ledger.entries[0].totalOwed).toBe(65000);
        expect(ledger.entries[0].items.length).toBe(2);
    });

    it('picks up a phone number from either source and never overwrites a known one with null', () => {
        const ledger = computeCustomerLedger([
            makeTx({ vendorCustomer: 'Adaeze | 08012345678', status: 'pending', amount: 5000 }),
            makeTx({ vendorCustomer: 'Adaeze', status: 'pending', amount: 1000 }), // no phone on this one
        ], [], NOW);
        expect(ledger.entries[0].phone).toBe('08012345678');
    });

    it('ignores a transaction with no vendorCustomer and a paid/non-income transaction', () => {
        const ledger = computeCustomerLedger([
            makeTx({ vendorCustomer: undefined, status: 'pending', amount: 5000 }),
            makeTx({ vendorCustomer: 'Acme Corp', status: 'paid', amount: 5000 }),
            makeTx({ vendorCustomer: 'Acme Corp', type: 'expense', status: 'pending', amount: 5000 }),
        ], [], NOW);
        expect(ledger.customerCount).toBe(0);
    });

    it('sorts customers by total owed, descending', () => {
        const ledger = computeCustomerLedger([], [
            makeInvoice({ clientName: 'Small Debtor', total: 5000, status: 'sent' }),
            makeInvoice({ clientName: 'Big Debtor', total: 500000, status: 'sent' }),
        ], NOW);
        expect(ledger.entries.map(e => e.displayName)).toEqual(['Big Debtor', 'Small Debtor']);
    });
});
