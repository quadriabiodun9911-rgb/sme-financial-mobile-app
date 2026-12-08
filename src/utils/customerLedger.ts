import { Transaction, Invoice } from '../types';
import { entityKey, entityDisplayName, entityPhone } from './entityName';
import { effectiveInvoiceStatus, isOverdueIncomeTransaction } from './overdueTransactions';
import { startOfLocalDay } from './localDate';

/**
 * "Who owes the business money" — the one view neither Invoices nor
 * Transactions gives on its own. Quad360 has no dedicated Customer entity
 * (see customerCredit.ts's own comment on this), so a customer's identity
 * here is the same case/whitespace-insensitive name key entityKey() already
 * uses for Transaction.vendorCustomer, applied to Invoice.clientName too --
 * the two data sources finally share one identity instead of silently
 * disagreeing about the same real customer.
 *
 * Unpaid invoices and unpaid income transactions are both money owed, but
 * every non-draft invoice keeps a linked Transaction in sync (reference ===
 * invoiceNumber, see overdueTransactions.ts's own comment on
 * getUninvoicedOverdueTransactions) -- counting both would double the same
 * debt. Only invoices, plus income transactions NOT linked to one, are
 * summed here, the same exclusion TransactionsScreen's alerting already
 * relies on.
 */

export type LedgerItemSource = 'invoice' | 'sale';

export interface CustomerLedgerItem {
    source: LedgerItemSource;
    id: string;
    amount: number;
    sinceDate: string;   // invoice issueDate, or the transaction's own date
    dueDate?: string;
    isOverdue: boolean;
    daysOverdue: number; // 0 when not overdue
    label: string;       // invoice number, or the transaction description
}

export interface CustomerLedgerEntry {
    key: string;          // normalized identity, never shown to the user
    displayName: string;
    phone: string | null;
    totalOwed: number;
    overdueTotal: number;
    oldestDaysOutstanding: number; // max days overdue across this customer's items, 0 if none overdue
    items: CustomerLedgerItem[];
}

export interface CustomerLedger {
    entries: CustomerLedgerEntry[]; // sorted by totalOwed, descending
    totalOutstanding: number;
    totalOverdue: number;
    customerCount: number;
}

// Anchored to today's own local midnight, not the live clock -- see
// overdueTransactions.ts's isOverdueIncomeTransaction (and localDate.ts's
// startOfLocalDay) for why comparing a bare "YYYY-MM-DD" due date against
// `now` itself flags something due "today" as overdue, and under-counts
// days overdue, until the two sides are anchored the same way.
function daysOverdueFromDueDate(dueDate: string | undefined, now: Date): number {
    if (!dueDate) return 0;
    const due = new Date(dueDate + 'T00:00:00');
    return Math.max(0, Math.floor((startOfLocalDay(now).getTime() - due.getTime()) / (1000 * 60 * 60 * 24)));
}

export function computeCustomerLedger(
    transactions: Transaction[],
    invoices: Invoice[],
    now: Date = new Date(),
): CustomerLedger {
    const byKey = new Map<string, CustomerLedgerEntry>();

    const getOrCreate = (key: string, displayName: string, phone: string | null): CustomerLedgerEntry => {
        const existing = byKey.get(key);
        if (existing) {
            // A later source filling in a phone number an earlier one
            // didn't have (e.g. the transaction had none, the invoice does)
            // is kept; an already-known phone is never overwritten with null.
            if (!existing.phone && phone) existing.phone = phone;
            return existing;
        }
        const entry: CustomerLedgerEntry = {
            key, displayName, phone, totalOwed: 0, overdueTotal: 0, oldestDaysOutstanding: 0, items: [],
        };
        byKey.set(key, entry);
        return entry;
    };

    const addItem = (entry: CustomerLedgerEntry, item: CustomerLedgerItem) => {
        entry.items.push(item);
        entry.totalOwed += item.amount;
        if (item.isOverdue) {
            entry.overdueTotal += item.amount;
            entry.oldestDaysOutstanding = Math.max(entry.oldestDaysOutstanding, item.daysOverdue);
        }
    };

    for (const inv of invoices) {
        const status = effectiveInvoiceStatus(inv, now);
        if (status !== 'sent' && status !== 'overdue') continue;
        const key = entityKey(inv.clientName);
        if (!key) continue;
        const daysOverdue = status === 'overdue' ? daysOverdueFromDueDate(inv.dueDate, now) : 0;
        const entry = getOrCreate(key, entityDisplayName(inv.clientName) ?? inv.clientName, inv.clientPhone ?? null);
        addItem(entry, {
            source: 'invoice',
            id: inv.id,
            amount: inv.total,
            sinceDate: inv.issueDate,
            dueDate: inv.dueDate,
            isOverdue: status === 'overdue',
            daysOverdue,
            label: `Invoice ${inv.invoiceNumber}`,
        });
    }

    const invoiceNumbers = new Set(invoices.map(i => i.invoiceNumber));
    for (const t of transactions) {
        if (t.type !== 'income') continue;
        if (t.status !== 'pending' && t.status !== 'overdue') continue;
        if (t.reference && invoiceNumbers.has(t.reference)) continue; // already counted via its linked invoice
        const key = entityKey(t.vendorCustomer);
        if (!key) continue;
        const overdue = isOverdueIncomeTransaction(t, now);
        const entry = getOrCreate(key, entityDisplayName(t.vendorCustomer) ?? t.vendorCustomer!, entityPhone(t.vendorCustomer));
        addItem(entry, {
            source: 'sale',
            id: t.id,
            amount: t.amount,
            sinceDate: t.date,
            dueDate: t.dueDate,
            isOverdue: overdue,
            daysOverdue: overdue ? daysOverdueFromDueDate(t.dueDate, now) : 0,
            label: t.description || 'Sale on credit',
        });
    }

    const entries = Array.from(byKey.values())
        .filter(e => e.totalOwed > 0)
        .sort((a, b) => b.totalOwed - a.totalOwed);

    return {
        entries,
        totalOutstanding: entries.reduce((s, e) => s + e.totalOwed, 0),
        totalOverdue: entries.reduce((s, e) => s + e.overdueTotal, 0),
        customerCount: entries.length,
    };
}
