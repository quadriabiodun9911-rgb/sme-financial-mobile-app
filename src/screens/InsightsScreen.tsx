import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    SafeAreaView, ScrollView, View, Text, StyleSheet,
    TouchableOpacity, LayoutAnimation, Platform, UIManager, useWindowDimensions,
    Animated, Easing,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import { getTopCategories, computeRiskScore, getMonthlyExpenseAverage, computePaymentOptimiser, formatCurrency } from '../utils/finance';
import { performFinancialDiagnosis } from '../utils/financialDiagnosisEngine';
import { computeQualityOfGrowth } from '../utils/qualityOfGrowth';
import { computeDirectionVsStatus } from '../utils/directionVsStatus';
import { computeDecisionCentre, DecisionCentreItem, DecisionBucket } from '../utils/decisionCentre';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { trackInsightViewed } from '../utils/analytics';
import { localDateStr } from '../utils/localDate';
import { isOverdueTransaction } from '../utils/overdueTransactions';
import { t, TranslationKey } from '../utils/i18n';

if (Platform.OS === 'android') {
    UIManager.setLayoutAnimationEnabledExperimental?.(true);
}

const BUCKET_CONFIG: Record<DecisionBucket, { labelKey: TranslationKey; color: string; bg: string; icon: IconName }> = {
    'act-now':  { labelKey: 'actNowLabel',    color: Colors.expense, bg: 'rgba(239,68,68,0.1)',  icon: 'alert-circle' },
    watch:      { labelKey: 'watchLabel',     color: Colors.warning, bg: 'rgba(245,158,11,0.1)', icon: 'alert-triangle' },
    improving:  { labelKey: 'improvingLabel', color: Colors.income,  bg: 'rgba(16,185,129,0.1)', icon: 'trending-up' },
};

// ─── Component ────────────────────────────────────────────────────────────────

export default function InsightsScreen() {
    const { finance, settings, transactions, invoices, loans, inventory, assets, setCurrentScreen, navigate, isDemoMode, language } = useApp() as ReturnType<typeof useApp>;
    const { currency, targetMargin, minReserve } = settings;

    const [decisionCentreExpanded, setDecisionCentreExpanded] = useState(true);
    // Keyed by bucket+title, not array index -- decisionItems is recomputed
    // from live financial data on every render, so if a background update
    // (e.g. the incoming-payment claim effects on Dashboard) changes which
    // items qualify or their order, an index-based key would stay "open" on
    // whatever now sits at that position instead of the item the user
    // actually expanded.
    const [expandedAction, setExpandedAction] = useState<string | null>(null);
    // Desktop-optimized layout: the simple stat/list cards below (Performance
    // Overview, Cash Reserve Check, Tax Position, Top Expense Categories,
    // Income Sources) flow into a 2-column grid on a wide viewport instead
    // of stacking -- same isWide/1000px pattern as Dashboard and Scoreboard.
    const { width: insightsWidth } = useWindowDimensions();
    const isWideInsights = Platform.OS === 'web' && insightsWidth >= 1000;

    useEffect(() => {
        if (!isDemoMode) trackInsightViewed('decision-centre');
    }, [isDemoMode]);

    const topExpenses = useMemo(() => getTopCategories(transactions, 'expense', 5), [transactions]);
    const topIncome   = useMemo(() => getTopCategories(transactions, 'income', 5), [transactions]);

    // Formerly Fractional CFO's "Quick Wins" tab. Its other two cards were
    // confirmed duplicates (Pricing Opportunity vs. Analysis & Decisions'
    // own What If? "Raise Prices" scenario, which does the same thing with
    // any percentage plus real profit/margin/runway impact; Where Your
    // Money Goes vs. this screen's own Top Expense Categories card below)
    // and were dropped rather than moved. This is the one card with no
    // existing duplicate anywhere -- urgent/soon pay-or-collect items,
    // which belongs on the "what needs a decision" screen.
    const paymentActions = useMemo(() => computePaymentOptimiser(transactions, invoices, finance.cashBalance), [transactions, invoices, finance.cashBalance]);

    const marginDiff = (isNaN(finance.margin) ? 0 : finance.margin) - (parseFloat(targetMargin) || 0);
    const reserveOk = finance.cashBalance >= parseFloat(minReserve);

    const { pendingAR, pendingAP, totalAR, totalAP, recurringCount, overdueCount } = useMemo(() => {
        const ar = transactions.filter(tx => tx.type === 'income' && (tx.status === 'pending' || tx.status === 'overdue'));
        const ap = transactions.filter(tx => tx.type === 'expense' && (tx.status === 'pending' || tx.status === 'overdue'));
        return {
            pendingAR: ar,
            pendingAP: ap,
            totalAR: ar.reduce((s, tx) => s + (tx.amount ?? 0), 0),
            totalAP: ap.reduce((s, tx) => s + (tx.amount ?? 0), 0),
            recurringCount: transactions.filter(tx => tx.isRecurring).length,
            // isOverdueTransaction, not a raw status check -- nothing ever
            // writes status: 'overdue' onto a real transaction, so this
            // always read 0 regardless of how much AR/AP was genuinely
            // overdue.
            overdueCount: transactions.filter(tx => isOverdueTransaction(tx)).length,
        };
    }, [transactions]);

    // Decision Centre -- Act Now / Watch pulled from performFinancialDiagnosis's
    // own severity-ranked diagnoses (the same Early Warning Signals shown on
    // Financial Assessment), Improving from computeDirectionVsStatus (the
    // same rows the Scoreboard's own Direction vs Status card shows). See
    // decisionCentre.ts -- nothing here is scored independently.
    const diagnosis = useMemo(
        () => performFinancialDiagnosis(transactions, invoices, finance.cashBalance, getMonthlyExpenseAverage(finance.expense, transactions), currency, loans, inventory, assets, settings.industry),
        [transactions, invoices, finance, currency, loans, inventory, assets, settings.industry],
    );
    const directionVsStatus = useMemo(() => {
        const risk = computeRiskScore(finance, loans, transactions, inventory);
        const growthQuality = computeQualityOfGrowth(transactions, assets, loans, settings.macroAssumptions ?? []);
        return computeDirectionVsStatus(risk, growthQuality);
    }, [finance, loans, transactions, inventory, assets, settings.macroAssumptions]);
    const decisionCentre = useMemo(() => computeDecisionCentre(diagnosis, directionVsStatus), [diagnosis, directionVsStatus]);

    const decisionItems: DecisionCentreItem[] = [...decisionCentre.actNow, ...decisionCentre.watch, ...decisionCentre.improving];

    const toggleAction = (key: string) => {
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
        setExpandedAction(prev => (prev === key ? null : key));
    };

    return (
        <SafeAreaView style={styles.safe}>
            <Header />
            <ScrollView style={styles.scroll}>
                <View style={styles.pad}>
                    <Text style={styles.title}>{t(language, 'insightsScreenTitle')}</Text>

                    {/* Quick stat cards */}
                    <View style={styles.statRow}>
                        <StatCard label={t(language, 'moneyOwedToYouLabel')} value={totalAR} format={n => formatCurrency(n, currency)} sub={`${pendingAR.length} ${t(language, 'invoicesLowerLabel')}`} color={Colors.income} />
                        <StatCard label={t(language, 'moneyYouOweLabel')} value={totalAP} format={n => formatCurrency(n, currency)} sub={`${pendingAP.length} ${t(language, 'billsLowerLabel')}`} color={Colors.expense} />
                    </View>
                    <View style={styles.statRow}>
                        <StatCard label={t(language, 'recurringEntriesLabel')} value={recurringCount} format={n => `${Math.round(n)}`} sub={t(language, 'autoTrackedLabel')} color={Colors.primary} />
                        <StatCard label={t(language, 'overdueItemsLabel')} value={overdueCount} format={n => `${Math.round(n)}`} sub={t(language, 'needAttention')} color={overdueCount > 0 ? Colors.expense : Colors.income} />
                    </View>

                    {overdueCount > 0 && (
                        <TouchableOpacity
                            style={styles.alertBanner}
                            onPress={() => navigate('reports', { reportSection: 'customers', reportTab: 'aging' })}
                        >
                            <Icon name="alert-triangle" size={14} color={Colors.expense} />
                            <Text style={styles.alertText}>
                                {overdueCount} {overdueCount > 1 ? t(language, 'overdueTransactionPlural') : t(language, 'overdueTransactionSingular')} {t(language, 'tapToSeeWhoOwesSuffix')}
                            </Text>
                        </TouchableOpacity>
                    )}

                    {/* ── Decision Centre ──────────────────────────────────── */}
                    <TouchableOpacity
                        style={styles.swotHeader}
                        onPress={() => {
                            LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                            setDecisionCentreExpanded(e => !e);
                        }}
                        activeOpacity={0.8}
                    >
                        <View>
                            <View style={styles.swotHeaderTitleRow}>
                                <Icon name="zap" size={16} color={Colors.textPrimary} />
                                <Text style={styles.swotHeaderTitle}>{t(language, 'decisionCentreTitle')}</Text>
                            </View>
                            <Text style={styles.swotHeaderSub}>
                                {t(language, 'decisionCentreSub')}
                            </Text>
                        </View>
                        <Icon name={decisionCentreExpanded ? 'chevron-up' : 'chevron-down'} size={16} color={Colors.textMuted} />
                    </TouchableOpacity>

                    {decisionCentreExpanded && (
                        <View style={styles.swotBody}>
                            <View style={styles.actionSummaryRow}>
                                <ActionBadge count={decisionCentre.actNow.length} label={t(language, 'actNowLabel')} color={Colors.expense} />
                                <ActionBadge count={decisionCentre.watch.length} label={t(language, 'watchLabel')} color={Colors.warning} />
                                <ActionBadge count={decisionCentre.improving.length} label={t(language, 'improvingLabel')} color={Colors.income} />
                            </View>

                            {decisionItems.length === 0 && (
                                <Text style={styles.empty}>
                                    {!decisionCentre.directionAvailable && decisionCentre.actNow.length === 0 && decisionCentre.watch.length === 0
                                        ? t(language, 'logMoreTransactionsEmptyText')
                                        : t(language, 'nothingUrgentEmptyText')}
                                </Text>
                            )}

                            {decisionItems.map((item, i) => {
                                const cfg = BUCKET_CONFIG[item.bucket];
                                const itemKey = `${item.bucket}:${item.title}`;
                                const isOpen = expandedAction === itemKey;
                                return (
                                    <TouchableOpacity
                                        key={itemKey}
                                        style={[styles.actionCard, { borderLeftColor: cfg.color, backgroundColor: isOpen ? cfg.bg : Colors.surface }]}
                                        onPress={() => toggleAction(itemKey)}
                                        activeOpacity={0.85}
                                    >
                                        <View style={styles.actionTop}>
                                            <View style={styles.actionLeft}>
                                                <View style={styles.actionIcon}>
                                                    <Icon name={cfg.icon} size={16} color={cfg.color} />
                                                </View>
                                                <View style={styles.actionTitleBlock}>
                                                    <View style={[styles.urgencyPill, { backgroundColor: cfg.bg }]}>
                                                        <Text style={[styles.urgencyLabel, { color: cfg.color }]}>{t(language, cfg.labelKey).toUpperCase()}</Text>
                                                    </View>
                                                    <Text style={styles.actionTitle}>{item.title}</Text>
                                                </View>
                                            </View>
                                            <Text style={[styles.expandIcon, { color: cfg.color }]}>{isOpen ? '−' : '+'}</Text>
                                        </View>

                                        {isOpen && (
                                            <View style={styles.actionExpanded}>
                                                <Text style={styles.actionDetail}>{item.why}</Text>
                                                <View style={[styles.metricPill, { backgroundColor: cfg.bg, borderColor: cfg.color + '44' }]}>
                                                    <Text style={[styles.metricText, { color: cfg.color }]}>{item.evidence}</Text>
                                                </View>
                                                {item.trigger && (
                                                    <Text style={styles.triggerText}>{item.trigger}</Text>
                                                )}
                                                {/* Act Now/Watch items come straight from the diagnosis engine's
                                                    root-cause analysis (see decisionCentre.ts) -- Analysis &
                                                    Decisions' Why? tab is that same engine's full write-up, so
                                                    "dig into this" always lands somewhere real, never a dead end.
                                                    Improving-bucket rows are a trend judgment, not a root-cause
                                                    finding, so they skip this link. */}
                                                {item.bucket !== 'improving' && (
                                                    <TouchableOpacity onPress={() => navigate('analysis', { tab: 'diagnosis' })}>
                                                        <Text style={styles.goalLink}>{t(language, 'digIntoWhyLink')}</Text>
                                                    </TouchableOpacity>
                                                )}
                                                {item.recommendedAction && (
                                                    <View style={styles.sourceRow}>
                                                        <Text style={styles.recommendedAction}>→ {item.recommendedAction}</Text>
                                                        {/* Prefills the right goal TYPE from this finding's own
                                                            suggestedGoalType (financialDiagnosisEngine.ts) instead of
                                                            always opening the generic "Custom Goal" template -- a
                                                            revenue/margin/cost/cash finding gets that type's own
                                                            well-formed title+target, not a blank form the owner has
                                                            to fill in by hand. Only truly type-less findings (no
                                                            suggestedGoalType -- mainly Improving-bucket rows) fall
                                                            back to 'custom', carrying this finding's own title/action
                                                            text forward instead of a blank placeholder. */}
                                                        <TouchableOpacity onPress={() => navigate('goals', {
                                                            goalType: item.suggestedGoalType ?? 'custom',
                                                            ...(item.suggestedGoalType ? {} : { goalTitle: item.title, goalDescription: item.recommendedAction }),
                                                            // Same 90-day default every other "Set this as a goal"
                                                            // link in the app prefills (ScenarioResultCard,
                                                            // DecisionSimulator) -- a concrete starting deadline the
                                                            // owner can still change, not a blank field to guess at.
                                                            goalDeadline: localDateStr(new Date(Date.now() + 90 * 86400000)),
                                                        })}>
                                                            <Text style={styles.goalLink}>{t(language, 'setAGoalLink')}</Text>
                                                        </TouchableOpacity>
                                                    </View>
                                                )}
                                            </View>
                                        )}
                                    </TouchableOpacity>
                                );
                            })}

                            {!decisionCentre.directionAvailable && (
                                <Text style={styles.note}>{decisionCentre.directionUnavailableReason} {t(language, 'improvingSuffixParen')}</Text>
                            )}

                            <TouchableOpacity
                                style={styles.fullSwotBtn}
                                onPress={() => setCurrentScreen('financial-assessment')}
                            >
                                <Text style={styles.fullSwotText}>{t(language, 'seeFullEarlyWarningLink')}</Text>
                            </TouchableOpacity>
                        </View>
                    )}

                    {/* Payments & Collections Due -- see paymentActions above
                        for why this moved here from Fractional CFO. */}
                    {paymentActions.length > 0 && (
                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>{t(language, 'paymentsCollectionsDueTitle')}</Text>
                            {paymentActions.map((a, i) => (
                                <View key={i} style={[styles.payRow, { borderLeftColor: a.urgency === 'urgent' ? Colors.expense : a.urgency === 'soon' ? Colors.warning : Colors.income }]}>
                                    <View style={styles.payTop}>
                                        <Text style={[styles.payAction, { color: a.action === 'collect' ? Colors.income : Colors.expense }]}>
                                            {a.action === 'collect' ? `↓ ${t(language, 'collect').toUpperCase()}` : `↑ ${t(language, 'payWord').toUpperCase()}`}
                                        </Text>
                                        <View style={[styles.urgencyBadge, { backgroundColor: a.urgency === 'urgent' ? Colors.expense + '20' : a.urgency === 'soon' ? Colors.warning + '20' : Colors.income + '20' }]}>
                                            <Text style={[styles.urgencyText, { color: a.urgency === 'urgent' ? Colors.expense : a.urgency === 'soon' ? Colors.warning : Colors.income }]}>
                                                {a.urgency.toUpperCase()}
                                            </Text>
                                        </View>
                                    </View>
                                    <Text style={styles.payDesc}>{a.description}</Text>
                                    <Text style={styles.payAmount}>{currency}{a.amount.toLocaleString()} · Due {a.dueDate}</Text>
                                    <Text style={styles.payImpact}>{a.impact}</Text>
                                </View>
                            ))}
                        </View>
                    )}

                    {/* These 3 cards flow into a 2-column grid on a wide
                        viewport instead of stacking -- see isWideInsights. */}
                    <View style={isWideInsights && styles.insightsGrid}>
                    {/* ── Performance ─────────────────────────────────────── */}
                    <View style={[styles.card, isWideInsights && styles.insightsGridItem]}>
                        <Text style={styles.cardTitle}>{t(language, 'performanceOverviewTitle')}</Text>
                        <Row label={t(language, 'currentMarginLabel')} value={`${(isNaN(finance.margin) ? 0 : finance.margin).toFixed(2)}%`} valueStyle={(isNaN(finance.margin) ? 0 : finance.margin) >= (parseFloat(targetMargin) || 0) ? styles.green : styles.red} />
                        <Row label={t(language, 'targetMarginLabel')} value={`${targetMargin}%`} valueStyle={styles.normal} />
                        <Row label={t(language, 'differenceLabel')} value={`${marginDiff >= 0 ? '+' : ''}${marginDiff.toFixed(2)}%`} valueStyle={marginDiff >= 0 ? styles.green : styles.red} />
                    </View>

                    {/* ── Cash Reserve Check ───────────────────────────────── — the
                        raw income/expense/cash-balance figures this card used to
                        headline were an exact repeat of Dashboard's numbers.
                        What's actually unique here is the reserve threshold check
                        against your Settings target, so that's all that's left. */}
                    <View style={[styles.card, isWideInsights && styles.insightsGridItem]}>
                        <Text style={styles.cardTitle}>{t(language, 'cashReserveCheckTitle')}</Text>
                        <Row label={t(language, 'minReserveTargetLabel')} value={`${currency}${minReserve}`} valueStyle={styles.normal} />
                        <View style={[styles.badge, reserveOk ? styles.badgeGreen : styles.badgeRed]}>
                            <Text style={styles.badgeText}>{reserveOk ? t(language, 'reserveThresholdMetLabel') : t(language, 'belowMinimumReserveLabel')}</Text>
                        </View>
                    </View>

                    {/* ── Tax ──────────────────────────────────────────────── */}
                    <View style={[styles.card, isWideInsights && styles.insightsGridItem]}>
                        <Text style={styles.cardTitle}>{t(language, 'taxPositionTitle')}</Text>
                        <Row label={t(language, 'taxCollected')} value={formatCurrency(finance.totalTaxCollected, currency)} valueStyle={styles.yellow} />
                        <Row label={t(language, 'taxPaid')} value={formatCurrency(finance.totalTaxPaid, currency)} valueStyle={styles.yellow} />
                        <Row label={t(language, 'netTaxPositionLabel')} value={`${finance.netTaxPosition >= 0 ? '+' : ''}${formatCurrency(finance.netTaxPosition, currency)}`} valueStyle={finance.netTaxPosition >= 0 ? styles.green : styles.red} />
                        <TouchableOpacity onPress={() => navigate('reports', { reportSection: 'tax', reportTab: 'tax' })}>
                            <Text style={styles.linkText}>{t(language, 'viewFullTaxSummaryLink')}</Text>
                        </TouchableOpacity>
                    </View>
                    </View>

                    {/* ── Balance Sheet ─────────────────────────────────────── — was a
                        full repeat of Reports > What I Own & Owe with no new
                        framing; that's the balance sheet's actual home, so this is
                        now just a link to it instead of a third copy of the numbers. */}
                    <TouchableOpacity
                        style={styles.fullSwotBtn}
                        onPress={() => navigate('reports', { reportSection: 'statements', reportTab: 'balancesheet' })}
                    >
                        <Text style={styles.fullSwotText}>{t(language, 'seeFullBalanceSheetLink')}</Text>
                    </TouchableOpacity>

                    {/* These 2 cards flow into a 2-column grid on a wide
                        viewport instead of stacking -- see isWideInsights. */}
                    <View style={isWideInsights && styles.insightsGrid}>
                    {/* ── Top Expenses ─────────────────────────────────────── */}
                    <View style={[styles.card, isWideInsights && styles.insightsGridItem]}>
                        <Text style={styles.cardTitle}>{t(language, 'topExpenseCategoriesTitle')}</Text>
                        {topExpenses.length === 0 && <Text style={styles.empty}>{t(language, 'noExpenseTransactionsYet')}</Text>}
                        {topExpenses.map(({ category, amount }) => (
                            <Row key={category} label={category} value={formatCurrency(amount, currency)} valueStyle={styles.red} />
                        ))}
                    </View>

                    {/* ── Income Sources ────────────────────────────────────── */}
                    <View style={[styles.card, isWideInsights && styles.insightsGridItem]}>
                        <Text style={styles.cardTitle}>{t(language, 'incomeSourcesTitle')}</Text>
                        {topIncome.length === 0 && <Text style={styles.empty}>{t(language, 'noIncomeTransactionsYet')}</Text>}
                        {topIncome.map(({ category, amount }) => (
                            <Row key={category} label={category} value={formatCurrency(amount, currency)} valueStyle={styles.green} />
                        ))}
                    </View>
                    </View>
                </View>
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function ActionBadge({ count, label, color }: { count: number; label: string; color: string }) {
    const anim = useRef(new Animated.Value(0)).current;
    const [animatedCount, setAnimatedCount] = useState(0);
    useEffect(() => {
        const id = anim.addListener(({ value }) => setAnimatedCount(value));
        Animated.timing(anim, { toValue: count, duration: 600, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => anim.removeListener(id);
    }, [count]);
    return (
        <View style={[badgeStyles.box, { borderColor: color + '55', backgroundColor: color + '15' }]}>
            <Text style={[badgeStyles.count, { color }]}>{Math.round(animatedCount)}</Text>
            <Text style={[badgeStyles.label, { color }]}>{label}</Text>
        </View>
    );
}

const badgeStyles = StyleSheet.create({
    box: { flex: 1, alignItems: 'center', padding: 10, borderRadius: 10, borderWidth: 1 },
    count: { fontSize: 20, fontWeight: 'bold' },
    label: { fontSize: 10, fontWeight: '600', marginTop: 2 },
});

function StatCard({ label, value, format, sub, color }: { label: string; value: number; format: (n: number) => string; sub: string; color: string }) {
    const anim = useRef(new Animated.Value(0)).current;
    const [animatedValue, setAnimatedValue] = useState(0);
    useEffect(() => {
        const id = anim.addListener(({ value: v }) => setAnimatedValue(v));
        Animated.timing(anim, { toValue: value, duration: 600, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => anim.removeListener(id);
    }, [value]);
    return (
        <View style={[statStyles.card, { borderTopColor: color }]}>
            <Text style={statStyles.label}>{label}</Text>
            <Text style={[statStyles.value, { color }]}>{format(animatedValue)}</Text>
            <Text style={statStyles.sub}>{sub}</Text>
        </View>
    );
}

const statStyles = StyleSheet.create({
    card: { flex: 1, backgroundColor: Colors.surface, borderRadius: 10, padding: 12, borderTopWidth: 3 },
    label: { fontSize: 11, color: Colors.textMuted, marginBottom: 4 },
    value: { fontSize: 18, fontWeight: 'bold', marginBottom: 2 },
    sub: { fontSize: 10, color: Colors.textMuted },
});

function Row({ label, value, valueStyle }: { label: string; value: string; valueStyle: object }) {
    return (
        <View style={rowStyles.row}>
            <Text style={rowStyles.label}>{label}</Text>
            <Text style={[rowStyles.value, valueStyle]}>{value}</Text>
        </View>
    );
}

const rowStyles = StyleSheet.create({
    row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.border },
    label: { fontSize: 14, color: Colors.textSecondary, fontWeight: '500' },
    value: { fontSize: 14, fontWeight: '600' },
});

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: 16 },
    title: { fontSize: 20, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 16 },
    statRow: { flexDirection: 'row', gap: 10, marginBottom: 10 },
    alertBanner: {
        flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
        backgroundColor: 'rgba(239,68,68,0.12)', borderWidth: 1,
        borderColor: Colors.expense, borderRadius: Radius.sm, padding: Spacing.md, marginBottom: Spacing.md,
    },
    alertText: { flex: 1, color: Colors.expense, fontSize: 13, fontWeight: '600' },

    // SWOT action plan
    swotHeader: {
        flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
        backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: 0,
        borderBottomLeftRadius: 0, borderBottomRightRadius: 0,
        borderWidth: 1, borderColor: Colors.border, borderBottomWidth: 1, borderBottomColor: Colors.border,
    },
    swotHeaderTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    swotHeaderTitle: { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary },
    swotHeaderSub: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    swotBody: {
        backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14,
        borderTopLeftRadius: 0, borderTopRightRadius: 0, marginBottom: 14,
        borderWidth: 1, borderColor: Colors.border, borderTopWidth: 0,
        ...Shadow.sm,
    },
    actionSummaryRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.lg },
    actionListTitle: { fontSize: 13, fontWeight: 'bold', color: Colors.textMuted, marginBottom: 10, textTransform: 'uppercase', letterSpacing: 0.5 },
    actionCard: {
        borderRadius: 10, borderLeftWidth: 4, padding: Spacing.md, marginBottom: Spacing.sm,
    },
    actionTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
    actionLeft: { flexDirection: 'row', flex: 1, gap: 10, alignItems: 'flex-start' },
    actionIcon: { marginTop: 2 },
    actionTitleBlock: { flex: 1 },
    urgencyPill: { alignSelf: 'flex-start', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, marginBottom: 4 },
    urgencyLabel: { fontSize: 9, fontWeight: 'bold' },
    actionTitle: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary, lineHeight: 18 },
    expandIcon: { fontSize: 20, fontWeight: 'bold', marginLeft: 8 },
    actionExpanded: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    actionDetail: { fontSize: 13, color: Colors.textSecondary, lineHeight: 20, marginBottom: Spacing.sm },
    metricPill: { alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 4, borderRadius: Radius.sm, borderWidth: 1, marginBottom: Spacing.sm },
    metricText: { fontSize: 11, fontWeight: '600' },
    triggerText: { fontSize: 11.5, color: Colors.warning, lineHeight: 16, marginBottom: Spacing.sm },
    recommendedAction: { flex: 1, fontSize: 12.5, color: Colors.income, fontWeight: '600', lineHeight: 17 },
    sourceRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    sourceLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    sourceLabel: { fontSize: 11, color: Colors.textMuted },
    goalLink: { fontSize: 12, color: Colors.primary, fontWeight: '600' },
    fullSwotBtn: { alignItems: 'center', paddingVertical: 12, marginTop: 4 },
    fullSwotText: { color: Colors.primary, fontSize: 13, fontWeight: '600' },

    // Shared
    card: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: 14, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    insightsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.md },
    // marginBottom: 0 overrides card's own marginBottom -- insightsGrid's
    // own `gap` handles spacing in both directions once wrapped.
    insightsGridItem: { width: '48%', minWidth: 280, marginBottom: 0 },
    cardTitle: { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: Spacing.md },
    payRow:       { borderLeftWidth: 3, paddingLeft: 12, marginBottom: 12, paddingVertical: 4 },
    payTop:       { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
    payAction:    { fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
    payDesc:      { fontSize: 14, color: Colors.textPrimary, fontWeight: '600', marginBottom: 2 },
    payAmount:    { fontSize: 12, color: Colors.textSecondary, marginBottom: 2 },
    payImpact:    { fontSize: 11, color: Colors.textMuted },
    urgencyBadge: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: Radius.pill },
    urgencyText:  { fontSize: 9, fontWeight: '700' },
    green: { color: Colors.income },
    red: { color: Colors.expense },
    blue: { color: Colors.asset },
    orange: { color: Colors.liability },
    purple: { color: Colors.equity },
    yellow: { color: Colors.warning },
    normal: { color: Colors.textSecondary },
    note: { fontSize: 11, color: Colors.textMuted, fontStyle: 'italic', marginTop: 8 },
    empty: { color: Colors.textMuted, fontSize: 13, textAlign: 'center', paddingVertical: 8 },
    badge: { marginTop: 10, paddingVertical: 6, paddingHorizontal: 12, borderRadius: 8, alignSelf: 'flex-start' },
    badgeGreen: { backgroundColor: 'rgba(16,185,129,0.15)' },
    badgeRed: { backgroundColor: 'rgba(239,68,68,0.15)' },
    badgeText: { fontSize: 12, fontWeight: '600', color: Colors.textPrimary },
    linkText: { color: Colors.primary, fontSize: 12, marginTop: 10 },
});
