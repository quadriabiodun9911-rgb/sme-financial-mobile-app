import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, StyleSheet, Animated, Easing } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import NextStepLink from '../components/NextStepLink';
import RadialGauge from '../components/RadialGauge';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import {
    computeRiskScore,
    computeCustomerConcentration,
    computeSupplierConcentration,
    computeLenderConcentration,
    computeSeasonalRisk,
    formatCurrency,
} from '../utils/finance';
import { computeRiskRadar, RiskLevel } from '../utils/riskRadar';
import { computeExternalRiskInsights, DRIVER_LABEL } from '../utils/externalRiskInsights';
import { computeExternalFactorsPanel, ImpactLevel } from '../utils/externalFactorsPanel';
import { computeExpenseSeasonalityPattern } from '../utils/seasonality';
import { MACRO_ASSUMPTION_SUGGESTIONS } from '../utils/macroAssumptionSuggestions';
import { fetchLiveFxRate, computeFxChangeSuggestion, recordFxSnapshot, LiveFxRate, FxChangeSuggestion } from '../utils/macroFeed';
import { fetchAdminMacroRates, AdminMacroRate } from '../utils/adminMacroRates';
import { loadFxSnapshots, saveFxSnapshots } from '../utils/storage';
import { MacroDriver } from '../types';
import { computeSupplierIntelligence } from '../utils/supplierIntelligence';
import { computeTransactionAnomalies } from '../utils/transactionAnomalyDetection';
import { computeSupplierPaymentHistory } from '../utils/supplierPaymentBehavior';
import { computeSupplierContinuityImpact } from '../utils/supplierContinuityImpact';
import { entityKey } from '../utils/entityName';
import { buildSupplierPaymentSnapshotExport } from '../utils/partnerSnapshotExport';
import { generatePDF, sharePDF } from '../utils/pdfExport';
import { showAlert } from '../utils/webAlert';
import { localDateStr } from '../utils/localDate';
import MacroShieldSimulator from '../components/MacroShieldSimulator';
import { DEFAULT_THRESHOLDS } from '../utils/alertEngine';
import { t, TranslationKey, Language } from '../utils/i18n';

type Tab = 'overview' | 'concentration' | 'seasonal' | 'economic';

const TABS: { key: Tab; icon: IconName; labelKey: TranslationKey }[] = [
    { key: 'overview',      icon: 'radio',           labelKey: 'riskTabOverview' },
    { key: 'concentration', icon: 'users',           labelKey: 'riskTabConcentration' },
    { key: 'seasonal',      icon: 'calendar',        labelKey: 'riskTabSeasonal' },
    { key: 'economic',      icon: 'globe',           labelKey: 'riskTabEconomic' },
];

const RISK_LEVEL_META: Record<RiskLevel, { color: string; icon: IconName }> = {
    high:      { color: Colors.expense,   icon: 'alert-circle' },
    medium:    { color: Colors.warning,   icon: 'alert-triangle' },
    low:       { color: Colors.income,    icon: 'check-circle' },
    'no-data': { color: Colors.textMuted, icon: 'circle' },
};

const IMPACT_LEVEL_COLOR: Record<ImpactLevel, string> = {
    high: Colors.expense,
    medium: Colors.warning,
    low: Colors.textMuted,
    positive: Colors.income,
};

// Same icon set as RISK_LEVEL_META, keyed off tierColor's 'low'/'medium'/'high'
// scale instead of RiskLevel -- concentration/exposure rows use this scale,
// Risk Radar uses RiskLevel; both map to the same visual language.
function tierIcon(risk: 'low' | 'medium' | 'high'): IconName {
    return risk === 'high' ? 'alert-circle' : risk === 'medium' ? 'alert-triangle' : 'check-circle';
}

function riskLabel(score: number, language: Language): { label: string; color: string } {
    if (score >= 80) return { label: t(language, 'riskLevelLowLabel'), color: Colors.income };
    if (score >= 60) return { label: t(language, 'riskLevelModerateLabel'), color: Colors.income };
    if (score >= 40) return { label: t(language, 'riskLevelElevatedLabel'), color: Colors.warning };
    return { label: t(language, 'riskLevelHighLabel'), color: Colors.expense };
}

function tierColor(risk: 'low' | 'medium' | 'high'): string {
    return risk === 'high' ? Colors.expense : risk === 'medium' ? Colors.warning : Colors.income;
}

function MiniBar({ pct, color }: { pct: number; color: string }) {
    const anim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        Animated.timing(anim, {
            toValue: Math.min(100, Math.max(pct, 0)),
            duration: 500,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
        }).start();
    }, [pct]);
    return (
        <View style={s.miniBarTrack}>
            <Animated.View style={[s.miniBarFill, {
                backgroundColor: color,
                width: anim.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
            }]} />
        </View>
    );
}

/**
 * Risk management used to be scattered across Dashboard (a teaser), the
 * Scoreboard (a summary card), CFO Advisor's Risk tab (the actual detail --
 * Business Risk Score, Customer Dependency, Seasonal Patterns), and Cost
 * Exposure's Economic Risk insight cards buried on Inventory -- five
 * partial views with no single place that showed everything. This is now
 * the one canonical home: CFO Advisor's former Risk tab content moved here
 * wholesale (not duplicated), Risk Radar's full 6-category breakdown
 * (previously only summarised elsewhere) gets its actual detail page, and
 * Supplier/Lender concentration -- which had computations but no screen
 * showing them -- are surfaced for the first time. Debt Coverage itself
 * stays a summary here with a link to Loans, since debt-specific tools
 * (DSCR detail, Interest Rate Shock, Debt Optimizer) now live there.
 */
export default function RiskManagementScreen() {
    const { transactions, loans, finance, inventory, settings, navigate, setCurrentScreen, navParams, assets, staff, user, language } = useApp();
    const currency = settings.currency || '₦';

    const [tab, setTab] = useState<Tab>(
        (['overview', 'concentration', 'seasonal', 'economic'] as Tab[]).includes(navParams?.tab as Tab) ? (navParams!.tab as Tab) : 'overview'
    );

    const risk         = useMemo(() => computeRiskScore(finance, loans, transactions, inventory), [finance, loans, transactions, inventory]);
    const riskRadar     = useMemo(() => computeRiskRadar(transactions, loans, settings?.macroAssumptions ?? [], new Date(), assets), [transactions, loans, settings?.macroAssumptions, assets]);
    const customerConc  = useMemo(() => computeCustomerConcentration(transactions), [transactions]);
    const supplierConc  = useMemo(() => computeSupplierConcentration(transactions), [transactions]);
    const supplierIntel = useMemo(() => computeSupplierIntelligence(transactions, inventory, currency), [transactions, inventory, currency]);
    const anomalies     = useMemo(() => computeTransactionAnomalies(transactions, currency), [transactions, currency]);
    const supplierPayments = useMemo(() => computeSupplierPaymentHistory(transactions), [transactions]);
    const supplierContinuity = useMemo(() => computeSupplierContinuityImpact(inventory, transactions), [inventory, transactions]);

    // Shares ONLY this one supplier's own purchase/payment history --
    // never the business's broader financials -- see
    // buildSupplierPaymentSnapshotExport's own comment for why that scope
    // matters. Matched by entityKey, not by display name: supplierIntel's
    // row picks its display name from the FIRST transaction seen for a
    // vendor, computeSupplierPaymentHistory picks its from the LAST --
    // the same real supplier can carry different casing/spelling across
    // those two transactions (hand-typed vs. bank-statement import), which
    // made a strict display-name match miss a supplier that genuinely has
    // history. entityKey is the same case-insensitive identity both
    // functions already group by internally, so it always agrees.
    // Guards against a fast double-tap kicking off two concurrent PDF
    // generations/share sheets for the same export.
    const sharingSnapshotRef = useRef(false);
    const shareSupplierPaymentSnapshot = async (supplierName: string) => {
        if (sharingSnapshotRef.current) return;
        sharingSnapshotRef.current = true;
        try {
            const key = entityKey(supplierName);
            const history = supplierPayments.find(h => h.supplierKey === key);
            if (!history) { showAlert(t(language, 'riskNotAvailableAlertTitle'), 'No purchase history found for this supplier yet.'); return; }
            try {
                const exportData = buildSupplierPaymentSnapshotExport(user?.businessName ?? 'My Business', history, currency);
                const filePath = await generatePDF(exportData);
                await sharePDF(filePath, exportData.title);
            } catch (e) {
                showAlert(t(language, 'error'), 'Failed to generate the payment snapshot. Please try again.');
            }
        } finally {
            sharingSnapshotRef.current = false;
        }
    };
    const lenderConc    = useMemo(() => computeLenderConcentration(loans), [loans]);
    const seasonal      = useMemo(() => computeSeasonalRisk(transactions), [transactions]);
    const expenseSeasonality = useMemo(() => computeExpenseSeasonalityPattern(transactions), [transactions]);
    const externalRisk  = useMemo(
        () => computeExternalRiskInsights(transactions, settings.macroAssumptions ?? []),
        [transactions, settings.macroAssumptions]
    );
    // How exposed THIS business's own revenue/costs actually are to each
    // assumption the owner has logged -- not a predicted inflation/demand
    // number of its own, just the owner's real % change translated into
    // what it would mean for their own books (externalFactorsPanel.ts).
    const externalFactorsPanel = useMemo(
        () => computeExternalFactorsPanel(transactions, settings.macroAssumptions ?? []),
        [transactions, settings.macroAssumptions]
    );
    const topExternalInsight = useMemo(
        () => [...externalRisk.insights].sort(
            (a, b) => (b.projectedImpact?.observedGrowthPct ?? 0) - (a.projectedImpact?.observedGrowthPct ?? 0)
        )[0],
        [externalRisk.insights]
    );

    // Overview's own reason to exist, separate from the Scoreboard's health
    // score (which already covers Business Health + a Risk Radar teaser):
    // pull the single worst signal out of each of THIS screen's other three
    // tabs (Concentration, Seasonal, Economic) into one triage list, so
    // opening this screen answers "which of these four areas needs my
    // attention right now" instead of restating numbers already shown
    // elsewhere.
    const worstConcentration = useMemo(() => {
        const candidates = [
            ...customerConc.filter(c => c.customer !== 'Unknown').map(c => ({ name: c.customer, kind: 'customer' as const, pct: c.percentage, risk: c.risk })),
            ...supplierConc.map(c => ({ name: c.supplier, kind: 'supplier' as const, pct: c.percentage, risk: c.risk })),
            ...lenderConc.map(c => ({ name: c.lenderName, kind: 'lender' as const, pct: c.percentage, risk: c.risk })),
        ];
        if (candidates.length === 0) return null;
        return candidates.sort((a, b) => b.pct - a.pct)[0];
    }, [customerConc, supplierConc, lenderConc]);

    const worstSeasonalMonth = useMemo(() => {
        const flagged = seasonal.filter(m => m.hasData && m.riskLevel !== 'low');
        if (flagged.length === 0) return null;
        const high = flagged.find(m => m.riskLevel === 'high');
        return high ?? flagged[0];
    }, [seasonal]);

    const MONTHS_GRID = [seasonal.slice(0, 6), seasonal.slice(6, 12)];

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <View style={s.headerRow}>
                <TouchableOpacity onPress={() => setCurrentScreen('dashboard')}>
                    <Text style={s.backBtn}>{t(language, 'riskBackToDashboardLabel')}</Text>
                </TouchableOpacity>
                <Text style={s.screenTitle}>{t(language, 'riskManagementScreenTitle')}</Text>
            </View>

            <View style={s.tabBar}>
                {TABS.map(tb => (
                    <TouchableOpacity key={tb.key} style={[s.tab, tab === tb.key && s.tabActive]} onPress={() => setTab(tb.key)}>
                        <Icon name={tb.icon} size={13} color={tab === tb.key ? Colors.primary : Colors.textMuted} />
                        <Text style={[s.tabText, tab === tb.key && s.tabTextActive]}>{t(language, tb.labelKey)}</Text>
                    </TouchableOpacity>
                ))}
            </View>

            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>

                {/* ── OVERVIEW ─────────────────────────────────────────── */}
                {tab === 'overview' && (
                    <>
                        {/* Business Health itself lives on the Scoreboard now
                            (score, factors, and their explanations) -- this
                            screen's job is the detail Scoreboard only teases:
                            triage across Concentration/Seasonal/Economic,
                            then the full Risk Radar breakdown below. */}
                        <TouchableOpacity style={[s.card, { borderLeftWidth: 4, borderLeftColor: riskLabel(risk.score, language).color }]} onPress={() => setCurrentScreen('scoreboard')} activeOpacity={0.85}>
                            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                                <RadialGauge displayValue={String(risk.score)} label={risk.grade} progress={risk.score / 100} color={riskLabel(risk.score, language).color} size={56} strokeWidth={6} />
                                <View style={{ flex: 1, marginLeft: 14 }}>
                                    <Text style={{ fontSize: 14, fontWeight: '700', color: riskLabel(risk.score, language).color }}>
                                        {t(language, 'riskBusinessHealthPrefix')} {riskLabel(risk.score, language).label}
                                    </Text>
                                    <Text style={s.cardSub}>{t(language, 'riskSeeFullBreakdownLink')}</Text>
                                </View>
                                <Icon name="chevron-right" size={16} color={Colors.textMuted} />
                            </View>
                        </TouchableOpacity>

                        <Text style={s.sectionTitle}>{t(language, 'riskBiggestExposuresTitle')}</Text>
                        <View style={s.card}>
                            <Text style={s.cardSub}>The single worst signal from each area below — not a repeat of the score above.</Text>
                            {worstConcentration && (
                                <TouchableOpacity style={s.exposureRow} onPress={() => setTab('concentration')} activeOpacity={0.7}>
                                    <RiskDot color={tierColor(worstConcentration.risk)} icon={tierIcon(worstConcentration.risk)} />
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.exposureLabel}>{t(language, 'riskTabConcentration')}: {worstConcentration.name}</Text>
                                        <Text style={s.exposureDetail}>
                                            {worstConcentration.pct.toFixed(0)}% of your {worstConcentration.kind === 'customer' ? 'revenue' : worstConcentration.kind === 'supplier' ? 'spend' : 'debt'} rests on this one {worstConcentration.kind}.
                                        </Text>
                                    </View>
                                    <Icon name="chevron-right" size={14} color={Colors.textMuted} />
                                </TouchableOpacity>
                            )}
                            {worstSeasonalMonth && (
                                <TouchableOpacity style={s.exposureRow} onPress={() => setTab('seasonal')} activeOpacity={0.7}>
                                    <RiskDot
                                        color={worstSeasonalMonth.riskLevel === 'high' ? Colors.expense : Colors.warning}
                                        icon={worstSeasonalMonth.riskLevel === 'high' ? 'alert-circle' : 'alert-triangle'}
                                    />
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.exposureLabel}>{t(language, 'riskTabSeasonal')}: {worstSeasonalMonth.month}</Text>
                                        <Text style={s.exposureDetail}>{worstSeasonalMonth.warning}</Text>
                                    </View>
                                    <Icon name="chevron-right" size={14} color={Colors.textMuted} />
                                </TouchableOpacity>
                            )}
                            {externalRisk.hasAssumptions && externalRisk.insights.length > 0 && (
                                <TouchableOpacity style={s.exposureRow} onPress={() => setTab('economic')} activeOpacity={0.7}>
                                    <RiskDot color={Colors.warning} icon="alert-triangle" />
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.exposureLabel}>{t(language, 'riskTabEconomic')}: {topExternalInsight.title.replace('⚠️ ', '')}</Text>
                                        <Text style={s.exposureDetail} numberOfLines={2}>{topExternalInsight.whatChanged}</Text>
                                    </View>
                                    <Icon name="chevron-right" size={14} color={Colors.textMuted} />
                                </TouchableOpacity>
                            )}
                            {!worstConcentration && !worstSeasonalMonth && !(externalRisk.hasAssumptions && externalRisk.insights.length > 0) && (
                                <Text style={s.empty}>{t(language, 'riskNothingStandingOutText')}</Text>
                            )}
                        </View>

                        <Text style={s.sectionTitle}>{t(language, 'riskRadarTitle')}</Text>
                        <View style={s.card}>
                            {riskRadar.categories.map(c => (
                                <View key={c.key} style={s.radarRow}>
                                    <RiskDot color={RISK_LEVEL_META[c.level].color} icon={RISK_LEVEL_META[c.level].icon} />
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.radarLabel}>{c.label}</Text>
                                        <Text style={s.radarSummary}>{c.summary}</Text>
                                    </View>
                                </View>
                            ))}
                            <NextStepLink text={t(language, 'riskDebtCoverageNextStepText')} onPress={() => navigate('loans')} />
                        </View>

                        <Text style={s.sectionTitle}>{t(language, 'riskTransactionAnomaliesTitle')}</Text>
                        <View style={s.card}>
                            <Text style={s.cardSub}>Patterns worth a second look, found automatically in your own recorded transactions — a possible duplicate payment, a charge far outside a vendor's usual range, or a sudden burst of entries on one day. Nothing here is blocked or changed; it's just flagged for you to check.</Text>
                            {!anomalies.available ? (
                                <Text style={s.empty}>{anomalies.reason}</Text>
                            ) : anomalies.flags.length === 0 ? (
                                <Text style={s.empty}>{anomalies.summary}</Text>
                            ) : anomalies.flags.slice(0, 8).map((flag, i) => {
                                const meta = flag.severity === 'warning' ? RISK_LEVEL_META.high : RISK_LEVEL_META.medium;
                                const inner = (
                                    <>
                                        <RiskDot color={meta.color} icon={meta.icon} />
                                        <View style={{ flex: 1 }}>
                                            <Text style={s.radarSummary}>{flag.message}</Text>
                                        </View>
                                        {flag.searchHint && <Icon name="chevron-right" size={14} color={Colors.textMuted} />}
                                    </>
                                );
                                return flag.searchHint ? (
                                    <TouchableOpacity key={i} style={s.radarRow} activeOpacity={0.7} onPress={() => navigate('transactions', { search: flag.searchHint })}>
                                        {inner}
                                    </TouchableOpacity>
                                ) : (
                                    <View key={i} style={s.radarRow}>
                                        {inner}
                                    </View>
                                );
                            })}
                        </View>
                    </>
                )}

                {/* ── CONCENTRATION ─────────────────────────────────────── */}
                {tab === 'concentration' && (
                    <>
                        <View style={s.card}>
                            <Text style={s.cardTitle}>{t(language, 'riskCustomerDependencyTitle')}</Text>
                            <Text style={s.cardSub}>If one customer accounts for 40%+ of revenue, your business is exposed if they leave.</Text>
                            {customerConc.length === 0 ? (
                                <Text style={s.empty}>{t(language, 'riskAddIncomeCustomerNamesEmptyText')}</Text>
                            ) : customerConc.slice(0, 8).map((c, i) => (
                                <View key={i} style={s.concRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.concName}>{c.customer}</Text>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 3 }}>
                                            <MiniBar pct={c.percentage} color={tierColor(c.risk)} />
                                            <Text style={s.concPct}>{c.percentage.toFixed(1)}%</Text>
                                        </View>
                                    </View>
                                    <RiskBadge risk={c.risk} />
                                </View>
                            ))}
                            {(() => {
                                const topRisk = customerConc.find(c => c.risk === 'high');
                                if (!topRisk) return null;
                                // Same "Unknown" bucket as Supplier Dependency
                                // Risk below -- income transactions with no
                                // customer name recorded. Nothing to look up
                                // in Invoices for a customer that isn't named.
                                return topRisk.customer === 'Unknown' ? (
                                    <NextStepLink
                                        text={t(language, 'riskAddCustomerNamesLink')}
                                        onPress={() => navigate('transactions', { filter: 'income' })}
                                    />
                                ) : (
                                    <NextStepLink text={t(language, 'riskReviewCustomerInvoicesLink')} onPress={() => navigate('invoices')} />
                                );
                            })()}
                            {/* Same ranked customer list, paired there with
                                Cost Exposure instead of Supplier Dependency
                                Risk below -- pointed at explicitly so the two
                                full views of the same concentration data
                                don't read as unrelated. */}
                            <NextStepLink
                                text={t(language, 'riskFullRankedBreakdownLink')}
                                onPress={() => navigate('transactions', { tab: 'revenue' })}
                            />
                        </View>

                        <View style={s.card}>
                            <Text style={s.cardTitle}>{t(language, 'riskSupplierDependencyTitle')}</Text>
                            <Text style={s.cardSub}>Relying on one supplier for 40%+ of spend leaves you exposed to their price rises or a supply break.</Text>
                            {supplierConc.length === 0 ? (
                                <Text style={s.empty}>{t(language, 'riskAddExpenseVendorEmptyText')}</Text>
                            ) : supplierConc.slice(0, 8).map((c, i) => (
                                <View key={i} style={s.concRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.concName}>{c.supplier}</Text>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 3 }}>
                                            <MiniBar pct={c.percentage} color={tierColor(c.risk)} />
                                            <Text style={s.concPct}>{c.percentage.toFixed(1)}%</Text>
                                        </View>
                                    </View>
                                    <RiskBadge risk={c.risk} />
                                </View>
                            ))}
                            {supplierContinuity.available && (
                                <View style={s.continuityBox}>
                                    <Icon name="alert-triangle" size={14} color={Colors.warning} />
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.continuityText}>{supplierContinuity.narrative}</Text>
                                        {supplierContinuity.minDaysOfStockLeft !== null && (
                                            <Text style={s.continuitySub}>
                                                {formatCurrency(supplierContinuity.valueAtRisk, currency)} of stock from this supplier at risk across {supplierContinuity.itemsSupplied.length} item{supplierContinuity.itemsSupplied.length > 1 ? 's' : ''}.
                                            </Text>
                                        )}
                                    </View>
                                </View>
                            )}
                            {(() => {
                                const topRisk = supplierConc.find(c => c.risk === 'high');
                                if (!topRisk) return null;
                                // "Unknown" is the bucket for expenses with no
                                // vendor recorded at all -- there's no name to
                                // search for, so searching literal "Unknown"
                                // text against transactions would just come up
                                // empty. Point at the real fix instead: get
                                // vendor names recorded so this concentration
                                // can even be attributed to a real supplier.
                                return topRisk.supplier === 'Unknown' ? (
                                    <NextStepLink
                                        text={t(language, 'riskAddVendorNamesLink')}
                                        onPress={() => navigate('transactions', { filter: 'expense' })}
                                    />
                                ) : (
                                    <NextStepLink
                                        text={t(language, 'riskReviewSupplierExpensesLink')}
                                        onPress={() => navigate('transactions', { filter: 'expense', search: topRisk.supplier })}
                                    />
                                );
                            })()}
                        </View>

                        {supplierIntel.available && (
                            <View style={s.card}>
                                <Text style={s.cardTitle}>{t(language, 'riskSupplierIntelligenceTitle')}</Text>
                                <Text style={s.cardSub}>Purchase frequency and cost trend for each supplier, plus current payment terms and logistics spend.</Text>
                                {supplierIntel.suppliers.slice(0, 8).map((sp, i) => (
                                    <View key={i} style={[s.concRow, { flexDirection: 'column', alignItems: 'stretch' }]}>
                                        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                                            <Text style={s.concName}>{sp.supplier}</Text>
                                            <Text style={s.concPct}>{formatCurrency(sp.totalSpent, currency)}</Text>
                                        </View>
                                        <Text style={[s.cardSub, { marginTop: 2, marginBottom: sp.priceCreep ? 2 : 0 }]}>{sp.frequencyLabel}</Text>
                                        {sp.priceCreep && (
                                            <Text style={[s.cardSub, { color: Colors.warning }]}>⚠ {sp.priceCreep.message}</Text>
                                        )}
                                        <Text
                                            style={[s.cardSub, { color: Colors.primary, marginTop: 4 }]}
                                            onPress={() => shareSupplierPaymentSnapshot(sp.supplier)}
                                        >
                                            {t(language, 'riskSharePaymentSnapshotPrefix')} {sp.supplier} →
                                        </Text>
                                    </View>
                                ))}
                                <Text style={[s.cardSub, { marginTop: 8 }]}>
                                    Current supplier payment terms: about {Math.round(supplierIntel.currentPayablesDays)} days.
                                    {' '}<Text style={{ color: Colors.primary }} onPress={() => navigate('reports', { reportSection: 'statements', reportTab: 'workingcapitalhealth' })}>{t(language, 'riskSeePaymentTermsTrendLink')}</Text>
                                </Text>
                                {supplierIntel.logistics?.available && (
                                    <Text style={[s.cardSub, { marginTop: 6 }]}>🚚 {supplierIntel.logistics.message}</Text>
                                )}
                                {supplierIntel.inventoryTurnover.length > 0 && supplierIntel.inventoryTurnover.map((st, i) => (
                                    <Text key={i} style={[s.cardSub, { marginTop: 4 }]}>📦 {st.supplier}: {st.summary}</Text>
                                ))}
                            </View>
                        )}

                        <View style={s.card}>
                            <Text style={s.cardTitle}>{t(language, 'riskLenderDependencyTitle')}</Text>
                            <Text style={s.cardSub}>Debt concentrated with one lender means their policies (or a relationship breakdown) can move your whole debt position.</Text>
                            {lenderConc.length === 0 ? (
                                <Text style={s.empty}>{t(language, 'riskNoActiveLoanBalancesEmptyText')}</Text>
                            ) : lenderConc.slice(0, 8).map((c, i) => (
                                <View key={i} style={s.concRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.concName}>{c.lenderName}</Text>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 3 }}>
                                            <MiniBar pct={c.percentage} color={tierColor(c.risk)} />
                                            <Text style={s.concPct}>{c.percentage.toFixed(1)}%</Text>
                                        </View>
                                    </View>
                                    <RiskBadge risk={c.risk} />
                                </View>
                            ))}
                            <NextStepLink text={t(language, 'riskManageLoansLendersLink')} onPress={() => navigate('loans')} />
                        </View>
                    </>
                )}

                {/* ── SEASONAL ──────────────────────────────────────────── */}
                {tab === 'seasonal' && (
                    <View style={s.card}>
                        <Text style={s.cardTitle}>{t(language, 'riskSeasonalPatternsTitle')}</Text>
                        <Text style={s.cardSub}>Months where your revenue is historically low or high.</Text>
                        {MONTHS_GRID.map((row, ri) => (
                            <View key={ri} style={s.seasonRow}>
                                {row.map((m, i) => {
                                    const color = m.riskLevel === 'high' ? Colors.expense : m.riskLevel === 'medium' ? Colors.warning : m.riskLevel === 'unknown' ? Colors.textMuted : Colors.income;
                                    const icon: IconName = m.riskLevel === 'high' ? 'x-circle' : m.riskLevel === 'medium' ? 'alert-triangle' : m.riskLevel === 'unknown' ? 'help-circle' : 'check-circle';
                                    return (
                                        <View key={i} style={[s.seasonCell, { borderColor: m.riskLevel === 'unknown' ? Colors.border : color }]}>
                                            <Text style={s.seasonMonth}>{m.month}</Text>
                                            <Icon name={icon} size={15} color={color} />
                                        </View>
                                    );
                                })}
                            </View>
                        ))}
                        {seasonal.filter(m => m.hasData && m.riskLevel !== 'low').map((m, i) => (
                            <Text key={i} style={[s.seasonWarning, { color: m.riskLevel === 'high' ? Colors.expense : Colors.warning }]}>
                                {m.warning}
                            </Text>
                        ))}
                    </View>
                )}

                {/* Expenses have their own seasonal rhythm -- a rent review,
                    a stock-up before a busy season, year-end bonuses -- that
                    doesn't necessarily line up with when revenue peaks or
                    dips. Same real month-of-year pattern already computed
                    for behavioralProfile.ts's narrative, given its own
                    section here since a cost spike and a revenue dip are
                    different risks even when they land in the same month. */}
                {tab === 'seasonal' && (
                    <View style={s.card}>
                        <Text style={s.cardTitle}>{t(language, 'riskExpenseSeasonalityTitle')}</Text>
                        <Text style={s.cardSub}>Months where your costs historically run above or below your own average.</Text>
                        {!expenseSeasonality.available ? (
                            <Text style={s.empty}>
                                Needs at least {expenseSeasonality.minMonthsRequired} months of history to detect a pattern — {expenseSeasonality.monthsOfHistory} so far.
                            </Text>
                        ) : expenseSeasonality.peakMonths.length === 0 && expenseSeasonality.troughMonths.length === 0 ? (
                            <Text style={s.empty}>{t(language, 'riskCostsEvenEmptyText')}</Text>
                        ) : (
                            <>
                                {expenseSeasonality.peakMonths.map(m => (
                                    <Text key={`peak-${m.month}`} style={[s.seasonWarning, { color: Colors.expense }]}>
                                        {m.monthName} costs typically run {Math.round((m.index - 1) * 100)}% above average ({m.sampleCount} year{m.sampleCount === 1 ? '' : 's'} of data) — budget ahead for it.
                                    </Text>
                                ))}
                                {expenseSeasonality.troughMonths.map(m => (
                                    <Text key={`trough-${m.month}`} style={[s.seasonWarning, { color: Colors.income }]}>
                                        {m.monthName} costs typically run {Math.round((1 - m.index) * 100)}% below average ({m.sampleCount} year{m.sampleCount === 1 ? '' : 's'} of data).
                                    </Text>
                                ))}
                            </>
                        )}
                    </View>
                )}

                {/* ── ECONOMIC ──────────────────────────────────────────── */}
                {tab === 'economic' && (
                    <>
                        <View style={s.card}>
                            <Text style={s.cardTitle}>{t(language, 'riskEconomicAssumptionsTitle')}</Text>
                            <Text style={s.cardSub}>
                                Beliefs you've logged about external factors (fuel, FX, interest rates, inflation…) linked to the
                                expense categories they actually affect.
                            </Text>
                            {(settings.macroAssumptions ?? []).length === 0 ? (
                                <>
                                    <Text style={s.empty}>{t(language, 'riskNoAssumptionsEmptyText')}</Text>
                                    {/* Most owners don't already know what an
                                        "economic assumption" is supposed to
                                        be -- these are the four things that
                                        most commonly move an SME's costs,
                                        with a plain question and where to
                                        actually check, so a blank state
                                        doesn't leave someone with no macro
                                        background stuck. */}
                                    <Text style={s.suggestTitle}>{t(language, 'riskSuggestStartTitle')}</Text>
                                    {MACRO_ASSUMPTION_SUGGESTIONS.map(sug => (
                                        <View key={sug.driver} style={s.suggestRow}>
                                            <Text style={s.suggestLabel}>{sug.label}</Text>
                                            <Text style={s.suggestPrompt}>{sug.prompt}</Text>
                                            <Text style={s.suggestWhere}>💡 {sug.whereToCheck}</Text>
                                            {sug.driver === 'fx' ? <LiveFxSuggestionCard /> : <AdminRateReferenceCard driver={sug.driver} />}
                                        </View>
                                    ))}
                                </>
                            ) : (settings.macroAssumptions ?? []).map(a => {
                                const item = externalFactorsPanel.items.find(i => i.id === a.id);
                                return (
                                    <View key={a.id} style={s.assumptionRow}>
                                        <View style={{ flex: 1 }}>
                                            <View style={s.assumptionHeaderRow}>
                                                <Text style={s.concName}>{a.label}</Text>
                                                {item && (
                                                    <View style={[s.impactBadge, { backgroundColor: IMPACT_LEVEL_COLOR[item.impactLevel] + '22' }]}>
                                                        <Text style={[s.impactBadgeText, { color: IMPACT_LEVEL_COLOR[item.impactLevel] }]}>
                                                            {item.impactLevel === 'positive' ? t(language, 'riskTailwindBadge') : `${item.impactLevel.toUpperCase()} ${t(language, 'riskSensitivitySuffix')}`}
                                                        </Text>
                                                    </View>
                                                )}
                                            </View>
                                            <Text style={s.assumptionMeta}>
                                                {DRIVER_LABEL[a.driver]} · {a.changePct >= 0 ? '+' : ''}{a.changePct}% over {a.periodMonths}mo
                                                {a.linkedCategories.length > 0 ? ` · linked: ${a.linkedCategories.join(', ')}` : ''}
                                            </Text>
                                            {/* How sensitive THIS business actually is -- real exposure (%
                                                of recent revenue running through what this affects, or the
                                                demand/revenue-trend match) and whether it's already showing
                                                up in the business's own numbers, not just the raw assumption
                                                restated. */}
                                            {item && <Text style={s.sensitivitySentence}>{item.sentence}</Text>}
                                        </View>
                                    </View>
                                );
                            })}
                            <NextStepLink text={t(language, 'riskAddEditAssumptionsLink')} onPress={() => setCurrentScreen('macro-assumptions')} />
                        </View>

                        {externalFactorsPanel.summarySentence && (
                            <View style={s.card}>
                                <Text style={s.cardTitle}>{t(language, 'riskSensitivityMicroMacroTitle')}</Text>
                                <Text style={s.cardSub}>
                                    What your logged assumptions would mean for this business specifically, based on how much of your
                                    own revenue and costs actually run through what they affect.
                                </Text>
                                <Text style={s.insightBody}>{externalFactorsPanel.summarySentence}</Text>
                            </View>
                        )}

                        <View style={s.card}>
                            <Text style={s.cardTitle}>{t(language, 'riskEconomicRiskInsightsTitle')}</Text>
                            <Text style={s.cardSub}>
                                Only fires when a linked assumption is corroborated by your own rising spend — not just because a
                                headline exists.
                            </Text>
                            {!externalRisk.available ? (
                                <Text style={s.empty}>{externalRisk.reason ?? t(language, 'riskNotEnoughHistoryEmptyText')}</Text>
                            ) : !externalRisk.hasAssumptions ? (
                                <Text style={s.empty}>{t(language, 'riskAddAssumptionUnlockText')}</Text>
                            ) : externalRisk.insights.length === 0 ? (
                                <Text style={s.empty}>{t(language, 'riskNoEconomicRisksText')}</Text>
                            ) : (
                                <View style={s.insightCard}>
                                    <Text style={s.insightTitle}>{topExternalInsight.title}</Text>
                                    <Text style={s.insightBody}>
                                        {externalRisk.insights.length > 1
                                            ? `+ ${externalRisk.insights.length - 1} more economic risk${externalRisk.insights.length - 1 > 1 ? 's' : ''} showing up in your spending.`
                                            : topExternalInsight.whatChanged}
                                    </Text>
                                </View>
                            )}
                            <NextStepLink text={t(language, 'riskSeeFullCostTrajectoryLink')} onPress={() => navigate('transactions', { tab: 'exposure' })} />
                        </View>

                        {/* MacroShield -- moved here from the Dashboard's
                            "Show More Insights" fold. It answers the same
                            question this tab's assumptions list is already
                            asking ("what's happening with inflation/FX/
                            demand"), just made concrete: drag a shock and
                            see exactly which month it would put cash below
                            zero. One home for "what external economics do to
                            this business," not a card bolted onto the
                            Dashboard that most owners never asked for. */}
                        <MacroShieldSimulator
                            currency={currency}
                            transactions={transactions}
                            loans={loans}
                            finance={finance}
                            staff={staff}
                            minReserve={parseFloat(settings?.minReserve || '') || DEFAULT_THRESHOLDS.lowCashThreshold}
                            macroAssumptions={settings?.macroAssumptions ?? []}
                            onAddMacroAssumption={() => setCurrentScreen('macro-assumptions')}
                            onSeeFullImpact={(shock) => navigate('macroshield-detail', {
                                macroShieldInflationPct: shock.inflationPct,
                                macroShieldFxDevaluationPct: shock.fxDevaluationPct,
                                macroShieldRevenueImpactPct: shock.revenueImpactPct,
                            })}
                        />
                    </>
                )}

            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

// Live USD→[business currency] rate, fetched from a real public FX feed
// (see macroFeed.ts / supabase/functions/macro-feed) -- a concrete,
// non-fabricated starting point for the FX macro assumption, for a
// business owner with no idea what "% change over 3 months" even means to
// estimate on their own. This device builds its own short rate history on
// repeat visits (there's no free historical FX endpoint), so the first few
// visits can only show today's rate; once at least MIN_SNAPSHOT_AGE_DAYS of
// history exists, it also suggests a real % change to prefill. The owner
// still reviews and completes the assumption on the Add form -- this never
// saves one on its own.
function LiveFxSuggestionCard() {
    const { settings, navigate, isDemoMode, language } = useApp();
    const currency = settings.currency;
    const [status, setStatus] = useState<'loading' | 'unavailable' | 'ready'>('loading');
    const [rate, setRate] = useState<LiveFxRate | null>(null);
    const [suggestion, setSuggestion] = useState<FxChangeSuggestion | null>(null);

    useEffect(() => {
        if (!currency || currency === 'USD') return;
        let cancelled = false;
        (async () => {
            const live = await fetchLiveFxRate('USD', currency);
            if (cancelled) return;
            if (!live) { setStatus('unavailable'); return; }

            const today = localDateStr();
            // Demo businesses promise "nothing will be saved" -- still show
            // the live rate, just don't persist a snapshot history for them.
            const history = isDemoMode ? [] : (await loadFxSnapshots()) ?? [];
            const change = computeFxChangeSuggestion(history, 'USD', currency, live.rate, today, 3);
            if (cancelled) return;
            setRate(live);
            setSuggestion(change);
            setStatus('ready');

            if (!isDemoMode) {
                const updated = recordFxSnapshot(history, 'USD', currency, live.rate, today);
                saveFxSnapshots(updated).catch(() => {});
            }
        })();
        return () => { cancelled = true; };
    }, [currency, isDemoMode]);

    if (!currency || currency === 'USD') return null; // no FX relevance for a business already priced in USD
    if (status === 'loading') {
        return <Text style={[s.suggestWhere, { marginTop: 4 }]}>Checking today's live USD→{currency} rate…</Text>;
    }
    // Never show a broken widget -- if the feed is unreachable, the plain
    // prompt/whereToCheck text above this already covers self-reporting.
    if (status === 'unavailable' || !rate) return null;

    return (
        <View style={s.liveFxBox}>
            <View style={s.badgeRow}>
                <Icon name="wifi" size={11} color={Colors.income} />
                <Text style={s.liveFxLabel}>{t(language, 'riskLiveMarketRateBadge')}</Text>
            </View>
            <Text style={s.liveFxRate}>1 USD = {currency}{rate.rate.toLocaleString(undefined, { maximumFractionDigits: 2 })}</Text>
            {suggestion ? (
                <Text style={s.liveFxChange}>
                    {suggestion.changePct >= 0 ? '+' : ''}{suggestion.changePct.toFixed(1)}% vs {suggestion.actualMonthsSpanned < 1 ? 'a couple weeks ago' : `~${suggestion.actualMonthsSpanned} mo ago`} (both rates this app actually recorded)
                </Text>
            ) : (
                <Text style={s.liveFxNote}>{t(language, 'riskCheckBackWeeksText')}</Text>
            )}
            <TouchableOpacity
                style={s.liveFxBtn}
                onPress={() => navigate('macro-assumptions', {
                    prefill: {
                        driver: 'fx',
                        label: `USD/${currency} exchange rate`,
                        changePct: suggestion?.changePct,
                        periodMonths: suggestion ? Math.max(1, Math.round(suggestion.actualMonthsSpanned)) : 3,
                        source: `Live market rate (${rate.source})`,
                        confidence: 'high' as const,
                    },
                })}
            >
                <Text style={s.liveFxBtnText}>{t(language, 'riskUseThisBtn')}</Text>
            </TouchableOpacity>
        </View>
    );
}

// Quad360's own maintained reference figure for a driver with no free
// live-data API (see fetchAdminMacroRates/migration 049) -- shown only
// when Quad360 has actually set one for this driver; never fabricates a
// number, same "nothing to show" discipline as LiveFxSuggestionCard above
// when the live feed is unreachable. 'medium' confidence, not 'high' like
// the live FX rate -- this is a periodically-updated manual figure, not a
// real-time market read, and the owner should weigh it accordingly.
function AdminRateReferenceCard({ driver }: { driver: MacroDriver }) {
    const { navigate, language } = useApp();
    const [status, setStatus] = useState<'loading' | 'unavailable' | 'ready'>('loading');
    const [rate, setRate] = useState<AdminMacroRate | null>(null);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const rates = await fetchAdminMacroRates();
            if (cancelled) return;
            const match = rates?.find(r => r.driver === driver) ?? null;
            if (!match) { setStatus('unavailable'); return; }
            setRate(match);
            setStatus('ready');
        })();
        return () => { cancelled = true; };
    }, [driver]);

    if (status !== 'ready' || !rate) return null;

    return (
        <View style={s.liveFxBox}>
            <View style={s.badgeRow}>
                <Icon name="info" size={11} color={Colors.primary} />
                <Text style={s.liveFxLabel}>{t(language, 'riskQuad360ReferenceBadge')}</Text>
            </View>
            <Text style={s.liveFxRate}>
                {rate.label}: {rate.changePct >= 0 ? '+' : ''}{rate.changePct}% over {rate.periodMonths}mo
            </Text>
            <Text style={s.liveFxNote}>
                As of {rate.asOf} · {rate.source}{rate.note ? ` — ${rate.note}` : ''}
            </Text>
            <TouchableOpacity
                style={s.liveFxBtn}
                onPress={() => navigate('macro-assumptions', {
                    prefill: {
                        driver: rate.driver,
                        label: rate.label,
                        changePct: rate.changePct,
                        periodMonths: rate.periodMonths,
                        source: rate.source,
                        confidence: 'medium' as const,
                    },
                })}
            >
                <Text style={s.liveFxBtnText}>{t(language, 'riskUseThisBtn')}</Text>
            </TouchableOpacity>
        </View>
    );
}

// A small tinted circle around a colored Icon -- replaces the raw emoji
// (🔴🟡🟢) previously used as row leads on Overview's Exposures/Risk Radar
// lists, matching the Icon-based status language the rest of the app (Cash
// Flow's alert-circle/alert-triangle/check-circle, RiskBadge below) already
// uses instead of emoji.
function RiskDot({ color, icon }: { color: string; icon: IconName }) {
    return (
        <View style={[s.riskDot, { backgroundColor: color + '18' }]}>
            <Icon name={icon} size={12} color={color} />
        </View>
    );
}

function RiskBadge({ risk }: { risk: 'low' | 'medium' | 'high' }) {
    const { language } = useApp();
    const color = tierColor(risk);
    return (
        <View style={[s.riskBadge, { backgroundColor: color + '20' }]}>
            <Icon name={tierIcon(risk)} size={11} color={color} />
            <Text style={[s.riskBadgeText, { color }]}>
                {risk === 'high' ? t(language, 'riskBadgeHighLabel') : risk === 'medium' ? t(language, 'riskBadgeMedLabel') : t(language, 'riskBadgeLowLabel')}
            </Text>
        </View>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg, paddingBottom: 100 },
    headerRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm, gap: Spacing.md },
    backBtn: { color: Colors.primary, fontSize: 14 },
    screenTitle: { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary },

    tabBar: { flexDirection: 'row', backgroundColor: Colors.surface, borderBottomWidth: 1, borderBottomColor: Colors.border },
    tab: { flex: 1, paddingVertical: 12, alignItems: 'center', gap: 3, flexDirection: 'row', justifyContent: 'center' },
    tabActive: { borderBottomWidth: 3, borderBottomColor: Colors.primary },
    tabText: { fontSize: 11.5, color: Colors.textMuted, fontWeight: '600' },
    tabTextActive: { color: Colors.primary },

    sectionTitle: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginBottom: 8, marginTop: 4 },
    card: { backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardTitle: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4 },
    cardSub: { fontSize: 12, color: Colors.textMuted, lineHeight: 17, marginBottom: 12 },
    empty: { color: Colors.textMuted, fontSize: 13, textAlign: 'center', paddingVertical: 8 },

    exposureRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    exposureLabel: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    exposureDetail: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginTop: 2 },

    miniBarTrack: { height: 5, backgroundColor: Colors.border, borderRadius: 3, flex: 1 },
    miniBarFill: { height: 5, borderRadius: 3 },

    radarRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.border },
    radarLabel: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    radarSummary: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginTop: 2 },

    riskDot: { width: 22, height: 22, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center', marginTop: 1 },

    concRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.border, gap: 10 },
    concName: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    concPct: { fontSize: 11, color: Colors.textMuted, marginLeft: 6 },
    continuityBox: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: Colors.warning + '14', borderRadius: Radius.sm, padding: Spacing.md, marginTop: Spacing.sm },
    continuityText: { fontSize: 12.5, color: Colors.textPrimary, lineHeight: 17 },
    continuitySub: { fontSize: 11, color: Colors.textMuted, marginTop: 4, lineHeight: 15 },
    riskBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: Radius.pill },
    riskBadgeText: { fontSize: 10.5, fontWeight: '700' },

    seasonRow: { flexDirection: 'row', gap: 6, marginBottom: 6 },
    seasonCell: { flex: 1, alignItems: 'center', paddingVertical: 8, borderWidth: 1, borderRadius: 8, gap: 3 },
    seasonMonth: { fontSize: 10, color: Colors.textSecondary },
    seasonWarning: { fontSize: 12, lineHeight: 18, marginTop: 6 },

    assumptionRow: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.border },
    assumptionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    assumptionMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 2, lineHeight: 16 },
    sensitivitySentence: { fontSize: 12, color: Colors.textSecondary, marginTop: 6, lineHeight: 17 },
    impactBadge: { borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
    impactBadgeText: { fontSize: 9.5, fontWeight: '800' },

    suggestTitle: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary, marginTop: 10, marginBottom: 8 },
    suggestRow: { paddingVertical: 8, borderTopWidth: 1, borderTopColor: Colors.border },
    suggestLabel: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    suggestPrompt: { fontSize: 12, color: Colors.textSecondary, marginTop: 2, lineHeight: 17 },
    suggestWhere: { fontSize: 11, color: Colors.textMuted, marginTop: 4, lineHeight: 15 },
    liveFxBox: { marginTop: 10, padding: 10, borderRadius: Radius.md, backgroundColor: Colors.income + '10', borderWidth: 1, borderColor: Colors.income + '30' },
    badgeRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
    liveFxLabel: { fontSize: 9.5, fontWeight: '700', color: Colors.income, letterSpacing: 0.5 },
    liveFxRate: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginTop: 4 },
    liveFxChange: { fontSize: 11, color: Colors.textSecondary, marginTop: 3, lineHeight: 15 },
    liveFxNote: { fontSize: 11, color: Colors.textMuted, marginTop: 3, fontStyle: 'italic' },
    liveFxBtn: { marginTop: 8, alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 12, borderRadius: Radius.sm, backgroundColor: Colors.income },
    liveFxBtnText: { fontSize: 12, fontWeight: '700', color: '#fff' },

    insightCard: { backgroundColor: Colors.bg, borderRadius: 10, padding: 12, marginBottom: 8 },
    insightTitle: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4 },
    insightBody: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginBottom: 4 },
});
