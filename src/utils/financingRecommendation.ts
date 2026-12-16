/**
 * "I'm not sure what kind of financing I need" — a business owner
 * shouldn't have to already know the financing taxonomy (invoice
 * financing vs. asset financing vs. working capital) before the app will
 * help them. This engine maps signals Quad360 already computes elsewhere
 * (outstanding invoices, assets nearing end of life, debt-service
 * headroom, readiness trend) to a small ranked list of financing
 * categories, each with a plain-language reason grounded in a real number
 * from the business's own records — never a category recommended just
 * because it's the default or because nothing else matched.
 *
 * Deliberately conservative: a signal only fires past a real threshold
 * (see each rule's comment for why that threshold), and Working Capital
 * is the only fallback when nothing else clears its bar -- every business
 * has *some* short-term operating cash need, so it's the one category
 * that's always a defensible answer to "I don't know what I need."
 */

import { Asset, FinancingProductType, Invoice, Transaction, InventoryItem } from '../types';
import { FinancingFitInput } from './financingFit';
import { computeAssetsNearingReplacement, latestTransactionDate } from './finance';
import { ReadinessTrend } from './readinessHistory';
import { computeStockVelocity } from './stockVelocity';
import { computeSeasonalityPattern } from './seasonality';
import { CashFlowHealthResult } from './cashFlowHealth';
import { isInvoiceOverdue } from './overdueTransactions';

// Where a recommended FinancingProductType lands in the Financing
// Marketplace's own category picker (FinancingMarketplaceScreen.tsx) -- the
// single-purpose category that best represents that product type, not just
// any category whose productTypes[] happens to include it. Lives here
// rather than in the screen so other callers (e.g. diagnosticDimensions.ts)
// can deep-link straight to the matching category's results instead of
// dropping the owner on the generic category-grid picker and hoping they
// find the right one themselves.
export const RECOMMENDATION_CATEGORY: Record<FinancingProductType, string> = {
    working_capital: 'working_capital',
    asset_financing: 'asset_equipment',
    invoice_financing: 'invoice_finance',
    term_loan: 'expansion',
    trade_finance: 'trade_export',
    overdraft: 'working_capital',
};

export interface FinancingRecommendation {
    productType: FinancingProductType;
    label: string;
    confidence: 'strong' | 'moderate';
    reasons: string[];
}

export interface FinancingRecommendationInput {
    fitInput: FinancingFitInput;
    invoices: Invoice[];
    assets: Asset[];
    readinessTrend: ReadinessTrend | null;
    transactions: Transaction[];
    inventory: InventoryItem[];
}

function fmtAmt(currency: string, n: number): string {
    const abs = Math.abs(n);
    if (abs >= 1_000_000) return `${currency}${(n / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `${currency}${(n / 1_000).toFixed(0)}K`;
    return `${currency}${Math.round(n).toLocaleString()}`;
}

export function recommendFinancingTypes(input: FinancingRecommendationInput, currency: string): FinancingRecommendation[] {
    const { fitInput, invoices, assets, readinessTrend, transactions, inventory } = input;
    const recs: FinancingRecommendation[] = [];

    // Invoice financing: real, meaningful uncollected revenue sitting in
    // sent/overdue invoices. Threshold is relative to the business's own
    // monthly revenue (half a month's worth or more) rather than a fixed
    // amount, so it means the same thing for a small shop and a larger one.
    const outstanding = invoices
        .filter(i => i.status === 'sent' || i.status === 'overdue')
        .reduce((sum, i) => sum + i.total, 0);
    if (outstanding > 0 && fitInput.avgMonthlyRevenue > 0 && outstanding >= fitInput.avgMonthlyRevenue * 0.5) {
        // isInvoiceOverdue, not a raw status check -- nothing ever writes
        // status: 'overdue' onto a real invoice (see overdueTransactions.ts's
        // own comment), so this always read 0 and the "(N overdue)" detail
        // below never appeared even for genuinely overdue invoices.
        const overdueCount = invoices.filter(i => isInvoiceOverdue(i)).length;
        recs.push({
            productType: 'invoice_financing',
            label: 'Invoice Financing',
            confidence: outstanding >= fitInput.avgMonthlyRevenue ? 'strong' : 'moderate',
            reasons: [
                `You have ${fmtAmt(currency, outstanding)} in unpaid customer invoices${overdueCount > 0 ? ` (${overdueCount} overdue)` : ''} — invoice financing advances that cash now instead of waiting for customers to pay.`,
            ],
        });
    }

    // Asset financing: real assets already down to 20% or less of their
    // original cost (computeAssetsNearingReplacement — same threshold
    // AssetsScreen's own replacement banner uses), so replacing them is a
    // genuine near-term need, not a hypothetical one.
    const agingAssets = computeAssetsNearingReplacement(assets);
    if (agingAssets.length > 0) {
        recs.push({
            productType: 'asset_financing',
            label: 'Asset Financing',
            confidence: agingAssets.length >= 2 ? 'strong' : 'moderate',
            reasons: [
                `${agingAssets.length} of your asset${agingAssets.length === 1 ? '' : 's'} — including ${agingAssets[0].name} — ${agingAssets.length === 1 ? 'is' : 'are'} nearing end of useful life. Asset financing spreads the cost of replacing ${agingAssets.length === 1 ? 'it' : 'them'} instead of paying upfront.`,
            ],
        });
    }

    // Trade / purchase-order financing: fast-moving inventory at real risk
    // of stocking out soon (computeStockVelocity's 'fast' tier -- days of
    // stock left below the threshold, the same signal the Dashboard's own
    // stockout alert uses) is exactly "demand exceeding current cash/stock
    // position": the textbook PO-financing scenario, whether the next
    // order is a confirmed customer commitment or just clearly needed to
    // keep shelves full.
    const fastMovingItems = inventory.filter(i => computeStockVelocity(i, transactions, 30, latestTransactionDate(transactions) ?? new Date()).tier === 'fast');
    if (fastMovingItems.length > 0) {
        recs.push({
            productType: 'trade_finance',
            label: 'Purchase Order / Trade Finance',
            confidence: fastMovingItems.length >= 3 ? 'strong' : 'moderate',
            reasons: [
                `${fastMovingItems.length} item${fastMovingItems.length === 1 ? ' is' : 's are'} selling fast enough to run out soon (including ${fastMovingItems[0].name}) — trade or purchase-order financing funds the next order now instead of losing sales to a stockout while cash is tied up elsewhere.`,
            ],
        });
    }

    // Overdraft / line of credit: a demonstrated seasonal swing in revenue
    // (computeSeasonalityPattern -- gated on a real year of history, not a
    // guess) is the textbook "recurring but variable" cash-flow shape a
    // revolving facility is built for, unlike a fixed-term loan sized for
    // the peak.
    const seasonality = computeSeasonalityPattern(transactions);
    if (seasonality.available && (seasonality.peakMonths.length > 0 || seasonality.troughMonths.length > 0)) {
        const swingMonth = seasonality.troughMonths[0] ?? seasonality.peakMonths[0];
        const swingPct = Math.round(Math.abs(swingMonth.index - 1) * 100);
        recs.push({
            productType: 'overdraft',
            label: 'Overdraft / Line of Credit',
            confidence: seasonality.troughMonths.length > 0 && seasonality.peakMonths.length > 0 ? 'strong' : 'moderate',
            reasons: [
                `Your revenue swings by about ${swingPct}% around ${swingMonth.monthName} most years — an overdraft or line of credit lets you draw only what you need through the slow stretch and repay as sales pick back up, instead of committing to a fixed loan sized for your peak.`,
            ],
        });
    }

    // Term loan (structural, longer-horizon growth financing): only makes
    // sense once the business demonstrably has repayment headroom AND
    // that headroom is trending the right way, not just adequate today.
    if (fitInput.dscr >= 1.3 && readinessTrend === 'improving') {
        recs.push({
            productType: 'term_loan',
            label: 'Term Loan',
            confidence: 'strong',
            reasons: [
                `Your debt-service coverage is healthy (${fitInput.dscr.toFixed(2)}x) and your financing readiness has been improving — that's real headroom to take on structured, longer-term financing for growth rather than just covering gaps.`,
            ],
        });
    }

    // Working capital: the always-defensible fallback. Fires on its own
    // signal (thin-but-positive coverage, or a young business) so it
    // still carries a real reason when it's the only recommendation, and
    // is force-included as a last resort so "not sure what I need" always
    // resolves to at least one answer.
    const thinCoverage = fitInput.dscr >= 1 && fitInput.dscr < 1.3;
    const youngBusiness = fitInput.businessAgeMonths > 0 && fitInput.businessAgeMonths < 12;
    if (thinCoverage || youngBusiness || recs.length === 0) {
        const reasons: string[] = [];
        if (thinCoverage) reasons.push(`Your income covers your obligations but with limited headroom (${fitInput.dscr.toFixed(2)}x debt-service coverage) — working capital financing is built for short-term operating gaps like this, without a long-term commitment.`);
        if (youngBusiness) reasons.push(`At ${fitInput.businessAgeMonths} month${fitInput.businessAgeMonths === 1 ? '' : 's'} old, most lenders' longer-term products aren't accessible yet — working capital products typically have the shortest track-record requirements.`);
        if (reasons.length === 0) reasons.push("Working capital is the most general-purpose financing type — a reasonable starting point when you're not yet sure what you need it for.");
        recs.push({
            productType: 'working_capital',
            label: 'Working Capital',
            confidence: 'moderate',
            reasons,
        });
    }

    // Strongest first; cap at 3 so this reads as a short, considered list,
    // not an exhaustive dump of every category that cleared some bar.
    return recs
        .sort((a, b) => (a.confidence === b.confidence ? 0 : a.confidence === 'strong' ? -1 : 1))
        .slice(0, 3);
}

// "Do not assume that every technology-development expense should be
// financed through a loan" -- recommendFinancingTypes above only ever
// matches DEBT products (it feeds FinancingMarketplaceScreen's own
// lender-product picker directly, via RECOMMENDATION_CATEGORY), so a
// pre-revenue or R&D-heavy business -- which has no repayment capacity to
// service a loan against -- would otherwise only ever be steered toward
// Working Capital, its one always-available fallback. This is a second,
// deliberately separate advisory signal: it never feeds the Marketplace
// (there's no equity/grant inventory to match against there, just real
// lender debt products), so it can't collide with recommendFinancingTypes'
// own ranking or RECOMMENDATION_CATEGORY lookup. Consumed only where an
// advisory note adds value (diagnosticDimensions.ts's Financing Readiness
// dimension).
export type AlternativeCapitalType = 'equity' | 'grant';

export interface AlternativeCapitalRecommendation {
    type: AlternativeCapitalType;
    label: string;
    reason: string;
}

export function recommendAlternativeCapital(
    fitInput: FinancingFitInput,
    transactions: Transaction[],
    currency: string,
): AlternativeCapitalRecommendation[] {
    const recs: AlternativeCapitalRecommendation[] = [];

    // R&D vs. commercial spend -- see Transaction.costNature. Only counts
    // expenses the owner actually classified; unclassified spend is
    // neither signal nor noise here, just absent.
    let rdCost = 0, commercialCost = 0;
    for (const tx of transactions) {
        if (tx.type !== 'expense' || !tx.costNature) continue;
        if (tx.costNature === 'rd') rdCost += tx.amount;
        else if (tx.costNature === 'commercial') commercialCost += tx.amount;
    }
    const rdDominates = rdCost > 0 && rdCost > commercialCost;
    const preRevenue = fitInput.avgMonthlyRevenue <= 0;

    if (!preRevenue && !rdDominates) return recs;

    if (preRevenue) {
        recs.push({
            type: 'equity',
            label: 'Equity Investment',
            reason: "You don't have revenue yet to service a loan's fixed monthly repayments — equity investors (angel or VC) are paid from a future exit or dividends instead, which fits a pre-revenue stage far better than debt.",
        });
        recs.push({
            type: 'grant',
            label: 'Grants / Non-Dilutive Funding',
            reason: 'A grant or innovation-funding programme adds no repayment obligation and no equity dilution — worth checking before taking on debt or giving up equity to cover early-stage development costs.',
        });
    } else if (rdDominates) {
        recs.push({
            type: 'equity',
            label: 'Equity Investment (for the R&D portion)',
            reason: `${fmtAmt(currency, rdCost)} of your tagged spend is R&D/development, against ${fmtAmt(currency, commercialCost)} commercial — the R&D portion has no revenue behind it yet to service debt. Equity or grant funding fits that part better; a loan may still make sense for the commercial side once it has its own track record.`,
        });
    }

    return recs;
}

function lowerFirst(s: string): string {
    return s.length === 0 ? s : s.charAt(0).toLowerCase() + s.slice(1);
}

const SHORT_TERM_TYPES: FinancingProductType[] = ['working_capital', 'invoice_financing', 'trade_finance', 'overdraft'];
const LONG_TERM_CONTRAST_LABEL = 'longer-term structural financing (like a term loan or asset financing)';
const SHORT_TERM_CONTRAST_LABEL = 'shorter-term working-capital options';

/**
 * "Your business currently demonstrates X, but Y has increased" -- then
 * "you may be better suited to A than B" -- exactly the two-sentence shape
 * a financing decision should read as, never a bare "you qualify for ₦Xm".
 * Deliberately assembled from real, already-computed signals (Cash Flow
 * Health's own generation/trajectory/risk-flag output, revenueVolatility
 * from businessFinancialDNA.ts, and recommendFinancingTypes' own ranked
 * output above) -- no new judgment invented here, just synthesized into
 * one connected paragraph the way generateNarrativeSummary
 * (financialDiagnosisEngine.ts) already does for the Financial Health
 * score.
 */
export function buildFinancingProfileNarrative(
    cashFlowHealth: CashFlowHealthResult,
    recommendations: FinancingRecommendation[],
    revenueVolatility: 'stable' | 'variable' | 'volatile',
): string {
    const parts: string[] = [];

    const revenuePhrase = revenueVolatility === 'stable' ? 'stable revenue'
        : revenueVolatility === 'variable' ? 'somewhat variable revenue'
        : 'highly volatile revenue';
    const cashPhrase = !cashFlowHealth.available
        ? 'not enough transaction history yet to judge cash generation'
        : cashFlowHealth.cashGeneration.operatingCF >= 0
            ? 'positive cash generation from operations'
            : 'operations currently consuming more cash than they generate';

    // Only the single most relevant pressure signal, if the business
    // genuinely has one -- never invented when Cash Flow Health shows
    // nothing wrong, and never more than one so this stays a single
    // readable clause rather than a run-on list of every flag that fired.
    let pressureClause = '';
    if (cashFlowHealth.available) {
        const worstFlag = cashFlowHealth.riskFlags[0];
        if (worstFlag) {
            pressureClause = `, but ${lowerFirst(worstFlag.message)}`;
        } else if (cashFlowHealth.trajectory.direction === 'weakening') {
            pressureClause = ', though cash generation has weakened over recent quarters';
        }
    }

    parts.push(`Your business currently shows ${revenuePhrase} and ${cashPhrase}${pressureClause}.`);

    if (recommendations.length > 0) {
        const top = recommendations[0];
        const contrastLabel = SHORT_TERM_TYPES.includes(top.productType) ? LONG_TERM_CONTRAST_LABEL : SHORT_TERM_CONTRAST_LABEL;
        parts.push(`Based on your current financial profile, you may be better suited to ${top.label} than ${contrastLabel} right now.`);
        if (top.reasons[0]) parts.push(top.reasons[0]);
    }

    return parts.join(' ');
}
