// "A supplier offers me X of stock, N days to pay -- can I take it?" The
// question affordableInventory.ts can't answer: that gives a generic ceiling
// on new stock spend today, with no specific offer, no due date, and no
// check that the stock itself would actually sell through before the bill
// comes due. This is the sharper, offer-specific version, built from the
// same two engines rather than a third, independently-tuned affordability
// formula: computeCashRunway for the cash side, computeStockVelocity for
// the sell-through side.
//
// No external supplier connection exists or is implied here -- this is the
// owner recording an offer they were given (by phone, invoice, WhatsApp),
// same as every other third-party fact this app already records (a Loan's
// terms, an Invoice's due date) without that third party ever touching
// Quad360.
import { Transaction, InventoryItem } from '../types';
import { computeCashRunway } from './cashRunway';
import { computeStockVelocity } from './stockVelocity';
import { computeMarginPct } from './priceHistory';
import { INDUSTRY_BENCHMARKS } from './financialDiagnosisEngine';

export interface SupplierCreditOfferInput {
    amount: number;
    dueInDays: number;
    // Which existing item this stock restocks, if the owner knows --
    // without it, there's no sales history to check sell-through or margin
    // against, so the assessment falls back to a cash-only verdict.
    itemId?: string;
}

export type SupplierCreditOfferVerdict = 'safe' | 'tight' | 'risky';

export interface SupplierCreditOfferAssessment {
    verdict: SupplierCreditOfferVerdict;
    dailyBurn: number;
    safeRunwayDays: number;
    // Cash left on the due date itself, after ordinary burn and this
    // payment -- can be negative, meaning the payment alone would overdraw
    // the business at its current burn rate.
    projectedCashAtDueDate: number;
    // Runway that cash would still buy from the due date forward. Infinity
    // when dailyBurn is 0 (nothing to project against).
    projectedRunwayAfterDueDate: number;
    // The three below are undefined whenever no itemId is given, or the
    // item has no recent sales to measure a pace from -- never a fabricated
    // guess standing in for real data.
    daysToSellThrough?: number;
    sellsThroughInTime?: boolean;
    marginPct?: number;
    // Plain-language lines behind the verdict, in the order that drove it --
    // shown directly in the UI, same transparency convention as the
    // Business Health Score's own "why" breakdown.
    reasons: string[];
}

export function computeSupplierCreditOfferAssessment(
    offer: SupplierCreditOfferInput,
    transactions: Transaction[],
    cashBalance: number,
    inventory: InventoryItem[],
    now: Date = new Date(),
): SupplierCreditOfferAssessment {
    const runway = computeCashRunway(transactions, cashBalance, now);
    const safeRunwayDays = INDUSTRY_BENCHMARKS.runwayDaysSafe;

    const projectedCashAtDueDate = cashBalance - runway.dailyBurn * offer.dueInDays - offer.amount;
    const projectedRunwayAfterDueDate = runway.dailyBurn > 0
        ? projectedCashAtDueDate / runway.dailyBurn
        : Infinity;

    // No burn at all -- the only real risk is the payment itself overdrawing
    // the business, not a runway benchmark that has nothing to measure
    // against.
    const cashOk = runway.dailyBurn > 0
        ? projectedRunwayAfterDueDate >= safeRunwayDays
        : projectedCashAtDueDate >= 0;

    const item = offer.itemId ? inventory.find(i => i.id === offer.itemId) : undefined;
    let daysToSellThrough: number | undefined;
    let sellsThroughInTime: boolean | undefined;
    let marginPct: number | undefined;

    if (item) {
        const velocity = computeStockVelocity(item, transactions, 30, now);
        if (velocity.avgDailyUnitsSold > 0 && item.costPrice > 0) {
            const estimatedUnits = offer.amount / item.costPrice;
            daysToSellThrough = estimatedUnits / velocity.avgDailyUnitsSold;
            sellsThroughInTime = daysToSellThrough <= offer.dueInDays;
        }
        marginPct = computeMarginPct(item.sellingPrice ?? 0, item.costPrice ?? 0);
    }

    const reasons: string[] = [];
    let verdict: SupplierCreditOfferVerdict;

    if (!cashOk) {
        verdict = 'risky';
        reasons.push(
            runway.dailyBurn > 0
                ? `Paying this on day ${offer.dueInDays} would leave only ${Number.isFinite(projectedRunwayAfterDueDate) ? `${Math.max(0, Math.round(projectedRunwayAfterDueDate))} days` : 'unavailable'} of runway afterward -- under your ${safeRunwayDays}-day safe line.`
                : `This payment alone would take the business into a negative cash balance on day ${offer.dueInDays}.`
        );
    } else if (sellsThroughInTime === false) {
        verdict = 'risky';
        reasons.push(`At this item's current sales pace, this stock would take about ${Math.round(daysToSellThrough!)} days to sell through -- longer than the ${offer.dueInDays}-day payment term, so the payment would likely come from other cash, not from selling this stock.`);
    } else if (marginPct !== undefined && marginPct < 10) {
        verdict = 'tight';
        reasons.push(`This item's margin is only ${marginPct.toFixed(0)}%, which leaves little room if sales slow down or costs rise before it all sells.`);
    } else {
        verdict = 'safe';
        reasons.push(`Cash stays above your ${safeRunwayDays}-day safe line through the payment date.`);
    }

    if (verdict !== 'risky' && sellsThroughInTime) {
        reasons.push(`At current sales pace, this stock should sell through in about ${Math.round(daysToSellThrough!)} days -- before the ${offer.dueInDays}-day payment is due.`);
    }
    if (item && marginPct !== undefined && !(verdict === 'tight')) {
        reasons.push(`This item's standing margin is ${marginPct.toFixed(0)}%.`);
    }
    if (!item) {
        reasons.push(`No item picked, so this is a cash-only check -- sell-through pace and margin aren't assessed.`);
    }

    return {
        verdict,
        dailyBurn: runway.dailyBurn,
        safeRunwayDays,
        projectedCashAtDueDate,
        projectedRunwayAfterDueDate,
        daysToSellThrough,
        sellsThroughInTime,
        marginPct,
        reasons,
    };
}
