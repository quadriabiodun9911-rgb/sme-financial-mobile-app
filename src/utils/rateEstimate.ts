/**
 * "You'd likely be quoted around X%" -- a lender's FinancingProduct only
 * ever publishes a range (interestRateMinPct-interestRateMaxPct); every
 * screen before this showed that whole range, or (financingMarketplace's
 * buildIndicativeCost) the flat midpoint, to every business regardless of
 * how well they actually match that lender's own criteria. This estimates
 * where in the range a specific business would likely land.
 *
 * Deliberately reuses FinancingFitResult.fitScore (financingFit.ts) rather
 * than a second, independently-tuned risk model -- fitScore is already
 * computed per lender/product (it scores against that product's own
 * published eligibility criteria), so "how well this business matches THIS
 * lender" is exactly the right signal for "where in THIS lender's range."
 * A business meeting every one of a lender's criteria (fitScore 100) is
 * estimated at that lender's best rate; one that only just clears the bar
 * (fitScore near 0, but still eligible) is estimated at their worst.
 */

import { FinancingProduct } from '../types';
import { FinancingFitResult } from './financingFit';

export interface RateEstimate {
    estimatedRatePct: number;
    rangeMinPct: number;
    rangeMaxPct: number;
    note: string;
}

// Rounded to the nearest half-point -- a lender's real underwriting doesn't
// price to the hundredth of a percent off a fit score, and showing false
// precision here would make this look more exact than it is.
const ROUNDING_STEP = 0.5;

/**
 * Null for `not_eligible` -- there's nothing useful to price when the
 * business doesn't clear this lender's basic bar (current income not even
 * covering existing debt service); an estimated rate there would imply an
 * offer that isn't actually on the table.
 */
export function estimateQuotedRate(product: FinancingProduct, fit: FinancingFitResult): RateEstimate | null {
    if (fit.verdict === 'not_eligible') return null;

    const { interestRateMinPct: min, interestRateMaxPct: max } = product;

    if (max <= min) {
        // Flat/fixed-rate product -- no range to position within.
        return {
            estimatedRatePct: min,
            rangeMinPct: min,
            rangeMaxPct: max,
            note: `${product.lenderName} prices this product at a flat rate, not a range.`,
        };
    }

    // 0 = perfectly matches every one of this lender's published criteria
    // (bottom of their range) -- 1 = only just clears the bar (top of their
    // range). fitScore is already 0-100 over this exact product's own
    // criteria, so no further weighting is needed.
    const position = 1 - fit.fitScore / 100;
    const raw = min + position * (max - min);
    const estimatedRatePct = Math.min(max, Math.max(min, Math.round(raw / ROUNDING_STEP) * ROUNDING_STEP));

    return {
        estimatedRatePct,
        rangeMinPct: min,
        rangeMaxPct: max,
        note: `Estimated, not a quote — based on how closely your business matches ${product.lenderName}'s own published criteria for this product (fit score ${fit.fitScore}%). The rate ${product.lenderName} actually offers can differ once they underwrite the real application.`,
    };
}
