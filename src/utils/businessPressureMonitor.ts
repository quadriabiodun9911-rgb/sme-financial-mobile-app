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
 */
import { DiagnosisResult } from './financialDiagnosisEngine';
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
    // Plain-language "what's happening and why" lines, worst first -- 1 to
    // roughly 5 lines, built only from signals that actually fired.
    whatIsHappening: string[];
    // The product-level signals actually worth the owner's attention right
    // now (cost squeeze, demand decline, or a price rise that cost volume),
    // already worst-first, capped so this reads as a short list, not a dump
    // of every product in inventory.
    productsToWatch: ProductPriceTrendSignal[];
    // "Resources you already have" (question 4) -- deliberately just two
    // numbers, read from the diagnosis array when the underlying issue is
    // actually flagged, not a new estimator. 0 + a positive note when the
    // issue isn't currently flagged -- that absence is itself the honest
    // answer ("nothing to release here right now"), not an unknown.
    slowMovingStockValue: number;
    slowMovingStockNote: string;
    receivablesTiedUp: number;
    receivablesNote: string;
    // A corroborated external/economic signal worth naming, or null when
    // the owner hasn't logged macro assumptions or none are corroborated.
    externalPressureNote: string | null;
}

function findDiagnosis(diagnosis: DiagnosisResult, id: string) {
    return diagnosis.diagnoses.find(d => d.id === id) ?? null;
}

export function computeBusinessPressureMonitor(input: BusinessPressureMonitorInput): BusinessPressureMonitorResult {
    const { diagnosis, productTrends, externalFactors } = input;

    const decliningRevenue = findDiagnosis(diagnosis, 'declining-revenue');
    const costsOutgrowingRevenue = findDiagnosis(diagnosis, 'expenses-outgrowing-revenue');
    const slowMovingInventory = findDiagnosis(diagnosis, 'slow-moving-inventory');
    const slowPayingCustomers = findDiagnosis(diagnosis, 'slow-paying-customers');

    const whatIsHappening: string[] = [];
    if (decliningRevenue) whatIsHappening.push(decliningRevenue.impact);
    if (costsOutgrowingRevenue) whatIsHappening.push(costsOutgrowingRevenue.impact);
    if (slowMovingInventory) whatIsHappening.push(slowMovingInventory.impact);
    if (slowPayingCustomers) whatIsHappening.push(slowPayingCustomers.impact);

    // Sales value vs. sales volume: if top-line revenue ISN'T flagged as
    // declining, but one or more products only held their price up by
    // losing volume, that "stable revenue" may be hiding a real demand
    // problem a single revenue number can't show.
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

    const slowMovingStockValue = slowMovingInventory?.financialImpact ?? 0;
    const slowMovingStockNote = slowMovingInventory
        ? slowMovingInventory.impact
        : 'No significant slow-moving stock currently flagged -- inventory is turning over at a healthy pace.';

    const receivablesTiedUp = slowPayingCustomers?.financialImpact ?? 0;
    const receivablesNote = slowPayingCustomers
        ? slowPayingCustomers.impact
        : 'Customers are paying within a healthy timeframe -- no meaningful cash currently stuck in slow collections.';

    const externalPressureNote = externalFactors?.summarySentence ?? null;

    return {
        headlineStatus: diagnosis.healthStatus,
        whatIsHappening,
        productsToWatch,
        slowMovingStockValue,
        slowMovingStockNote,
        receivablesTiedUp,
        receivablesNote,
        externalPressureNote,
    };
}
