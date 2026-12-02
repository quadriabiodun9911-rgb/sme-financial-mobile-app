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

export interface SalesMix {
    retailRevenue: number; // income transactions tagged with inventoryItemId
    serviceRevenue: number; // income transactions tagged with serviceId
    otherRevenue: number; // everything else -- invoices, manual entries, pre-Checkout history
    total: number;
    anyPosSales: boolean; // whether there's at least one Checkout-tagged sale -- the split is only worth showing once this is true
}

export function computeSalesMix(transactions: Transaction[]): SalesMix {
    let retailRevenue = 0, serviceRevenue = 0, otherRevenue = 0;

    for (const t of transactions) {
        if (t.type !== 'income') continue;
        const amt = t.amount ?? 0;
        if (t.inventoryItemId) retailRevenue += amt;
        else if (t.serviceId) serviceRevenue += amt;
        else otherRevenue += amt;
    }

    return {
        retailRevenue,
        serviceRevenue,
        otherRevenue,
        total: retailRevenue + serviceRevenue + otherRevenue,
        anyPosSales: retailRevenue + serviceRevenue > 0,
    };
}
