import { Transaction, Invoice, InvoiceStatus } from '../types';
import { startOfLocalDay } from './localDate';

export interface OverdueTransactionInfo {
    transaction: Transaction;
    daysOverdue: number;
}

// Income logged directly as a transaction (a cash sale, a manually-tracked
// receivable) rather than through the Invoices subsystem -- 'overdue' is
// set explicitly, or 'pending' with a dueDate that has already passed.
// Matches the filter TransactionsScreen's own "Collect" tab has always used.
//
// Comparing against `now` itself (the live, time-of-day-bearing clock)
// rather than today's own local midnight flags something due "today" as
// overdue the instant local midnight passes, hours before the due date has
// actually elapsed -- see localDate.ts's startOfLocalDay (the same fix
// invoiceReminders.ts's getInvoicesDueForReminder already applies) for why
// both sides need to anchor to local midnight, not just the due date's own.
// Shared by isOverdueIncomeTransaction below (receivables only) and
// isOverdueTransaction (either direction -- a receivable or a payable/bill)
// -- same rule either way, so both read it instead of each repeating it
// with their own type filter bolted on.
function isPastDueByStatusOrDueDate(t: Pick<Transaction, 'status' | 'dueDate'>, now: Date): boolean {
    if (t.status === 'overdue') return true;
    if (t.status === 'pending' && t.dueDate) {
        return new Date(t.dueDate + 'T00:00:00') < startOfLocalDay(now);
    }
    return false;
}

export function isOverdueIncomeTransaction(t: Transaction, now: Date = new Date()): boolean {
    if (t.type !== 'income') return false;
    return isPastDueByStatusOrDueDate(t, now);
}

// Same rule as isOverdueIncomeTransaction, but for either direction -- a
// receivable (type: 'income') or a payable/bill (type: 'expense'). Use
// this for anything genuinely meant to cover "overdue, full stop"
// (a generic per-row highlight, an aging report that also has an AP tab,
// a risk tally meant to include unpaid bills, not just unpaid invoices);
// use isOverdueIncomeTransaction specifically where the scope really is
// AR-only (a "reduce overdue AR" goal, an overdue-invoice count).
export function isOverdueTransaction(t: Transaction, now: Date = new Date()): boolean {
    return isPastDueByStatusOrDueDate(t, now);
}

function daysOverdueFor(t: Transaction, now: Date): number {
    if (!t.dueDate) return 0;
    const due = new Date(t.dueDate + 'T00:00:00');
    return Math.max(0, Math.floor((startOfLocalDay(now).getTime() - due.getTime()) / (1000 * 60 * 60 * 24)));
}

export function getOverdueIncomeTransactions(transactions: Transaction[], now: Date = new Date()): OverdueTransactionInfo[] {
    return transactions
        .filter(t => isOverdueIncomeTransaction(t, now))
        .map(t => ({ transaction: t, daysOverdue: daysOverdueFor(t, now) }))
        .sort((a, b) => b.daysOverdue - a.daysOverdue);
}

// Nothing in this app ever transitions an invoice's stored `status` from
// 'sent' to 'overdue' automatically -- the only place an invoice actually
// gets 'overdue' is a manual edit (there is no such action in the UI) or
// the bundled demo-business fixtures. So a real invoice past its due date
// stayed "SENT" forever: no red badge, never counted in the Overdue
// tab/summary, invisible to every calculation keyed on `status ===
// 'overdue'`. These mirror isOverdueIncomeTransaction's "pending + due
// date passed counts as overdue" rule above, treated as the live source of
// truth for display without mutating the stored field.
export function isInvoiceOverdue(inv: Invoice, now: Date = new Date()): boolean {
    if (inv.status === 'overdue') return true;
    if (inv.status === 'sent' && inv.dueDate) {
        // See isOverdueIncomeTransaction's comment above -- same local-
        // midnight anchoring on both sides, not a live-clock comparison.
        return new Date(inv.dueDate + 'T00:00:00') < startOfLocalDay(now);
    }
    return false;
}

export function effectiveInvoiceStatus(inv: Invoice, now: Date = new Date()): InvoiceStatus {
    return isInvoiceOverdue(inv, now) ? 'overdue' : inv.status;
}

/**
 * Same as getOverdueIncomeTransactions, but excludes transactions linked to
 * an Invoice. Every non-draft invoice keeps a linked Transaction in sync
 * (see OptimizedContexts.tsx's addInvoice/updateInvoice, matched by
 * transaction.reference === invoice.invoiceNumber), and that invoice
 * already has its own overdue_invoice alert -- without this exclusion the
 * same overdue money would be reported twice, once per alert type. This is
 * the version the alert bell and Dashboard use; TransactionsScreen's own
 * "Collect" tab intentionally shows everything, invoiced or not, since
 * it's meant to be a complete view of money owed regardless of source.
 */
export function getUninvoicedOverdueTransactions(
    transactions: Transaction[],
    invoices: Invoice[],
    now: Date = new Date()
): OverdueTransactionInfo[] {
    const invoiceNumbers = new Set(invoices.map(i => i.invoiceNumber));
    return getOverdueIncomeTransactions(transactions, now)
        .filter(o => !(o.transaction.reference && invoiceNumbers.has(o.transaction.reference)));
}
