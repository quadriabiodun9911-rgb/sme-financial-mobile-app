/**
 * Expenses grouped by who entered them (Transaction.staffId, set when a
 * staff member was picked on a manually-entered expense or a Bill recorded
 * via BillsScreen -- see that field's own comment for why there's no
 * auto-derivation from the logged-in session). Exact mirror of
 * salesByStaff.ts's "who's selling" view, answering the Ramp-style
 * question "who's spending" instead -- same "only worth showing once
 * something's tagged" gating.
 */

import { Transaction } from '../types';

export interface ExpensesByStaffEntry {
    staffId: string;
    name: string;
    amount: number;
    expenseCount: number;
}

export interface ExpensesByStaff {
    entries: ExpensesByStaffEntry[]; // sorted by amount, descending
    totalTagged: number;
    anyTagged: boolean;
}

export function computeExpensesByStaff(transactions: Transaction[]): ExpensesByStaff {
    const byId = new Map<string, ExpensesByStaffEntry>();

    for (const t of transactions) {
        if (t.type !== 'expense' || !t.staffId) continue;
        const existing = byId.get(t.staffId);
        if (existing) {
            existing.amount += t.amount ?? 0;
            existing.expenseCount += 1;
        } else {
            byId.set(t.staffId, {
                staffId: t.staffId,
                // staffNameLabel is a snapshot taken at entry time (see
                // Transaction.staffId's own comment) -- a staff member
                // renamed or removed from the roster since doesn't blank
                // out whose expenses these were.
                name: t.staffNameLabel || 'Unknown',
                amount: t.amount ?? 0,
                expenseCount: 1,
            });
        }
    }

    const entries = Array.from(byId.values()).sort((a, b) => b.amount - a.amount);
    return { entries, totalTagged: entries.reduce((s, e) => s + e.amount, 0), anyTagged: entries.length > 0 };
}
