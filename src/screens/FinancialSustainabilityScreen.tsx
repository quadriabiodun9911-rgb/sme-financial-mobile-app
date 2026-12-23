/**
 * Financial Sustainability -- answers the chain a business owner actually
 * cares about: grow sales, hold the margin, turn profit into real cash
 * (not just paper profit sitting in unpaid invoices), then keep enough of
 * that cash in reserve to survive a bad month and fund growth without
 * always borrowing for it.
 *
 * Two deliberately separate halves, both from savingsDiscipline.ts:
 * 1. The Savings Discipline score/band -- a diagnosis computed entirely
 *    from the real ledger (consistency of profitable months, reserve
 *    coverage, margin trend). Nothing here is self-reported, so it can
 *    never be gamed by tapping a button.
 * 2. This Week's Save -- the activity layer. A one-tap "mark as saved"
 *    check-in against this week's suggested target, with a streak and
 *    milestone badges, gated on discretionaryCash so it never asks when
 *    cash is genuinely tight. This is a commitment/reminder ritual, not a
 *    second source of truth -- whether saving actually happened is still
 *    judged the honest way, by the score above.
 */
import React, { useMemo } from 'react';
import { SafeAreaView, ScrollView, View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { t } from '../utils/i18n';
import { Colors } from '../theme/colors';
import { Shadow } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon, { IconName } from '../components/ui/Icon';
import { formatCurrency } from '../utils/finance';
import {
    computeSavingsDiscipline, DisciplineBand,
} from '../utils/savingsDiscipline';
import {
    currentPeriodStart, computeSavingsStreak, computeSavingsMilestones, MILESTONE_THRESHOLDS_PCT,
} from '../utils/savingsDiscipline';

function fmt(currency: string, value: number): string {
    if (!Number.isFinite(value)) return '—';
    return formatCurrency(Math.round(value), currency);
}

const BAND_META: Record<DisciplineBand, { color: string; labelKey: 'fsBandStrong' | 'fsBandBuilding' | 'fsBandAtRisk' }> = {
    strong: { color: Colors.income, labelKey: 'fsBandStrong' },
    building: { color: Colors.warning, labelKey: 'fsBandBuilding' },
    at_risk: { color: Colors.danger, labelKey: 'fsBandAtRisk' },
};

function SectionCard({ icon, title, subtitle, children }: { icon: IconName; title: string; subtitle?: string; children: React.ReactNode }) {
    return (
        <View style={s.card}>
            <View style={s.cardHead}>
                <View style={s.cardIconWrap}><Icon name={icon} size={16} color={Colors.primary} /></View>
                <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle}>{title}</Text>
                    {subtitle ? <Text style={s.cardSubtitle}>{subtitle}</Text> : null}
                </View>
            </View>
            {children}
        </View>
    );
}

export default function FinancialSustainabilityScreen() {
    const {
        finance, settings, transactions, loans, bills, invoices, cashPockets,
        savingsCheckIns, recordSavingsCheckIn, language, navigate,
    } = useApp();
    const { currency } = settings;

    const discipline = useMemo(
        () => computeSavingsDiscipline(transactions, finance, settings, cashPockets, loans, bills, invoices),
        [transactions, finance, settings, cashPockets, loans, bills, invoices],
    );

    const streak = useMemo(() => computeSavingsStreak(savingsCheckIns), [savingsCheckIns]);
    // Milestones reward the streak itself, not only reserveCoveragePct --
    // otherwise a business that never sets a reserve target in Settings
    // would see every badge stay locked forever no matter how long its
    // check-in streak runs, which reads as broken to someone doing exactly
    // what the screen asks. 12 consecutive weeks (~3 months) maps to full
    // streak-based progress, the same ballpark a 3-month reserve target
    // already represents elsewhere in this engine.
    const STREAK_MILESTONE_WEEKS = 12;
    const streakProgressPct = Math.min(100, (streak.currentStreak / STREAK_MILESTONE_WEEKS) * 100);
    const progressPct = Math.max(discipline.reserveCoveragePct ?? 0, streakProgressPct);
    const milestones = useMemo(() => computeSavingsMilestones(progressPct), [progressPct]);

    const bandMeta = BAND_META[discipline.band];
    const canAffordThisWeek = discipline.discretionaryCash > 0;
    // Once the reserve (or, pre-target, the suggested) target is already
    // met, weeklySavingsTarget is correctly 0 -- this screen must stop
    // offering a save action at that point rather than invite an endless
    // string of meaningless "mark ₦0 as saved" check-ins.
    const targetMet = discipline.weeklySavingsTarget <= 0;
    // Never suggest -- or let the owner log -- more than discretionaryCash
    // actually says is safe to move this week, even when the full pace
    // toward the reserve target would ask for more.
    const weeklyAmount = Math.max(0, Math.min(discipline.weeklySavingsTarget, discipline.discretionaryCash));
    const isCapped = weeklyAmount > 0 && weeklyAmount < discipline.weeklySavingsTarget;
    const thisPeriod = currentPeriodStart();

    const handleMarkAsSaved = () => {
        recordSavingsCheckIn(thisPeriod, weeklyAmount);
    };

    const trendIcon: IconName = discipline.marginTrend === 'improving' ? 'trending-up' : discipline.marginTrend === 'declining' ? 'trending-down' : 'minus';
    const trendColor = discipline.marginTrend === 'improving' ? Colors.income : discipline.marginTrend === 'declining' ? Colors.danger : Colors.textMuted;
    const trendLabel = discipline.marginTrend === 'improving' ? t(language, 'fsTrendImproving') : discipline.marginTrend === 'declining' ? t(language, 'fsTrendDeclining') : t(language, 'fsTrendStable');

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <Text style={s.title}>{t(language, 'navFinancialSustainability')}</Text>
                <Text style={s.subtitle}>{t(language, 'fsScreenSubtitle')}</Text>

                {!discipline.available ? (
                    <View style={s.card}>
                        <View style={s.emptyBox}>
                            <Icon name="bar-chart-2" size={18} color={Colors.textMuted} />
                            <Text style={s.emptyText}>{t(language, 'fsNoHistoryBody')}</Text>
                        </View>
                    </View>
                ) : (
                    <>
                        {/* Savings Discipline score */}
                        <SectionCard icon="shield" title={t(language, 'fsDisciplineScoreTitle')} subtitle={t(language, 'fsDisciplineScoreSubtitle')}>
                            <View style={s.scoreRow}>
                                <View style={[s.scoreCircle, { borderColor: bandMeta.color }]}>
                                    <Text style={[s.scoreValue, { color: bandMeta.color }]}>{discipline.score}</Text>
                                </View>
                                <View style={{ flex: 1 }}>
                                    <View style={[s.statusBadge, { backgroundColor: `${bandMeta.color}1A` }]}>
                                        <View style={[s.statusDot, { backgroundColor: bandMeta.color }]} />
                                        <Text style={[s.statusText, { color: bandMeta.color }]}>{t(language, bandMeta.labelKey)}</Text>
                                    </View>
                                    <View style={s.trendRow}>
                                        <Icon name={trendIcon} size={13} color={trendColor} />
                                        <Text style={[s.trendText, { color: trendColor }]}>{trendLabel}</Text>
                                    </View>
                                </View>
                            </View>

                            <View style={s.statRow}>
                                <View style={s.statBox}>
                                    <Text style={s.statLabel}>{t(language, 'fsConsistencyLabel')}</Text>
                                    <Text style={s.statVal}>
                                        {discipline.consistencyReliable ? `${Math.round(discipline.consistencyPct)}%` : '—'}
                                    </Text>
                                    <Text style={s.statSub}>
                                        {discipline.consistencyReliable
                                            ? `${discipline.positiveMonths}/${discipline.monthsConsidered} ${t(language, 'fsMonthsProfitable')}`
                                            : t(language, 'fsNotEnoughHistory')}
                                    </Text>
                                </View>
                                <View style={s.statBox}>
                                    <Text style={s.statLabel}>{t(language, 'fsReserveCoverageLabel')}</Text>
                                    <Text style={s.statVal}>
                                        {discipline.reserveTargetSet ? `${Math.round(discipline.reserveCoveragePct ?? 0)}%` : '—'}
                                    </Text>
                                    {discipline.reserveTargetSet ? (
                                        <Text style={s.statSub}>{fmt(currency, discipline.cashBalance)} / {fmt(currency, discipline.reserveTarget)}</Text>
                                    ) : (
                                        <TouchableOpacity onPress={() => navigate('settings')}>
                                            <Text style={s.linkText}>{t(language, 'fsSetReserveTargetLink')}</Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            </View>

                            {!discipline.reserveTargetSet && (
                                <Text style={s.hintText}>
                                    {t(language, 'fsSuggestedReserveHint')} {fmt(currency, discipline.suggestedReserveTarget)}
                                </Text>
                            )}
                        </SectionCard>

                        {/* Monthly history */}
                        {discipline.monthlyHistory.length > 0 && (
                            <SectionCard icon="calendar" title={t(language, 'fsMonthlyHistoryTitle')} subtitle={t(language, 'fsMonthlyHistorySubtitle')}>
                                {discipline.monthlyHistory.map((m) => (
                                    <View key={m.month} style={s.monthRow}>
                                        <View style={[s.monthDot, { backgroundColor: m.positive ? Colors.income : Colors.danger }]} />
                                        <Text style={s.monthLabel}>{m.month}</Text>
                                        <Text style={[s.monthVal, { color: m.positive ? Colors.income : Colors.danger }]}>
                                            {m.netSaved >= 0 ? '+' : ''}{fmt(currency, m.netSaved)}
                                        </Text>
                                    </View>
                                ))}
                            </SectionCard>
                        )}

                        {/* This Week's Save */}
                        <SectionCard icon="target" title={t(language, 'fsThisWeeksSaveTitle')} subtitle={t(language, 'fsThisWeeksSaveSubtitle')}>
                            {!canAffordThisWeek ? (
                                <View style={s.emptyBox}>
                                    <Icon name="info" size={18} color={Colors.textMuted} />
                                    <Text style={s.emptyText}>{t(language, 'fsCantAffordThisWeek')}</Text>
                                </View>
                            ) : targetMet ? (
                                <View style={s.checkedInBox}>
                                    <Icon name="check-circle" size={16} color={Colors.income} />
                                    <Text style={s.checkedInText}>{t(language, 'fsReserveTargetMet')}</Text>
                                </View>
                            ) : (
                                <>
                                    <View style={s.weeklyAmountRow}>
                                        <Text style={s.weeklyAmount}>{fmt(currency, weeklyAmount)}</Text>
                                        <Text style={s.weeklyCaption}>{t(language, 'fsWeeklyTargetCaption')}</Text>
                                        {isCapped && <Text style={s.hintText}>{t(language, 'fsWeeklyTargetCappedNote')}</Text>}
                                    </View>

                                    {streak.currentStreak > 0 && (
                                        <View style={s.streakPill}>
                                            <Icon name="zap" size={12} color={Colors.warning} />
                                            <Text style={s.streakText}>
                                                {streak.currentStreak} {streak.currentStreak === 1 ? t(language, 'fsWeekSingular') : t(language, 'fsWeeksPlural')} {t(language, 'fsStreakSuffix')}
                                            </Text>
                                        </View>
                                    )}

                                    <View style={s.milestoneRow}>
                                        {milestones.map((ms, i) => (
                                            <View key={ms.thresholdPct} style={[s.milestoneChip, ms.achieved && s.milestoneChipAchieved]}>
                                                <Icon name={ms.achieved ? 'check-circle' : 'lock'} size={11} color={ms.achieved ? Colors.income : Colors.textMuted} />
                                                <Text style={[s.milestoneText, ms.achieved && { color: Colors.income }]}>{MILESTONE_THRESHOLDS_PCT[i]}%</Text>
                                            </View>
                                        ))}
                                    </View>

                                    {streak.hasCheckedInThisPeriod ? (
                                        <View style={s.checkedInBox}>
                                            <Icon name="check-circle" size={16} color={Colors.income} />
                                            <Text style={s.checkedInText}>{t(language, 'fsAlreadyCheckedInThisWeek')}</Text>
                                        </View>
                                    ) : (
                                        <TouchableOpacity style={s.saveButton} onPress={handleMarkAsSaved} activeOpacity={0.8}>
                                            <Text style={s.saveButtonText}>
                                                {t(language, 'fsMarkAsSavedButton')} {fmt(currency, weeklyAmount)}
                                            </Text>
                                        </TouchableOpacity>
                                    )}
                                </>
                            )}
                        </SectionCard>
                    </>
                )}
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: 16, paddingBottom: 32 },

    title: { fontSize: 20, fontWeight: '800', color: Colors.textPrimary, marginBottom: 4 },
    subtitle: { fontSize: 13, color: Colors.textMuted, marginBottom: 16, lineHeight: 18 },

    card: { backgroundColor: Colors.surface, borderRadius: 14, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 12 },
    cardIconWrap: { width: 30, height: 30, borderRadius: 9, backgroundColor: `${Colors.primary}1A`, alignItems: 'center', justifyContent: 'center' },
    cardTitle: { fontSize: 14.5, fontWeight: '700', color: Colors.textPrimary },
    cardSubtitle: { fontSize: 11.5, color: Colors.textMuted, marginTop: 2, lineHeight: 15 },

    emptyBox: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 4 },
    emptyText: { flex: 1, fontSize: 12.5, color: Colors.textMuted, lineHeight: 17 },

    scoreRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 12 },
    scoreCircle: { width: 56, height: 56, borderRadius: 28, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
    scoreValue: { fontSize: 20, fontWeight: '800' },
    statusBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10, marginBottom: 6 },
    statusDot: { width: 7, height: 7, borderRadius: 4 },
    statusText: { fontSize: 12, fontWeight: '700' },
    trendRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    trendText: { fontSize: 12, fontWeight: '600' },

    statRow: { flexDirection: 'row', gap: 10 },
    statBox: { flex: 1, backgroundColor: Colors.bg, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, padding: 10 },
    statLabel: { fontSize: 10.5, color: Colors.textMuted, marginBottom: 4 },
    statVal: { fontSize: 16, fontWeight: '800', color: Colors.textPrimary },
    statSub: { fontSize: 10, color: Colors.textMuted, marginTop: 2 },
    hintText: { fontSize: 11, color: Colors.textMuted, fontStyle: 'italic', marginTop: 10, lineHeight: 15 },
    linkText: { fontSize: 11, color: Colors.primary, fontWeight: '700', marginTop: 2 },

    monthRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: Colors.border },
    monthDot: { width: 8, height: 8, borderRadius: 4 },
    monthLabel: { flex: 1, fontSize: 12.5, color: Colors.textSecondary },
    monthVal: { fontSize: 12.5, fontWeight: '700' },

    weeklyAmountRow: { marginBottom: 12 },
    weeklyAmount: { fontSize: 26, fontWeight: '800', color: Colors.textPrimary },
    weeklyCaption: { fontSize: 11.5, color: Colors.textMuted, marginTop: 2 },

    streakPill: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', backgroundColor: `${Colors.warning}1A`, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 9, marginBottom: 10 },
    streakText: { fontSize: 11.5, fontWeight: '700', color: Colors.warning },

    milestoneRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
    milestoneChip: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, backgroundColor: Colors.bg, borderRadius: 9, paddingVertical: 7, borderWidth: 1, borderColor: Colors.border },
    milestoneChipAchieved: { backgroundColor: `${Colors.income}14`, borderColor: Colors.income },
    milestoneText: { fontSize: 11.5, fontWeight: '700', color: Colors.textMuted },

    checkedInBox: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: `${Colors.income}14`, borderRadius: 10, padding: 12 },
    checkedInText: { fontSize: 12.5, fontWeight: '600', color: Colors.income },

    saveButton: { backgroundColor: Colors.primary, borderRadius: 12, paddingVertical: 13, alignItems: 'center' },
    saveButtonText: { fontSize: 14, fontWeight: '700', color: '#fff' },
});
