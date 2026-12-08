/**
 * Stock-turn signal per inventory item — how fast it's actually selling,
 * and how many days of stock remain at that pace.
 *
 * Sales recorded through Inventory's "Sell" button since inventoryItemId
 * was added are matched precisely by that link. Older sales (recorded
 * before that field existed) are matched the previous, looser way: the
 * exact `Sale: {item.name}` description InventoryScreen writes, combined
 * with transactionCategory === 'sale' — which breaks if the item was later
 * renamed. Units sold in a match uses the transaction's own `unitsSold`
 * when present (exact); older transactions recorded before that field
 * existed fall back to amount / item.sellingPrice, which undercounts any
 * sale that was discounted (its amount is below qty * sellingPrice for the
 * same quantity) -- not an exact reconstruction, same caveat as before.
 * Sales logged any other way (manual transaction entry) are invisible to
 * this and undercount velocity — same caveat already surfaced in
 * inventorySalesTrend.ts for the same underlying gap in sales recorded
 * outside Inventory.
 */

import { InventoryItem, InventoryWriteDown, Transaction } from '../types';
import { localDateStr } from './localDate';

// Total stock at cost — the one place this gets summed. Previously
// reimplemented independently in ~5 places (InventoryScreen, ReportsScreen,
// CreditWorthinessScreen, CFOQuestionsTab) with the same formula; harmless
// while they all agreed, but a future edge-case fix (e.g. excluding
// disposed/zero-quantity items) would have needed applying in every copy.
export function computeInventoryValue(items: InventoryItem[]): number {
    return items.reduce((sum, item) => sum + (item.quantity || 0) * (item.costPrice || 0), 0);
}

// Sum of every active (not reversed) InventoryWriteDown's own `amount` --
// the lower-of-cost-or-NRV markdown (IFRS for SMEs 13.19-13.21) to subtract
// from computeInventoryValue's gross-cost total for the Balance Sheet's
// actual carrying value. See InventoryWriteDown's own doc comment for why
// this reads the markdown's SNAPSHOT amount rather than recomputing it
// live against the item's current quantity.
export function computeInventoryWriteDownTotal(writeDowns: InventoryWriteDown[]): number {
    return writeDowns.filter(w => !w.reversedAt).reduce((sum, w) => sum + (w.amount || 0), 0);
}

export interface BelowCostInventoryItem {
    item: InventoryItem;
    shortfallPerUnit: number; // costPrice - sellingPrice
}

// Items whose CURRENT selling price sits below cost -- an objective,
// already-on-the-record NRV indicator (selling price is the business's own
// stated estimate of what a unit realises) a write-down review can start
// from, the same role the Aging Report's 90+ day bucket plays for the
// receivables-impairment review queue. Not itself a write-down -- a
// mispriced item here may be a deliberate loss-leader, not genuinely
// impaired stock, so this only surfaces candidates for the owner's own
// judgment call, exactly like a receivable showing up as "overdue" doesn't
// by itself mean it's doubtful.
export function computeBelowCostInventoryItems(items: InventoryItem[]): BelowCostInventoryItem[] {
    return items
        .filter(item => item.quantity > 0 && item.costPrice > 0 && item.sellingPrice < item.costPrice)
        .map(item => ({ item, shortfallPerUnit: item.costPrice - item.sellingPrice }))
        .sort((a, b) => (b.shortfallPerUnit * b.item.quantity) - (a.shortfallPerUnit * a.item.quantity));
}

export type StockVelocityTier = 'fast' | 'moderate' | 'slow' | 'no-data';

export interface StockVelocity {
    unitsSoldInWindow: number;
    windowDays: number;
    avgDailyUnitsSold: number;
    daysOfStockLeft: number; // Infinity if no recent sales
    tier: StockVelocityTier;
    summary: string;
}

const FAST_DAYS_THRESHOLD = 14;
const SLOW_DAYS_THRESHOLD = 60;

export function computeStockVelocity(
    item: InventoryItem,
    transactions: Transaction[],
    windowDays: number = 30,
    // Anchored to the business's own data timeline (the caller's
    // latestTransactionDate(transactions) ?? new Date(), the same pattern
    // every sibling trailing-window function in this codebase uses -- see
    // computeCashRunway/computeDiscretionaryCash and friends), not the real
    // device clock. Without this, an item whose only sale happened 31+ REAL
    // days before today gets reclassified from 'slow' to 'no-data' the
    // moment that sale ages past the window -- regardless of how recent it
    // is relative to the rest of a dormant/imported dataset's own timeline.
    // Defaults to real `new Date()` only so existing call sites that
    // haven't been threaded yet keep compiling; real callers should pass
    // their own anchored reference date.
    now: Date = new Date(),
): StockVelocity {
    const cutoff = new Date(now);
    cutoff.setDate(cutoff.getDate() - windowDays);
    const cutoffStr = localDateStr(cutoff);

    const saleDescription = `Sale: ${item.name}`;
    const matches = transactions.filter(t => {
        if (t.type !== 'income' || t.transactionCategory !== 'sale' || t.date < cutoffStr) return false;
        return t.inventoryItemId ? t.inventoryItemId === item.id : t.description === saleDescription;
    });

    const unitsSoldInWindow = matches.reduce((sum, t) => {
        if (t.unitsSold != null) return sum + t.unitsSold;
        return sum + (item.sellingPrice > 0 ? (t.amount ?? 0) / item.sellingPrice : 0);
    }, 0);
    const avgDailyUnitsSold = unitsSoldInWindow / windowDays;

    if (matches.length === 0 || avgDailyUnitsSold <= 0) {
        return {
            unitsSoldInWindow: 0,
            windowDays,
            avgDailyUnitsSold: 0,
            daysOfStockLeft: Infinity,
            tier: 'no-data',
            summary: `No sales recorded through "Sell" in the last ${windowDays} days — can't estimate how fast this moves.`,
        };
    }

    const daysOfStockLeft = item.quantity / avgDailyUnitsSold;
    const tier: StockVelocityTier =
        daysOfStockLeft <= FAST_DAYS_THRESHOLD ? 'fast' :
        daysOfStockLeft <= SLOW_DAYS_THRESHOLD ? 'moderate' : 'slow';

    const roundedDays = Math.round(daysOfStockLeft);
    const summary = tier === 'fast'
        ? `Fast mover — about ${roundedDays} days of stock left at current pace. Consider restocking soon.`
        : tier === 'moderate'
        ? `Moving at a steady pace — about ${roundedDays} days of stock left.`
        : `Slow mover — about ${roundedDays} days of stock left. Cash may be tied up here longer than needed.`;

    return { unitsSoldInWindow, windowDays, avgDailyUnitsSold, daysOfStockLeft, tier, summary };
}
