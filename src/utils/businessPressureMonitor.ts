/**
 * Business Pressure Monitor -- the synthesis layer behind "what is happening
 * to my business, and why" (questions 1-2 of the five-question resilience
 * framework). Deliberately a SYNTHESIS, not a new calculation engine: every
 * number here is read straight off performFinancialDiagnosis's own diagnoses
 * (declining-revenue, expenses-outgrowing-revenue, slow-moving-inventory,
 * slow-paying-customers), computeProductPriceTrends's per-product signals,
 * and computeExternalFactorsPanel's corroborated macro signals -- never a
 * second, independently-worded judgment about the same underlying numbers.
 * The one thing this file adds that none of those already say on their own:
 * tying a price increase that shows up elsewhere as "revenue held up" to the
 * per-product volume drop that actually caused it -- the sales-VALUE-vs-
 * sales-VOLUME distinction a business owner can't see from the top-line
 * number alone.
 *
 * Does NOT surface its own "slow-moving stock" / "receivables tied up"
 * figures -- computeInternalFundingAssessment (internalFundingAssessment.ts)
 * already owns those (via computeAffordableInventoryLevel and
 * computeAgingBuckets respectively), and a second, independently-sourced
 * number for the same thing here would risk silently disagreeing with it.
 */
import { DiagnosisResult, RootCauseAnalysis, findDiagnosisById } from './financialDiagnosisEngine';
import { ProductPriceTrendSignal } from './productPriceTrend';
import { ExternalFactorsPanel } from './externalFactorsPanel';

export interface BusinessPressureMonitorInput {
    diagnosis: DiagnosisResult;
    productTrends: ProductPriceTrendSignal[];
    // Optional: only available once the owner has logged macro assumptions
    // (MacroAssumptionsScreen) -- undefined is a normal, common state, not
    // an error.
    externalFactors?: ExternalFactorsPanel;
}

export interface BusinessPressureMonitorResult {
    headlineStatus: DiagnosisResult['healthStatus'];
    // Plain-language "what's happening and why" lines, worst (most severe
    // diagnosis) first -- 1 to roughly 5 lines, built only from signals
    // that actually fired.
    whatIsHappening: string[];
    // The product-level signals actually worth the owner's attention right
    // now (cost squeeze, demand decline, or a price rise that cost volume),
    // already worst-first, capped so this reads as a short list, not a dump
    // of every product in inventory.
    productsToWatch: ProductPriceTrendSignal[];
    // A corroborated external/economic signal worth naming, or null when
    // the owner hasn't logged macro assumptions or none are corroborated.
    externalPressureNote: string | null;
}

// Lower = more severe = listed first, matching the severity order every
// other ranked list in this app already uses (e.g. diagnoses themselves are
// generated/consumed critical-first elsewhere in financialDiagnosisEngine.ts).
const SEVERITY_RANK: Record<RootCauseAnalysis['severity'], number> = { critical: 0, warning: 1, info: 2 };

export function computeBusinessPressureMonitor(input: BusinessPressureMonitorInput): BusinessPressureMonitorResult {
    const { diagnosis, productTrends, externalFactors } = input;

    const decliningRevenue = findDiagnosisById(diagnosis, 'declining-revenue');
    const costsOutgrowingRevenue = findDiagnosisById(diagnosis, 'expenses-outgrowing-revenue');
    const slowMovingInventory = findDiagnosisById(diagnosis, 'slow-moving-inventory');
    const slowPayingCustomers = findDiagnosisById(diagnosis, 'slow-paying-customers');

    // Collected with their own severity first, THEN sorted -- the push
    // order above no longer determines display order, fixing a prior bug
    // where a minor declining-revenue blip could outrank a severe,
    // high-impact receivables problem just because of source order.
    const candidates = [decliningRevenue, costsOutgrowingRevenue, slowMovingInventory, slowPayingCustomers]
        .filter((d): d is RootCauseAnalysis => d != null)
        .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
    const whatIsHappening: string[] = candidates.map(d => d.impact);

    // Sales value vs. sales volume: if top-line revenue ISN'T flagged as
    // declining, but one or more products only held their price up by
    // losing volume, that "stable revenue" may be hiding a real demand
    // problem a single revenue number can't show. Appended after the
    // severity-ranked diagnoses since it isn't itself a severity-scored
    // diagnosis.
    const priceDrivenVolumeLoss = productTrends.filter(p => p.pattern === 'price-increase-drove-volume-down');
    if (!decliningRevenue && priceDrivenVolumeLoss.length > 0) {
        const names = priceDrivenVolumeLoss.slice(0, 2).map(p => p.itemName).join(', ');
        whatIsHappening.push(
            `Revenue looks steady, but ${names} ${priceDrivenVolumeLoss.length === 1 ? 'is' : 'are'} selling fewer units since its price went up -- some of that "stable" revenue is a price increase, not more customers buying.`
        );
    }

    if (whatIsHappening.length === 0) {
        whatIsHappening.push('No major sales or cost pressure signals right now -- revenue, costs, inventory turnover and collections all look within a healthy range.');
    }

    const concerningPatterns: ProductPriceTrendSignal['pattern'][] = ['cost-inflation-squeeze', 'demand-decline', 'price-increase-drove-volume-down'];
    const productsToWatch = productTrends.filter(p => concerningPatterns.includes(p.pattern)).slice(0, 5);

    const externalPressureNote = externalFactors?.summarySentence ?? null;

    return {
        headlineStatus: diagnosis.healthStatus,
        whatIsHappening,
        productsToWatch,
        externalPressureNote,
    };
}
