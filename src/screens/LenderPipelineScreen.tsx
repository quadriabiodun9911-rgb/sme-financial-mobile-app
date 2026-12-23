/**
 * The real (non-mockup) version of the Financing Pipeline concept — Phase 2
 * of the Lender Auth & Financing-Visibility Flow. Reads live, opted-in
 * listings from financing_pipeline_listings via loadPipelineListingsForLender
 * (src/utils/financingPipeline.ts), which relies entirely on that table's
 * RLS ("Active lenders can read active listings") for access control —
 * this screen applies no filtering of its own beyond what the lender picks.
 *
 * Deliberately not built on Header/FooterNav — those are SME-shaped
 * (GlobalSearch reads transactions/invoices/assets a lender never has
 * access to, the settings icon routes to SME account settings). A lender
 * session gets its own minimal top bar instead, and is routed here
 * directly after login rather than sharing a landing screen with the SME
 * dashboard — see OptimizedContexts.tsx's isLenderSession handling.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TextInput, TouchableOpacity, StyleSheet, Modal, Platform, useWindowDimensions } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Icon from '../components/ui/Icon';
import { ChipGroup } from '../components/ui/ChipGroup';
import { ExpandableCard } from '../components/ui/ExpandableCard';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { loadPipelineListingsForLender, PipelineListingFilters, describeListingFit, getDemoPipelineListings } from '../utils/financingPipeline';
import {
    loadPortfolioSharesForLender, estimateOutstandingByCurrency, LoanMonitoringShareRow, getDemoPortfolioShares,
    computeLenderExposureConcentration, computeLenderPortfolioOutcomes, countConcentrationEligibleShares, LenderConcentrationGroup,
    computePortfolioInformationQuality,
} from '../utils/loanMonitoringShare';
import { FinancingProductType, PipelineListing, FinancingProduct } from '../types';
import { PostFinancingStatus } from '../utils/postFinancingMonitor';
import { checkLenderPortfolioForWorseningRisk } from '../utils/notifications';
import { loadFinancingProductsForLenderOrg, saveFinancingProduct, deleteFinancingProduct } from '../utils/financingAdmin';
import { FinancingProductForm, emptyFinancingProduct } from '../components/FinancingProductForm';
import { showAlert, confirmAction } from '../utils/webAlert';
import { generateId } from '../utils/uuid';
import { t, TranslationKey } from '../utils/i18n';

const TIER_LABEL_KEY: Record<'strong' | 'moderate' | 'caution', TranslationKey> = {
    strong: 'lenderFitStrongLabel',
    moderate: 'lenderFitModerateLabel',
    caution: 'lenderFitCautionLabel',
};
const TIER_COLOR: Record<'strong' | 'moderate' | 'caution', string> = {
    strong: Colors.income, moderate: Colors.warning, caution: Colors.expense,
};

const TYPE_LABEL_KEY: Record<FinancingProductType, TranslationKey> = {
    working_capital: 'financingTypeWorkingCapital',
    asset_financing: 'financingTypeAssetFinancing',
    invoice_financing: 'financingTypeInvoiceFinancing',
    trade_finance: 'financingTypeTradeFinance',
    term_loan: 'financingTypeTermLoan',
    overdraft: 'financingTypeOverdraft',
};

const GRADE_COLOR: Record<string, string> = {
    A: Colors.income, B: Colors.income, C: Colors.warning, D: Colors.expense, F: Colors.expense,
};

const DSCR_LABEL_KEY: Record<string, TranslationKey> = { healthy: 'healthyLabel', warning: 'watchLabel', danger: 'weakLabel' };
const DSCR_COLOR: Record<string, string> = { healthy: Colors.income, warning: Colors.warning, danger: Colors.expense };

const STATUS_LABEL_KEY: Record<string, TranslationKey> = { active: 'lenderStatusReadyToMatch', matched: 'lenderStatusMatched' };

function fmtAmt(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
    return Math.round(n).toLocaleString();
}

export default function LenderPipelineScreen() {
    const { logout, lenderOrgName, lenderOrgId, user, isLenderDemo, exitDemo, language } = useApp();

    const [tab, setTab] = useState<'pipeline' | 'portfolio' | 'listings'>('pipeline');

    const [listings, setListings] = useState<PipelineListing[]>([]);
    const [loading, setLoading] = useState(true);
    const [expandedId, setExpandedId] = useState<string | null>(null);

    const [typeFilter, setTypeFilter] = useState<FinancingProductType | null>(null);
    const [dscrFilter, setDscrFilter] = useState<'healthy' | 'warning' | 'danger' | null>(null);
    const [minAmtText, setMinAmtText] = useState('');
    const [maxAmtText, setMaxAmtText] = useState('');

    const filters: PipelineListingFilters = useMemo(() => {
        const f: PipelineListingFilters = {};
        if (typeFilter) f.financingType = typeFilter;
        if (dscrFilter) f.dscrStatus = dscrFilter;
        const min = parseFloat(minAmtText);
        const max = parseFloat(maxAmtText);
        if (!isNaN(min)) f.minAmount = min;
        if (!isNaN(max)) f.maxAmount = max;
        return f;
    }, [typeFilter, dscrFilter, minAmtText, maxAmtText]);

    const refreshRequestId = useRef(0);
    const refresh = () => {
        if (isLenderDemo) {
            setLoading(true);
            // getDemoPipelineListings() is a static client-side array, unlike
            // loadPipelineListingsForLender() below which applies filters
            // server-side -- without this, the filter chips would visibly
            // toggle "selected" while the listings underneath never changed.
            const filtered = getDemoPipelineListings().filter(l => {
                if (filters.financingType && l.financingType !== filters.financingType) return false;
                if (filters.dscrStatus && l.dscrStatus !== filters.dscrStatus) return false;
                if (filters.minAmount !== undefined && (l.requestedAmount ?? 0) < filters.minAmount) return false;
                if (filters.maxAmount !== undefined && (l.requestedAmount ?? Infinity) > filters.maxAmount) return false;
                return true;
            });
            setListings(filtered);
            setLoading(false);
            return;
        }
        setLoading(true);
        const requestId = ++refreshRequestId.current;
        loadPipelineListingsForLender(filters)
            .then(result => {
                // Typing quickly in the min/max amount fields fires a new
                // request on every keystroke -- without this, an earlier
                // request's response arriving after a later one's would
                // silently overwrite the current (correct) filtered list
                // with a stale one.
                if (requestId !== refreshRequestId.current) return;
                setListings(result);
            })
            .finally(() => { if (requestId === refreshRequestId.current) setLoading(false); });
    };

    useEffect(() => {
        refresh();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [filters, isLenderDemo]);

    const byType = useMemo(() => {
        const map = new Map<FinancingProductType, PipelineListing[]>();
        for (const l of listings) {
            if (!map.has(l.financingType)) map.set(l.financingType, []);
            map.get(l.financingType)!.push(l);
        }
        return map;
    }, [listings]);

    // "What kinds of businesses are actually in this pipeline" — a lender
    // scanning for prospects cares about this alongside financing type;
    // sector is already on every listing, just wasn't summarized anywhere.
    const bySector = useMemo(() => {
        const map = new Map<string, number>();
        for (const l of listings) {
            const key = l.sector || 'Unspecified';
            map.set(key, (map.get(key) ?? 0) + 1);
        }
        return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
    }, [listings]);

    return (
        <SafeAreaView style={s.safe}>
            <View style={s.topbar}>
                <View style={s.brandRow}>
                    <View style={s.brandMark}><Text style={s.brandMarkText}>Q</Text></View>
                    <View>
                        <Text style={s.brandTitle}>{t(language, 'lenderPipelineBrandTitle')}</Text>
                        <Text style={s.brandSubtitle}>{lenderOrgName || t(language, 'lenderPipelineFallbackSubtitle')}</Text>
                    </View>
                </View>
                <TouchableOpacity onPress={() => logout()}>
                    <Text style={s.signOut}>{t(language, 'signOut')}</Text>
                </TouchableOpacity>
            </View>

            {isLenderDemo && (
                <View style={s.demoBanner}>
                    <View style={s.demoBannerLeft}>
                        <Icon name="eye" size={14} color="#fef3c7" />
                        <Text style={s.demoBannerText}>{t(language, 'lenderDemoModeBannerText')}</Text>
                    </View>
                    <TouchableOpacity onPress={() => exitDemo()} style={s.demoBannerBtn}>
                        <Text style={s.demoBannerBtnText}>{t(language, 'exitDemoBtn')}</Text>
                    </TouchableOpacity>
                </View>
            )}

            <View style={s.hookBanner}>
                <Text style={s.hookText}>Don't just receive SME loan applications. Understand the businesses behind them.</Text>
            </View>

            <View style={s.tabBar}>
                <TouchableOpacity style={[s.tabBtn, tab === 'pipeline' && s.tabBtnActive]} onPress={() => setTab('pipeline')}>
                    <Text style={[s.tabBtnText, tab === 'pipeline' && s.tabBtnTextActive]}>{t(language, 'lenderTabProspecting')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[s.tabBtn, tab === 'portfolio' && s.tabBtnActive]} onPress={() => setTab('portfolio')}>
                    <Text style={[s.tabBtnText, tab === 'portfolio' && s.tabBtnTextActive]}>{t(language, 'lenderTabFundedPortfolio')}</Text>
                </TouchableOpacity>
                {!isLenderDemo && (
                    <TouchableOpacity style={[s.tabBtn, tab === 'listings' && s.tabBtnActive]} onPress={() => setTab('listings')}>
                        <Text style={[s.tabBtnText, tab === 'listings' && s.tabBtnTextActive]}>{t(language, 'lenderTabMyListings')}</Text>
                    </TouchableOpacity>
                )}
            </View>

            {tab === 'portfolio' ? (
                <PortfolioTab isLenderDemo={isLenderDemo} />
            ) : tab === 'listings' ? (
                <ListingsTab lenderOrgId={lenderOrgId} createdByEmail={user?.email ?? 'unknown'} />
            ) : (
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <Text style={s.title}>{t(language, 'lenderPipelineScreenTitle')}</Text>
                <Text style={s.subtitle}>
                    Quad360 helps financial institutions discover, match, assess, and monitor SMEs using structured
                    financial intelligence — a more informed pipeline from business activity to financing, not a
                    stack of blind applications. Every field below is an aggregate readiness signal, never a raw
                    transaction, and every underwriting and credit decision remains entirely yours.
                </Text>

                {byType.size > 0 && (
                    <View style={s.summaryRow}>
                        {Array.from(byType.entries()).map(([type, items]) => (
                            <View key={type} style={s.summaryCard}>
                                <Text style={s.summaryCount}>{items.length}</Text>
                                <Text style={s.summaryLabel}>{t(language, TYPE_LABEL_KEY[type])}</Text>
                            </View>
                        ))}
                    </View>
                )}

                {bySector.length > 0 && (
                    <>
                        <Text style={s.sectorHeading}>{t(language, 'lenderSectorHeading')}</Text>
                        <View style={s.sectorRow}>
                            {bySector.map(([sector, count]) => (
                                <View key={sector} style={s.sectorChip}>
                                    <Text style={s.sectorChipText}>{sector} ({count})</Text>
                                </View>
                            ))}
                        </View>
                    </>
                )}

                <View style={s.filterBox}>
                    <ChipGroup
                        label={t(language, 'lenderFinancingTypeFilterLabel')}
                        options={[
                            { value: 'all' as const, label: t(language, 'all') },
                            ...(Object.keys(TYPE_LABEL_KEY) as FinancingProductType[]).map(ft => ({ value: ft, label: t(language, TYPE_LABEL_KEY[ft]) })),
                        ]}
                        value={typeFilter ?? 'all'}
                        onChange={v => setTypeFilter(v === 'all' || v === null ? null : v)}
                        allowDeselect={false}
                    />

                    <ChipGroup
                        label={t(language, 'lenderDscrFilterLabel')}
                        style={{ marginTop: 12 }}
                        options={[
                            { value: 'any' as const, label: t(language, 'lenderDscrAnyOption') },
                            { value: 'healthy' as const, label: t(language, DSCR_LABEL_KEY.healthy) },
                            { value: 'warning' as const, label: t(language, DSCR_LABEL_KEY.warning) },
                            { value: 'danger' as const, label: t(language, DSCR_LABEL_KEY.danger) },
                        ]}
                        value={dscrFilter ?? 'any'}
                        onChange={v => setDscrFilter(v === 'any' || v === null ? null : v)}
                        allowDeselect={false}
                    />

                    <View style={s.amountRow}>
                        <View style={{ flex: 1 }}>
                            <Text style={s.filterLabel}>{t(language, 'lenderRequestedMinLabel')}</Text>
                            <TextInput style={s.amountInput} keyboardType="numeric" placeholder="0" placeholderTextColor={Colors.textMuted} value={minAmtText} onChangeText={setMinAmtText} />
                        </View>
                        <View style={{ flex: 1 }}>
                            <Text style={s.filterLabel}>{t(language, 'lenderRequestedMaxLabel')}</Text>
                            <TextInput style={s.amountInput} keyboardType="numeric" placeholder="No max" placeholderTextColor={Colors.textMuted} value={maxAmtText} onChangeText={setMaxAmtText} />
                        </View>
                    </View>
                </View>

                <Text style={s.resultCount}>{loading ? t(language, 'loading') : `${listings.length} ${listings.length === 1 ? t(language, 'lenderBusinessWord') : t(language, 'lenderBusinessesWord')} ${t(language, 'lenderMatchFiltersSuffix')}`}</Text>

                {!loading && listings.length === 0 && (
                    <View style={s.emptyState}>
                        <Icon name="search" size={28} color={Colors.textMuted} />
                        <Text style={s.emptyText}>{t(language, 'lenderNoMatchesEmptyText')}</Text>
                    </View>
                )}

                {listings.map(l => (
                    <ExpandableCard
                        key={l.id}
                        expanded={expandedId === l.id}
                        onToggle={() => setExpandedId(expandedId === l.id ? null : l.id)}
                        showToggleHint={false}
                        header={
                            <>
                                <View style={s.rowHeader}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.rowType}>{t(language, TYPE_LABEL_KEY[l.financingType])}</Text>
                                        <Text style={s.rowMeta}>{l.sector || t(language, 'lenderSectorUnknownLabel')}{l.revenueBand ? ` · ${l.revenueBand}` : ''}</Text>
                                    </View>
                                    <View style={[s.gradeBadge, { backgroundColor: (GRADE_COLOR[l.grade] || Colors.textMuted) + '22' }]}>
                                        <Text style={[s.gradeBadgeText, { color: GRADE_COLOR[l.grade] || Colors.textMuted }]}>{l.grade || '—'}</Text>
                                    </View>
                                </View>
                                <View style={s.rowMetrics}>
                                    <Text style={[s.rowMetric, { color: DSCR_COLOR[l.dscrStatus] }]}>{l.dscr.toFixed(1)}x · {t(language, DSCR_LABEL_KEY[l.dscrStatus])}</Text>
                                    {l.projectedDscr !== undefined && l.projectedDscrHorizonMonths !== undefined && (
                                        <Text style={[s.rowMetric, { color: l.projectedDscr < l.dscr - 0.01 ? Colors.warning : Colors.textMuted }]}>
                                            → {l.projectedDscr.toFixed(1)}x in {l.projectedDscrHorizonMonths}mo
                                        </Text>
                                    )}
                                    {l.requestedAmount !== undefined && <Text style={s.rowMetric}>Requested {fmtAmt(l.requestedAmount)}</Text>}
                                    <Text style={[s.rowMetric, { color: Colors.textMuted }]}>{(STATUS_LABEL_KEY[l.status] && t(language, STATUS_LABEL_KEY[l.status])) || l.status}</Text>
                                </View>
                            </>
                        }
                    >
                        {(() => {
                            const fit = describeListingFit(l, '');
                            return (
                                <>
                                    <View style={s.fitHeader}>
                                        <Text style={s.fitTitle}>{t(language, 'lenderFitSectionTitle')}</Text>
                                        <View style={[s.tierBadge, { backgroundColor: TIER_COLOR[fit.tier] + '22' }]}>
                                            <Text style={[s.tierBadgeText, { color: TIER_COLOR[fit.tier] }]}>{t(language, TIER_LABEL_KEY[fit.tier])}</Text>
                                        </View>
                                    </View>
                                    {fit.reasons.map((reason, i) => (
                                        <Text key={i} style={s.detailLine}>• {reason}</Text>
                                    ))}
                                </>
                            );
                        })()}
                        <Text style={s.consentNote}>
                            Shown here because this business opted in — Quad360 shares this readiness summary only, never underlying transactions.
                        </Text>
                    </ExpandableCard>
                ))}
            </ScrollView>
            )}
        </SafeAreaView>
    );
}

// ─── Funded Portfolio tab (Phase 2b) ────────────────────────────────────
// Reads loan_monitoring_shares -- an entirely separate, opt-in-per-loan
// table from financing_pipeline_listings above. RLS ("Active lenders can
// read consented shares for their org") already scopes every row to this
// lender's own org and to loans whose business explicitly kept sharing on,
// so no additional filtering happens here. Unlike the prospecting pipeline,
// business names are shown -- these are businesses this lender org already
// funded and KYC'd, not anonymous prospects.
const MONITOR_STATUS_STYLE: Record<PostFinancingStatus, { labelKey: TranslationKey; color: string }> = {
    healthy: { labelKey: 'healthyLabel', color: Colors.income },
    watch: { labelKey: 'watchLabel', color: Colors.warning },
    'at-risk': { labelKey: 'atRiskLabel', color: Colors.expense },
};
const STATUS_ORDER: PostFinancingStatus[] = ['at-risk', 'watch', 'healthy'];
const TREND_LABEL_KEY: Record<string, TranslationKey> = { improving: 'improvingLabel', declining: 'lenderTrendDecliningLabel', stable: 'lenderTrendStableLabel' };

const FLAG_LABEL_KEY: Record<'dscrFlag' | 'revenueDeclineFlag' | 'repaymentPaceFlag', TranslationKey> = {
    dscrFlag: 'lenderFlagDscrLabel',
    revenueDeclineFlag: 'lenderFlagRevenueDeclineLabel',
    repaymentPaceFlag: 'lenderFlagRepaymentPaceLabel',
};

const LOAN_STATUS_LABEL_KEY: Record<string, TranslationKey> = { active: 'statusActive', paid_off: 'statusPaidOff', defaulted: 'statusDefaulted' };
const CONCENTRATION_RISK_COLOR: Record<'low' | 'medium' | 'high', string> = {
    low: Colors.income, medium: Colors.warning, high: Colors.expense,
};

function PortfolioTab({ isLenderDemo }: { isLenderDemo: boolean }) {
    const { language } = useApp();
    const [shares, setShares] = useState<LoanMonitoringShareRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [worsened, setWorsened] = useState<LoanMonitoringShareRow[]>([]);
    const [showWorsenedBanner, setShowWorsenedBanner] = useState(true);

    useEffect(() => {
        if (isLenderDemo) {
            setShares(getDemoPortfolioShares());
            setLoading(false);
            return;
        }
        loadPortfolioSharesForLender().then(setShares).finally(() => setLoading(false));
    }, [isLenderDemo]);

    // Fires once shares are loaded -- detects any share that worsened since
    // this lender last had the app open (see checkLenderPortfolioForWorseningRisk's
    // own comment for why this is a local, foregrounded-only notification,
    // not a true push to an offline lender). Runs in demo mode too: the
    // first load of any share never counts as a transition, so the demo
    // portfolio's static data correctly produces no banner on its own,
    // exactly like a lender's first-ever visit to a real portfolio.
    useEffect(() => {
        if (shares.length === 0) return;
        setShowWorsenedBanner(true);
        checkLenderPortfolioForWorseningRisk(shares).then(setWorsened);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shares.map(sh => `${sh.id}:${sh.status}`).join(',')]);

    const counts = useMemo(() => {
        const c: Record<PostFinancingStatus, number> = { healthy: 0, watch: 0, 'at-risk': 0 };
        for (const sh of shares) c[sh.status] = (c[sh.status] ?? 0) + 1;
        return c;
    }, [shares]);

    // Estimated only -- built from each loan's coarse principal BAND, never
    // the real amount (loanMonitoringShare.ts never stores or shares that) --
    // and grouped by currency rather than summed across them, since a
    // lender's funded businesses can be on different currencies. Presented
    // with a "~" and a caption saying so, on purpose.
    const estimatedByCurrency = useMemo(() => estimateOutstandingByCurrency(shares), [shares]);
    const pct = (n: number) => shares.length > 0 ? Math.round((n / shares.length) * 100) : 0;

    // Top concentration entry per dimension -- the single business or
    // purpose the book is most exposed to, not the full breakdown. A
    // concentration reading needs at least 2 loans to mean anything (one
    // loan is always "100%") -- counted only among shares the calculator
    // actually uses (it silently drops rows with no currency/principal
    // band), so a single eligible row doesn't render as a false "100% high
    // concentration".
    const concentrationEligibleCount = useMemo(
        () => countConcentrationEligibleShares(shares),
        [shares],
    );
    const businessConcentration = useMemo(
        () => concentrationEligibleCount >= 2 ? computeLenderExposureConcentration(shares, 'business').slice(0, 3) : [],
        [shares, concentrationEligibleCount],
    );
    const purposeConcentration = useMemo(
        () => concentrationEligibleCount >= 2 ? computeLenderExposureConcentration(shares, 'purpose').slice(0, 3) : [],
        [shares, concentrationEligibleCount],
    );

    const outcomes = useMemo(() => computeLenderPortfolioOutcomes(shares), [shares]);
    const infoQuality = useMemo(() => computePortfolioInformationQuality(shares), [shares]);

    const sorted = useMemo(
        () => [...shares].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)),
        [shares],
    );

    return (
        <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
            <Text style={s.title}>{t(language, 'lenderTabFundedPortfolio')}</Text>
            <Text style={s.subtitle}>
                Ongoing status for businesses you've funded who chose to keep sharing it with you — not a full
                picture of your book, only what's been opted in below. Never raw transactions, only a status,
                a trend, and which categories are flagged.
            </Text>

            {showWorsenedBanner && worsened.length > 0 && (
                <View style={s.worsenedBanner}>
                    <View style={{ flex: 1 }}>
                        <Text style={s.worsenedBannerTitle}>
                            {worsened.length} {worsened.length === 1 ? t(language, 'lenderBorrowerWord') : t(language, 'lenderBorrowersWord')} {t(language, 'lenderNewlyFlaggedSuffix')}
                        </Text>
                        <Text style={s.worsenedBannerText}>
                            {worsened.map(w => w.businessName).join(', ')}
                        </Text>
                    </View>
                    <TouchableOpacity onPress={() => setShowWorsenedBanner(false)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                        <Icon name="x" size={16} color={Colors.expense} />
                    </TouchableOpacity>
                </View>
            )}

            {shares.length > 0 && (
                <>
                    <Text style={s.dashboardHeadline}>
                        {shares.length} {shares.length === 1 ? t(language, 'lenderBusinessWord') : t(language, 'lenderBusinessesWord')} {t(language, 'lenderFinancedSuffix')}
                        {estimatedByCurrency.length > 0 && ' · ~' + estimatedByCurrency.map(e => `${e.currency}${fmtAmt(e.total)}`).join(' + ') + ' ' + t(language, 'lenderOutstandingEstimatedSuffix')}
                    </Text>
                    <Text style={s.dashboardCaption}>
                        Estimated from coarse principal bands, not exact figures — Quad360 never shares a business's real
                        outstanding balance or a numeric health score with lenders, only status and trend.
                    </Text>
                    <View style={s.summaryRow}>
                        <View style={s.summaryCard}>
                            <Text style={[s.summaryCount, { color: Colors.expense }]}>{counts['at-risk']}</Text>
                            <Text style={s.summaryLabel}>{t(language, 'atRiskLabel')} · {pct(counts['at-risk'])}%</Text>
                        </View>
                        <View style={s.summaryCard}>
                            <Text style={[s.summaryCount, { color: Colors.warning }]}>{counts.watch}</Text>
                            <Text style={s.summaryLabel}>{t(language, 'watchLabel')} · {pct(counts.watch)}%</Text>
                        </View>
                        <View style={s.summaryCard}>
                            <Text style={[s.summaryCount, { color: Colors.income }]}>{counts.healthy}</Text>
                            <Text style={s.summaryLabel}>{t(language, 'healthyLabel')} · {pct(counts.healthy)}%</Text>
                        </View>
                    </View>
                </>
            )}

            {/* Real-economic-impact rollup: terminal outcomes across the book
                (migration 035) plus the average revenue growth of funded
                businesses since they were funded -- the "did lending this
                money actually help" answer this feature exists to produce. */}
            {shares.length > 0 && (
                <View style={s.outcomesCard}>
                    <Text style={s.outcomesTitle}>{t(language, 'lenderPortfolioOutcomesTitle')}</Text>
                    <View style={s.outcomesRow}>
                        <View style={s.outcomeStat}>
                            <Text style={s.outcomeStatValue}>{outcomes.activeCount}</Text>
                            <Text style={s.outcomeStatLabel}>{t(language, LOAN_STATUS_LABEL_KEY.active)}</Text>
                        </View>
                        <View style={s.outcomeStat}>
                            <Text style={[s.outcomeStatValue, { color: Colors.income }]}>{outcomes.paidOffCount}</Text>
                            <Text style={s.outcomeStatLabel}>{t(language, LOAN_STATUS_LABEL_KEY.paid_off)}</Text>
                        </View>
                        <View style={s.outcomeStat}>
                            <Text style={[s.outcomeStatValue, { color: Colors.expense }]}>{outcomes.defaultedCount}</Text>
                            <Text style={s.outcomeStatLabel}>{t(language, LOAN_STATUS_LABEL_KEY.defaulted)}</Text>
                        </View>
                    </View>
                    <Text style={s.outcomesCaption}>
                        {outcomes.repaymentRatePct !== null
                            ? `${outcomes.repaymentRatePct.toFixed(0)}% repayment rate across resolved loans (paid off or defaulted).`
                            : 'No loans have resolved (paid off or defaulted) yet — repayment rate isn\'t meaningful until some do.'}
                    </Text>
                    <Text style={s.outcomesCaption}>
                        {outcomes.avgRevenueGrowthPct !== null
                            ? `Average revenue growth since funding: ${outcomes.avgRevenueGrowthPct >= 0 ? '+' : ''}${outcomes.avgRevenueGrowthPct.toFixed(0)}% (across ${outcomes.revenueGrowthSampleSize} business${outcomes.revenueGrowthSampleSize === 1 ? '' : 'es'} with enough history to measure).`
                            : 'Not enough revenue history yet to measure growth since funding.'}
                    </Text>
                </View>
            )}

            {/* Information Quality: not a claim about defaults or approval
                outcomes (that's a pilot question, not something one
                portfolio snapshot can prove) -- the one thing Quad360 CAN
                honestly measure from its own data is how much of this book
                it's actually able to speak to with real transaction
                history, versus how much is still too data-thin to trust. */}
            {infoQuality.sampleSize > 0 && (
                <View style={s.outcomesCard}>
                    <Text style={s.outcomesTitle}>{t(language, 'lenderInfoQualityTitle')}</Text>
                    <Text style={s.outcomesCaption}>
                        {infoQuality.confidentSignalPct !== null
                            ? `${infoQuality.confidentSignalPct.toFixed(0)}% of this book (${infoQuality.strongCount + infoQuality.partialCount} of ${infoQuality.sampleSize}) has enough recorded transaction history for Quad360's signals to be a confident read.`
                            : 'Not enough shares carry a data-confidence tier yet to measure this.'}
                    </Text>
                    <View style={s.outcomesRow}>
                        <View style={s.outcomeStat}>
                            <Text style={[s.outcomeStatValue, { color: Colors.income }]}>{infoQuality.strongCount}</Text>
                            <Text style={s.outcomeStatLabel}>{t(language, 'lenderStrongDataLabel')}</Text>
                        </View>
                        <View style={s.outcomeStat}>
                            <Text style={[s.outcomeStatValue, { color: Colors.warning }]}>{infoQuality.partialCount}</Text>
                            <Text style={s.outcomeStatLabel}>{t(language, 'lenderPartialDataLabel')}</Text>
                        </View>
                        <View style={s.outcomeStat}>
                            <Text style={[s.outcomeStatValue, { color: Colors.expense }]}>{infoQuality.limitedCount + infoQuality.noneCount}</Text>
                            <Text style={s.outcomeStatLabel}>{t(language, 'lenderLimitedNoDataLabel')}</Text>
                        </View>
                    </View>
                    <Text style={s.outcomesCaption}>
                        This measures the quality of the signal Quad360 can give you, not whether it reduces defaults or
                        approval time — that requires a pilot to test, not a single snapshot to claim.
                    </Text>
                </View>
            )}

            {/* Concentration risk: same >=40%/>=20% high/medium/low cutoff as
                finance.ts's computeCustomerConcentration, just answering "how
                exposed is MY book" instead of a single business's own
                customer exposure. Needs 2+ loans to mean anything. */}
            {(businessConcentration.length > 0 || purposeConcentration.length > 0) && (
                <View style={s.outcomesCard}>
                    <Text style={s.outcomesTitle}>{t(language, 'lenderConcentrationRiskTitle')}</Text>
                    <Text style={s.outcomesCaption}>
                        Weighted by each loan's estimated exposure (coarse principal band), grouped by currency.
                    </Text>
                    {businessConcentration.length > 0 && (
                        <>
                            <Text style={s.concentrationSubhead}>{t(language, 'lenderByBusinessLabel')}</Text>
                            {businessConcentration.map(g => (
                                <ConcentrationRow key={`biz-${g.currency}-${g.label}`} group={g} />
                            ))}
                        </>
                    )}
                    {purposeConcentration.length > 0 && (
                        <>
                            <Text style={s.concentrationSubhead}>{t(language, 'lenderByLoanPurposeLabel')}</Text>
                            {purposeConcentration.map(g => (
                                <ConcentrationRow key={`purpose-${g.currency}-${g.label}`} group={g} />
                            ))}
                        </>
                    )}
                </View>
            )}

            {shares.length > 0 && (
                <Text style={s.resultCount}>{t(language, 'lenderOfPrefix')} {shares.length} {shares.length === 1 ? t(language, 'lenderLoanWord') : t(language, 'lenderLoansWord')} {t(language, 'lenderSharingStatusSuffix')}</Text>
            )}

            {!loading && shares.length === 0 && (
                <View style={s.emptyState}>
                    <Icon name="shield" size={28} color={Colors.textMuted} />
                    <Text style={s.emptyText}>{t(language, 'lenderNoFundedBusinessesEmptyText')}</Text>
                </View>
            )}

            {sorted.map(sh => (
                <ExpandableCard
                    key={sh.id}
                    expanded={expandedId === sh.id}
                    onToggle={() => setExpandedId(expandedId === sh.id ? null : sh.id)}
                    showToggleHint={false}
                    header={
                        <>
                            <View style={s.rowHeader}>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.rowType}>{sh.businessName}</Text>
                                    <Text style={s.rowMeta}>
                                        {sh.loanPurpose || t(language, 'lenderPurposeUnspecifiedLabel')}{sh.principalBand ? ` · ${sh.principalBand}` : ''}
                                    </Text>
                                </View>
                                <View style={[s.statusPill, { backgroundColor: MONITOR_STATUS_STYLE[sh.status].color + '22' }]}>
                                    <Text style={[s.statusPillText, { color: MONITOR_STATUS_STYLE[sh.status].color }]}>{t(language, MONITOR_STATUS_STYLE[sh.status].labelKey)}</Text>
                                </View>
                            </View>
                            <View style={s.rowMetrics}>
                                <Text style={[s.rowMetric, { color: Colors.textMuted }]}>{t(language, 'lenderFundedPrefixLabel')} {sh.fundedAt}</Text>
                                {sh.readinessTrend && <Text style={s.rowMetric}>{t(language, 'lenderTrendPrefixLabel')} {t(language, TREND_LABEL_KEY[sh.readinessTrend])}</Text>}
                                {sh.loanStatus && sh.loanStatus !== 'active' && (
                                    <Text style={[s.rowMetric, { color: sh.loanStatus === 'paid_off' ? Colors.income : Colors.expense }]}>
                                        {t(language, LOAN_STATUS_LABEL_KEY[sh.loanStatus])}
                                    </Text>
                                )}
                                {typeof sh.revenueGrowthPct === 'number' && (
                                    <Text style={[s.rowMetric, { color: sh.revenueGrowthPct >= 0 ? Colors.income : Colors.expense }]}>
                                        Revenue {sh.revenueGrowthPct >= 0 ? '+' : ''}{sh.revenueGrowthPct.toFixed(0)}% since funding
                                    </Text>
                                )}
                            </View>
                        </>
                    }
                >
                    {(['dscrFlag', 'revenueDeclineFlag', 'repaymentPaceFlag'] as const).filter(k => sh[k]).length === 0 ? (
                        <Text style={s.detailLine}>{t(language, 'lenderNoFlagsText')}</Text>
                    ) : (
                        (['dscrFlag', 'revenueDeclineFlag', 'repaymentPaceFlag'] as const).filter(k => sh[k]).map(k => (
                            <View key={k} style={s.flagRow}>
                                <Icon name="alert-triangle" size={13} color={Colors.warning} />
                                <Text style={s.detailLine}>{t(language, FLAG_LABEL_KEY[k])}</Text>
                            </View>
                        ))
                    )}
                    <Text style={s.consentNote}>
                        Last updated {new Date(sh.updatedAt).toLocaleDateString()} — the business can revoke sharing at any time, which removes it from this list on their next update.
                    </Text>
                </ExpandableCard>
            ))}
        </ScrollView>
    );
}

function ConcentrationRow({ group }: { group: LenderConcentrationGroup }) {
    const color = CONCENTRATION_RISK_COLOR[group.risk];
    return (
        <View style={s.concentrationRow}>
            <View style={{ flex: 1 }}>
                <Text style={s.concentrationLabel} numberOfLines={1}>{group.label}</Text>
                <Text style={s.concentrationMeta}>{group.loanCount} loan{group.loanCount === 1 ? '' : 's'} · ~{group.currency}{fmtAmt(group.estimatedAmount)}</Text>
            </View>
            <View style={[s.concentrationBadge, { backgroundColor: color + '22' }]}>
                <Text style={[s.concentrationBadgeText, { color }]}>{group.percentage.toFixed(0)}%</Text>
            </View>
        </View>
    );
}

// ─── My Listings tab (Phase 2 self-service, migration 011) ─────────────────
// Lets any active member of this lender org publish and manage their own
// financing_products rows directly -- previously every real listing needed
// a Quad360 admin to enter it by hand via FinancingAdminScreen. Reuses the
// same FinancingProductForm as that admin screen; the RLS policies added in
// migration 011 are what actually scope writes to this org, not anything
// enforced here.
function ListingsTab({ lenderOrgId, createdByEmail }: { lenderOrgId: string | null; createdByEmail: string }) {
    const { language } = useApp();
    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom sheet
    // so it doesn't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    const [products, setProducts] = useState<FinancingProduct[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [showForm, setShowForm] = useState(false);
    const [form, setForm] = useState<FinancingProduct>(emptyFinancingProduct());
    const [saving, setSaving] = useState(false);

    const reload = async () => {
        // loading starts true (see useState above) -- without this, a
        // lender session whose lenderOrgId never resolves leaves this tab
        // stuck on "Loading your listings…" forever instead of an empty/
        // error state, since nothing else ever calls setLoading(false).
        if (!lenderOrgId) { setLoading(false); return; }
        setLoading(true);
        const rows = await loadFinancingProductsForLenderOrg(lenderOrgId);
        if (rows === null) {
            setLoadError("Couldn't reach the financing_products table — check this device is online and try again.");
            setProducts([]);
        } else {
            setLoadError(null);
            setProducts(rows);
        }
        setLoading(false);
    };

    useEffect(() => {
        reload();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [lenderOrgId]);

    const openNew = () => { setForm({ ...emptyFinancingProduct(), lenderOrgId: lenderOrgId ?? undefined }); setShowForm(true); };
    const openEdit = (p: FinancingProduct) => { setForm(p); setShowForm(true); };

    const handleSave = async () => {
        if (!form.lenderName.trim() || !form.productName.trim()) {
            showAlert(t(language, 'missingFields'), 'Lender name and product name are required.');
            return;
        }
        setSaving(true);
        const toSave: FinancingProduct = { ...form, id: form.id || generateId(), lenderOrgId: lenderOrgId ?? undefined };
        const { error } = await saveFinancingProduct(toSave, createdByEmail);
        setSaving(false);
        if (error) { showAlert(t(language, 'saveFailedAlertTitle'), error); return; }
        setShowForm(false);
        await reload();
    };

    const handleToggleStatus = async (p: FinancingProduct) => {
        const { error } = await saveFinancingProduct({ ...p, status: p.status === 'active' ? 'inactive' : 'active' }, createdByEmail);
        if (error) { showAlert(t(language, 'updateFailedAlertTitle'), error); return; }
        await reload();
    };

    const handleDelete = (p: FinancingProduct) => {
        confirmAction(
            t(language, 'deleteListingConfirmTitle'),
            `This permanently removes "${p.productName}". This can't be undone.`,
            t(language, 'delete'),
            async () => {
                const { error } = await deleteFinancingProduct(p.id);
                if (error) { showAlert(t(language, 'deleteFailedAlertTitle'), error); return; }
                await reload();
            },
        );
    };

    return (
        <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
            <Text style={s.title}>{t(language, 'lenderTabMyListings')}</Text>
            <Text style={s.subtitle}>
                Products your org publishes directly to the Quad360 Financing Marketplace — SMEs see these
                alongside listings Quad360 staff manage. Only your org can edit or remove them.
            </Text>

            <TouchableOpacity onPress={openNew} style={s.addBtn}>
                <Text style={s.addBtnText}>+ {t(language, 'addListingBtn')}</Text>
            </TouchableOpacity>

            {loading && <Text style={s.resultCount}>{t(language, 'lenderLoadingListingsText')}</Text>}
            {!loading && loadError && <Text style={[s.resultCount, { color: Colors.expense }]}>{loadError}</Text>}
            {!loading && !loadError && products.length === 0 && (
                <View style={s.emptyState}>
                    <Icon name="search" size={28} color={Colors.textMuted} />
                    <Text style={s.emptyText}>{t(language, 'lenderNoListingsEmptyText')}</Text>
                </View>
            )}

            {products.map(p => (
                <View key={p.id} style={s.listingCard}>
                    <View style={s.rowHeader}>
                        <View style={{ flex: 1 }}>
                            <Text style={s.rowType}>{p.productName}</Text>
                            <Text style={s.rowMeta}>{p.lenderName} · {p.lenderType} · {p.productType}</Text>
                        </View>
                        <View style={[s.statusPill, { backgroundColor: (p.status === 'active' ? Colors.income : Colors.textMuted) + '22' }]}>
                            <Text style={[s.statusPillText, { color: p.status === 'active' ? Colors.income : Colors.textMuted }]}>{p.status}</Text>
                        </View>
                    </View>
                    <Text style={s.detailLine}>
                        {p.minAmount.toLocaleString()}–{p.maxAmount.toLocaleString()} · {p.minTermMonths}–{p.maxTermMonths}mo · {p.interestRateMinPct}–{p.interestRateMaxPct}%
                        {p.arrangementFeePct !== undefined ? ` · ${p.arrangementFeePct}% fee` : ` · ${t(language, 'lenderNoFeeEnteredLabel')}`}
                    </Text>
                    <View style={s.listingActions}>
                        <TouchableOpacity onPress={() => openEdit(p)} style={s.listingActionBtn}>
                            <Text style={s.listingActionText}>{t(language, 'edit')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => handleToggleStatus(p)} style={s.listingActionBtn}>
                            <Text style={s.listingActionText}>{p.status === 'active' ? t(language, 'deactivateBtn') : t(language, 'activateBtn')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => handleDelete(p)} style={s.listingActionBtn}>
                            <Text style={[s.listingActionText, { color: Colors.expense }]}>{t(language, 'delete')}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            ))}

            <Modal visible={showForm} animationType="slide" transparent>
                <View style={s.overlay}>
                    <View style={[s.sheet, constrainSheetWidth && s.sheetWide]}>
                        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: Spacing.xl, paddingBottom: 60 }}>
                            <TouchableOpacity onPress={() => setShowForm(false)}>
                                <Text style={{ color: Colors.primary, fontSize: 14, marginBottom: 12 }}>✕ {t(language, 'close')}</Text>
                            </TouchableOpacity>
                            <Text style={s.formTitle}>{form.id ? t(language, 'editListingModalTitle') : t(language, 'newListingModalTitle')}</Text>

                            <FinancingProductForm form={form} setForm={setForm} hideStatusForNew />

                            <TouchableOpacity onPress={handleSave} disabled={saving} style={[s.saveBtn, saving && { opacity: 0.6 }]}>
                                <Text style={s.saveBtnText}>{saving ? t(language, 'savingText') : (form.id ? t(language, 'saveChanges') : t(language, 'lenderPublishListingBtn'))}</Text>
                            </TouchableOpacity>
                        </ScrollView>
                    </View>
                </View>
            </Modal>
        </ScrollView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    topbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: Colors.border },
    brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    brandMark: { width: 32, height: 32, borderRadius: 8, backgroundColor: Colors.primary, alignItems: 'center', justifyContent: 'center' },
    brandMarkText: { color: '#fff', fontWeight: '800', fontSize: 14 },
    brandTitle: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    brandSubtitle: { fontSize: 11.5, color: Colors.textMuted },
    signOut: { fontSize: 13, color: Colors.expense, fontWeight: '600' },

    hookBanner: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2 },
    hookText: { fontSize: 12.5, fontWeight: '700', color: Colors.primary, lineHeight: 17 },

    demoBanner: {
        backgroundColor: '#854d0e', marginHorizontal: 16, marginTop: 10, borderRadius: Radius.md, padding: Spacing.md,
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    },
    demoBannerLeft:    { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, flex: 1 },
    demoBannerText:    { color: '#fef3c7', fontWeight: '600', fontSize: 13, flex: 1 },
    demoBannerBtn:     { backgroundColor: '#fef3c7', borderRadius: Radius.sm, paddingHorizontal: 10, paddingVertical: 5, marginLeft: 8 },
    demoBannerBtnText: { color: '#854d0e', fontWeight: '700', fontSize: 12 },

    tabBar: { flexDirection: 'row', paddingHorizontal: 16, paddingTop: 10, gap: 8, borderBottomWidth: 1, borderBottomColor: Colors.border, paddingBottom: 10 },
    tabBtn: { flex: 1, paddingVertical: 9, borderRadius: Radius.md, alignItems: 'center', backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border },
    tabBtnActive: { backgroundColor: Colors.primary + '22', borderColor: Colors.primary },
    tabBtnText: { fontSize: 12.5, fontWeight: '700', color: Colors.textMuted },
    tabBtnTextActive: { color: Colors.primary },

    scroll: { flex: 1 },
    pad: { padding: 16, paddingBottom: 60 },
    title: { fontSize: 22, fontWeight: '800', color: Colors.textPrimary, marginBottom: 4 },
    subtitle: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 17, marginBottom: 16 },

    dashboardHeadline: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary, marginBottom: 4 },
    dashboardCaption: { fontSize: 11, color: Colors.textMuted, lineHeight: 15, marginBottom: 14 },

    summaryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 16 },
    summaryCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 12, minWidth: 100, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    summaryCount: { fontSize: 20, fontWeight: '800', color: Colors.textPrimary },
    summaryLabel: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },

    sectorHeading: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 8 },
    sectorRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
    sectorChip: { backgroundColor: Colors.surface, borderRadius: Radius.pill, paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1, borderColor: Colors.border },
    sectorChipText: { fontSize: 11.5, color: Colors.textSecondary, fontWeight: '600' },

    filterBox: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: 16, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    filterLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 8 },
    amountRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
    amountInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 12.5, color: Colors.textPrimary, backgroundColor: Colors.bg },

    resultCount: { fontSize: 12, color: Colors.textMuted, marginBottom: 10 },

    worsenedBanner: {
        flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: Colors.expense + '15',
        borderRadius: Radius.md, padding: 12, marginBottom: 14, borderWidth: 1, borderColor: Colors.expense + '33',
    },
    worsenedBannerTitle: { fontSize: 12.5, fontWeight: '800', color: Colors.expense, marginBottom: 2 },
    worsenedBannerText: { fontSize: 11.5, color: Colors.textSecondary, lineHeight: 16 },

    outcomesCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: 16, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    outcomesTitle: { fontSize: 13.5, fontWeight: '800', color: Colors.textPrimary, marginBottom: 10 },
    outcomesRow: { flexDirection: 'row', gap: 10, marginBottom: 10 },
    outcomeStat: { flex: 1, alignItems: 'center', backgroundColor: Colors.bg, borderRadius: Radius.sm, paddingVertical: 10 },
    outcomeStatValue: { fontSize: 18, fontWeight: '800', color: Colors.textPrimary },
    outcomeStatLabel: { fontSize: 10.5, color: Colors.textMuted, marginTop: 2 },
    outcomesCaption: { fontSize: 11.5, color: Colors.textSecondary, lineHeight: 16, marginBottom: 4 },

    concentrationSubhead: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginTop: 10, marginBottom: 6 },
    concentrationRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, borderTopWidth: 1, borderTopColor: Colors.border, gap: 8 },
    concentrationLabel: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary },
    concentrationMeta: { fontSize: 10.5, color: Colors.textMuted, marginTop: 1 },
    concentrationBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.pill },
    concentrationBadgeText: { fontSize: 11, fontWeight: '800' },

    emptyState: { alignItems: 'center', paddingVertical: 40, gap: 8 },
    emptyText: { fontSize: 12.5, color: Colors.textMuted },

    rowHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
    rowType: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    rowMeta: { fontSize: 11.5, color: Colors.textMuted, marginTop: 2 },
    gradeBadge: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    gradeBadgeText: { fontSize: 14, fontWeight: '800' },
    statusPill: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center' },
    statusPillText: { fontSize: 11, fontWeight: '800' },
    rowMetrics: { flexDirection: 'row', gap: 14, marginTop: 10, flexWrap: 'wrap' },
    rowMetric: { fontSize: 12, fontWeight: '600', color: Colors.textPrimary },

    fitHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
    fitTitle: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary },
    tierBadge: { borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
    tierBadgeText: { fontSize: 10, fontWeight: '700' },
    detailLine: { fontSize: 12, color: Colors.textSecondary, marginBottom: 6, lineHeight: 17 },
    flagRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
    consentNote: { fontSize: 10.5, color: Colors.textMuted, fontStyle: 'italic', marginTop: 6, lineHeight: 14 },

    addBtn: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 13, alignItems: 'center', marginBottom: 18 },
    addBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },

    listingCard: { backgroundColor: Colors.surface, borderRadius: 12, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    listingActions: { flexDirection: 'row', gap: 8, marginTop: 4 },
    listingActionBtn: { flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, alignItems: 'center' },
    listingActionText: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary },

    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
    sheet: { backgroundColor: Colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '92%', ...Shadow.md },
    sheetWide: { maxWidth: 640, width: '100%', alignSelf: 'center' },
    formTitle: { fontSize: 18, fontWeight: '700', color: Colors.textPrimary, marginBottom: 16 },
    saveBtn: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginTop: 8 },
    saveBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});
