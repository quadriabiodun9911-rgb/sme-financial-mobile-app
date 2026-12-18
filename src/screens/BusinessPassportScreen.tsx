import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, SafeAreaView, TouchableOpacity, TextInput, Animated, Easing } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import RadialGauge from '../components/RadialGauge';
import LowDataNotice from '../components/LowDataNotice';
import MissionVisionCard from '../components/MissionVisionCard';
import { generatePDF, sharePDF } from '../utils/pdfExport';
import { buildBusinessPassportExport } from '../utils/lenderSummaryExport';
import { buildBusinessPassport } from '../utils/businessPassport';
import { computeRevenueConcentrationAlert } from '../utils/revenueConcentrationAlert';
import { showAlert } from '../utils/webAlert';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { ESTIMATE_NOT_GUARANTEE } from '../utils/legalDisclaimers';
import { formatCurrency } from '../utils/finance';
import { t, TranslationKey } from '../utils/i18n';

const STATUS_LABEL_KEY: Record<string, TranslationKey> = { good: 'passportStatusStrong', warning: 'passportStatusWatch', danger: 'passportStatusHighRisk' };
const STATUS_COLOR: Record<string, string> = { good: Colors.income, warning: Colors.warning, danger: Colors.expense };

const BAND_COLOR: Record<string, string> = {
    Excellent: Colors.income,
    Strong: '#10b981',
    Moderate: Colors.warning,
    Weak: '#fb923c',
    Critical: Colors.expense,
};

const CONCENTRATION_COLOR: Record<string, string> = { low: Colors.income, medium: Colors.warning, high: Colors.expense };
const CASH_FLOW_RISK_COLOR: Record<string, string> = { low: Colors.income, moderate: Colors.warning, high: Colors.expense };

function fmtCompact(currency: string, amount: number): string {
    // Sign goes BEFORE the currency symbol ("-₦1.5M"), not between it and
    // the number ("₦-1.5M") -- matters here since netProfit/operatingCashFlow
    // legitimately go negative for a struggling business.
    const sign = amount < 0 ? '-' : '';
    const abs = Math.abs(amount);
    if (abs >= 1000000) return `${sign}${currency}${(abs / 1000000).toFixed(1)}M`;
    if (abs >= 1000) return `${sign}${currency}${(abs / 1000).toFixed(0)}K`;
    return `${sign}${formatCurrency(abs, currency)}`;
}

export default function BusinessPassportScreen() {
    const { transactions, invoices, loans, inventory, assets, finance, settings, user, navigate, setCurrentScreen, updateSettings, budgets, staff, goals, financing, language } = useApp() as ReturnType<typeof useApp>;
    const { currency } = settings;
    const [exporting, setExporting] = useState(false);

    // Mission/Vision/Values edit -- moved here from Settings, since this
    // (and the Weekly Report, via the same MissionVisionCard) is actually
    // where it's read, not a standing Settings section every owner sees on
    // every visit whether they're touching it or not.
    const [editingMission, setEditingMission] = useState(false);
    const [missionDraft, setMissionDraft] = useState('');
    const [visionDraft, setVisionDraft] = useState('');
    const [valuesDraft, setValuesDraft] = useState('');
    const openMissionEdit = () => {
        setMissionDraft(settings.missionStatement ?? '');
        setVisionDraft(settings.visionStatement ?? '');
        setValuesDraft(settings.coreValues ?? '');
        setEditingMission(true);
    };
    const saveMissionEdit = () => {
        updateSettings({ missionStatement: missionDraft, visionStatement: visionDraft, coreValues: valuesDraft });
        setEditingMission(false);
    };

    const passport = useMemo(
        () => buildBusinessPassport(transactions, invoices, loans, inventory, assets, finance, settings, user, budgets, staff, goals, financing),
        [transactions, invoices, loans, inventory, assets, finance, settings, user, budgets, staff, goals, financing],
    );

    // Revenue Concentration Alert -- the same customer-concentration data
    // as passport.risk.customerConcentrationRisk above, windowed to the
    // trailing 6 months (a lender cares about who's paying NOW, not two
    // years ago) and written out as a full alert rather than a one-word
    // risk label. See revenueConcentrationAlert.ts's own doc comment for
    // why this reuses computeCustomerConcentration's exact thresholds.
    const concentrationAlert = useMemo(
        () => computeRevenueConcentrationAlert(transactions, 6),
        [transactions],
    );

    const maxTrendRevenue = Math.max(1, ...passport.growth.trend.map(m => Math.max(m.revenue, m.expense)));
    const snapshot = passport.structuralSnapshot;

    const healthScoreAnim = useRef(new Animated.Value(0)).current;
    const [animatedHealthScore, setAnimatedHealthScore] = useState(0);
    useEffect(() => {
        const id = healthScoreAnim.addListener(({ value }) => setAnimatedHealthScore(value));
        Animated.timing(healthScoreAnim, { toValue: passport.health.score, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => healthScoreAnim.removeListener(id);
    }, [passport.health.score]);

    const creditReadinessAnim = useRef(new Animated.Value(0)).current;
    const [animatedCreditReadiness, setAnimatedCreditReadiness] = useState(0);
    useEffect(() => {
        const id = creditReadinessAnim.addListener(({ value }) => setAnimatedCreditReadiness(value));
        Animated.timing(creditReadinessAnim, { toValue: passport.creditReadiness.score, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => creditReadinessAnim.removeListener(id);
    }, [passport.creditReadiness.score]);

    const handleExport = async () => {
        setExporting(true);
        try {
            const exportData = buildBusinessPassportExport(passport, currency);
            const filePath = await generatePDF(exportData);
            await sharePDF(filePath, exportData.title);
        } catch {
            showAlert(t(language, 'exportFailedTitle'), 'Could not generate the Business Passport. Please try again.');
        } finally {
            setExporting(false);
        }
    };

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <View style={s.titleRow}>
                    <Icon name="shield" size={20} color={Colors.textPrimary} />
                    <Text style={s.title}>{passport.businessName}</Text>
                </View>
                <Text style={s.tagline}>Understand your business. Fix what needs fixing. Build your financial track record.</Text>
                <Text style={s.subtitle}>
                    This updates automatically as you record transactions — nothing here needs to be "prepared."
                    It's your business's financial identity, current as of today.
                </Text>

                <LowDataNotice transactionCount={transactions.length} label="your Business Passport" />

                <TouchableOpacity style={s.exportButton} onPress={handleExport} disabled={exporting}>
                    {exporting ? (
                        <Text style={s.exportButtonText}>{t(language, 'preparingEllipsis')}</Text>
                    ) : (
                        <>
                            <Icon name="file-text" size={16} color="#fff" />
                            <Text style={s.exportButtonText}>{t(language, 'exportBusinessPassportBtn')}</Text>
                        </>
                    )}
                </TouchableOpacity>

                {/* Track record */}
                <View style={s.trackRecordCard}>
                    <Text style={s.trackRecordLabel}>{t(language, 'financialTrackRecordLabel')}</Text>
                    <Text style={s.trackRecordValue}>
                        {passport.trackRecord.monthsOfRecordedHistory} month{passport.trackRecord.monthsOfRecordedHistory === 1 ? '' : 's'} of recorded history
                        {' · '}{passport.trackRecord.dataMaturity}
                    </Text>
                    <Text style={s.trackRecordDetail}>{passport.trackRecord.dataQuality.summary}</Text>
                </View>

                {/* Estimated starting position — while there's not enough
                    transaction history for a full diagnosis, build a rough
                    picture from goals/budgets/loans/assets/invoices/stock
                    instead of showing an empty page. */}
                {!passport.trackRecord.hasEnoughDataForDiagnosis && snapshot?.hasData && (
                    <View style={s.snapshotCard}>
                        <Text style={s.cardTitle}>{t(language, 'estimatedStartingPositionTitle')}</Text>
                        <Text style={s.readinessNote}>
                            Not enough recorded transactions yet for a full diagnosis ({transactions.length}/5). This
                            is built from your goals, budget, loans, assets, invoices and stock instead.
                        </Text>
                        <View style={s.profileGrid}>
                            <Stat label={t(language, 'committedMonthlyCostsLabel')} value={fmtCompact(currency, snapshot.committedMonthlyCosts)} />
                            <Stat label={t(language, 'outstandingReceivablesLabel')} value={fmtCompact(currency, snapshot.outstandingReceivables)} />
                            <Stat label={t(language, 'stockOnHandCostLabel')} value={fmtCompact(currency, snapshot.inventoryStockValue)} />
                            <Stat label={t(language, 'activeAssetValueLabel')} value={fmtCompact(currency, snapshot.activeAssetValue)} />
                        </View>
                        <TouchableOpacity style={s.linkRow} onPress={() => setCurrentScreen('import-transactions')}>
                            <Icon name="file-text" size={13} color={Colors.primary} />
                            <Text style={[s.linkText, { marginTop: 0 }]}>{t(language, 'uploadBankStatementUnlockLink')}</Text>
                        </TouchableOpacity>
                    </View>
                )}

                {editingMission ? (
                    <View style={s.missionEditCard}>
                        <Text style={s.cardTitle}>{t(language, 'missionVisionValuesTitle')}</Text>
                        <Text style={s.readinessNote}>
                            The vision is your destination, the mission is how you get there daily, and your values are the rules of the road for how your team behaves along the way.
                        </Text>
                        <Text style={s.missionFieldLabel}>{t(language, 'missionFieldLabel')}</Text>
                        <TextInput
                            style={s.missionInput}
                            value={missionDraft}
                            onChangeText={setMissionDraft}
                            multiline
                            textAlignVertical="top"
                            placeholder="e.g. We deliver fresh produce to every small shop owner in our city, every day, at a fair price"
                            placeholderTextColor={Colors.textMuted}
                        />
                        <Text style={s.missionFieldLabel}>{t(language, 'visionFieldLabel')}</Text>
                        <TextInput
                            style={s.missionInput}
                            value={visionDraft}
                            onChangeText={setVisionDraft}
                            multiline
                            textAlignVertical="top"
                            placeholder="e.g. The most trusted produce supplier in every neighbourhood in the state"
                            placeholderTextColor={Colors.textMuted}
                        />
                        <Text style={s.missionFieldLabel}>{t(language, 'valuesFieldLabel')}</Text>
                        <TextInput
                            style={[s.missionInput, { minHeight: 44 }]}
                            value={valuesDraft}
                            onChangeText={setValuesDraft}
                            multiline
                            textAlignVertical="top"
                            placeholder="e.g. Integrity, reliability, community focus"
                            placeholderTextColor={Colors.textMuted}
                        />
                        <View style={s.missionEditRow}>
                            <TouchableOpacity style={s.missionSaveBtn} onPress={saveMissionEdit}>
                                <Text style={s.missionSaveBtnText}>{t(language, 'save')}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={s.missionCancelBtn} onPress={() => setEditingMission(false)}>
                                <Text style={s.missionCancelBtnText}>{t(language, 'cancel')}</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                ) : (
                    <MissionVisionCard
                        missionStatement={settings.missionStatement}
                        visionStatement={settings.visionStatement}
                        coreValues={settings.coreValues}
                        onEdit={openMissionEdit}
                    />
                )}

                {/* 1. Business Identity */}
                <Section title={t(language, 'businessIdentitySectionTitle')} subtitle={t(language, 'whoAreYouSubtitle')} teaser={`${passport.identity.businessType} · ${passport.identity.industry}`}>
                    <Row label={t(language, 'businessRowLabel')} value={passport.identity.businessName} />
                    <Row label={t(language, 'typeFieldLabel')} value={passport.identity.businessType} />
                    <Row label={t(language, 'industryLabel')} value={passport.identity.industry} />
                    <Row label={t(language, 'operatingYearsRowLabel')} value={`${passport.identity.yearsOperating.toFixed(1)} years`} />
                </Section>

                {/* 2. Financial Identity */}
                <Section
                    title={t(language, 'financialIdentitySectionTitle')}
                    subtitle={t(language, 'whatIsHappeningFinanciallySubtitle')}
                    teaser={`Revenue ${fmtCompact(currency, passport.financialIdentity.revenue)} · Net Profit ${fmtCompact(currency, passport.financialIdentity.netProfit)}`}
                >
                    <View style={s.profileGrid}>
                        <Stat label={t(language, 'revenueTtmLabel')} value={fmtCompact(currency, passport.financialIdentity.revenue)} />
                        <Stat label={t(language, 'grossProfitLabel')} value={fmtCompact(currency, passport.financialIdentity.grossProfit)} sub={`${passport.financialIdentity.grossMargin.toFixed(0)}% margin`} />
                        <Stat label={t(language, 'netProfitLabel')} value={fmtCompact(currency, passport.financialIdentity.netProfit)} color={passport.financialIdentity.netProfit >= 0 ? Colors.income : Colors.expense} />
                        <Stat label={t(language, 'cashWord')} value={fmtCompact(currency, passport.financialIdentity.cash)} />
                        <Stat label={t(language, 'receivablesLabel')} value={fmtCompact(currency, passport.financialIdentity.receivables)} />
                        <Stat label={t(language, 'debtLabel')} value={fmtCompact(currency, passport.financialIdentity.debt)} sub={passport.financialIdentity.debtCurrentPortion > 0 ? `${fmtCompact(currency, passport.financialIdentity.debtCurrentPortion)} due within 1yr` : undefined} />
                        <Stat
                            label={t(language, 'operatingCashFlowLabel')}
                            value={fmtCompact(currency, passport.financialIdentity.operatingCashFlow)}
                            color={passport.financialIdentity.operatingCashFlow >= 0 ? Colors.income : Colors.expense}
                            sub={passport.financialIdentity.cashFlowConversionPct !== null ? `${passport.financialIdentity.cashFlowConversionPct.toFixed(0)}% of profit converted` : undefined}
                        />
                        <Stat label={t(language, 'avgCollectionPeriodLabel')} value={`${passport.financialIdentity.averageCollectionPeriodDays} days`} sub={t(language, 'daysSalesOutstandingSub')} />
                    </View>
                    <Row label={t(language, 'revenuePredictabilityRowLabel')} value={passport.financialIdentity.revenueVolatility} />
                    <Row label={t(language, 'inventoryTrendRowLabel')} value={passport.financialIdentity.inventoryTrend.direction} />
                    {passport.financialIdentity.inventoryTrend.direction !== 'unavailable' && (
                        <Text style={s.emptyText}>{passport.financialIdentity.inventoryTrend.summary}</Text>
                    )}
                </Section>

                {/* 3. Health */}
                <Section title={t(language, 'healthSectionTitle')} subtitle={t(language, 'isBusinessHealthySubtitle')} teaser={`${passport.health.score}/100 — ${passport.health.band}`}>
                    <View style={s.scoreGaugeRow}>
                        <RadialGauge
                            displayValue={`${Math.round(animatedHealthScore)}`}
                            label="/100"
                            progress={passport.health.score / 100}
                            color={BAND_COLOR[passport.health.band]}
                            size={88}
                            strokeWidth={7}
                        />
                        <Text style={[s.scoreBandLabel, { color: BAND_COLOR[passport.health.band] }]}>{passport.health.band}</Text>
                    </View>
                    {passport.health.categories.map(f => (
                        <View key={f.name} style={s.dotRow}>
                            <Icon name="circle" size={10} color={STATUS_COLOR[f.status]} />
                            <Text style={s.dotLabel}>{f.name}</Text>
                            <Text style={[s.dotStatus, { color: STATUS_COLOR[f.status] }]}>{t(language, STATUS_LABEL_KEY[f.status])}</Text>
                        </View>
                    ))}
                    <Text style={s.healthSummaryLine}>{passport.health.summary.overallInterpretation}</Text>
                    {passport.health.summary.biggestConcern && (
                        <View style={s.deviationRow}>
                            <Icon name="alert-triangle" size={12} color={Colors.expense} />
                            <Text style={s.deviationText}><Text style={{ fontWeight: '700' }}>Biggest concern: </Text>{passport.health.summary.biggestConcern}</Text>
                        </View>
                    )}
                    {passport.health.summary.biggestStrength && (
                        <View style={s.deviationRow}>
                            <Icon name="check-circle" size={12} color={Colors.income} />
                            <Text style={s.deviationText}><Text style={{ fontWeight: '700' }}>Biggest strength: </Text>{passport.health.summary.biggestStrength}</Text>
                        </View>
                    )}
                </Section>

                {/* 4. Risk */}
                <Section title={t(language, 'riskSectionTitle')} subtitle={t(language, 'whatCouldGoWrongSubtitle')} teaser={`${passport.risk.customerConcentrationRisk} customer concentration risk`}>
                    <Row label={t(language, 'customerConcentrationRowLabel')} value={passport.risk.customerConcentrationRisk} valueColor={CONCENTRATION_COLOR[passport.risk.customerConcentrationRisk]} />
                    {concentrationAlert.available && concentrationAlert.severity !== 'none' && (
                        <View style={[s.deviationRow, { alignItems: 'flex-start' }]}>
                            <Icon name={concentrationAlert.severity === 'high' ? 'alert-triangle' : 'info'} size={12} color={concentrationAlert.severity === 'high' ? Colors.expense : Colors.warning} />
                            <View style={{ flex: 1 }}>
                                <Text style={s.deviationText}>{concentrationAlert.narrative}</Text>
                                <Text style={[s.deviationText, { fontWeight: '700', marginTop: 4 }]}>Recommended focus: <Text style={{ fontWeight: '400' }}>{concentrationAlert.recommendedFocus}</Text></Text>
                            </View>
                        </View>
                    )}
                    <Row label={t(language, 'supplierConcentrationRowLabel')} value={passport.risk.supplierConcentrationRisk} valueColor={CONCENTRATION_COLOR[passport.risk.supplierConcentrationRisk]} />
                    <Row label={t(language, 'cashFlowRiskRowLabel')} value={passport.risk.cashFlowRisk.level} valueColor={CASH_FLOW_RISK_COLOR[passport.risk.cashFlowRisk.level]} />
                    <Text style={s.emptyText}>{passport.risk.cashFlowRisk.summary}</Text>
                    {passport.risk.deviations.length === 0 ? (
                        <Text style={s.emptyText}>{t(language, 'noSignificantChangesText')}</Text>
                    ) : (
                        passport.risk.deviations.map((d, i) => {
                            const sevColor = d.severity === 'critical' ? Colors.expense : d.severity === 'warning' ? Colors.warning : Colors.textMuted;
                            const sevIcon: IconName = d.severity === 'critical' ? 'alert-circle' : d.severity === 'warning' ? 'alert-triangle' : 'info';
                            return (
                                <View key={i} style={s.deviationRow}>
                                    <Icon name={sevIcon} size={12} color={sevColor} />
                                    <Text style={s.deviationText}>{d.changeDescription}</Text>
                                </View>
                            );
                        })
                    )}
                </Section>

                {/* 5. Credit Readiness */}
                <Section
                    title={t(language, 'creditReadinessSectionTitle')}
                    subtitle={t(language, 'howPreparedForDebtSubtitle')}
                    teaser={`${passport.creditReadiness.score}/100 — ${passport.creditReadiness.band}`}
                >
                    <Text style={s.readinessNote}>
                        Same score as Health above, read the way a lender's own assessment would read it — not a
                        pre-approval, and not a promise of funding.
                    </Text>
                    <View style={s.scoreGaugeRow}>
                        <RadialGauge
                            displayValue={`${Math.round(animatedCreditReadiness)}`}
                            label="/100"
                            progress={passport.creditReadiness.score / 100}
                            color={BAND_COLOR[passport.creditReadiness.band]}
                            size={88}
                            strokeWidth={7}
                        />
                        <Text style={[s.scoreBandLabel, { color: BAND_COLOR[passport.creditReadiness.band] }]}>{passport.creditReadiness.band}</Text>
                    </View>
                    <Row label={t(language, 'supportingDocumentsRowLabel')} value={`${passport.creditReadiness.documentsReady} of ${passport.creditReadiness.documentsTotal} ready`} />
                    <TouchableOpacity onPress={() => navigate('credit-worthiness', { tab: 'funding-pack' })}>
                        <Text style={s.linkText}>{t(language, 'seeFundingReadinessPackLink')}</Text>
                    </TouchableOpacity>
                </Section>

                {/* 6. Investment Readiness */}
                <Section
                    title={t(language, 'investmentReadinessSectionTitle')}
                    subtitle={t(language, 'howPreparedForEquitySubtitle')}
                    teaser={`${passport.investmentReadiness.availableSignals.length} of ${passport.investmentReadiness.availableSignals.length + passport.investmentReadiness.missingSignals.length} signals evidenced`}
                >
                    <Text style={s.readinessNote}>
                        Investment readiness needs more than creditworthiness — a bank asks "can you repay me," an
                        investor asks "can this grow my money." Quad360 can evidence part of that today; the rest
                        needs your own input, not a fabricated score.
                    </Text>
                    {passport.investmentReadiness.valuation.hasReliableData ? (
                        <Text style={s.valuationRange}>
                            {fmtCompact(currency, passport.investmentReadiness.valuation.lowValuation)} – {fmtCompact(currency, passport.investmentReadiness.valuation.highValuation)}
                        </Text>
                    ) : (
                        <Text style={s.emptyText}>{passport.investmentReadiness.valuation.reason}</Text>
                    )}
                    <Text style={s.valuationCaption}>Illustrative valuation range — a starting point for a conversation, not an appraisal.</Text>
                    <Row label={t(language, 'recurringRevenueRowLabel')} value={`${passport.investmentReadiness.recurringRevenuePct.toFixed(0)}%`} />
                    <Row label={t(language, 'revenueGrowthYoyRowLabel')} value={passport.investmentReadiness.yoyRevenueGrowthPct !== null ? `${passport.investmentReadiness.yoyRevenueGrowthPct.toFixed(0)}%` : t(language, 'notYetAvailableText')} />

                    <Text style={s.signalsHeading}>{t(language, 'whatsAlreadyEvidencedHeading')}</Text>
                    {passport.investmentReadiness.availableSignals.map((sig, i) => (
                        <View key={i} style={s.signalRow}>
                            <Icon name="check" size={12} color={Colors.income} />
                            <Text style={s.signalReady}>{sig}</Text>
                        </View>
                    ))}
                    <Text style={s.signalsHeading}>{t(language, 'whatStillNeedsInputHeading')}</Text>
                    {passport.investmentReadiness.missingSignals.map((sig, i) => (
                        <View key={i} style={s.signalRow}>
                            <Icon name="alert-triangle" size={12} color={Colors.warning} />
                            <Text style={s.signalMissing}>{sig}</Text>
                        </View>
                    ))}
                </Section>

                {/* 7. Growth */}
                <Section
                    title={t(language, 'growthSectionTitle')}
                    subtitle={t(language, 'isBusinessImprovingSubtitle')}
                    teaser={passport.growth.yoyRevenueGrowthPct !== null ? `${passport.growth.yoyRevenueGrowthPct >= 0 ? '+' : ''}${passport.growth.yoyRevenueGrowthPct.toFixed(0)}% YoY revenue` : 'Not enough history yet'}
                >
                    {passport.growth.trend.length === 0 ? (
                        <Text style={s.emptyText}>{t(language, 'notEnoughHistoryForTrendText')}</Text>
                    ) : (
                        <View style={s.trendChart}>
                            {passport.growth.trend.map(m => (
                                <View key={m.month} style={s.trendCol}>
                                    <View style={s.trendBars}>
                                        <View style={[s.trendBar, { height: `${Math.max(2, (m.revenue / maxTrendRevenue) * 100)}%`, backgroundColor: Colors.income }]} />
                                        <View style={[s.trendBar, { height: `${Math.max(2, (m.expense / maxTrendRevenue) * 100)}%`, backgroundColor: Colors.expense }]} />
                                    </View>
                                    <Text style={s.trendLabel}>{m.month.slice(5)}</Text>
                                </View>
                            ))}
                        </View>
                    )}
                    <Row label={t(language, 'revenueGrowthYoyRowLabel')} value={passport.growth.yoyRevenueGrowthPct !== null ? `${passport.growth.yoyRevenueGrowthPct.toFixed(0)}%` : t(language, 'notYetAvailableText')} />
                    <Row label={t(language, 'profitGrowthYoyRowLabel')} value={passport.growth.yoyProfitGrowthPct !== null ? `${passport.growth.yoyProfitGrowthPct.toFixed(0)}%` : t(language, 'notYetAvailableText')} />
                    <Row label={t(language, 'marginTrend3moRowLabel')} value={passport.growth.marginTrend} />
                    <TouchableOpacity onPress={() => navigate('growth')}>
                        <Text style={s.linkText}>{t(language, 'seeGrowthIntelligenceBreakdownLink')}</Text>
                    </TouchableOpacity>
                </Section>

                {/* 8. Growth Goals & Risk — what could stop the business's
                    own stated growth goals, not just general business risk.
                    Same real diagnosis + Risk Radar + Goal Bridge pipeline
                    GoalsScreen's Risks tab uses (see goalRiskLinkage.ts).
                    Only rendered when there's something real to show: a
                    lender reading "no active goals" as a section would be
                    noise, not evidence. */}
                {passport.goalRisks.length > 0 && (
                    <Section
                        title={t(language, 'growthGoalsRiskSectionTitle')}
                        subtitle={t(language, 'whatCouldStopGoalsSubtitle')}
                        teaser={`${passport.goalRisks.length} active goal${passport.goalRisks.length === 1 ? '' : 's'} assessed`}
                    >
                        <Text style={s.readinessNote}>
                            For each goal the business has set for itself, this filters the same real diagnosis and
                            risk signals shown above down to whichever ones actually threaten reaching it — not
                            general business risk, but risk specific to this goal.
                        </Text>
                        {passport.goalRisks.map(gr => (
                            <View key={gr.goalId} style={s.goalRiskRow}>
                                <View style={s.goalRiskHeader}>
                                    <Text style={s.goalRiskTitle}>{gr.goalTitle}</Text>
                                    <Text style={[s.goalRiskBand, { color: BAND_COLOR[gr.readinessBand] }]}>
                                        {gr.growthReadiness}/100 · {gr.readinessBand}
                                    </Text>
                                </View>
                                <Text style={s.readinessNote}>{gr.narrative}</Text>
                            </View>
                        ))}
                        <TouchableOpacity onPress={() => navigate('goals')}>
                            <Text style={s.linkText}>{t(language, 'seeGoalRiskBreakdownLink')}</Text>
                        </TouchableOpacity>
                    </Section>
                )}

                {/* 9. Actions — always visible, not collapsible; this is
                    the "what do I do now" summary the whole page builds to. */}
                <View style={s.actionsCard}>
                    <Text style={s.cardTitle}>{t(language, 'actionsCardTitle')}</Text>
                    <Text style={s.cardSubtitle}>{t(language, 'whatShouldYouDoNextSubtitle')}</Text>
                    {passport.narrativeSummary !== '' && (
                        <Text style={s.narrativeText}>{passport.narrativeSummary}</Text>
                    )}
                    {passport.topActions.length === 0 ? (
                        <Text style={s.emptyText}>{t(language, 'noUrgentActionsText')}</Text>
                    ) : (
                        passport.topActionImpacts.map((item, idx) => (
                            <View key={idx} style={s.actionRow}>
                                <Text style={s.actionNumber}>{idx + 1}</Text>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.actionText}>{item.action}</Text>
                                    {/* Left unresolved: what it's costing today.
                                        Omitted entirely when the engine has no
                                        honest $ estimate for this issue (e.g.
                                        customer concentration risk) rather than
                                        showing a misleading ₦0. */}
                                    {(item.profitImpact > 0 || item.cashImpact > 0) && (
                                        <Text style={s.actionImpact}>
                                            If not solved:{' '}
                                            {item.profitImpact > 0 && `${fmtCompact(currency, item.profitImpact)}/mo off profit`}
                                            {item.profitImpact > 0 && item.cashImpact > 0 && item.cashImpact !== item.profitImpact ? ' · ' : ''}
                                            {item.cashImpact > 0 && item.cashImpact !== item.profitImpact && `${fmtCompact(currency, item.cashImpact)} tied up in cash`}
                                        </Text>
                                    )}
                                </View>
                            </View>
                        ))
                    )}
                    <TouchableOpacity onPress={() => navigate('financial-assessment')}>
                        <Text style={s.linkText}>{t(language, 'seeFullActionPlanLink')}</Text>
                    </TouchableOpacity>
                </View>

                {/* 10. After Improvement — an illustrative "if you fixed the
                    actions above, here's roughly where your scores would
                    land" projection. Not a promise: see
                    computeImprovementProjection in finance.ts for exactly
                    how it's derived (same real factor scores, no new
                    estimate invented). Hidden whenever there's nothing to
                    project from (too little history, or no targeted
                    actions). */}
                {passport.improvementProjection && (
                    <View style={s.improvementCard}>
                        <Text style={s.cardTitle}>{t(language, 'afterImprovementCardTitle')}</Text>
                        <Text style={s.cardSubtitle}>{t(language, 'ifYouCompleteActionsSubtitle')}</Text>
                        <View style={s.improvementRow}>
                            <Text style={s.improvementLabel}>{t(language, 'financialHealthLabel')}</Text>
                            <View style={s.improvementScoreRow}>
                                <Text style={s.improvementCurrent}>{passport.improvementProjection.currentHealthScore}</Text>
                                <Icon name="arrow-right" size={13} color={Colors.textMuted} />
                                <Text style={[s.improvementProjected, { color: BAND_COLOR[passport.improvementProjection.projectedHealthBand] }]}>
                                    {passport.improvementProjection.projectedHealthScore}
                                </Text>
                            </View>
                        </View>
                        <View style={s.improvementRow}>
                            <Text style={s.improvementLabel}>{t(language, 'financingReadinessLabel')}</Text>
                            <View style={s.improvementScoreRow}>
                                <Text style={s.improvementCurrent}>{passport.improvementProjection.currentFinancingReadinessScore}</Text>
                                <Icon name="arrow-right" size={13} color={Colors.textMuted} />
                                <Text style={[s.improvementProjected, { color: BAND_COLOR[passport.improvementProjection.projectedFinancingReadinessBand] }]}>
                                    {passport.improvementProjection.projectedFinancingReadinessScore}
                                </Text>
                            </View>
                        </View>
                        <Text style={s.improvementCaveat}>{ESTIMATE_NOT_GUARANTEE}</Text>
                    </View>
                )}

                {/* 11. Behavioral Profile — the evolution this whole page
                    builds to: not just a report, but what's happening, what's
                    likely, what to do, and what capital fits, chained from
                    the real pattern/prediction/financing-fit engines already
                    used above (see behavioralProfile.ts). Hidden entirely
                    when there's not enough history for a diagnosis at all,
                    and each stage inside it is independently hidden when its
                    own underlying engine has nothing real to say yet — never
                    a placeholder standing in for missing history. */}
                {passport.behavioralProfile && passport.behavioralProfile.available && (
                    <View style={s.actionsCard}>
                        <Text style={s.cardTitle}>{t(language, 'behavioralProfileCardTitle')}</Text>
                        <Text style={s.cardSubtitle}>{t(language, 'fromReportToCapitalFitSubtitle')}</Text>
                        <Text style={s.narrativeText}>{passport.behavioralProfile.narrative}</Text>
                        {passport.behavioralProfile.whatsHappening.length > 0 && (
                            <View style={s.goalRiskRow}>
                                <Text style={s.goalRiskTitle}>{t(language, 'whatsHappeningHeading')}</Text>
                                {passport.behavioralProfile.whatsHappening.map((line, i) => (
                                    <Text key={i} style={s.readinessNote}>• {line}</Text>
                                ))}
                            </View>
                        )}
                        {passport.behavioralProfile.whatsLikely.length > 0 && (
                            <View style={s.goalRiskRow}>
                                <Text style={s.goalRiskTitle}>{t(language, 'whatsLikelyHeading')}</Text>
                                {passport.behavioralProfile.whatsLikely.map((line, i) => (
                                    <Text key={i} style={s.readinessNote}>• {line}</Text>
                                ))}
                            </View>
                        )}
                        {passport.behavioralProfile.whatToDo.length > 0 && (
                            <View style={s.goalRiskRow}>
                                <Text style={s.goalRiskTitle}>{t(language, 'whatToDoHeading')}</Text>
                                {passport.behavioralProfile.whatToDo.map((line, i) => (
                                    <Text key={i} style={s.readinessNote}>• {line}</Text>
                                ))}
                            </View>
                        )}
                        {passport.behavioralProfile.capitalFit.length > 0 && (
                            <View style={s.goalRiskRow}>
                                <Text style={s.goalRiskTitle}>{t(language, 'capitalThatFitsHeading')}</Text>
                                {passport.behavioralProfile.capitalFit.map((rec, i) => (
                                    <Text key={i} style={s.readinessNote}>• {rec.label} — {rec.reasons[0]}</Text>
                                ))}
                            </View>
                        )}
                        <TouchableOpacity onPress={() => navigate('financing-marketplace')}>
                            <Text style={s.linkText}>{t(language, 'seeFinancingOptionsMatchLink')}</Text>
                        </TouchableOpacity>
                    </View>
                )}
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

// Tap-to-expand, matching the retired Solve screen's "tap a question for
// the answer" pattern — a one-line teaser is always visible, the full
// section opens on tap instead of every section being fully expanded at
// once on a page with eight of them.
function Section({ title, subtitle, teaser, children }: { title: string; subtitle: string; teaser: string; children: React.ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
        <View style={s.card}>
            <TouchableOpacity onPress={() => setOpen(o => !o)} activeOpacity={0.75}>
                <View style={s.sectionHeaderRow}>
                    <View style={{ flex: 1 }}>
                        <Text style={s.cardTitle}>{title}</Text>
                        <Text style={s.cardSubtitle}>{subtitle}</Text>
                    </View>
                    <View style={s.sectionArrow}>
                        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={14} color={Colors.textMuted} />
                    </View>
                </View>
                {!open && <Text style={s.teaserText}>{teaser}</Text>}
            </TouchableOpacity>
            {open && <View style={s.sectionBody}>{children}</View>}
        </View>
    );
}

function Row({ label, value, valueColor }: { label: string; value: string; valueColor?: string }) {
    return (
        <View style={s.row}>
            <Text style={s.rowLabel}>{label}</Text>
            <Text style={[s.rowValue, valueColor ? { color: valueColor } : null]}>{value}</Text>
        </View>
    );
}

function Stat({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
    return (
        <View style={pStyles.box}>
            <Text style={pStyles.label}>{label}</Text>
            <Text style={[pStyles.value, color ? { color } : null]}>{value}</Text>
            {sub ? <Text style={pStyles.sub}>{sub}</Text> : null}
        </View>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: 16, paddingBottom: 100 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
    title: { fontSize: 22, fontWeight: '700', color: Colors.textPrimary },
    tagline: { fontSize: 13, fontWeight: '600', color: Colors.primary, marginBottom: 6 },
    subtitle: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginBottom: 16 },
    exportButton: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 13, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.lg, ...Shadow.sm },
    exportButtonText: { color: '#fff', fontWeight: '700', fontSize: 14 },
    trackRecordCard: { backgroundColor: Colors.card, borderRadius: Radius.md, padding: 14, marginBottom: Spacing.lg, borderLeftWidth: 4, borderLeftColor: Colors.primary, ...Shadow.sm },
    trackRecordLabel: { fontSize: 11, color: Colors.textMuted, fontWeight: '600', marginBottom: 4 },
    trackRecordValue: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4, textTransform: 'capitalize' },
    trackRecordDetail: { fontSize: 11, color: Colors.textMuted },
    snapshotCard: { backgroundColor: Colors.card, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.primary, ...Shadow.sm },
    missionEditCard: { backgroundColor: Colors.card, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.primary, ...Shadow.sm },
    missionFieldLabel: { fontSize: 11.5, fontWeight: '700', color: Colors.textSecondary, marginTop: 8, marginBottom: 6 },
    missionInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, padding: 10, fontSize: 13, color: Colors.textPrimary, backgroundColor: Colors.bg, minHeight: 64 },
    missionEditRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.md },
    missionSaveBtn: { flex: 1, backgroundColor: Colors.primary, borderRadius: 8, paddingVertical: 10, alignItems: 'center' },
    missionSaveBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
    missionCancelBtn: { flex: 1, backgroundColor: Colors.bg, borderRadius: 8, paddingVertical: 10, alignItems: 'center', borderWidth: 1, borderColor: Colors.border },
    missionCancelBtnText: { color: Colors.textSecondary, fontWeight: '700', fontSize: 13 },
    card: { backgroundColor: Colors.card, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardTitle: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary },
    cardSubtitle: { fontSize: 11.5, color: Colors.textMuted, marginBottom: 4, fontStyle: 'italic' },
    narrativeText: { fontSize: 13.5, color: Colors.textPrimary, lineHeight: 20, marginBottom: 12 },
    sectionHeaderRow: { flexDirection: 'row', alignItems: 'flex-start' },
    sectionArrow: { marginLeft: 8, marginTop: 2 },
    teaserText: { fontSize: 13, fontWeight: '600', color: Colors.textSecondary, marginTop: 6 },
    sectionBody: { marginTop: 10 },
    row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: Colors.border },
    rowLabel: { fontSize: 12.5, color: Colors.textSecondary, textTransform: 'capitalize' },
    rowValue: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, textTransform: 'capitalize' },
    profileGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 10 },
    scoreGaugeRow: { alignItems: 'center', marginBottom: 14 },
    scoreBandLabel: { fontSize: 14, fontWeight: '700', marginTop: Spacing.sm },
    dotRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: Colors.border },
    dotLabel: { flex: 1, fontSize: 12, color: Colors.textSecondary, fontWeight: '600' },
    dotStatus: { fontSize: 12, fontWeight: '700' },
    emptyText: { fontSize: 12, color: Colors.textMuted },
    healthSummaryLine: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18, marginTop: 8, marginBottom: 6, fontStyle: 'italic' },
    deviationRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginBottom: 6 },
    deviationText: { flex: 1, fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },
    readinessNote: { fontSize: 11.5, color: Colors.textMuted, lineHeight: 16, marginBottom: 10, fontStyle: 'italic' },
    goalRiskRow: { backgroundColor: Colors.bg, borderRadius: 10, padding: 12, marginBottom: 10 },
    goalRiskHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
    goalRiskTitle: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, flex: 1, marginRight: 8 },
    goalRiskBand: { fontSize: 11.5, fontWeight: '800' },
    linkText: { fontSize: 12.5, color: Colors.primary, fontWeight: '700', marginTop: 8 },
    linkRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: Spacing.sm },
    valuationRange: { fontSize: 20, fontWeight: '800', color: Colors.textPrimary },
    valuationCaption: { fontSize: 10.5, color: Colors.textMuted, marginBottom: 10 },
    signalsHeading: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, marginTop: 10, marginBottom: 6, textTransform: 'uppercase' },
    signalRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginBottom: 4 },
    signalReady: { flex: 1, fontSize: 12, color: Colors.textSecondary },
    signalMissing: { flex: 1, fontSize: 12, color: Colors.textSecondary },
    trendChart: { flexDirection: 'row', alignItems: 'flex-end', height: 100, gap: 4, marginBottom: 10 },
    trendCol: { flex: 1, alignItems: 'center' },
    trendBars: { flexDirection: 'row', gap: 2, height: 80, alignItems: 'flex-end' },
    trendBar: { width: 5, borderRadius: 2, minHeight: 2 },
    trendLabel: { fontSize: 8, color: Colors.textMuted, marginTop: 4 },
    actionsCard: { backgroundColor: Colors.card, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.lg, borderLeftWidth: 4, borderLeftColor: Colors.primary, ...Shadow.sm },
    actionRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: Spacing.sm },
    actionNumber: {
        fontSize: 12, fontWeight: '800', color: Colors.primary,
        backgroundColor: Colors.primary + '22', borderRadius: 10,
        width: 20, height: 20, textAlign: 'center', lineHeight: 20,
    },
    actionText: { flex: 1, fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18 },
    actionImpact: { fontSize: 11, color: Colors.expense, fontWeight: '600', marginTop: 3 },
    improvementCard: { backgroundColor: Colors.card, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.lg, borderLeftWidth: 4, borderLeftColor: Colors.income, ...Shadow.sm },
    improvementRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: Spacing.sm },
    improvementLabel: { fontSize: 13, color: Colors.textSecondary, fontWeight: '600' },
    improvementScoreRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    improvementCurrent: { fontSize: 15, fontWeight: '700', color: Colors.textMuted },
    improvementProjected: { fontSize: 17, fontWeight: '800' },
    improvementCaveat: { fontSize: 10.5, color: Colors.textMuted, marginTop: 6, fontStyle: 'italic' },
});

const pStyles = StyleSheet.create({
    box: { width: '31%', backgroundColor: Colors.bg, borderRadius: 10, padding: 10 },
    label: { fontSize: 9.5, color: Colors.textMuted, fontWeight: '600', marginBottom: 4 },
    value: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
    sub: { fontSize: 9, color: Colors.textMuted, marginTop: 2 },
});
