/**
 * Splits recorded revenue by what was actually sold -- a retail item
 * (Checkout's product lines, or Inventory's own Sell button, both of which
 * set `inventoryItemId`) vs. a service (Checkout's service lines, which set
 * `serviceId`) vs. everything else (an invoice payment, a manually-typed
 * income entry, anything that predates Checkout). Same shape and the same
 * "only worth showing once something's actually tagged" gating as
 * revenueByPaymentMethod.ts, which this is deliberately modeled on -- two
 * independent dimensions of the same revenue total, not a merged report.
 */

import { Transaction } from '../types';

// Checkout Returns' refund expense (addStockAdjustment, OptimizedContexts.tsx)
// -- the one category string both that writer and this file's own reader
// (and productPriceTrend.ts's) have to agree on, so it lives here once
// instead of three separately-typed copies drifting apart.
export const REFUND_CATEGORY = 'Sales Returns & Refunds';

export interface SalesMix {
    retailRevenue: number; // income transactions tagged with inventoryItemId, net of tagged refunds
    serviceRevenue: number; // income transactions tagged with serviceId
    otherRevenue: number; // everything else -- invoices, manual entries, pre-Checkout history
    total: number;
    anyPosSales: boolean; // whether there's at least one Checkout-tagged sale -- the split is only worth showing once this is true
}

export function computeSalesMix(transactions: Transaction[]): SalesMix {
    let retailRevenue = 0, serviceRevenue = 0, otherRevenue = 0;

    for (const t of transactions) {
        if (t.type === 'income') {
            const amt = t.amount ?? 0;
            if (t.inventoryItemId) retailRevenue += amt;
            else if (t.serviceId) serviceRevenue += amt;
            else otherRevenue += amt;
        } else if (t.type === 'expense' && t.category === REFUND_CATEGORY && t.inventoryItemId) {
            // A returned item's revenue was never actually realized --
            // net the tagged refund back out of retailRevenue instead of
            // still counting the full original sale forever. Only product
            // returns are tagged this way (Checkout Returns only applies to
            // inventory-linked sales), so there's no equivalent serviceId
            // case to handle here.
            retailRevenue -= t.amount ?? 0;
        }
    }
    retailRevenue = Math.max(0, retailRevenue);

    return {
        retailRevenue,
        serviceRevenue,
        otherRevenue,
        total: retailRevenue + serviceRevenue + otherRevenue,
        anyPosSales: retailRevenue + serviceRevenue > 0,
    };
}
