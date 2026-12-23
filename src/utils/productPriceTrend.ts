/**
 * Per-product price / cost / volume trend -- the piece financialDiagnosisEngine.ts
 * doesn't do (its declining-revenue and expenses-outgrowing-revenue diagnoses
 * are business-wide totals, not per-product). This is "is THIS product being
 * squeezed by rising cost, or is demand for it specifically falling, or did
 * raising ITS price drive its own volume down" -- the product-level answer a
 * business owner needs before deciding what to do about any one item,
 * modeled on the same before/after comparison supplierPricePressure.ts
 * already does for cost-vs-price, extended here to also cover volume and to
 * compare two recent TIME WINDOWS rather than "first batch ever" vs "now".
 *
 * Matching and cost-basis rules deliberately mirror stockVelocity.ts and
 * productCashContribution.ts exactly, not a third independent reimplementation:
 * - A sale is matched to an item by inventoryItemId when present (exact);
 *   older sales (recorded before that field existed) fall back to the exact
 *   `Sale: {item.name}` description, same caveat as stockVelocity.ts (breaks
 *   if the item was later renamed).
 * - Average selling price uses the sale's own recorded amount/unitsSold --
 *   never the item's CURRENT sellingPrice, which would silently overwrite
 *   history with today's price.
 * - Average cost per unit uses only sales with a real recorded
 *   costOfGoodsSold (set only by Inventory's Sell button); sales from before
 *   that field existed are excluded from the cost/margin side rather than
 *   assumed to have zero cost, same guard productCashContribution.ts applies.
 * - Sales entered as a plain manual transaction (not through Inventory's
 *   Sell button) have none of inventoryItemId/costOfGoodsSold/unitsSold and
 *   are invisible to this calculation entirely -- the same blind spot
 *   stockVelocity.ts's own comment already flags. A business that logs most
 *   sales manually will see little or nothing here, which is the honest
 *   answer, not a fabricated trend.
 * - A Checkout Returns refund (tagged inventoryItemId/unitsSold, see
 *   addStockAdjustment) nets back out of whichever window it actually
 *   happened in -- average cost per unit is left untouched by a return,
 *   since it's a per-unit property of the product, not a volume figure.
 */
import { InventoryItem, Transaction } from '../types';
import { localDateStr } from './localDate';
import { latestTransactionDate } from './finance';
import { pctChange } from './cashFlowHealth';
import { REFUND_CATEGORY } from './salesMix';

export type ProductPriceTrendPattern =
    | 'cost-inflation-squeeze' // cost rising faster than price -- margin being eaten
    | 'demand-decline' // volume down with no price move to explain it
    | 'price-increase-drove-volume-down' // owner raised price, volume fell in response
    | 'healthy-growth' // volume up without margin giving ground
    | null;

export interface ProductPriceTrendSignal {
    itemId: string;
    itemName: string;
    category: string;
    currentWindowUnitsSold: number;
    priorWindowUnitsSold: number;
    // null when priorWindowUnitsSold is 0 -- there's no meaningful "% change"
    // from zero, so this is left unknown rather than reported as +Infinity.
    volumeChangePct: number | null;
    currentAvgSellingPrice: number | null; // null when nothing sold in that window
    priorAvgSellingPrice: number | null;
    priceChangePct: number | null;
    currentAvgCostPerUnit: number | null; // null when no known-cost sale in that window
    priorAvgCostPerUnit: number | null;
    costChangePct: number | null;
    currentMarginPct: number | null;
    priorMarginPct: number | null;
    // Percentage-POINT change (e.g. 25% margin to 20% margin = -5), never a
    // relative percentage of the margin itself -- margin is already a %, so
    // a "% change in %" figure here would mix units and mislead.
    marginChangePct: number | null;
    pattern: ProductPriceTrendPattern;
    summary: string;
}

const DEFAULT_WINDOW_DAYS = 30;
// Below this, a price/cost move reads as rounding noise rather than a real
// shift worth naming in a pattern -- same role MIN_GAP_PCT_TO_FLAG plays in
// supplierPricePressure.ts.
const MIN_MOVE_PCT = 5;
const MIN_VOLUME_DECLINE_PCT = 15;

export function computeProductPriceTrends(
    items: InventoryItem[],
    transactions: Transaction[],
    windowDays: number = DEFAULT_WINDOW_DAYS,
): ProductPriceTrendSignal[] {
    // Anchored to the latest recorded transaction, not the device clock --
    // an account whose data lags real-world today would otherwise find
    // zero sales in both windows for every item and go silently inert
    // (same fix forecastSummary.ts already applies before calling
    // computeDiscountTrend with the identical two-window comparison).
    const today = latestTransactionDate(transactions) ?? new Date();
    const currentStart = new Date(today);
    currentStart.setDate(currentStart.getDate() - windowDays);
    const priorStart = new Date(today);
    priorStart.setDate(priorStart.getDate() - windowDays * 2);

    const currentStartStr = localDateStr(currentStart);
    const priorStartStr = localDateStr(priorStart);

    // Group qualifying sales ONCE (O(transactions)) instead of re-filtering
    // the full transactions array once per inventory item (O(items x
    // transactions), noticeable once both lists are a few hundred/thousand
    // long). Mirrors the exact same matching rule as before: a sale with
    // inventoryItemId is keyed by that id; an older sale without one falls
    // back to its exact `Sale: {name}` description.
    //
    // A tagged Checkout Returns refund (expense, REFUND_CATEGORY,
    // inventoryItemId set -- see addStockAdjustment, OptimizedContexts.tsx)
    // is grouped in here too, by its own date -- a return doesn't belong to
    // the window the original sale was in, it belongs to the window it
    // actually happened in. isRefund below is what tells summarizeWindow to
    // net it out (negative) instead of adding it like a sale. Always
    // inventoryItemId-tagged (never the description fallback): Checkout
    // Returns only applies to inventory-linked sales.
    const byItemId = new Map<string, Transaction[]>();
    const byDescription = new Map<string, Transaction[]>();
    for (const t of transactions) {
        if (t.date < priorStartStr) continue;
        const isSale = t.type === 'income' && t.transactionCategory === 'sale';
        const isRefund = t.type === 'expense' && t.category === REFUND_CATEGORY && !!t.inventoryItemId;
        if (!isSale && !isRefund) continue;
        const key = t.inventoryItemId ?? t.description;
        const map = t.inventoryItemId ? byItemId : byDescription;
        const bucket = map.get(key);
        if (bucket) bucket.push(t); else map.set(key, [t]);
    }

    const signals: ProductPriceTrendSignal[] = [];

    for (const item of items) {
        const sales = [
            ...(byItemId.get(item.id) ?? []),
            ...(byDescription.get(`Sale: ${item.name}`) ?? []),
        ];

        const currentWindow = sales.filter(t => t.date >= currentStartStr);
        const priorWindow = sales.filter(t => t.date < currentStartStr);

        if (currentWindow.length === 0 && priorWindow.length === 0) continue; // nothing to say about this item

        const summarizeWindow = (window: Transaction[]) => {
            // +1 for a sale, -1 for a tagged refund -- nets a return back
            // out of this window's revenue/volume instead of leaving the
            // original sale counted in full forever. Floored at 0 rather
            // than allowed to go negative: a window that only contains a
            // refund for a prior window's sale has zero REAL sales of its
            // own, not "-2 units sold," which wouldn't mean anything to
            // read in a units-sold figure.
            const sign = (t: Transaction) => (t.type === 'income' ? 1 : -1);
            const units = Math.max(0, window.reduce((sum, t) => sum + sign(t) * (t.unitsSold ?? 0), 0));
            const revenue = Math.max(0, window.reduce((sum, t) => sum + sign(t) * (t.amount ?? 0), 0));
            const avgSellingPrice = units > 0 ? revenue / units : null;

            const knownCost = window.filter(t => t.costOfGoodsSold != null);
            const knownCostUnits = knownCost.reduce((sum, t) => sum + (t.unitsSold ?? 0), 0);
            const knownCostTotal = knownCost.reduce((sum, t) => sum + (t.costOfGoodsSold ?? 0), 0);
            const avgCostPerUnit = knownCostUnits > 0 ? knownCostTotal / knownCostUnits : null;

            const marginPct = avgSellingPrice != null && avgSellingPrice > 0 && avgCostPerUnit != null
                ? ((avgSellingPrice - avgCostPerUnit) / avgSellingPrice) * 100
                : null;

            return { units, avgSellingPrice, avgCostPerUnit, marginPct };
        };

        const cur = summarizeWindow(currentWindow);
        const prior = summarizeWindow(priorWindow);

        const volumeChangePct = prior.units > 0 ? ((cur.units - prior.units) / prior.units) * 100 : null;
        const priceChangePct = cur.avgSellingPrice != null && prior.avgSellingPrice != null
            ? pctChange(cur.avgSellingPrice, prior.avgSellingPrice) : null;
        const costChangePct = cur.avgCostPerUnit != null && prior.avgCostPerUnit != null
            ? pctChange(cur.avgCostPerUnit, prior.avgCostPerUnit) : null;
        const marginChangePct = cur.marginPct != null && prior.marginPct != null ? cur.marginPct - prior.marginPct : null;

        let pattern: ProductPriceTrendPattern = null;
        if (priceChangePct != null && priceChangePct > MIN_MOVE_PCT && volumeChangePct != null && volumeChangePct < -MIN_VOLUME_DECLINE_PCT) {
            pattern = 'price-increase-drove-volume-down';
        } else if (costChangePct != null && costChangePct > MIN_MOVE_PCT && marginChangePct != null && marginChangePct < -2 && (priceChangePct == null || priceChangePct < costChangePct)) {
            pattern = 'cost-inflation-squeeze';
        } else if (volumeChangePct != null && volumeChangePct < -MIN_VOLUME_DECLINE_PCT && (priceChangePct == null || Math.abs(priceChangePct) < MIN_MOVE_PCT)) {
            pattern = 'demand-decline';
        } else if (volumeChangePct != null && volumeChangePct > MIN_MOVE_PCT && (marginChangePct == null || marginChangePct >= -2)) {
            pattern = 'healthy-growth';
        }

        signals.push({
            itemId: item.id,
            itemName: item.name,
            category: item.category,
            currentWindowUnitsSold: cur.units,
            priorWindowUnitsSold: prior.units,
            volumeChangePct,
            currentAvgSellingPrice: cur.avgSellingPrice,
            priorAvgSellingPrice: prior.avgSellingPrice,
            priceChangePct,
            currentAvgCostPerUnit: cur.avgCostPerUnit,
            priorAvgCostPerUnit: prior.avgCostPerUnit,
            costChangePct,
            currentMarginPct: cur.marginPct,
            priorMarginPct: prior.marginPct,
            marginChangePct,
            pattern,
            summary: buildTrendSummary(item.name, { volumeChangePct, priceChangePct, costChangePct, marginChangePct, pattern, windowDays }),
        });
    }

    // Concerning patterns first (worst margin movement first within them),
    // then healthy growth, then everything with no clear pattern.
    const rank = (p: ProductPriceTrendPattern) =>
        p === 'cost-inflation-squeeze' || p === 'price-increase-drove-volume-down' || p === 'demand-decline' ? 0
        : p === 'healthy-growth' ? 1
        : 2;
    return signals.sort((a, b) => {
        const r = rank(a.pattern) - rank(b.pattern);
        if (r !== 0) return r;
        return (a.marginChangePct ?? 0) - (b.marginChangePct ?? 0);
    });
}

function buildTrendSummary(
    itemName: string,
    args: { volumeChangePct: number | null; priceChangePct: number | null; costChangePct: number | null; marginChangePct: number | null; pattern: ProductPriceTrendPattern; windowDays: number },
): string {
    const { volumeChangePct, priceChangePct, costChangePct, marginChangePct, pattern, windowDays } = args;

    switch (pattern) {
        case 'cost-inflation-squeeze':
            return `${itemName}'s cost per unit rose ${costChangePct!.toFixed(0)}% over the last ${windowDays} days while your margin ${marginChangePct! < 0 ? 'fell' : 'moved'} ${Math.abs(marginChangePct!).toFixed(0)} points -- your price hasn't kept pace with what you're paying for it.`;
        case 'price-increase-drove-volume-down':
            return `You raised ${itemName}'s price ${priceChangePct!.toFixed(0)}%, and units sold dropped ${Math.abs(volumeChangePct!).toFixed(0)}% in response -- worth checking whether the extra margin per unit made up for the lost volume.`;
        case 'demand-decline':
            return `${itemName}'s sales volume is down ${Math.abs(volumeChangePct!).toFixed(0)}% over the last ${windowDays} days with no price change to explain it -- fewer customers are buying it, not a reaction to your pricing.`;
        case 'healthy-growth':
            return `${itemName}'s volume is up ${volumeChangePct!.toFixed(0)}% without giving up margin -- real growth, not just a price increase showing up as more revenue.`;
        default:
            return `Not enough of a clear move in ${itemName}'s price, cost or volume over the last ${windowDays} days to call out a specific pattern yet.`;
    }
}
