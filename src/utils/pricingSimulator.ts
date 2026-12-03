/**
 * Pricing & discount scenario simulator -- before Quad360 ever suggests
 * "offer a discount," this computes exactly what that discount does to the
 * unit economics, using the same cost-basis thinking productCashContribution.ts
 * and supplierPricePressure.ts already apply (a real cost per unit, not a
 * fresh guess).
 *
 * The number a discount's sticker price hides: a 10% price cut does NOT cost
 * the business 10% of profit -- it costs a much larger share of CONTRIBUTION
 * per unit, because cost stays fixed while price falls. A ₦10,000 item
 * costing ₦7,500 all-in has ₦2,500 contribution; a 10% discount drops price
 * to ₦9,000 but contribution to ₦1,500 -- a 40% hit, not 10% -- so selling
 * the same number of units now generates 40% less total contribution. This
 * file answers "how many MORE units would we need to sell just to stand
 * still" (the break-even volume reaction), separately from "what do we
 * actually expect to happen" (an owner-supplied assumed volume reaction) --
 * conflating the two is exactly how a discount that "worked" (more units
 * sold) can still have made the business worse off.
 *
 * Deliberately scenario-neutral: priceChangePct/costChangePct/volumeChangePct
 * all default to 0, so the same function answers a discount, a price
 * increase, a supplier cost-inflation pass-through, or any combination --
 * never five separate near-duplicate functions for what is one calculation.
 */
import { computeMarginPct } from './priceHistory';

export interface PricingBaseline {
    sellingPrice: number;
    // All-in unit cost: product cost (costPrice) plus any other variable
    // selling cost per unit (packaging, delivery, payment-gateway fees) --
    // the same "contribution" definition the illustrative worked example
    // uses (purchase cost + other variable selling costs).
    costPerUnit: number;
    // Current average units sold per month -- the pace the break-even and
    // projected-totals figures are measured against. 0 is valid (a new or
    // not-yet-selling product): break-even/projection figures come back
    // null rather than a divide-by-zero guess.
    monthlyUnitsSold: number;
}

export interface PricingScenarioInput extends PricingBaseline {
    priceChangePct?: number; // -10 = a 10% discount, +5 = a 5% price increase
    costChangePct?: number; // +12 = supplier cost inflation passed through
    // An assumed/expected reaction in units sold, IF the owner has one --
    // 0 (the default) tests "what if nothing about demand changes."
    volumeChangePct?: number;
}

export type PricingVerdict = 'improves' | 'worsens' | 'neutral' | 'unsustainable';

export interface PricingScenarioResult {
    originalPrice: number;
    newPrice: number;
    originalCostPerUnit: number;
    newCostPerUnit: number;
    originalContributionPerUnit: number;
    newContributionPerUnit: number;
    originalMarginPct: number;
    newMarginPct: number;
    // How much contribution PER UNIT moved, in absolute ₦ terms, signed
    // (positive = improved) -- unlike contributionChangePct below, this
    // sign is always correct regardless of whether the original
    // contribution was positive or negative.
    contributionDelta: number;
    // The same move expressed as a %, meaningful ONLY when the ORIGINAL
    // contribution per unit was positive -- 0 otherwise (see buildSummary,
    // which switches to describing contributionDelta directly in that case
    // rather than a % change against a non-positive base, which flips sign).
    contributionChangePct: number;
    // Units needed per month, at the NEW contribution per unit, to generate
    // the SAME total contribution the business generates today -- not more
    // profit, just standing still. Infinity when the new contribution per
    // unit is zero or negative (no volume of sales recovers a loss-making
    // price). Null when monthlyUnitsSold is 0 -- there is no "today" to hold
    // flat against.
    breakEvenUnitsToMatchContribution: number | null;
    breakEvenVolumeChangePct: number | null; // the above, expressed as a % change from monthlyUnitsSold
    originalMonthlyContribution: number;
    // Projected totals at the OWNER'S OWN assumed volume reaction
    // (volumeChangePct) -- deliberately separate from the break-even ask
    // above, so "we'd need 67% more units just to break even" and "I only
    // expect 20% more units" can both be shown at once, instead of only one
    // number that silently answers a different question than the one asked.
    projectedMonthlyUnits: number;
    projectedMonthlyContribution: number;
    projectedContributionDeltaVsOriginal: number; // signed ₦ change at the assumed volume reaction
    verdict: PricingVerdict;
    summary: string;
}

// Below this, a move in total contribution reads as noise/rounding rather
// than a real improvement or decline worth calling out -- same reasoning
// supplierPricePressure.ts's MIN_GAP_PCT_TO_FLAG applies to its own gap.
const NEUTRAL_BAND_PCT = 1;

export function simulatePricingScenario(input: PricingScenarioInput): PricingScenarioResult {
    const {
        sellingPrice,
        costPerUnit,
        monthlyUnitsSold,
        priceChangePct = 0,
        costChangePct = 0,
        volumeChangePct = 0,
    } = input;

    const newPrice = sellingPrice * (1 + priceChangePct / 100);
    const newCostPerUnit = costPerUnit * (1 + costChangePct / 100);

    const originalContributionPerUnit = sellingPrice - costPerUnit;
    const newContributionPerUnit = newPrice - newCostPerUnit;

    const originalMarginPct = computeMarginPct(sellingPrice, costPerUnit);
    const newMarginPct = computeMarginPct(newPrice, newCostPerUnit);

    // The raw change in contribution per unit -- its SIGN is always
    // unambiguous (positive = improved, negative = declined), unlike a %
    // change computed against a possibly-negative original base below.
    const contributionDelta = newContributionPerUnit - originalContributionPerUnit;

    // A "% off your contribution" claim only means what it says when the
    // ORIGINAL contribution was itself positive -- dividing by a negative
    // or zero base flips the sign (e.g. a loss-making item's contribution
    // moving from -20 to -10 is a real improvement, but (−10−(−20))/−20×100
    // = −50%, which would read as "cuts 50% off," backwards). Kept 0 in
    // that case; buildSummary below switches to describing contributionDelta
    // directly instead of this percentage whenever the base isn't positive.
    const contributionChangePct = originalContributionPerUnit > 0
        ? (contributionDelta / originalContributionPerUnit) * 100
        : 0;

    const originalMonthlyContribution = originalContributionPerUnit * monthlyUnitsSold;

    let breakEvenUnitsToMatchContribution: number | null = null;
    let breakEvenVolumeChangePct: number | null = null;
    if (monthlyUnitsSold > 0) {
        if (newContributionPerUnit <= 0) {
            breakEvenUnitsToMatchContribution = Infinity;
            breakEvenVolumeChangePct = Infinity;
        } else {
            breakEvenUnitsToMatchContribution = originalMonthlyContribution / newContributionPerUnit;
            breakEvenVolumeChangePct = ((breakEvenUnitsToMatchContribution - monthlyUnitsSold) / monthlyUnitsSold) * 100;
        }
    }

    const projectedMonthlyUnits = monthlyUnitsSold * (1 + volumeChangePct / 100);
    const projectedMonthlyContribution = newContributionPerUnit * projectedMonthlyUnits;
    const projectedContributionDeltaVsOriginal = projectedMonthlyContribution - originalMonthlyContribution;

    let verdict: PricingVerdict;
    if (newContributionPerUnit <= 0) {
        verdict = 'unsustainable';
    } else if (originalMonthlyContribution === 0 || Math.abs(projectedContributionDeltaVsOriginal) < Math.abs(originalMonthlyContribution) * (NEUTRAL_BAND_PCT / 100)) {
        verdict = 'neutral';
    } else {
        verdict = projectedContributionDeltaVsOriginal > 0 ? 'improves' : 'worsens';
    }

    const summary = buildSummary({
        priceChangePct,
        contributionChangePct,
        contributionDelta,
        originalContributionPerUnit,
        newContributionPerUnit,
        breakEvenVolumeChangePct,
        verdict,
    });

    return {
        originalPrice: sellingPrice,
        newPrice,
        originalCostPerUnit: costPerUnit,
        newCostPerUnit,
        originalContributionPerUnit,
        newContributionPerUnit,
        originalMarginPct,
        newMarginPct,
        contributionDelta,
        contributionChangePct,
        breakEvenUnitsToMatchContribution,
        breakEvenVolumeChangePct,
        originalMonthlyContribution,
        projectedMonthlyUnits,
        projectedMonthlyContribution,
        projectedContributionDeltaVsOriginal,
        verdict,
        summary,
    };
}

function buildSummary(args: {
    priceChangePct: number;
    contributionChangePct: number;
    contributionDelta: number;
    originalContributionPerUnit: number;
    newContributionPerUnit: number;
    breakEvenVolumeChangePct: number | null;
    verdict: PricingVerdict;
}): string {
    const { priceChangePct, contributionChangePct, contributionDelta, originalContributionPerUnit, newContributionPerUnit, breakEvenVolumeChangePct, verdict } = args;

    if (verdict === 'unsustainable') {
        return newContributionPerUnit < 0
            ? 'At this price, you would lose money on every unit sold -- no sales volume recovers that.'
            : 'At this price, each unit covers its cost but contributes nothing toward overheads or profit.';
    }

    const direction = priceChangePct < 0 ? 'discount' : priceChangePct > 0 ? 'price increase' : 'change';
    // contributionDelta's sign is always correct (positive = improved);
    // contributionChangePct's sign only is too when the ORIGINAL
    // contribution was positive -- dividing by a non-positive base flips
    // it. The only way to reach here (verdict isn't 'unsustainable') with
    // a non-positive original base is a price rise that crossed the item
    // from loss-making into profitable, which gets its own direct wording
    // instead of a misleading/huge percentage.
    if (originalContributionPerUnit <= 0) {
        const contributionLine = `This ${direction} moves this item from losing money (or breaking even) on every unit to a positive contribution per unit`;
        if (breakEvenVolumeChangePct == null) {
            return `${contributionLine} -- there's no recent sales pace recorded for this item to compare against.`;
        }
        return `${contributionLine}, worth testing against your actual sales pace before relying on it.`;
    }

    const contributionWord = contributionDelta < 0 ? 'cuts' : contributionDelta > 0 ? 'adds' : 'leaves';
    const contributionLine = `This ${direction} ${contributionWord} ${Math.abs(contributionChangePct).toFixed(0)}% off your contribution per unit`;

    if (breakEvenVolumeChangePct == null) {
        return `${contributionLine} -- there's no recent sales pace recorded for this item to compare against.`;
    }
    if (!Number.isFinite(breakEvenVolumeChangePct)) {
        return `${contributionLine}. No realistic increase in sales volume makes up for it.`;
    }
    if (breakEvenVolumeChangePct <= 0) {
        return `${contributionLine}, and you'd actually need to sell fewer units to generate the same total contribution as today.`;
    }
    return `${contributionLine}. You'd need to sell about ${breakEvenVolumeChangePct.toFixed(0)}% more units than you do today just to generate the same total contribution -- before this becomes a net win.`;
}

/** Convenience wrapper for the common case: "what does a straight X% discount do?" */
export function simulateDiscountScenario(baseline: PricingBaseline, discountPct: number, volumeChangePct: number = 0): PricingScenarioResult {
    return simulatePricingScenario({ ...baseline, priceChangePct: -Math.abs(discountPct), volumeChangePct });
}
