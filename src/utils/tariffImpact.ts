/**
 * "If import duty on this shipment changes, what does it actually cost me
 * landed -- and what does it do to my margin?" A specific, single-shipment
 * tariff calculator, the trade-policy counterpart to fxPurchaseImpact.ts's
 * FX scenario modeling -- same reasoning: a duty rate THEY enter for an
 * import THEY specify, never an auto-detected "tariff-exposed share" of
 * existing transactions (no imported-goods tag exists on any transaction
 * line to infer that from).
 *
 * Deliberately narrower than Quad360's generic 'regulation' MacroAssumption
 * (economicRiskAssessment.ts) -- that models an ongoing belief ("my costs
 * linked to category X will drift Y% over Z months"); this answers the
 * concrete question an owner staring at one specific import actually has:
 * "duty might rise from A% to B% -- what does THIS shipment cost me landed,
 * and can I still sell it at a profit."
 *
 * Reuses computeCashRunway verbatim for the optional runway-impact side,
 * same convention as fxPurchaseImpact.computeFxPurchaseImpact.
 */
import { Transaction } from '../types';
import { computeCashRunway } from './cashRunway';

export interface TariffScenario {
    dutyRatePct: number;            // absolute duty rate for this scenario, e.g. 5, 10, 15, 20
    landedCost: number;             // preDutyCost * (1 + dutyRatePct/100)
    deltaVsBase: number;            // landedCost - cost at the base duty rate
    marginAfter: number | null;     // salePrice - landedCost, when a sale price is given
    marginPctAfter: number | null;  // marginAfter / salePrice * 100
    runwayDaysAfter: number | null; // set only when cashBalance/transactions were provided
}

export interface TariffImpactResult {
    preDutyCost: number;
    baseDutyRatePct: number;
    baseLandedCost: number;
    salePrice: number | null;
    scenarios: TariffScenario[];
}

// Percentage-point deltas added to the base duty rate -- a spread wide
// enough to show a real range without pretending to predict where trade
// policy actually goes.
export const DEFAULT_TARIFF_SCENARIO_DELTAS_PP = [0, 5, 10, 15];

export function computeTariffImpact(
    preDutyCost: number,
    baseDutyRatePct: number,
    options: {
        salePrice?: number | null;
        scenarioDeltasPp?: number[];
        transactions?: Transaction[];
        cashBalance?: number;
        now?: Date;
    } = {},
): TariffImpactResult {
    const scenarioDeltasPp = options.scenarioDeltasPp ?? DEFAULT_TARIFF_SCENARIO_DELTAS_PP;
    const salePrice = options.salePrice ?? null;
    const baseLandedCost = preDutyCost * (1 + baseDutyRatePct / 100);

    const canComputeRunway = options.transactions != null && options.cashBalance != null;

    const scenarios: TariffScenario[] = scenarioDeltasPp.map(deltaPp => {
        const dutyRatePct = Math.max(0, baseDutyRatePct + deltaPp);
        const landedCost = preDutyCost * (1 + dutyRatePct / 100);
        const marginAfter = salePrice != null ? salePrice - landedCost : null;
        const marginPctAfter = salePrice != null && salePrice > 0 ? (marginAfter! / salePrice) * 100 : null;
        // Clamped to 0, same convention every other cash/runway figure in
        // this app follows (computeFxPurchaseImpact, computeDiscretionaryCash,
        // computeAffordableInventoryLevel) -- a shipment big enough to
        // overdraw the balance leaves zero days of runway, not a negative count.
        const runwayDaysAfter = canComputeRunway
            ? Math.max(0, computeCashRunway(options.transactions!, options.cashBalance! - landedCost, options.now).runwayDays)
            : null;

        return {
            dutyRatePct,
            landedCost,
            deltaVsBase: landedCost - baseLandedCost,
            marginAfter,
            marginPctAfter,
            runwayDaysAfter,
        };
    });

    return { preDutyCost, baseDutyRatePct, baseLandedCost, salePrice, scenarios };
}
