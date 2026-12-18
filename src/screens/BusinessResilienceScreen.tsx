/**
 * Business Resilience -- answers the five questions a business owner facing
 * inflation and declining sales actually has, in order:
 *
 * 1. What is happening to my business because of economic conditions?
 * 2. How are inflation and changing customer demand affecting my profitability?
 * 3. What can I change in my pricing, purchasing, inventory and sales strategy?
 * 4. How can I maintain financial stability using resources already available?
 * 5. If I still need external financing, how much can I reasonably afford?
 *
 * Deliberately a SYNTHESIS screen, not a parallel diagnostic engine:
 * questions 1-2 are answered by businessPressureMonitor.ts (itself a
 * synthesis of financialDiagnosisEngine.ts, productPriceTrend.ts and
 * externalFactorsPanel.ts -- nothing recomputed twice), question 3 is the
 * one genuinely new piece (pricingSimulator.ts's contribution-margin impact
 * calculator), question 4 is internalFinancingEstimator.ts's full
 * releasable-cash-and-savings estimate -- deliberately framed as "check
 * this before applying for external financing," since SME loan
 * requirements are often strict (collateral, credit history, processing
 * time) in a way an SME may not clear, making internal options the
 * realistic first move rather than a consolation prize -- and question 5
 * is a link to CreditWorthinessScreen's own existing lending-capacity
 * estimate rather than a second one built here.
 *
 * Pure read/calculator screen -- nothing here writes or persists anything
 * (same posture as MarginWatchScreen/CashFlowScreen), so no write-role gate
 * or audit logging is needed; screen-level access already follows the
 * standard financial-visibility allowlist (rolePermissions.ts).
 */
import React, { useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, StyleSheet, TouchableOpacity, TextInput } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { t, Language } from '../utils/i18n';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon, { IconName } from '../components/ui/Icon';
import { getMonthlyExpenseAverage, formatCurrency, latestTransactionDate } from '../utils/finance';
import { performFinancialDiagnosis } from '../utils/financialDiagnosisEngine';
import { computeProductPriceTrends, ProductPriceTrendPattern } from '../utils/productPriceTrend';
import { computeExternalFactorsPanel } from '../utils/externalFactorsPanel';
import { computeBusinessPressureMonitor } from '../utils/businessPressureMonitor';
import { simulatePricingScenario } from '../utils/pricingSimulator';
import { computeStockVelocity } from '../utils/stockVelocity';
import { computeInternalFundingAssessment, InternalFundingSource } from '../utils/internalFundingAssessment';
import { computeInternalFinancingEstimate, InternalFinancingOpportunity } from '../utils/internalFinancingEstimator';
import { showAlert } from '../utils/webAlert';
import { isScreenAllowedForRole } from '../utils/rolePermissions';

function fmt(currency: string, value: number): string {
    if (!Number.isFinite(value)) return '—';
    const sign = value < 0 ? '-' : '';
    const abs = Math.abs(value);
    if (abs >= 1_000_000) return `${sign}${currency}${(abs / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `${sign}${currency}${(abs / 1_000).toFixed(1)}K`;
    return `${sign}${formatCurrency(abs, currency)}`;
}

const PATTERN_META: Record<Exclude<ProductPriceTrendPattern, null>, { label: string; icon: IconName; color: string }> = {
    'cost-inflation-squeeze': { label: 'Cost rising faster than price', icon: 'trending-up', color: Colors.danger },
    'demand-decline': { label: 'Fewer customers buying', icon: 'trending-down', color: Colors.warning },
    'price-increase-drove-volume-down': { label: 'Price rise cost you volume', icon: 'alert-triangle', color: Colors.warning },
    'healthy-growth': { label: 'Real growth', icon: 'trending-up', color: Colors.income },
};

function getStatusMeta(language: Language): Record<'critical' | 'warning' | 'healthy', { label: string; color: string }> {
    return {
        critical: { label: t(language, 'statusNeedsAttention'), color: Colors.danger },
        warning: { label: t(language, 'statusWorthWatching'), color: Colors.warning },
        healthy: { label: t(language, 'statusLookingHealthy'), color: Colors.income },
    };
}

function getConfidenceLabel(language: Language, confidence: InternalFundingSource['confidence']): string {
    const labels: Record<InternalFundingSource['confidence'], string> = {
        available: t(language, 'confidenceAvailableNow'),
        identified: t(language, 'confidenceNeedsCollecting'),
        estimate: t(language, 'confidenceNeedsSelling'),
    };
    return labels[confidence];
}
const CONFIDENCE_COLOR: Record<InternalFundingSource['confidence'], string> = {
    available: Colors.income,
    identified: Colors.primary,
    estimate: Colors.warning,
};

function OpportunityRow({ opp, currency }: { opp: InternalFinancingOpportunity; currency: string }) {
    return (
        <View style={s.oppRow}>
            <View style={s.oppHead}>
                <Text style={s.oppTitle}>{opp.title}</Text>
                <Text style={s.oppAmount}>{fmt(currency, opp.amount)}</Text>
            </View>
            <Text style={s.oppHaircut}>{opp.note}</Text>
            <Text style={s.oppAction}>→ {opp.actionNeeded}</Text>
        </View>
    );
}

// A row straight from the existing, real computeInternalFundingAssessment --
// same confidence vocabulary and amounts the dedicated Internal Funding
// screen already shows, never a second, independently-derived figure.
function FundingSourceRow({ source, currency }: { source: InternalFundingSource; currency: string }) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    return (
        <View style={s.oppRow}>
            <View style={s.oppHead}>
                <Text style={s.oppTitle}>{source.label}</Text>
                <Text style={s.oppAmount}>{fmt(currency, source.amount)}</Text>
            </View>
            <View style={[s.confidenceBadge, { backgroundColor: `${CONFIDENCE_COLOR[source.confidence]}1A` }]}>
                <Text style={[s.confidenceText, { color: CONFIDENCE_COLOR[source.confidence] }]}>{getConfidenceLabel(language, source.confidence)}</Text>
            </View>
            <Text style={s.oppHaircut}>{source.note}</Text>
        </View>
    );
}

function SectionCard({ icon, title, subtitle, children }: { icon: IconName; title: string; subtitle: string; children: React.ReactNode }) {
    return (
        <View style={s.card}>
            <View style={s.cardHead}>
                <View style={s.cardIconWrap}><Icon name={icon} size={16} color={Colors.primary} /></View>
                <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle}>{title}</Text>
                    <Text style={s.cardSubtitle}>{subtitle}</Text>
                </View>
            </View>
            {children}
        </View>
    );
}

export default function BusinessResilienceScreen() {
    const { finance, settings, transactions, invoices, loans, bills, inventory, assets, cashPockets, navigate, userRole, language } = useApp();
    // This screen's own summaries (discretionary cash, funding sources,
    // lending capacity) are deliberately shown to every role that can open
    // this screen at all -- same posture as MarginWatchScreen, see this
    // file's own header comment. But the two links below jump to
    // internal-funding/credit-worthiness specifically, and staff (unlike
    // owner/admin/accountant/manager) can't open either -- without this
    // check, tapping either one bounced staff straight to
    // RestrictedAccessScreen, a dead end for a link this screen itself put
    // in front of them.
    const canOpenInternalFunding = isScreenAllowedForRole('internal-funding', userRole);
    const canOpenCreditWorthiness = isScreenAllowedForRole('credit-worthiness', userRole);
    const currency = settings?.currency || '₦';

    const diagnosis = useMemo(
        () => performFinancialDiagnosis(
            transactions, invoices, finance.cashBalance,
            getMonthlyExpenseAverage(finance.expense, transactions),
            currency, loans, inventory, assets, settings?.industry,
        ),
        [transactions, invoices, finance.cashBalance, finance.expense, currency, loans, inventory, assets, settings?.industry]
    );

    const productTrends = useMemo(() => computeProductPriceTrends(inventory, transactions), [inventory, transactions]);

    const externalFactors = useMemo(
        () => computeExternalFactorsPanel(transactions, settings?.macroAssumptions ?? []),
        [transactions, settings?.macroAssumptions]
    );

    const pressure = useMemo(
        () => computeBusinessPressureMonitor({ diagnosis, productTrends, externalFactors }),
        [diagnosis, productTrends, externalFactors]
    );

    const statusMeta = getStatusMeta(language)[pressure.headlineStatus];

    // ---- Internal financing capacity (question 4) -- same inputs, same
    // engine (computeInternalFundingAssessment) the dedicated Internal
    // Funding screen itself uses, so the two never disagree. ----
    const pocketsTotal = useMemo(() => (cashPockets ?? []).reduce((sum, p) => sum + p.amount, 0), [cashPockets]);
    const effectiveCash = finance.cashBalance + pocketsTotal;
    const emergencyBufferTarget = parseFloat(settings?.minReserve || '') || 0;

    const fundingAssessment = useMemo(
        () => computeInternalFundingAssessment(transactions, inventory, invoices, loans, bills, effectiveCash, emergencyBufferTarget),
        [transactions, inventory, invoices, loans, bills, effectiveCash, emergencyBufferTarget]
    );
    const internalFinancing = useMemo(
        () => computeInternalFinancingEstimate({ fundingAssessment, diagnosis, transactions }),
        [fundingAssessment, diagnosis, transactions]
    );
    const additionalFundingSources = useMemo(
        () => fundingAssessment.sources.filter(src => src.key !== 'availableCash' && src.amount > 0),
        [fundingAssessment.sources]
    );

    // ---- Pricing & discount simulator (question 3) ----
    const sellableItems = useMemo(() => inventory.filter(i => i.sellingPrice > 0), [inventory]);
    const [selectedItemId, setSelectedItemId] = useState<string | null>(sellableItems[0]?.id ?? null);
    const selectedItem = useMemo(() => sellableItems.find(i => i.id === selectedItemId) ?? null, [sellableItems, selectedItemId]);

    const [priceChangeStr, setPriceChangeStr] = useState('-10');
    const [costChangeStr, setCostChangeStr] = useState('');
    const [volumeChangeStr, setVolumeChangeStr] = useState('');

    const monthlyUnitsSold = useMemo(() => {
        if (!selectedItem) return 0;
        const velocity = computeStockVelocity(selectedItem, transactions, 30, latestTransactionDate(transactions) ?? new Date());
        return velocity.tier === 'no-data' ? 0 : Math.round(velocity.avgDailyUnitsSold * 30);
    }, [selectedItem, transactions]);

    const scenario = useMemo(() => {
        if (!selectedItem) return null;
        return simulatePricingScenario({
            sellingPrice: selectedItem.sellingPrice,
            costPerUnit: selectedItem.costPrice || 0,
            monthlyUnitsSold,
            priceChangePct: parseFloat(priceChangeStr) || 0,
            costChangePct: parseFloat(costChangeStr) || 0,
            volumeChangePct: parseFloat(volumeChangeStr) || 0,
        });
    }, [selectedItem, monthlyUnitsSold, priceChangeStr, costChangeStr, volumeChangeStr]);

    const verdictColor = scenario
        ? scenario.verdict === 'improves' ? Colors.income
        : scenario.verdict === 'unsustainable' ? Colors.danger
        : scenario.verdict === 'worsens' ? Colors.warning
        : Colors.textMuted
        : Colors.textMuted;

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <Text style={s.title}>{t(language, 'navBusinessResilience')}</Text>
                <Text style={s.subtitle}>
                    {t(language, 'resilienceScreenSubtitle')}
                </Text>

                {/* Q1/2 -- Pressure Monitor */}
                <SectionCard icon="activity" title={t(language, 'whatsHappeningTitle')} subtitle={t(language, 'whatsHappeningSubtitle')}>
                    <View style={[s.statusBadge, { backgroundColor: `${statusMeta.color}1A` }]}>
                        <View style={[s.statusDot, { backgroundColor: statusMeta.color }]} />
                        <Text style={[s.statusText, { color: statusMeta.color }]}>{statusMeta.label}</Text>
                    </View>
                    {pressure.whatIsHappening.map((line, i) => (
                        <View key={i} style={s.bulletRow}>
                            <Text style={s.bulletDot}>•</Text>
                            <Text style={s.bulletText}>{line}</Text>
                        </View>
                    ))}
                    {pressure.externalPressureNote ? (
                        <Text style={s.externalNote}>{pressure.externalPressureNote}</Text>
                    ) : (
                        <TouchableOpacity onPress={() => navigate('macro-assumptions')}>
                            <Text style={s.linkText}>{t(language, 'addAssumptionLinkText')}</Text>
                        </TouchableOpacity>
                    )}
                </SectionCard>

                {/* Products to watch */}
                <SectionCard icon="package" title={t(language, 'productsToWatchTitle')} subtitle={t(language, 'productsToWatchSubtitle')}>
                    {pressure.productsToWatch.length === 0 ? (
                        <View style={s.emptyBox}>
                            <Icon name="check-circle" size={18} color={Colors.income} />
                            <Text style={s.emptyText}>{t(language, 'noProductsToWatch')}</Text>
                        </View>
                    ) : (
                        pressure.productsToWatch.map(p => {
                            const meta = p.pattern ? PATTERN_META[p.pattern] : null;
                            const handlePress = () => {
                                if (sellableItems.some(i => i.id === p.itemId)) {
                                    setSelectedItemId(p.itemId);
                                } else {
                                    showAlert(t(language, 'noPriceSetTitle'), "This item doesn't have a current selling price, so it can't be tested in the pricing simulator below. Set a price for it in Inventory first.");
                                }
                            };
                            return (
                                <TouchableOpacity key={p.itemId} style={s.productRow} onPress={handlePress} activeOpacity={0.7}>
                                    <View style={[s.productIconWrap, meta && { backgroundColor: `${meta.color}1A` }]}>
                                        <Icon name={meta?.icon ?? 'package'} size={15} color={meta?.color ?? Colors.textMuted} />
                                    </View>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.productName}>{p.itemName}</Text>
                                        <Text style={s.productDetail}>{p.summary}</Text>
                                    </View>
                                    <Icon name="sliders" size={16} color={Colors.textMuted} />
                                </TouchableOpacity>
                            );
                        })
                    )}
                </SectionCard>

                {/* Q3 -- Pricing & discount simulator */}
                <SectionCard icon="sliders" title={t(language, 'pricingSimulatorTitle')} subtitle={t(language, 'pricingSimulatorSubtitle')}>
                    {sellableItems.length === 0 ? (
                        <View style={s.emptyBox}>
                            <Icon name="inbox" size={18} color={Colors.textMuted} />
                            <Text style={s.emptyText}>{t(language, 'noSellableItemsForSim')}</Text>
                        </View>
                    ) : (
                        <>
                            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.chipScroll}>
                                {sellableItems.map(item => (
                                    <TouchableOpacity
                                        key={item.id}
                                        style={[s.chip, selectedItemId === item.id && s.chipActive]}
                                        onPress={() => setSelectedItemId(item.id)}
                                    >
                                        <Text style={[s.chipText, selectedItemId === item.id && s.chipTextActive]}>{item.name}</Text>
                                    </TouchableOpacity>
                                ))}
                            </ScrollView>

                            <View style={s.presetRow}>
                                <TouchableOpacity style={s.presetBtn} onPress={() => { setPriceChangeStr('-10'); setCostChangeStr(''); setVolumeChangeStr(''); }}>
                                    <Text style={s.presetBtnText}>{t(language, 'preset10PercentDiscount')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={s.presetBtn} onPress={() => { setPriceChangeStr('5'); setCostChangeStr(''); setVolumeChangeStr(''); }}>
                                    <Text style={s.presetBtnText}>{t(language, 'preset5PercentPriceRise')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={s.presetBtn} onPress={() => { setPriceChangeStr(''); setCostChangeStr('12'); setVolumeChangeStr(''); }}>
                                    <Text style={s.presetBtnText}>{t(language, 'preset12PercentCostInflation')}</Text>
                                </TouchableOpacity>
                            </View>

                            <View style={s.inputRow}>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.fieldLabel}>{t(language, 'priceChangePctLabel')}</Text>
                                    <TextInput style={s.input} value={priceChangeStr} onChangeText={setPriceChangeStr} keyboardType="numeric" placeholder="e.g. -10" placeholderTextColor={Colors.textMuted} />
                                </View>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.fieldLabel}>{t(language, 'costChangePctLabel')}</Text>
                                    <TextInput style={s.input} value={costChangeStr} onChangeText={setCostChangeStr} keyboardType="numeric" placeholder="e.g. 12" placeholderTextColor={Colors.textMuted} />
                                </View>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.fieldLabel}>{t(language, 'volumeChangePctLabel')}</Text>
                                    <TextInput style={s.input} value={volumeChangeStr} onChangeText={setVolumeChangeStr} keyboardType="numeric" placeholder="optional" placeholderTextColor={Colors.textMuted} />
                                </View>
                            </View>

                            {scenario && selectedItem && (
                                <View style={s.scenarioBox}>
                                    <View style={s.scenarioRow}>
                                        <Text style={s.scenarioLabel}>{t(language, 'scenarioPriceLabel')}</Text>
                                        <Text style={s.scenarioValue}>{fmt(currency, scenario.originalPrice)} → {fmt(currency, scenario.newPrice)}</Text>
                                    </View>
                                    <View style={s.scenarioRow}>
                                        <Text style={s.scenarioLabel}>{t(language, 'scenarioContributionPerUnitLabel')}</Text>
                                        <Text style={s.scenarioValue}>{fmt(currency, scenario.originalContributionPerUnit)} → {fmt(currency, scenario.newContributionPerUnit)}</Text>
                                    </View>
                                    <View style={s.scenarioRow}>
                                        <Text style={s.scenarioLabel}>{t(language, 'scenarioMarginLabel')}</Text>
                                        <Text style={s.scenarioValue}>{scenario.originalMarginPct.toFixed(0)}% → {scenario.newMarginPct.toFixed(0)}%</Text>
                                    </View>
                                    <View style={[s.verdictBadge, { backgroundColor: `${verdictColor}1A` }]}>
                                        <Text style={[s.verdictText, { color: verdictColor }]}>
                                            {scenario.verdict === 'improves' ? t(language, 'verdictImprovesContribution')
                                                : scenario.verdict === 'worsens' ? t(language, 'verdictWorsensContribution')
                                                : scenario.verdict === 'unsustainable' ? t(language, 'verdictUnsustainable')
                                                : t(language, 'verdictRoughlyNeutral')}
                                        </Text>
                                    </View>
                                    <Text style={s.scenarioSummary}>{scenario.summary}</Text>
                                    {monthlyUnitsSold === 0 && (
                                        <Text style={s.scenarioNote}>No recent sales pace recorded for this item through "Sell" -- break-even and projection figures need that to be meaningful.</Text>
                                    )}
                                </View>
                            )}
                        </>
                    )}
                </SectionCard>

                {/* Q4 -- Internal financing capacity */}
                <SectionCard
                    icon="archive"
                    title={t(language, 'stayStableBeforeBorrowTitle')}
                    subtitle="SME loan requirements are often strict -- collateral, credit history, processing time. Check what's already yours to unlock first."
                >
                    <View style={s.capacityHeadline}>
                        <Text style={s.capacityLabel}>{t(language, 'freeToSpendTodayLabel')}</Text>
                        <Text style={s.capacityValue}>{fmt(currency, fundingAssessment.discretionary.discretionaryCash)}</Text>
                        <Text style={s.capacityNote}>Cash on hand plus what's due soon, minus near-term commitments (burn, loan repayments, pending bills).</Text>
                    </View>

                    {fundingAssessment.stabilityWarning && (
                        <View style={s.warningBox}>
                            <Icon name="alert-triangle" size={16} color={Colors.warning} />
                            <Text style={s.warningText}>{fundingAssessment.stabilityWarning}</Text>
                        </View>
                    )}

                    {additionalFundingSources.length > 0 && (
                        <>
                            <Text style={s.groupLabel}>{t(language, 'additionalCashGroupLabel')}</Text>
                            {additionalFundingSources.map(source => (
                                <FundingSourceRow key={source.key} source={source} currency={currency} />
                            ))}
                            <View style={s.divider} />
                            <View style={s.totalRow}>
                                <Text style={s.totalLabel}>{t(language, 'totalInternalCapacityLabel')}</Text>
                                <Text style={s.totalValue}>{fmt(currency, fundingAssessment.totalPotentialInternalFunding)}</Text>
                            </View>
                            <Text style={s.resourceNote}>Free-to-spend cash plus the sources above -- compare this to how much financing you actually need before applying anywhere.</Text>
                        </>
                    )}

                    {internalFinancing.recurringMonthlySavingsOpportunities.length > 0 && (
                        <>
                            <Text style={[s.groupLabel, { marginTop: 14 }]}>{t(language, 'ongoingSavingsGroupLabel')}</Text>
                            {internalFinancing.recurringMonthlySavingsOpportunities.map(opp => (
                                <OpportunityRow key={opp.category} opp={opp} currency={currency} />
                            ))}
                            <Text style={s.resourceNote}>These improve monthly cash flow and loan serviceability going forward -- not a lump sum, so kept separate from the total above.</Text>
                        </>
                    )}

                    {additionalFundingSources.length === 0 && internalFinancing.recurringMonthlySavingsOpportunities.length === 0 && (
                        <Text style={s.resourceNote}>No additional internal cash or savings opportunities flagged right now beyond what you already have free to spend.</Text>
                    )}

                    {canOpenInternalFunding && (
                        <TouchableOpacity onPress={() => navigate('internal-funding')} style={{ marginTop: 14 }}>
                            <Text style={s.linkText}>{t(language, 'seeFullInternalFundingLink')}</Text>
                        </TouchableOpacity>
                    )}
                </SectionCard>

                {/* Q5 -- External financing -- the role's own allowlist, not
                    just hiding the button, since this section has nothing
                    else worth showing without it. */}
                {canOpenCreditWorthiness && (
                    <SectionCard icon="credit-card" title={t(language, 'needFinancingTitle')} subtitle={t(language, 'needFinancingSubtitle')}>
                        <TouchableOpacity style={s.financingBtn} onPress={() => navigate('credit-worthiness')} activeOpacity={0.85}>
                            <Text style={s.financingBtnText}>{t(language, 'checkLendingCapacityBtn')}</Text>
                            <Icon name="arrow-right" size={16} color="#fff" />
                        </TouchableOpacity>
                    </SectionCard>
                )}
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.md, paddingBottom: 100 },
    title: { fontSize: 22, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 6 },
    subtitle: { fontSize: 13, color: Colors.textMuted, lineHeight: 19, marginBottom: Spacing.lg },

    card: { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 12 },
    cardIconWrap: { width: 30, height: 30, borderRadius: 8, backgroundColor: 'rgba(37,99,235,0.12)', alignItems: 'center', justifyContent: 'center' },
    cardTitle: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary },
    cardSubtitle: { fontSize: 12, color: Colors.textMuted, marginTop: 2 },

    statusBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, marginBottom: 10 },
    statusDot: { width: 7, height: 7, borderRadius: 4 },
    statusText: { fontSize: 12, fontWeight: '700' },

    bulletRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
    bulletDot: { color: Colors.textMuted, fontSize: 13, lineHeight: 19 },
    bulletText: { flex: 1, fontSize: 13, color: Colors.textSecondary, lineHeight: 19 },
    externalNote: { fontSize: 12.5, color: Colors.textMuted, marginTop: 6, fontStyle: 'italic', lineHeight: 18 },
    linkText: { fontSize: 12.5, color: Colors.primary, fontWeight: '600', marginTop: 6, lineHeight: 18 },

    emptyBox: { alignItems: 'center', gap: 6, paddingVertical: 18 },
    emptyText: { fontSize: 13, color: Colors.textMuted, textAlign: 'center', paddingHorizontal: 20 },

    productRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: Colors.border },
    productIconWrap: { width: 30, height: 30, borderRadius: 8, backgroundColor: Colors.surfaceVariant, alignItems: 'center', justifyContent: 'center' },
    productName: { fontSize: 13.5, fontWeight: '700', color: Colors.textPrimary },
    productDetail: { fontSize: 12, color: Colors.textMuted, marginTop: 2, lineHeight: 16 },

    chipScroll: { marginBottom: 12 },
    chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: Colors.surfaceVariant, borderWidth: 1, borderColor: Colors.border, marginRight: 8 },
    chipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    chipText: { fontSize: 12.5, fontWeight: '700', color: Colors.textSecondary },
    chipTextActive: { color: '#fff' },

    presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
    presetBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: Colors.primary },
    presetBtnText: { fontSize: 11.5, fontWeight: '700', color: Colors.primary },

    inputRow: { flexDirection: 'row', gap: 8, marginBottom: 14 },
    fieldLabel: { fontSize: 11, fontWeight: '600', color: Colors.textMuted, marginBottom: 4 },
    input: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 13, color: Colors.textPrimary, backgroundColor: Colors.bg },

    scenarioBox: { backgroundColor: Colors.surfaceVariant, borderRadius: Radius.md, padding: 14, gap: 8 },
    scenarioRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    scenarioLabel: { fontSize: 12.5, color: Colors.textMuted },
    scenarioValue: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    verdictBadge: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, marginTop: 2 },
    verdictText: { fontSize: 12, fontWeight: '700' },
    scenarioSummary: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18, marginTop: 2 },
    scenarioNote: { fontSize: 11.5, color: Colors.textMuted, fontStyle: 'italic', lineHeight: 16 },

    resourceRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
    resourceLabel: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    resourceNote: { fontSize: 12, color: Colors.textMuted, marginTop: 6, lineHeight: 16 },
    resourceValue: { fontSize: 16, fontWeight: '800', color: Colors.textPrimary },
    divider: { height: 1, backgroundColor: Colors.border, marginVertical: 10 },

    capacityHeadline: { backgroundColor: Colors.surfaceVariant, borderRadius: Radius.md, padding: 14, marginBottom: 14 },
    capacityLabel: { fontSize: 12, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5 },
    capacityValue: { fontSize: 24, fontWeight: '800', color: Colors.textPrimary, marginTop: 4 },
    capacityNote: { fontSize: 12, color: Colors.textMuted, marginTop: 6, lineHeight: 16 },
    groupLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, letterSpacing: 0.5, marginBottom: 8 },

    warningBox: { flexDirection: 'row', gap: 8, backgroundColor: 'rgba(245,158,11,0.1)', borderRadius: Radius.md, padding: 12, marginBottom: 14 },
    warningText: { flex: 1, fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18 },

    confidenceBadge: { alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, marginTop: 4, marginBottom: 2 },
    confidenceText: { fontSize: 10.5, fontWeight: '700' },

    oppRow: { marginBottom: 12, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: Colors.border },
    oppHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
    oppTitle: { flex: 1, fontSize: 13.5, fontWeight: '700', color: Colors.textPrimary },
    oppAmount: { fontSize: 15, fontWeight: '800', color: Colors.income },
    oppHaircut: { fontSize: 12, color: Colors.textMuted, marginTop: 4, lineHeight: 16 },
    oppAction: { fontSize: 12, color: Colors.primary, fontWeight: '600', marginTop: 4, lineHeight: 16 },

    totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
    totalLabel: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
    totalValue: { fontSize: 18, fontWeight: '800', color: Colors.income },

    financingBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: Colors.primary, borderRadius: Radius.md, paddingVertical: 14 },
    financingBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
});
