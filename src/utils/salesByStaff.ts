/**
 * Revenue grouped by who actually rang it up (Transaction.staffId, set only
 * when a cashier was picked in Checkout -- see that field's own comment for
 * why there's no auto-derivation from the logged-in session). Same
 * "only worth showing once something's tagged" gating as revenueByPaymentMethod.ts
 * and salesMix.ts, which this is modeled on.
 */

import { Transaction } from '../types';

export interface SalesByStaffEntry {
    staffId: string;
    name: string;
    revenue: number;
    saleCount: number;
}

export interface SalesByStaff {
    entries: SalesByStaffEntry[]; // sorted by revenue, descending
    totalTagged: number;
    anyTagged: boolean;
}

export function computeSalesByStaff(transactions: Transaction[]): SalesByStaff {
    const byId = new Map<string, SalesByStaffEntry>();

    for (const t of transactions) {
        if (t.type !== 'income' || !t.staffId) continue;
        const existing = byId.get(t.staffId);
        if (existing) {
            existing.revenue += t.amount ?? 0;
            existing.saleCount += 1;
        } else {
            byId.set(t.staffId, {
                staffId: t.staffId,
                // staffNameLabel is a snapshot taken at sale time (see
                // Transaction.staffId's own comment) -- a staff member
                // renamed or removed from the roster since doesn't blank
                // out whose sales these were.
                name: t.staffNameLabel || 'Unknown',
                revenue: t.amount ?? 0,
                saleCount: 1,
            });
        }
    }

    const entries = Array.from(byId.values()).sort((a, b) => b.revenue - a.revenue);
    return { entries, totalTagged: entries.reduce((s, e) => s + e.revenue, 0), anyTagged: entries.length > 0 };
}
