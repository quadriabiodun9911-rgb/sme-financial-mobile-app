import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, StyleSheet, TextInput, Animated, Easing } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import { Spacing, Radius, Shadow } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon, { IconName } from '../components/ui/Icon';
import { ChipGroup } from '../components/ui/ChipGroup';
import { ExpandableCard } from '../components/ui/ExpandableCard';
import Collapsible from '../components/Collapsible';
import NextStepLink from '../components/NextStepLink';
import { computeRiskScore, computeDSCR, computeFinancingReadinessScore, RiskScore, latestTransactionDate, formatCurrency, DSCR_THRESHOLDS } from '../utils/finance';
import { computeMacroAdjustedDscrStressTest } from '../utils/macroAdjustedDscrStressTest';
import { buildFinancingFitInput, rankFinancingProducts, FinancingFitResult, FinancingFitVerdict } from '../utils/financingFit';
import { estimateQuotedRate } from '../utils/rateEstimate';
import { computeLendingCapacityEstimate } from '../utils/lendingCapacity';
import { assessCapitalNeed, CAPITAL_PURPOSE_PRODUCT_TYPES } from '../utils/capitalNeedAssessment';
import { computeFundingGapDiagnosis } from '../utils/fundingGapDiagnosis';
import { computeCashRunway } from '../utils/cashRunway';
import { computeReadinessDelta } from '../utils/readinessHistory';
import { recommendFinancingTypes, FinancingRecommendation, buildFinancingProfileNarrative, RECOMMENDATION_CATEGORY } from '../utils/financingRecommendation';
import { computeCashFlowHealth } from '../utils/cashFlowHealth';
import { buildFinancialBehaviour } from '../utils/businessFinancialDNA';
import { analyzeTrend } from '../utils/trendAnalysis';
import { canPublishToLenders as computeCanPublishToLenders } from '../utils/rolePermissions';
import { computeDataQuality } from '../utils/dataQuality';
import { computeInventoryValue } from '../utils/stockVelocity';
import { SAMPLE_FINANCING_PRODUCTS } from '../utils/financingProducts';
import { loadActiveFinancingProducts } from '../utils/financingAdmin';
import { computeLoanOffer } from '../utils/loanOfferComparison';
import { bandRevenue, loadMyPipelineListings, publishPipelineListing, revokePipelineListing } from '../utils/financingPipeline';
import { FinancingProduct, FinancingProductType, LenderType, PipelineListing } from '../types';
import { LENDING_DECISION_DISCLAIMER } from '../utils/legalDisclaimers';
import { t, TranslationKey, Language } from '../utils/i18n';

// Kept as plain English -- this is sent as a data payload value to
// publishPipelineListing (the "sector" field lenders see stored against a
// listing), not rendered as UI chrome. INDUSTRY_LABEL_KEY below is the
// parallel, display-only lookup used wherever this is actually shown on
// screen.
const INDUSTRY_LABEL: Record<string, string> = {
    general: 'General Business',
    retail: 'Retail',
    'food-service': 'Food Service',
    manufacturing: 'Manufacturing',
    'professional-services': 'Professional Services',
};

const INDUSTRY_LABEL_KEY: Record<string, TranslationKey> = {
    general: 'financingIndustryGeneralLabel',
    retail: 'financingIndustryRetailLabel',
    'food-service': 'financingIndustryFoodServiceLabel',
    manufacturing: 'financingIndustryManufacturingLabel',
    'professional-services': 'financingIndustryProfessionalServicesLabel',
};

const VERDICT_STYLE: Record<FinancingFitVerdict, { labelKey: TranslationKey; color: string }> = {
    strong: { labelKey: 'financingVerdictStrongFitLabel', color: Colors.income },
    moderate: { labelKey: 'financingVerdictModerateFitLabel', color: Colors.warning },
    weak: { labelKey: 'financingVerdictWeakFitLabel', color: '#fb923c' },
    not_eligible: { labelKey: 'financingVerdictNotEligibleYetLabel', color: Colors.expense },
};

const PRODUCT_TYPE_LABEL: Record<FinancingProductType, TranslationKey> = {
    asset_financing: 'financingTypeAssetFinancing',
    working_capital: 'financingTypeWorkingCapital',
    invoice_financing: 'financingTypeInvoiceFinancing',
    trade_finance: 'financingTypeTradeFinance',
    term_loan: 'financingTypeTermLoan',
    overdraft: 'financingTypeOverdraftFacility',
};

const LENDER_TYPE_ICON: Record<LenderType, IconName> = {
    bank: 'credit-card',
    fintech: 'zap',
    dfi: 'globe',
    microfinance: 'users',
};

const LENDER_TYPE_LABEL: Record<LenderType, string> = {
    bank: 'Bank',
    fintech: 'Fintech Lender',
    dfi: 'Development Finance Institution',
    microfinance: 'Microfinance Bank',
};

// ─── "Find Financing" categories (entry step) ───────────────────────────────
// SME-facing browsing categories, deliberately broader than
// FinancingProductType (the schema's financing-mechanism enum) -- these are
// how a business owner actually thinks about their need ("I'm buying
// equipment", "I need working capital"), not how a lender's product is
// structured internally. Most map cleanly onto one or two product types;
// a handful (marked `specialized`) don't have a dedicated product type or
// eligibility signal in the schema yet -- picking one of those still works,
// it just shows the closest general-purpose listings with an honest note
// rather than pretending there's a differentiated result set. An empty
// `productTypes` array means "no type filter" (Women & Youth Business cuts
// across every financing type, not one particular structure).
interface FinancingCategory {
    id: string;
    // Kept as plain English -- used to build the "specialized" disclosure
    // sentence below (an explanatory paragraph with the category name
    // embedded mid-sentence, left untranslated; see that render site's
    // comment). `labelKey` is the translated chrome display used for the
    // category tile and the results-screen title.
    label: string;
    labelKey: TranslationKey;
    icon: IconName;
    productTypes: FinancingProductType[];
    specialized?: boolean;
}

const CATEGORIES: FinancingCategory[] = [
    { id: 'working_capital',      label: 'Working Capital',        labelKey: 'financingTypeWorkingCapital',              icon: 'repeat',        productTypes: ['working_capital'] },
    { id: 'asset_equipment',      label: 'Asset & Equipment',      labelKey: 'financingCategoryAssetEquipmentLabel',     icon: 'tool',          productTypes: ['asset_financing'] },
    { id: 'invoice_finance',      label: 'Invoice Finance',        labelKey: 'financingCategoryInvoiceFinanceLabel',     icon: 'file-text',     productTypes: ['invoice_financing'] },
    { id: 'trade_export',         label: 'Trade & Export',         labelKey: 'financingCategoryTradeExportLabel',        icon: 'globe',         productTypes: ['trade_finance'] },
    { id: 'agriculture',          label: 'Agriculture',            labelKey: 'financingCategoryAgricultureLabel',        icon: 'package',       productTypes: ['working_capital', 'asset_financing'], specialized: true },
    { id: 'manufacturing',        label: 'Manufacturing',          labelKey: 'financingIndustryManufacturingLabel',      icon: 'settings',      productTypes: ['asset_financing', 'working_capital', 'term_loan'] },
    { id: 'expansion',            label: 'Expansion',              labelKey: 'financingCategoryExpansionLabel',          icon: 'trending-up',   productTypes: ['term_loan', 'working_capital'] },
    { id: 'energy_solar',         label: 'Energy & Solar',         labelKey: 'financingCategoryEnergySolarLabel',        icon: 'sun',           productTypes: ['asset_financing', 'term_loan'], specialized: true },
    { id: 'purchase_order',       label: 'Purchase Order',         labelKey: 'financingCategoryPurchaseOrderLabel',      icon: 'shopping-cart', productTypes: ['trade_finance', 'invoice_financing'], specialized: true },
    { id: 'women_youth',          label: 'Women & Youth Business', labelKey: 'financingCategoryWomenYouthBusinessLabel', icon: 'users',         productTypes: [], specialized: true },
    { id: 'startup_innovation',   label: 'Startup / Innovation',   labelKey: 'financingCategoryStartupInnovationLabel',  icon: 'zap',           productTypes: ['term_loan', 'working_capital'], specialized: true },
    { id: 'green_climate',        label: 'Green / Climate Finance', labelKey: 'financingCategoryGreenClimateFinanceLabel', icon: 'wind',           productTypes: ['asset_financing', 'term_loan'], specialized: true },
    // "Refinancing existing debt" and "emergency liquidity" are real
    // reasons a business needs capital that don't fit any category above
    // (those are mostly industry verticals or a specific asset/structure) --
    // added so "why do you need this money" has an honest answer for both.
    { id: 'refinancing',          label: 'Refinancing',            labelKey: 'financingCategoryRefinancingLabel',        icon: 'refresh-cw',    productTypes: CAPITAL_PURPOSE_PRODUCT_TYPES.refinancing },
    { id: 'emergency_liquidity',  label: 'Emergency Liquidity',     labelKey: 'financingCategoryEmergencyLiquidityLabel', icon: 'alert-circle',  productTypes: CAPITAL_PURPOSE_PRODUCT_TYPES.emergency },
];

function fmtAmt(currency: string, n: number): string {
    const abs = Math.abs(n);
    if (abs >= 1_000_000) return `${currency}${(n / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `${currency}${(n / 1_000).toFixed(0)}K`;
    return formatCurrency(n, currency);
}

// Reuses computeLoanOffer (loanOfferComparison.ts) -- never a second,
// independently-tuned cost formula. Only shown once a lender has actually
// entered an arrangement fee (arrangementFeePct !== undefined); a product
// with no fee entered shows nothing here rather than implying a 0% fee.
// The rate is this business's personalized estimate within the lender's
// published range (rateEstimate.ts), not a flat midpoint -- a "strong fit"
// business and a "barely eligible" one now see different illustrative
// costs for the same listing, matching how real underwriting actually
// prices risk. Nothing is shown for a not_eligible verdict (estimate is
// null): there's no sense illustrating a cost for financing this business
// doesn't currently qualify for. The principal is the business's own
// requested amount where given -- otherwise the midpoint of the product's
// amount range -- so this stays an illustrative estimate, not a quote for
// a specific deal.
function buildIndicativeCost(result: FinancingFitResult, requestedAmount: number | undefined, currency: string) {
    const { product } = result;
    if (product.arrangementFeePct === undefined) return null;
    const estimate = estimateQuotedRate(product, result);
    if (!estimate) return null;
    const principal = requestedAmount && requestedAmount > 0 ? requestedAmount : (product.minAmount + product.maxAmount) / 2;
    const termMonths = Math.round((product.minTermMonths + product.maxTermMonths) / 2) || 12;
    const offer = computeLoanOffer({
        label: product.productName,
        principal,
        termMonths,
        benchmarkRatePct: 0,
        marginPct: estimate.estimatedRatePct,
        arrangementFeePct: product.arrangementFeePct,
    });
    return { ...offer, principal, termMonths, estimate };
}

function CriterionRow({ label, status, businessValue, required, note, language }: { label: string; status: 'met' | 'unmet' | 'unknown'; businessValue: string; required: string; note?: string; language: Language }) {
    const iconName = status === 'met' ? 'check' : status === 'unmet' ? 'alert-triangle' : 'help-circle';
    const color = status === 'met' ? Colors.income : status === 'unmet' ? Colors.expense : Colors.textMuted;
    return (
        <View style={s.criterionRow}>
            <View style={s.criterionIcon}>
                <Icon name={iconName} size={14} color={color} />
            </View>
            <View style={{ flex: 1 }}>
                <Text style={s.criterionLabel}>{label}</Text>
                <Text style={s.criterionDetail}>
                    {t(language, 'financingMarketplaceYouLabel')} <Text style={{ fontWeight: '700', color: Colors.textPrimary }}>{businessValue}</Text>  ·  {t(language, 'financingMarketplaceNeedsLabel')} {required}
                </Text>
                {note && <Text style={s.criterionNote}>{note}</Text>}
            </View>
        </View>
    );
}

function ProductCard({ result, currency, requestedAmount, expanded, onToggle, language }: { result: FinancingFitResult; currency: string; requestedAmount: number | undefined; expanded: boolean; onToggle: () => void; language: Language }) {
    const { product } = result;
    const verdict = VERDICT_STYLE[result.verdict];
    const indicativeCost = useMemo(() => buildIndicativeCost(result, requestedAmount, currency), [result, requestedAmount, currency]);
    return (
        <ExpandableCard
            expanded={expanded}
            onToggle={onToggle}
            accentColor={verdict.color}
            expandedHint={t(language, 'financingMarketplaceExpandedHint')}
            collapsedHint={t(language, 'financingMarketplaceCollapsedHint')}
            header={
                <>
                    <View style={s.productHeader}>
                        <View style={s.productHeaderLeft}>
                            <Icon name={LENDER_TYPE_ICON[product.lenderType]} size={16} color={Colors.textMuted} />
                            <View style={{ marginLeft: 8, flex: 1 }}>
                                <Text style={s.productName}>{product.productName}</Text>
                                <Text style={s.productLender}>{product.lenderName} · {t(language, PRODUCT_TYPE_LABEL[product.productType])}</Text>
                            </View>
                        </View>
                        <View style={[s.fitBadge, { backgroundColor: verdict.color + '22' }]}>
                            <Text style={[s.fitBadgeScore, { color: verdict.color }]}>{result.verdict === 'not_eligible' ? '—' : `${result.fitScore}%`}</Text>
                            <Text style={[s.fitBadgeLabel, { color: verdict.color }]}>{t(language, verdict.labelKey)}</Text>
                        </View>
                    </View>

                    <Text style={s.productDesc}>{product.description}</Text>
                    <View style={s.productMetaRow}>
                        <Text style={s.productMeta}>{fmtAmt(currency, product.minAmount)}–{fmtAmt(currency, product.maxAmount)}</Text>
                        <Text style={s.productMeta}>{product.minTermMonths}–{product.maxTermMonths} mo</Text>
                        <Text style={s.productMeta}>{product.interestRateMinPct}–{product.interestRateMaxPct}% p.a.</Text>
                        {product.arrangementFeePct !== undefined && (
                            <Text style={s.productMeta}>{product.arrangementFeePct}% fee</Text>
                        )}
                    </View>
                    {indicativeCost && (
                        <>
                            <Text style={s.indicativeCostText}>
                                Estimated rate for your business: {indicativeCost.estimate.estimatedRatePct}% p.a. (of this listing's {indicativeCost.estimate.rangeMinPct}–{indicativeCost.estimate.rangeMaxPct}% range)
                            </Text>
                            <Text style={s.indicativeCostText}>
                                Illustrative total cost over {indicativeCost.termMonths}mo on {fmtAmt(currency, indicativeCost.principal)}
                                {requestedAmount ? '' : ' (midpoint of amount range)'}: {fmtAmt(currency, indicativeCost.totalCost)} (interest + fee). {indicativeCost.estimate.note}
                            </Text>
                        </>
                    )}
                </>
            }
        >
            <Text style={s.criteriaTitle}>{t(language, 'financingMarketplaceWhyFitScoreTitle')}</Text>
            {result.criteria.map((c, i) => <CriterionRow key={i} {...c} language={language} />)}
            {result.improvementTips.length > 0 && (
                <View style={s.improveBox}>
                    <Text style={s.improveTitle}>{t(language, 'financingMarketplaceWhatWouldCloseGapTitle')}</Text>
                    {result.improvementTips.map((tip, i) => <Text key={i} style={s.improveTip}>• {tip}</Text>)}
                    <Text style={s.improveFootnote}>{t(language, 'financingMarketplaceImproveFootnote')}</Text>
                </View>
            )}
            {result.verdict === 'not_eligible' && (
                <Text style={s.notEligibleNote}>
                    Current income doesn't fully cover existing debt obligations — build repayment headroom before taking on more, regardless of this product's individual criteria.
                </Text>
            )}
            {result.economicNote && (
                <View style={s.economicBox}>
                    <Text style={s.economicTitle}>{'📊 '}{t(language, 'financingMarketplaceWorthWeighingTitle')}</Text>
                    <Text style={s.economicNoteText}>{result.economicNote}</Text>
                </View>
            )}
        </ExpandableCard>
    );
}

// One factor's fill bar in the "What lenders would see" breakdown -- owns
// its own Animated.Value so it grows in independently, matching the motion
// language used for the equivalent factor bars on Credit-Worthiness.
function FactorBar({ pct, color }: { pct: number; color: string }) {
    const anim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        Animated.timing(anim, {
            toValue: Math.min(Math.max(pct, 0), 100),
            duration: 500,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
        }).start();
    }, [pct]);
    return (
        <View style={s.factorRowTrack}>
            <Animated.View style={[s.factorRowFill, {
                backgroundColor: color,
                width: anim.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
            }]} />
        </View>
    );
}

export default function FinancingMarketplaceScreen() {
    const { user, finance, transactions, loans, inventory, invoices, assets, settings, navigate, navParams, readinessHistory, userRole, language } = useApp();
    const { currency } = settings;
    const [amountText, setAmountText] = useState('');
    const [expandedId, setExpandedId] = useState<string | null>(null);

    // ─── Find Financing entry step ──────────────────────────────────────────
    // Starts at the category picker every visit rather than remembering the
    // last choice -- "what are you financing?" is meant to be asked fresh
    // each time, and "Browse all financing options" is one tap away for
    // anyone who'd rather skip straight to the full ranked list.
    const [screenStep, setScreenStep] = useState<'categories' | 'results'>('categories');
    const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
    const selectedCategory = CATEGORIES.find(c => c.id === selectedCategoryId) ?? null;

    // A caller (e.g. Reports' Asset Replacement Forecast card) can jump
    // straight to a sized, categorized result instead of the "what are you
    // financing?" picker -- the same one-time-consumed prefill pattern
    // MacroAssumptionsScreen uses, so re-rendering this screen doesn't
    // re-trigger it and stomp on manual edits the user makes afterward.
    const consumedPrefill = useRef(false);
    useEffect(() => {
        if (consumedPrefill.current || !navParams?.prefill) return;
        consumedPrefill.current = true;
        const { category, amount } = navParams.prefill as { category?: string; amount?: number };
        if (category && CATEGORIES.some(c => c.id === category)) setSelectedCategoryId(category);
        if (typeof amount === 'number' && amount > 0) setAmountText(String(Math.round(amount)));
        setScreenStep('results');
    }, [navParams]);

    const risk: RiskScore = useMemo(() => computeRiskScore(finance, loans, transactions, inventory), [finance, loans, transactions, inventory]);
    const dscr = useMemo(() => computeDSCR(transactions, loans), [transactions, loans]);
    // A prospective listing has no facility-specific covenant yet (this is
    // what finances a loan, not an existing one) -- DSCR_THRESHOLDS.healthy
    // (1.25x) stands in as the generic "lenders typically look for" floor
    // fiveCsOfCredit.ts already cites for exactly this no-specific-covenant
    // case, used here only to drive computeMacroAdjustedDscrStressTest's
    // severity read, not shown to the business as if it were a real term.
    const macroDscrStress = useMemo(
        () => computeMacroAdjustedDscrStressTest(transactions, loans, DSCR_THRESHOLDS.healthy, settings.macroAssumptions ?? []),
        [transactions, loans, settings.macroAssumptions],
    );
    // The single biggest lever for the "Be Visible to Lenders" nudge below --
    // lowest-scoring factor, not just the first 'danger' one, so it always
    // points at the thing most worth fixing first.
    const weakestFactor = useMemo(
        () => risk.factors.length > 0 ? [...risk.factors].sort((a, b) => a.score - b.score)[0] : null,
        [risk.factors],
    );

    const requestedAmount = useMemo(() => {
        const n = parseFloat(amountText.replace(/[^0-9.]/g, ''));
        return isNaN(n) || n <= 0 ? undefined : n;
    }, [amountText]);

    const fitInput = useMemo(
        () => buildFinancingFitInput(transactions, loans, settings, user, requestedAmount),
        [transactions, loans, settings, user, requestedAmount],
    );

    // Right-sizing: what the business could realistically support, computed
    // the same way Credit-Worthiness's Estimated Lending Capacity is, so a
    // requested amount is checked against actual repayment capacity -- not
    // just whether some lender's range happens to cover it. A marketplace
    // has no incentive to volunteer this; Quad360 does.
    const dataQuality = useMemo(() => computeDataQuality(transactions, settings.industry), [transactions, settings.industry]);
    const inventoryValue = useMemo(() => computeInventoryValue(inventory), [inventory]);
    // Reweighted toward debt-service coverage and liquidity -- what actually
    // predicts repayment ability -- rather than the general risk score,
    // same as Credit-Worthiness's own Estimated Lending Capacity.
    const financingReadiness = useMemo(() => computeFinancingReadinessScore(risk.factors), [risk.factors]);
    const lendingCapacity = useMemo(() => computeLendingCapacityEstimate({
        overallCreditScore: financingReadiness.score,
        avgMonthlyRevenue: fitInput.avgMonthlyRevenue,
        dscr: dscr.dscr,
        hasReliableData: dataQuality.confidence !== 'none' && dataQuality.confidence !== 'limited',
        inventoryValue,
    }), [financingReadiness.score, fitInput.avgMonthlyRevenue, dscr.dscr, dataQuality.confidence, inventoryValue]);

    // What the ask actually compares to -- a specific suggested amount when
    // the request exceeds sustainable capacity, not just a warning that it
    // does. See capitalNeedAssessment.ts.
    const capitalNeed = useMemo(
        () => assessCapitalNeed(requestedAmount, lendingCapacity.minAmount, lendingCapacity.maxAmount, currency),
        [requestedAmount, lendingCapacity.minAmount, lendingCapacity.maxAmount, currency],
    );

    // Why does the ask exceed capacity, not just that it does -- see
    // fundingGapDiagnosis.ts. Only worth computing once there's an actual
    // requested amount to measure a gap against. The operating buffer is a
    // near-term (30-day) running-cost figure from the same dailyBurn engine
    // Margin Watch's Discretionary Cash already uses -- so the gap reflects
    // "enough to cover this AND keep operating," not just the bare ask.
    const operatingBuffer = useMemo(
        () => computeCashRunway(transactions, finance.cashBalance, latestTransactionDate(transactions) ?? new Date()).dailyBurn * 30,
        [transactions, finance.cashBalance],
    );
    const gapDiagnosis = useMemo(
        () => requestedAmount !== undefined
            ? computeFundingGapDiagnosis(transactions, invoices, inventory, finance.cashBalance, requestedAmount, operatingBuffer, currency)
            : null,
        [requestedAmount, transactions, invoices, inventory, finance.cashBalance, operatingBuffer, currency],
    );

    // A single-point score tells a lender nothing about direction -- this is
    // the same trend Credit-Worthiness shows in full, condensed to one line
    // for the context lenders actually care about: is this business getting
    // more or less financeable.
    const readinessDelta = useMemo(() => computeReadinessDelta(readinessHistory), [readinessHistory]);

    // "I'm not sure what kind of financing I need" -- computed unconditionally
    // (not gated behind a button tap) so the categories screen can lead with
    // it rather than making the owner dig for it. Always resolves to at
    // least one recommendation (see financingRecommendation.ts's Working
    // Capital fallback), so this is never an empty state.
    const recommendations = useMemo(
        () => recommendFinancingTypes({ fitInput, invoices, assets, readinessTrend: readinessDelta?.trend ?? null, transactions, inventory }, currency),
        [fitInput, invoices, assets, readinessDelta, currency, transactions, inventory],
    );

    // "Your business currently demonstrates X, but Y has increased" -- then
    // "you may be better suited to A than B" -- see
    // buildFinancingProfileNarrative's own doc comment for why this is
    // assembled from real signals (Cash Flow Health + the recommendations
    // above + revenue volatility) rather than a bare "you qualify for ₦Xm".
    const cashFlowHealth = useMemo(
        () => computeCashFlowHealth(transactions, assets, inventory, currency, loans),
        [transactions, assets, inventory, currency, loans],
    );
    const revenueVolatility = useMemo(
        () => buildFinancialBehaviour(transactions, loans, analyzeTrend(transactions)).revenueVolatility,
        [transactions, loans],
    );
    const financingProfileNarrative = useMemo(
        () => buildFinancingProfileNarrative(cashFlowHealth, recommendations, revenueVolatility),
        [cashFlowHealth, recommendations, revenueVolatility],
    );

    // Real, admin-managed listings replace the illustrative sample list the
    // moment there's at least one -- this is the switch from "demo" to a
    // genuine marketplace. Falls back to the sample list on any failure
    // (offline, table not yet created) rather than showing a blank screen.
    const [liveProducts, setLiveProducts] = useState<FinancingProduct[] | null>(null);
    useEffect(() => {
        let cancelled = false;
        loadActiveFinancingProducts().then(products => {
            if (!cancelled) setLiveProducts(products);
        });
        return () => { cancelled = true; };
    }, []);
    const usingLiveProducts = !!liveProducts && liveProducts.length > 0;
    const productSource = usingLiveProducts ? liveProducts! : SAMPLE_FINANCING_PRODUCTS;

    // Ranked against every listing regardless of category -- used only to
    // suggest which types to publish visibility for below (Be Visible to
    // Lenders shouldn't be narrowed by whatever category the owner happened
    // to browse in on this visit).
    const allResults = useMemo(
        () => rankFinancingProducts(productSource, fitInput, currency),
        [productSource, fitInput, currency],
    );

    // Category-filtered listings for the results step. An empty
    // productTypes array (Women & Youth Business) means no filter at all.
    // If a category's mapped types happen to match nothing in the current
    // listing set, fall back to the full list rather than showing "0
    // results" -- categoryHadNoDirectMatches drives the honest disclosure
    // instead.
    const categoryProducts = useMemo(() => {
        if (!selectedCategory || selectedCategory.productTypes.length === 0) return productSource;
        const filtered = productSource.filter(p => selectedCategory.productTypes.includes(p.productType));
        return filtered.length > 0 ? filtered : productSource;
    }, [selectedCategory, productSource]);

    const categoryHadNoDirectMatches = !!selectedCategory
        && selectedCategory.productTypes.length > 0
        && !productSource.some(p => selectedCategory.productTypes.includes(p.productType));

    const results = useMemo(
        () => rankFinancingProducts(categoryProducts, fitInput, currency),
        [categoryProducts, fitInput, currency],
    );
    const topMatch = results[0];

    // ─── Be Visible to Lenders (Phase 1 of the Lender Auth &
    // Financing-Visibility Flow) ──────────────────────────────────────────
    // Publishing is owner-only -- see financingPipeline.ts's header note on
    // why it keys rows off the signed-in session directly rather than the
    // shared-workspace owner id every other per-business table uses.
    const canPublishToLenders = computeCanPublishToLenders(userRole);

    const revenueBand = useMemo(() => bandRevenue(fitInput.annualRevenue, currency), [fitInput.annualRevenue, currency]);

    const [pipelineListings, setPipelineListings] = useState<PipelineListing[]>([]);
    const [selectedTypes, setSelectedTypes] = useState<Set<FinancingProductType>>(new Set());
    const [purposeText, setPurposeText] = useState('');
    const [publishing, setPublishing] = useState(false);
    const [publishMsg, setPublishMsg] = useState<string | null>(null);

    const refreshListings = () => {
        loadMyPipelineListings().then(setPipelineListings).catch(() => {});
    };
    useEffect(() => {
        if (canPublishToLenders) refreshListings();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [canPublishToLenders]);

    // Default the picker to whichever types this business currently has a
    // real (strong/moderate) fit for, rather than an empty selection --
    // matches the "capital suitability" idea directly: don't ask the owner
    // to guess which financing type fits their situation, suggest it.
    useEffect(() => {
        const suggested = new Set<FinancingProductType>();
        for (const r of allResults) {
            if (r.verdict === 'strong' || r.verdict === 'moderate') suggested.add(r.product.productType);
        }
        setSelectedTypes(suggested);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [productSource]);

    const activeListingTypes = new Set(pipelineListings.filter(l => l.status !== 'inactive').map(l => l.financingType));

    const handlePublish = async () => {
        setPublishing(true);
        setPublishMsg(null);
        try {
            const types = Array.from(selectedTypes);
            if (types.length === 0) {
                setPublishMsg(t(language, 'financingMarketplaceSelectTypeFirstMsg'));
                return;
            }
            let failed = 0;
            for (const financingType of types) {
                const res = await publishPipelineListing({
                    financingType,
                    grade: risk.grade,
                    band: risk.band,
                    score: risk.score,
                    dscr: dscr.dscr,
                    dscrStatus: dscr.status,
                    sector: INDUSTRY_LABEL[settings.industry ?? 'general'],
                    revenueBand,
                    requestedAmount,
                    purpose: purposeText.trim() || undefined,
                    projectedDscr: macroDscrStress.available ? macroDscrStress.projectedDSCR : undefined,
                    projectedDscrHorizonMonths: macroDscrStress.available ? macroDscrStress.horizonMonths : undefined,
                });
                if (!res.ok) failed++;
            }
            setPublishMsg(failed === 0
                ? `You're now visible to lenders for ${types.length} financing type${types.length > 1 ? 's' : ''}.`
                : `${types.length - failed} of ${types.length} published — the rest failed, try again.`);
            refreshListings();
        } finally {
            setPublishing(false);
        }
    };

    const handleRevoke = async (id: string) => {
        await revokePipelineListing(id);
        refreshListings();
    };

    const READY_BAND: Record<RiskScore['band'], { labelKey: TranslationKey; color: string }> = {
        Excellent: { labelKey: 'financingReadyBandExcellentLabel', color: Colors.income },
        Strong: { labelKey: 'financingReadyBandStrongLabel', color: '#10b981' },
        Moderate: { labelKey: 'financingReadyBandModerateLabel', color: Colors.warning },
        Weak: { labelKey: 'financingReadyBandWeakLabel', color: '#fb923c' },
        Critical: { labelKey: 'financingReadyBandCriticalLabel', color: Colors.expense },
    };
    const readyStyle = READY_BAND[risk.band];

    // ── Step 1: "Find Financing" — what are you financing? ──────────────────
    if (screenStep === 'categories') {
        return (
            <SafeAreaView style={s.safe}>
                <Header />
                <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                    <TouchableOpacity onPress={() => navigate('dashboard')}>
                        <Text style={{ color: Colors.primary, fontSize: 14, marginBottom: 12 }}>{t(language, 'backToDashboardArrow')}</Text>
                    </TouchableOpacity>

                    <Text style={s.title}>{'🤝 '}{t(language, 'financingMarketplaceFindFinancingTitle')}</Text>
                    <Text style={s.subtitle}>{t(language, 'financingMarketplaceWhatFinancingSubtitle')}</Text>

                    {recommendations.length > 0 && (
                        <View style={s.recommendBox}>
                            <Text style={s.recommendTitle}>{t(language, 'financingMarketplaceRecommendTitle')}</Text>
                            {!!financingProfileNarrative && (
                                <Text style={s.profileNarrative}>{financingProfileNarrative}</Text>
                            )}
                            {recommendations.map(r => (
                                <TouchableOpacity
                                    key={r.productType}
                                    style={s.recommendCard}
                                    onPress={() => { setSelectedCategoryId(RECOMMENDATION_CATEGORY[r.productType]); setScreenStep('results'); }}
                                >
                                    <View style={s.recommendCardHeader}>
                                        <Text style={s.recommendCardLabel}>{r.label}</Text>
                                        <View style={[s.recommendConfidenceBadge, r.confidence === 'strong' && s.recommendConfidenceStrong]}>
                                            <Text style={[s.recommendConfidenceText, r.confidence === 'strong' && s.recommendConfidenceTextStrong]}>
                                                {r.confidence === 'strong' ? t(language, 'financingMarketplaceStrongMatchLabel') : t(language, 'financingMarketplaceWorthALookLabel')}
                                            </Text>
                                        </View>
                                    </View>
                                    {r.reasons.map((reason, i) => (
                                        <Text key={i} style={s.recommendReason}>{reason}</Text>
                                    ))}
                                </TouchableOpacity>
                            ))}
                        </View>
                    )}

                    <Text style={s.orBrowseLabel}>{t(language, 'financingMarketplaceOrBrowseCategoryLabel')}</Text>
                    <View style={s.categoryGrid}>
                        {CATEGORIES.map(cat => (
                            <TouchableOpacity
                                key={cat.id}
                                style={s.categoryCard}
                                onPress={() => { setSelectedCategoryId(cat.id); setScreenStep('results'); }}
                            >
                                <Icon name={cat.icon} size={20} color={Colors.primary} />
                                <Text style={s.categoryLabel}>{t(language, cat.labelKey)}</Text>
                            </TouchableOpacity>
                        ))}
                    </View>

                    <TouchableOpacity
                        style={s.browseAllBtn}
                        onPress={() => { setSelectedCategoryId(null); setScreenStep('results'); }}
                    >
                        <Text style={s.browseAllText}>{t(language, 'financingMarketplaceBrowseAllBtn')}</Text>
                    </TouchableOpacity>
                </ScrollView>
                <FooterNav />
            </SafeAreaView>
        );
    }

    // ── Step 2: assessment + ranked matches ──────────────────────────────────
    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <TouchableOpacity onPress={() => setScreenStep('categories')}>
                    <Text style={{ color: Colors.primary, fontSize: 14, marginBottom: 12 }}>{t(language, 'financingMarketplaceBackToCategoriesArrow')}</Text>
                </TouchableOpacity>

                <Text style={s.title}>{'🤝 '}{selectedCategory ? t(language, selectedCategory.labelKey) : t(language, 'financingMarketplaceAllOptionsTitle')}</Text>
                <Text style={s.subtitle}>
                    {t(language, 'financingMarketplaceAssessmentIntroSubtitle')}
                </Text>

                <View style={s.disclosureBox}>
                    <Text style={s.disclosureText}>
                        {usingLiveProducts
                            ? `These are real financing products published by Quad360's lending partners. Fit scores are estimates based on each lender's published criteria and your recorded data — ${LENDING_DECISION_DISCLAIMER}`
                            : `Sample marketplace — Quad360 doesn't have live lending partners yet. These are illustrative example listings that show how the fit-matching engine works once real lenders are onboarded. Fit scores are estimates based on published criteria and your recorded data — ${LENDING_DECISION_DISCLAIMER} No lender here is a real, currently-applyable offer.`}
                    </Text>
                </View>

                {selectedCategory?.specialized && (
                    <View style={s.specializedBox}>
                        <Text style={s.specializedText}>
                            {categoryHadNoDirectMatches
                                ? `Quad360 doesn't yet have lenders with dedicated ${selectedCategory.label.toLowerCase()} criteria — showing the closest general-purpose financing options below instead.`
                                : `Quad360 doesn't yet track ${selectedCategory.label.toLowerCase()}-specific eligibility (like targeted eligibility criteria) — the listings below are the closest general-purpose match, not a differentiated ${selectedCategory.label.toLowerCase()} product set.`}
                        </Text>
                    </View>
                )}

                <View style={s.assessmentBox}>
                    <Text style={s.assessmentTitle}>{t(language, 'financingMarketplaceAssessmentTitle')}</Text>

                    <Text style={s.amountLabel}>{t(language, 'financingMarketplaceAmountLabel')} (optional, {currency})</Text>
                    <TextInput
                        style={s.amountInput}
                        keyboardType="numeric"
                        placeholder={`e.g. ${currency}5,000,000`}
                        placeholderTextColor={Colors.textMuted}
                        value={amountText}
                        onChangeText={setAmountText}
                    />
                    <Text style={s.amountHint}>Narrows the fit score to also check whether each lender's amount range covers what you're asking for.</Text>

                    <Text style={[s.amountLabel, { marginTop: 14 }]}>{t(language, 'financingMarketplacePurposeLabel')}</Text>
                    <TextInput
                        style={s.purposeInput}
                        placeholder="e.g. Stock replenishment ahead of festive season"
                        placeholderTextColor={Colors.textMuted}
                        value={purposeText}
                        onChangeText={setPurposeText}
                    />
                    {(selectedCategoryId === 'asset_equipment' || selectedCategoryId === 'expansion') && requestedAmount !== undefined && (
                        <NextStepLink
                            text={t(language, 'financingMarketplaceAffordabilityCheckLink')}
                            onPress={() => navigate('analysis', {
                                tab: 'decide',
                                decideFocusTool: 'hireExpand',
                                hireExpandPrefill: { amount: requestedAmount },
                            })}
                        />
                    )}

                    <View style={s.assessmentDivider} />

                    <View style={s.assessmentRow}>
                        <Text style={s.assessmentLabel}>{t(language, 'financingMarketplaceRequestedLabel')}</Text>
                        <Text style={s.assessmentValue}>{requestedAmount !== undefined ? fmtAmt(currency, requestedAmount) : t(language, 'financingMarketplaceNotSpecifiedLabel')}</Text>
                    </View>
                    <View style={s.assessmentRow}>
                        <Text style={s.assessmentLabel}>{t(language, 'financingMarketplaceSustainableCapacityLabel')}</Text>
                        <Text style={s.assessmentValue}>
                            {lendingCapacity.maxAmount > 0
                                ? `${fmtAmt(currency, lendingCapacity.minAmount)}–${fmtAmt(currency, lendingCapacity.maxAmount)}`
                                : t(language, 'financingMarketplaceNotEnoughHistoryLabel')}
                        </Text>
                    </View>
                    <View style={s.assessmentRow}>
                        <Text style={s.assessmentLabel}>{t(language, 'financingMarketplacePurposeValueLabel')}</Text>
                        <Text style={s.assessmentValue}>{purposeText.trim() || '—'}</Text>
                    </View>
                    <View style={s.assessmentRow}>
                        <Text style={s.assessmentLabel}>{t(language, 'financingMarketplaceRecommendedStructureLabel')}</Text>
                        <Text style={s.assessmentValue}>{topMatch ? t(language, PRODUCT_TYPE_LABEL[topMatch.product.productType]) : '—'}</Text>
                    </View>
                    <View style={s.assessmentRow}>
                        <Text style={s.assessmentLabel}>{t(language, 'financingMarketplaceReadinessLabel')}</Text>
                        <Text style={[s.assessmentValue, { color: readyStyle.color }]}>{Math.round(risk.score)}% · {t(language, readyStyle.labelKey)}</Text>
                    </View>
                    {dscr.dscr < 1 && (
                        <Text style={s.assessmentWarn}>
                            {t(language, 'financingMarketplaceDscrBelowOneWarning')}
                        </Text>
                    )}
                    {capitalNeed.withinCapacity === false && (
                        <>
                            <Text style={s.assessmentWarn}>{capitalNeed.message}</Text>
                            {gapDiagnosis?.available && gapDiagnosis.primaryCause && (
                                <View style={s.gapCauseBox}>
                                    <Text style={s.gapCauseTitle}>
                                        {t(language, 'financingMarketplaceLikelyDriverPrefix')} {gapDiagnosis.primaryCause.label}
                                        {gapDiagnosis.recurring ? ` ${t(language, 'financingMarketplaceRecurringSuffix')}` : ''}
                                    </Text>
                                    <Text style={s.gapCauseDetail}>{gapDiagnosis.primaryCause.detail}</Text>
                                </View>
                            )}
                        </>
                    )}
                    {readinessDelta && readinessDelta.trend !== 'stable' && (
                        <Text style={[s.readinessTrend, { color: readinessDelta.trend === 'improving' ? Colors.income : Colors.expense }]}>
                            {readinessDelta.trend === 'improving' ? `↑ Improved from ${readinessDelta.fromScore} over ${readinessDelta.periodLabel}` : `↓ Down from ${readinessDelta.fromScore} over ${readinessDelta.periodLabel}`}
                        </Text>
                    )}
                    <TouchableOpacity onPress={() => navigate('credit-worthiness')}>
                        <Text style={s.capacityNoteLink}>{t(language, 'financingMarketplaceCreditWorthinessLink')}</Text>
                    </TouchableOpacity>
                </View>

                {topMatch && (
                    <View style={s.beforeApplyingBox}>
                        <Text style={s.beforeApplyingTitle}>{t(language, 'financingMarketplaceBeforeApplyingTitle')}</Text>
                        <Text style={s.beforeApplyingSubtitle}>{t(language, 'financingMarketplaceAgainstStrongestMatchPrefix')} {topMatch.product.lenderName}, {topMatch.product.productName}</Text>
                        {topMatch.criteria.map((c, i) => (
                            <View key={i} style={s.beforeApplyingRow}>
                                <View style={s.beforeApplyingIcon}>
                                    <Icon
                                        name={c.status === 'met' ? 'check' : c.status === 'unmet' ? 'alert-triangle' : 'help-circle'}
                                        size={14}
                                        color={c.status === 'met' ? Colors.income : c.status === 'unmet' ? Colors.warning : Colors.textMuted}
                                    />
                                </View>
                                <Text style={s.beforeApplyingLabel}>
                                    {c.label}
                                    {c.status !== 'met' ? ` — you: ${c.businessValue}, needs: ${c.required}` : ''}
                                </Text>
                            </View>
                        ))}
                    </View>
                )}

                <Text style={s.sectionTitle}>{t(language, 'financingMarketplaceStrongestMatchesTitle')}</Text>

                {/* There's no live "Apply" submission anywhere in this
                    marketplace yet -- it's comparison-only -- so this can't
                    be a real "you already applied elsewhere" gate keyed off
                    actual application records. What IS true
                    regardless: a business about to approach several of the
                    lenders below is better served focusing on 1-2 strong
                    matches than applying broadly -- a cluster of recent
                    applications tends to raise questions with lenders rather
                    than improve odds. Shown only when there's genuinely more
                    than one lender to be tempted by. */}
                {results.length > 1 && (
                    <View style={s.multiApplyNotice}>
                        <Icon name="alert-triangle" size={14} color={Colors.warning} />
                        <Text style={s.multiApplyNoticeText}>
                            Apply selectively, not broadly. Lenders can see a cluster of recent applications elsewhere, and it tends to raise questions rather than improve your odds — focus on your top 1-2 matches below before trying more.
                        </Text>
                    </View>
                )}

                {results.map(r => (
                    <ProductCard
                        key={r.product.id}
                        result={r}
                        currency={currency}
                        requestedAmount={requestedAmount}
                        expanded={expandedId === r.product.id}
                        onToggle={() => setExpandedId(expandedId === r.product.id ? null : r.product.id)}
                        language={language}
                    />
                ))}

                {canPublishToLenders && (
                    // This was a single always-open block bundling six
                    // sub-sections (share/don't-share grid, factor
                    // breakdown, type picker, readiness nudge, publish
                    // button, active listings) -- the info-density audit
                    // flagged it as the heaviest always-open section on
                    // this screen. It's an opt-in publishing action, not
                    // something every visitor needs open by default --
                    // except an owner who already has active listings,
                    // who should see their own published status without
                    // an extra tap.
                    <Collapsible title={t(language, 'financingMarketplaceBeVisibleToLendersTitle')} forceOpen={pipelineListings.filter(l => l.status !== 'inactive').length > 0}>
                        <Text style={s.visibilitySubtitle}>
                            {t(language, 'financingMarketplaceVisibilitySubtitle')}
                        </Text>

                        <View style={s.shareGrid}>
                            <View style={s.shareCol}>
                                <Text style={s.shareColTitle}>{'✓ '}{t(language, 'financingMarketplaceSharedColumnTitle')}</Text>
                                <Text style={s.shareColItem}>{t(language, 'financingMarketplaceSharedGradeBandScore')}</Text>
                                <Text style={s.shareColItem}>{t(language, 'financingMarketplaceSharedDebtServiceCapacity')}</Text>
                                <Text style={s.shareColItem}>{t(language, 'financingMarketplaceSharedSectorRevenueRange')}</Text>
                                <Text style={s.shareColItem}>{t(language, 'financingMarketplaceSharedAmountPurpose')}</Text>
                            </View>
                            <View style={s.shareCol}>
                                <Text style={[s.shareColTitle, { color: Colors.expense }]}>{'✕ '}{t(language, 'financingMarketplaceNeverSharedColumnTitle')}</Text>
                                <Text style={s.shareColItem}>{t(language, 'financingMarketplaceNeverSharedIndividualTransaction')}</Text>
                                <Text style={s.shareColItem}>{t(language, 'financingMarketplaceNeverSharedExactRevenueCashBalance')}</Text>
                                <Text style={s.shareColItem}>{t(language, 'financingMarketplaceNeverSharedCustomerSupplierNames')}</Text>
                                <Text style={s.shareColItem}>{t(language, 'financingMarketplaceNeverSharedNotOptedIn')}</Text>
                            </View>
                        </View>

                        <View style={s.factorSummaryBox}>
                            <Text style={s.factorSummaryTitle}>{t(language, 'financingMarketplaceWhatLendersWouldSeePrefix')} {risk.grade} · {risk.band} ({Math.round(risk.score)}/100)</Text>
                            {risk.factors.map(f => (
                                <View key={f.name} style={s.factorRow}>
                                    <Text style={s.factorRowName}>{f.name}</Text>
                                    <FactorBar
                                        pct={f.score}
                                        color={f.status === 'good' ? Colors.income : f.status === 'warning' ? Colors.warning : Colors.expense}
                                    />
                                    <Text style={s.factorRowScore}>{f.score}</Text>
                                </View>
                            ))}
                            <Text style={s.revenueBandNote}>{t(language, 'financingMarketplaceRevenueShownAsPrefix')} {revenueBand} · {t(language, 'financingMarketplaceSectorPrefix')} {t(language, INDUSTRY_LABEL_KEY[settings.industry ?? 'general'])}</Text>
                        </View>

                        <ChipGroup<FinancingProductType>
                            multiple
                            label={t(language, 'financingMarketplaceWhichTypesVisibleLabel')}
                            style={{ marginBottom: 14 }}
                            options={(Object.keys(PRODUCT_TYPE_LABEL) as FinancingProductType[]).map(pt => ({
                                value: pt,
                                label: t(language, PRODUCT_TYPE_LABEL[pt]),
                                indicator: activeListingTypes.has(pt),
                            }))}
                            value={Array.from(selectedTypes)}
                            onChange={next => setSelectedTypes(new Set(next))}
                        />

                        {/* A soft nudge, never a block -- visibility stays the
                            owner's call either way (a business with messy
                            numbers may still want early visibility, same
                            reasoning the "sample marketplace" disclosure
                            above already respects). This just makes sure a
                            weak score is published on purpose, not by
                            default, by naming the single biggest lever
                            right where the decision is made. */}
                        {(risk.band === 'Weak' || risk.band === 'Critical') && weakestFactor && (
                            <View style={s.readinessNudgeBox}>
                                <Icon name="alert-triangle" size={14} color={Colors.warning} />
                                <View style={{ flex: 1 }}>
                                    <Text style={s.readinessNudgeTitle}>
                                        Your score is {risk.band.toLowerCase()} right now ({Math.round(risk.score)}/100) — lenders will see it as-is.
                                    </Text>
                                    <Text style={s.readinessNudgeText}>
                                        {t(language, 'financingMarketplaceBiggestLeverPrefix')} {weakestFactor.name}. {weakestFactor.explanation} {t(language, 'financingMarketplacePublishNowOrFixFirstText')}
                                    </Text>
                                </View>
                            </View>
                        )}

                        <TouchableOpacity style={s.publishBtn} onPress={handlePublish} disabled={publishing}>
                            <Text style={s.publishBtnText}>{publishing ? t(language, 'financingMarketplacePublishingEllipsisLabel') : t(language, 'financingMarketplacePublishToLendersBtn')}</Text>
                        </TouchableOpacity>
                        {publishMsg && <Text style={s.publishMsg}>{publishMsg}</Text>}

                        {pipelineListings.filter(l => l.status !== 'inactive').length > 0 && (
                            <View style={s.activeListingsBox}>
                                <Text style={s.activeListingsTitle}>{t(language, 'financingMarketplaceCurrentlyVisibleForTitle')}</Text>
                                {pipelineListings.filter(l => l.status !== 'inactive').map(l => (
                                    <View key={l.id} style={s.activeListingRow}>
                                        <Text style={s.activeListingType}>
                                            {t(language, PRODUCT_TYPE_LABEL[l.financingType])}
                                            {l.status === 'matched' ? ` · ${t(language, 'financingMarketplaceMatchedSuffix')}` : ''}
                                        </Text>
                                        <TouchableOpacity onPress={() => handleRevoke(l.id)}>
                                            <Text style={s.revokeLink}>{t(language, 'financingMarketplaceStopSharingLink')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                ))}
                            </View>
                        )}

                        <Text style={s.visibilityFootnote}>
                            No lending partners are live on the pipeline yet — this publishes your readiness
                            summary so it's ready the moment they are. Listings expire automatically after 90 days;
                            republish any time your numbers change.
                        </Text>
                    </Collapsible>
                )}

                <View style={s.footerNote}>
                    <Text style={s.footerNoteText}>
                        Quad360 helps you understand what financing you're realistically suited for. {LENDING_DECISION_DISCLAIMER}
                    </Text>
                </View>
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg, paddingBottom: 80, width: '100%', maxWidth: 640, alignSelf: 'center' },
    title: { fontSize: 28, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    subtitle: { fontSize: 14, color: Colors.textSecondary, marginBottom: 14, lineHeight: 19 },

    disclosureBox: { backgroundColor: Colors.warning + '15', borderRadius: Radius.sm, padding: Spacing.md, marginBottom: 18, borderWidth: 1, borderColor: Colors.warning + '40', ...Shadow.sm },
    disclosureText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },

    readinessTrend: { fontSize: 11.5, fontWeight: '700', marginTop: 6 },

    recommendBox: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: 18, borderWidth: 1, borderColor: Colors.primary + '40', ...Shadow.sm },
    recommendTitle: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary, marginBottom: Spacing.md },
    profileNarrative: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18, marginBottom: Spacing.md },
    recommendCard: { backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: Spacing.md, marginBottom: Spacing.sm },
    recommendCardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
    recommendCardLabel: { fontSize: 13.5, fontWeight: '700', color: Colors.textPrimary },
    recommendConfidenceBadge: { borderRadius: Radius.pill, paddingHorizontal: Spacing.sm, paddingVertical: 3, backgroundColor: Colors.textMuted + '22' },
    recommendConfidenceStrong: { backgroundColor: Colors.income + '22' },
    recommendConfidenceText: { fontSize: 10, fontWeight: '700', color: Colors.textMuted },
    recommendConfidenceTextStrong: { color: Colors.income },
    recommendReason: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginBottom: 3 },

    orBrowseLabel: { fontSize: 12, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 10 },
    categoryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4, marginBottom: 20 },
    categoryCard: {
        width: '47%', backgroundColor: Colors.surface, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.border,
        paddingVertical: 18, paddingHorizontal: Spacing.md, alignItems: 'center', gap: Spacing.sm, ...Shadow.sm,
    },
    categoryLabel: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, textAlign: 'center' },
    browseAllBtn: { alignItems: 'center', paddingVertical: Spacing.md, marginBottom: 20 },
    browseAllText: { fontSize: 13, fontWeight: '700', color: Colors.primary },

    specializedBox: { backgroundColor: Colors.surface, borderRadius: Radius.sm, padding: Spacing.md, marginBottom: 18, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    specializedText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, fontStyle: 'italic' },

    assessmentBox: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: 18, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    assessmentTitle: { fontSize: 16, fontWeight: '800', color: Colors.textPrimary, marginBottom: 14 },
    assessmentDivider: { height: 1, backgroundColor: Colors.border, marginTop: 14, marginBottom: 4 },
    assessmentRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: Colors.border },
    assessmentLabel: { fontSize: 12.5, color: Colors.textSecondary, flex: 1 },
    assessmentValue: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, textAlign: 'right' },
    assessmentWarn: { fontSize: 12, color: Colors.warning, marginTop: 10, lineHeight: 16 },
    gapCauseBox: { marginTop: 10, padding: 10, borderRadius: 8, backgroundColor: Colors.surfaceVariant },
    gapCauseTitle: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary },
    gapCauseDetail: { fontSize: 11.5, color: Colors.textMuted, marginTop: 3, lineHeight: 15 },

    amountLabel: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginBottom: Spacing.sm },
    amountInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary, backgroundColor: Colors.bg },
    amountHint: { fontSize: 11.5, color: Colors.textMuted, marginTop: 6, lineHeight: 16 },
    capacityNoteLink: { fontSize: 12, color: Colors.primary, marginTop: 10, fontWeight: '600' },

    beforeApplyingBox: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: 18, borderWidth: 1, borderColor: Colors.equity + '40', ...Shadow.sm },
    beforeApplyingTitle: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary, marginBottom: 2 },
    beforeApplyingSubtitle: { fontSize: 11.5, color: Colors.textMuted, marginBottom: Spacing.md },
    beforeApplyingRow: { flexDirection: 'row', marginBottom: Spacing.sm },
    beforeApplyingIcon: { width: 20, alignItems: 'center', justifyContent: 'flex-start', paddingTop: 1 },
    beforeApplyingLabel: { fontSize: 12.5, color: Colors.textSecondary, flex: 1, lineHeight: 17 },

    sectionTitle: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary, marginBottom: 10 },
    multiApplyNotice: {
        flexDirection: 'row', alignItems: 'flex-start', gap: 8,
        backgroundColor: Colors.warning + '15', borderWidth: 1, borderColor: Colors.warning + '40',
        borderRadius: Radius.md, padding: Spacing.md, marginBottom: 14, ...Shadow.sm,
    },
    multiApplyNoticeText: { flex: 1, fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },

    productHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: Spacing.sm },
    productHeaderLeft: { flexDirection: 'row', alignItems: 'flex-start', flex: 1, marginRight: Spacing.sm },
    productName: { fontSize: 14.5, fontWeight: '700', color: Colors.textPrimary },
    productLender: { fontSize: 11.5, color: Colors.textMuted, marginTop: 2 },
    fitBadge: { borderRadius: Radius.sm, paddingHorizontal: 10, paddingVertical: 6, alignItems: 'center', minWidth: 76 },
    fitBadgeScore: { fontSize: 16, fontWeight: '800' },
    fitBadgeLabel: { fontSize: 9.5, fontWeight: '700', marginTop: 1 },
    productDesc: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginBottom: Spacing.sm },
    productMetaRow: { flexDirection: 'row', gap: 14, marginBottom: 4, flexWrap: 'wrap' },
    productMeta: { fontSize: 11.5, color: Colors.textMuted, fontWeight: '600' },
    indicativeCostText: { fontSize: 11, color: Colors.textMuted, fontStyle: 'italic', lineHeight: 15, marginTop: 2 },

    criteriaTitle: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: Spacing.sm },
    criterionRow: { flexDirection: 'row', marginBottom: 9 },
    criterionIcon: { width: 20, alignItems: 'center', justifyContent: 'flex-start', paddingTop: 1 },
    criterionLabel: { fontSize: 12.5, fontWeight: '600', color: Colors.textPrimary },
    criterionDetail: { fontSize: 11.5, color: Colors.textSecondary, marginTop: 1 },
    criterionNote: { fontSize: 11, color: Colors.textMuted, fontStyle: 'italic', marginTop: 2, lineHeight: 15 },

    improveBox: { marginTop: 4, backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: 10 },
    improveTitle: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary, marginBottom: 5 },
    improveTip: { fontSize: 11.5, color: Colors.textSecondary, lineHeight: 16, marginBottom: 3 },
    improveFootnote: { fontSize: 10.5, color: Colors.textMuted, fontStyle: 'italic', marginTop: 4, lineHeight: 14 },

    notEligibleNote: { fontSize: 11.5, color: Colors.expense, marginTop: 6, lineHeight: 16 },

    economicBox: { marginTop: 10, backgroundColor: Colors.warning + '15', borderRadius: Radius.sm, padding: 10, borderWidth: 1, borderColor: Colors.warning + '40' },
    economicTitle: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4 },
    economicNoteText: { fontSize: 11.5, color: Colors.textSecondary, lineHeight: 16 },

    footerNote: { marginTop: Spacing.sm, marginBottom: 20 },
    footerNoteText: { fontSize: 11, color: Colors.textMuted, lineHeight: 16, textAlign: 'center' },

    visibilitySubtitle: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 17, marginBottom: 14 },

    shareGrid: { flexDirection: 'row', gap: Spacing.md, marginBottom: 14 },
    shareCol: { flex: 1, backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: 10 },
    shareColTitle: { fontSize: 11.5, fontWeight: '800', color: Colors.income, marginBottom: 6 },
    shareColItem: { fontSize: 11, color: Colors.textSecondary, lineHeight: 16, marginBottom: 2 },

    factorSummaryBox: { backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: Spacing.md, marginBottom: 14 },
    factorSummaryTitle: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: 10 },
    factorRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 7, gap: Spacing.sm },
    factorRowName: { fontSize: 11, color: Colors.textSecondary, width: 100 },
    factorRowTrack: { flex: 1, height: 5, borderRadius: 3, backgroundColor: Colors.border, overflow: 'hidden' },
    factorRowFill: { height: '100%', borderRadius: 3 },
    factorRowScore: { fontSize: 10.5, color: Colors.textMuted, width: 26, textAlign: 'right' },
    revenueBandNote: { fontSize: 11, color: Colors.textMuted, marginTop: 6, fontStyle: 'italic' },

    purposeInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 10, fontSize: 13, color: Colors.textPrimary, backgroundColor: Colors.bg, marginBottom: 14 },

    publishBtn: { backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingVertical: Spacing.md, alignItems: 'center' },
    publishBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
    publishMsg: { fontSize: 12, color: Colors.income, marginTop: Spacing.sm, textAlign: 'center' },

    activeListingsBox: { marginTop: 16, paddingTop: 14, borderTopWidth: 1, borderTopColor: Colors.border },
    activeListingsTitle: { fontSize: 11.5, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: Spacing.sm },
    activeListingRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
    activeListingType: { fontSize: 12.5, color: Colors.textPrimary, fontWeight: '600' },
    revokeLink: { fontSize: 12, color: Colors.expense, fontWeight: '600' },

    visibilityFootnote: { fontSize: 10.5, color: Colors.textMuted, fontStyle: 'italic', marginTop: 14, lineHeight: 15 },

    readinessNudgeBox: { flexDirection: 'row', gap: 10, backgroundColor: Colors.warning + '14', borderWidth: 1, borderColor: Colors.warning + '40', borderRadius: Radius.md, padding: Spacing.md, marginBottom: Spacing.md },
    readinessNudgeTitle: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: 3 },
    readinessNudgeText: { fontSize: 11.5, color: Colors.textSecondary, lineHeight: 16 },
});
