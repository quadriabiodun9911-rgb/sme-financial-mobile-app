import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    ScrollView, View, Text,
    TouchableOpacity, StyleSheet, Animated, Easing,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../contexts/AppContext';
import { t, Language } from '../utils/i18n';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FocusTaskBanner from '../components/FocusTaskBanner';
import FooterNav from '../components/FooterNav';
import RadialGauge from '../components/RadialGauge';
import { computeCashFlowForecast, computeDSCR, latestTransactionDate } from '../utils/finance';
import { computeExternalFactorsPanel, computeExternalScenarioStress } from '../utils/externalFactorsPanel';
import { computeCashRunway } from '../utils/cashRunway';
import { computeCashRunwayIntelligence } from '../utils/metricIntelligence';
import { formatRunwayForDisplay } from '../utils/runwayDisplay';
import { computeBurnRateAnalysis } from '../utils/burnRateAnalysis';
import { computeBreakeven } from '../utils/profitability';
import BreakevenAnalysis from '../components/BreakevenAnalysis';
import NextStepLink from '../components/NextStepLink';
import Collapsible from '../components/Collapsible';
import { suggestSolution } from '../utils/impactChain';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import CashFlowSafety from '../components/CashFlowSafety';
import { computeInventoryValue } from '../utils/stockVelocity';
import { isInvoiceOverdue } from '../utils/overdueTransactions';

type Tab = 'forecast' | 'runway' | 'ar' | 'breakeven' | 'safety';

const TAB_ICON: Record<Tab, IconName> = { forecast: 'calendar', runway: 'clock', ar: 'mail', breakeven: 'crosshair', safety: 'shield' };
const TAB_LABEL_KEY: Record<Tab, Parameters<typeof t>[1]> = {
    forecast: 'navForecast', runway: 'cashFlowTabRunway', ar: 'cashFlowTabArRisk',
    breakeven: 'cashFlowTabBreakeven', safety: 'cashFlowTabSafetyReserve',
};
function getTabLabel(language: Language, tab: Tab): string {
    return t(language, TAB_LABEL_KEY[tab]);
}

// One animated inflow/outflow bar in the weekly forecast chart -- owns its
// own Animated.Value so each row grows in from 0 independently, the same
// pattern GoalsScreen's progress bars use.
function WeekBar({ pct, color }: { pct: number; color: string }) {
    const anim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        Animated.timing(anim, {
            toValue: Math.min(Math.max(pct, 0), 1) * 100,
            duration: 600,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
        }).start();
    }, [pct]);
    return (
        <View style={styles.barTrack}>
            <Animated.View style={[styles.barFill, {
                backgroundColor: color,
                width: anim.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
            }]} />
        </View>
    );
}

export default function CashFlowScreen() {
    const { transactions, loans, invoices, budgets, finance, settings, setCurrentScreen, navigate, navParams, cashPockets, inventory, language } = useApp() as ReturnType<typeof useApp>;
    const [tab, setTab] = useState<Tab>(
        (['forecast', 'runway', 'ar', 'breakeven', 'safety'] as Tab[]).includes(navParams?.tab as Tab) ? (navParams!.tab as Tab) : 'forecast'
    );
    const inventoryValueForSafety = useMemo(() => computeInventoryValue(inventory), [inventory]);
    // Chart is the original view (proportional inflow/outflow bars, good for
    // scanning shape at a glance); Table is the classic CFO "13-Week Cash
    // Forecast" ledger format (opening/inflow/outflow/closing/runway per
    // week) -- added alongside, not in place of, the chart.
    const [weeklyView, setWeeklyView] = useState<'chart' | 'table'>('chart');
    const sym = settings.currency || '₦';

    const fmt = (n: number) => {
        const abs = Math.abs(n);
        const s = abs >= 1_000_000
            ? (abs / 1_000_000).toFixed(1) + 'M'
            : abs >= 1_000 ? (abs / 1_000).toFixed(0) + 'K'
            : abs.toFixed(0);
        return (n < 0 ? '-' : '') + sym + s;
    };

    // Real economic pressure on this forecast -- never a fabricated
    // "inflation is X%" figure. Reuses the exact same corroborated,
    // revenue-exposure-weighted cost/demand pressure (computeExternalScenarioStress)
    // that already builds the Conservative/Optimistic forecast range
    // elsewhere (scenarioForecast.ts) and the "Sensitivity to Economics"
    // card on Risk & Resilience -- stays at 0 (no adjustment) until the
    // owner has actually logged an inflation/FX/demand assumption.
    const externalStress = useMemo(
        () => computeExternalScenarioStress(computeExternalFactorsPanel(transactions, settings?.macroAssumptions ?? [])),
        [transactions, settings?.macroAssumptions]
    );
    const hasEconomicPressure = externalStress.costStressPct !== 0 || externalStress.demandSwingPct !== 0;

    // 90-day weekly cash flow forecast
    const weeks = useMemo(
        () => computeCashFlowForecast(transactions, loans, invoices, budgets, finance.cashBalance, {
            costStressPctPerMonth: externalStress.costStressPct,
            demandSwingPctPerMonth: externalStress.demandSwingPct,
        }),
        [transactions, loans, invoices, budgets, finance.cashBalance, externalStress]
    );
    const usesBudget = weeks.some(w => w.usedBudget);

    // Cash runway -- cash sitting in a pocket is counted the same way
    // Dashboard's own Vital Signs gauge counts it, so "Cash Runway" doesn't
    // disagree between the two screens showing the identical metric.
    // Anchored to the latest date actually present in the transaction data,
    // not the real device clock -- an unanchored trailing-30-day window
    // reads as zero burn (and an absurd multi-century runway, like 236
    // years) for any account whose data isn't current with real-world
    // today, the same false-healthy bug already fixed for
    // computeFinancialResilience/computeRiskScore/ForecastEngine.
    const pocketsTotal = useMemo(() => cashPockets.reduce((s, p) => s + p.amount, 0), [cashPockets]);
    const { runwayDays, dailyBurn, cashBalance } = useMemo(
        () => computeCashRunway(transactions, finance.cashBalance + pocketsTotal, latestTransactionDate(transactions) ?? new Date()),
        [transactions, finance.cashBalance, pocketsTotal]
    );

    // Infinite runway (no burn recorded) only reads as good news when
    // there's real cash behind it -- ₦0 cash with no burn data is "no data
    // yet", not a healthy runway, so it's kept neutral rather than green.
    const hasCashCushion = cashBalance > 0;
    const runwayColor = !Number.isFinite(runwayDays)
        ? (hasCashCushion ? Colors.income : Colors.textMuted)
        : runwayDays < 30 ? Colors.expense : runwayDays < 90 ? Colors.warning : Colors.income;

    const runwayAnim = useRef(new Animated.Value(0)).current;
    const [animatedRunwayDays, setAnimatedRunwayDays] = useState(0);
    useEffect(() => {
        if (!Number.isFinite(runwayDays)) { setAnimatedRunwayDays(0); return; }
        const id = runwayAnim.addListener(({ value }) => setAnimatedRunwayDays(value));
        Animated.timing(runwayAnim, { toValue: runwayDays, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => runwayAnim.removeListener(id);
    }, [runwayDays]);

    // Same "never show the bare ∞ glyph" formatting as the Dashboard's
    // Vital Signs gauge -- a long-but-finite runway reads better in years,
    // and no measurable burn (runwayDays === Infinity) is shown as a
    // capped "5+ yrs" floor rather than a specific fabricated figure.
    const runwayDisplay = useMemo(() => {
        if (!Number.isFinite(runwayDays)) return hasCashCushion ? { value: '5+', unit: 'yrs' } : { value: '—', unit: '' };
        if (runwayDays >= 365) return { value: (runwayDays / 365).toFixed(1), unit: 'yrs' };
        return { value: `${Math.round(animatedRunwayDays)}`, unit: 'days' };
    }, [runwayDays, animatedRunwayDays, hasCashCushion]);

    // Metric Intelligence pilot -- same Definition/Owner-confidence/Trigger
    // treatment as the Dashboard's Business Health Score. See
    // metricIntelligence.ts for exactly what's reused vs new.
    const runwayIntelligence = useMemo(
        () => computeCashRunwayIntelligence({ runwayDays, dailyBurn, cashBalance }, transactions),
        [runwayDays, dailyBurn, cashBalance, transactions],
    );
    const [runwayWhyOpen, setRunwayWhyOpen] = useState(false);

    // The gauge's single day-count above is a point estimate, not a
    // guarantee -- reuses the exact same DataConfidence this metric's own
    // "Why?" panel already shows (runwayIntelligence.dataQuality.confidence),
    // never a second, independently-invented uncertainty read.
    const runwayRange = useMemo(
        () => formatRunwayForDisplay(runwayDays, runwayIntelligence.dataQuality.confidence),
        [runwayDays, runwayIntelligence.dataQuality.confidence],
    );

    // Startup Burn Rate -- the complementary "at the actual rate you're
    // going, revenue included" view alongside the worst-case gross-burn
    // runway above (see burnRateAnalysis.ts's own doc comment for why this
    // is additive, not a replacement).
    const burnRate = useMemo(
        () => computeBurnRateAnalysis(transactions, finance.cashBalance, sym),
        [transactions, finance.cashBalance, sym]
    );
    const burnRateColor = burnRate.status === 'danger' ? Colors.expense : burnRate.status === 'warning' ? Colors.warning : Colors.income;

    // Automated from real recorded transactions -- fixed/variable costs are
    // derived from this period's actual categorized expenses, not entered
    // by hand. Moved here from Growth Intelligence: breaking even is a cash
    // flow question (how much sales revenue actually needs to come in to
    // cover the bills), not a growth-trend one.
    const breakeven = useMemo(() => computeBreakeven(transactions, settings), [transactions, settings]);

    // Debt service is a cash outflow like any other -- "can we afford our
    // loans" belongs in the same place as runway and breakeven. Delegates
    // to the one canonical computeDSCR (also used by Loans, Credit-
    // Worthiness, and Financing Marketplace) rather than recomputing it;
    // this is a teaser linking to the Loans screen's full "Can You Afford
    // Your Loans?" card and Interest Rate Shock, not a second copy of them.
    const dscr = useMemo(() => computeDSCR(transactions, loans), [transactions, loans]);
    const dscrColor = dscr.status === 'healthy' ? Colors.income : dscr.status === 'warning' ? Colors.warning : Colors.expense;

    // AR risk scoring — O(n) with pre-computed client history Map
    const arRisk = useMemo(() => {
        // Single pass: build overdue count per client
        const overdueByClient = new Map<string, number>();
        for (const i of invoices) {
            // isInvoiceOverdue, not a raw status check -- nothing ever
            // writes status: 'overdue' onto a real invoice, so this
            // per-client overdue count always read 0.
            if (isInvoiceOverdue(i)) {
                const client = i.clientName || 'Unknown';
                overdueByClient.set(client, (overdueByClient.get(client) ?? 0) + 1);
            }
        }
        const now = Date.now();
        const unpaid = invoices.filter(i => i.status === 'sent' || i.status === 'overdue');
        return unpaid.map(inv => {
            const overdueHistory = overdueByClient.get(inv.clientName || 'Unknown') ?? 0;
            const daysUntilDue = inv.dueDate
                ? Math.ceil((new Date(inv.dueDate).getTime() - now) / 86400000)
                : null;
            const isOverdue = daysUntilDue !== null && daysUntilDue < 0;
            const risk: 'high' | 'medium' | 'low' = isOverdue || overdueHistory > 0 ? 'high'
                : daysUntilDue !== null && daysUntilDue <= 7 ? 'medium' : 'low';
            return { inv, daysUntilDue, risk };
        }).sort((a, b) => {
            const order = { high: 0, medium: 1, low: 2 };
            return order[a.risk] - order[b.risk];
        });
    }, [invoices]);

    const totalAR = arRisk.reduce((s, r) => s + (r.inv.total ?? 0), 0);
    const atRiskAR = arRisk.filter(r => r.risk === 'high').reduce((s, r) => s + (r.inv.total ?? 0), 0);

    // Summary metrics
    const totalInflow  = weeks.reduce((s, w) => s + w.projectedInflow, 0);
    const totalOutflow = weeks.reduce((s, w) => s + w.projectedOutflow, 0);
    const alertWeeks   = weeks.filter(w => w.alert).length;
    const worstCumulative = weeks.length > 0 ? Math.min(...weeks.map(w => w.cumulativeCash)) : 0;
    const maxOut = Math.max(...weeks.map(w => Math.max(w.projectedInflow, w.projectedOutflow)), 1);

    // Cash reserve gap — how much more cash a 3-month (90-day) runway would
    // take at today's burn rate, reusing the same dailyBurn/runwayDays the
    // Runway card above already shows (never a separately-estimated figure).
    const reserveGap = dailyBurn > 0 && runwayDays < 90 ? dailyBurn * (90 - runwayDays) : 0;

    // Known upcoming payments -- the next 4 weeks of this business's own
    // projected outflows, pulled from the exact same `weeks` forecast (and
    // therefore the exact same ₦ figure) the Business Health Report's
    // "known upcoming payments" already told the owner about, never a
    // second, independently-estimated number. Shown as a footnote next to
    // the cost-of-operating forecast below, since "what's contractually
    // due very soon" and "what it typically costs per month" are related
    // but different questions.
    const upcomingPayments4wk = useMemo(() => weeks.slice(0, 4).reduce((s, w) => s + w.projectedOutflow, 0), [weeks]);

    // "What it costs to run the business" -- the trailing-window average
    // monthly operating expense burnRateAnalysis.ts already computes for
    // the Startup Burn Rate card further down this same tab (grossBurn),
    // reused here rather than re-derived, with the always-available
    // dailyBurn*30 (computeCashRunway's own figure, same one the Runway
    // gauge above is built on) as the fallback on too little history for
    // burnRate itself to be available. Multiplying by a selectable number
    // of months turns "cost per month" into "cash needed to keep operating
    // for N more months" -- the actual forecast the owner asked for,
    // instead of a single point-in-time balance check.
    const [costHorizonMonths, setCostHorizonMonths] = useState<1 | 3 | 6>(3);
    const monthlyOperatingCost = burnRate.available ? burnRate.grossBurn : dailyBurn * 30;
    const cashNeededForHorizon = monthlyOperatingCost * costHorizonMonths;
    const horizonGap = cashBalance - cashNeededForHorizon;

    return (
        <SafeAreaView style={styles.safe}>
            <Header />
            {navParams?.focusTask && (
                <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
                    <FocusTaskBanner focusTask={navParams.focusTask} />
                </View>
            )}

            {/* Tabs */}
            <View style={styles.tabRow}>
                {(['forecast', 'runway', 'ar', 'breakeven', 'safety'] as Tab[]).map(tb => (
                    <TouchableOpacity
                        key={tb}
                        style={[styles.tab, tab === tb && styles.tabActive]}
                        onPress={() => setTab(tb)}
                    >
                        <View style={styles.tabLabelRow}>
                            <Icon name={TAB_ICON[tb]} size={13} color={tab === tb ? Colors.primary : Colors.muted} />
                            <Text style={[styles.tabLabel, tab === tb && styles.tabLabelActive]}>
                                {getTabLabel(language, tb)}
                            </Text>
                        </View>
                    </TouchableOpacity>
                ))}
            </View>

            <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>

                {/* ── FORECAST TAB ── */}
                {tab === 'forecast' && (
                    <>
                        {/* Plain-language breakdown up front, before any
                            numbers -- so "why does it say that" is answered
                            by reading three short lines, not by reverse-
                            engineering a chart. Economic conditions (cost
                            inflation, demand) are stated explicitly: EITHER
                            the real, owner-logged assumption actually being
                            applied, OR a clear note that none is logged yet
                            and this forecast is therefore flat -- never a
                            silent assumption the owner can't see. */}
                        <View style={styles.infoCard}>
                            <Text style={styles.sectionTitle}>{t(language, 'cashFlowHowForecastBuiltTitle')}</Text>
                            <View style={styles.infoRowLine}>
                                <Icon name="trending-up" size={13} color={Colors.income} />
                                <Text style={styles.infoRow}>
                                    <Text style={{ fontWeight: '700' }}>Inflow</Text> = invoices due that week + your average recent sales (last 90 days of ordinary, non-invoiced income).
                                </Text>
                            </View>
                            <View style={styles.infoRowLine}>
                                <Icon name="trending-down" size={13} color={Colors.expense} />
                                <Text style={styles.infoRow}>
                                    <Text style={{ fontWeight: '700' }}>Outflow</Text> = your recurring + average ordinary spending, plus active loan payments{usesBudget ? ", and this month's committed budget where it's higher" : ''}.
                                </Text>
                            </View>
                            <View style={styles.infoRowLine}>
                                <Icon name={hasEconomicPressure ? 'activity' : 'info'} size={13} color={hasEconomicPressure ? Colors.warning : Colors.muted} />
                                {hasEconomicPressure ? (
                                    <Text style={styles.infoRow}>
                                        <Text style={{ fontWeight: '700' }}>Economic conditions:</Text> adjusted for your own logged assumptions --
                                        {externalStress.costStressPct !== 0 && ` costs trending up ~${externalStress.costStressPct.toFixed(1)}%/month from inflation/FX pressure already showing in your spending`}
                                        {externalStress.costStressPct !== 0 && externalStress.demandSwingPct !== 0 && ' and'}
                                        {externalStress.demandSwingPct !== 0 && ` demand ${externalStress.demandSwingPct > 0 ? 'strengthening' : 'weakening'} ~${Math.abs(externalStress.demandSwingPct).toFixed(1)}%/month`}
                                        . This compounds further out, so week 13 carries more of the effect than week 1.
                                    </Text>
                                ) : (
                                    <Text style={styles.infoRow}>
                                        <Text style={{ fontWeight: '700' }}>Economic conditions:</Text> no inflation or demand assumption logged yet, so this forecast assumes your costs and sales pace stay flat. <Text style={{ color: Colors.primary, fontWeight: '700' }} onPress={() => navigate('macro-assumptions')}>Add one</Text> to see its effect here.
                                    </Text>
                                )}
                            </View>
                        </View>

                        {/* Summary cards */}
                        <View style={styles.row3}>
                            <View style={styles.miniCard}>
                                <Text style={styles.miniLabel}>{t(language, 'cashFlow90DayInflowLabel')}</Text>
                                <Text style={[styles.miniVal, { color: Colors.income }]}>{fmt(totalInflow)}</Text>
                            </View>
                            <View style={styles.miniCard}>
                                <Text style={styles.miniLabel}>{t(language, 'cashFlow90DayOutflowLabel')}</Text>
                                <Text style={[styles.miniVal, { color: Colors.expense }]}>{fmt(totalOutflow)}</Text>
                            </View>
                            <View style={styles.miniCard}>
                                <Text style={styles.miniLabel}>{t(language, 'cashFlowAlertWeeksLabel')}</Text>
                                <Text style={[styles.miniVal, { color: alertWeeks > 0 ? Colors.expense : Colors.income }]}>
                                    {alertWeeks}
                                </Text>
                            </View>
                        </View>

                        {alertWeeks > 0 && (
                            <View style={styles.alertBanner}>
                                <Icon name="alert-triangle" size={16} color={Colors.expense} />
                                <Text style={styles.alertText}>
                                    {alertWeeks} week{alertWeeks > 1 ? 's' : ''} with negative projected cash flow in the next 90 days
                                    {worstCumulative < 0 && ` — at the worst point your projected cumulative cash goes ${fmt(Math.abs(worstCumulative))} negative`}. Review your outflows or accelerate collections.
                                </Text>
                            </View>
                        )}

                        {alertWeeks > 0 && (() => {
                            const solution = suggestSolution('budget');
                            return (
                                <View style={styles.solutionBanner}>
                                    <View style={styles.solutionTitleRow}>
                                        <Icon name="zap" size={14} color={Colors.primary} />
                                        <Text style={styles.solutionTitle}>{solution.title}</Text>
                                    </View>
                                    <Text style={styles.solutionDetail}>{solution.detail}</Text>
                                    <NextStepLink text={t(language, 'cashFlowSeeProfitCashPictureLink')} onPress={() => setCurrentScreen('scoreboard')} />
                                </View>
                            );
                        })()}

                        <View style={styles.weeklyHeaderRow}>
                            <Text style={styles.sectionTitle}>{t(language, 'cashFlowWeeklyCashFlowTitle')}</Text>
                            <View style={styles.viewToggle}>
                                {(['chart', 'table'] as const).map(v => (
                                    <TouchableOpacity key={v} style={[styles.viewToggleBtn, weeklyView === v && styles.viewToggleBtnActive]} onPress={() => setWeeklyView(v)}>
                                        <Text style={[styles.viewToggleText, weeklyView === v && styles.viewToggleTextActive]}>{v === 'chart' ? t(language, 'cashFlowChartViewLabel') : t(language, 'cashFlowTableViewLabel')}</Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                        </View>

                        {weeklyView === 'chart' ? (
                            <>
                                {weeks.map((w, i) => {
                                    const inflowPct = w.projectedInflow / maxOut;
                                    const outflowPct = w.projectedOutflow / maxOut;
                                    return (
                                        <View key={i} style={[styles.weekRow, w.alert && styles.weekRowAlert]}>
                                            <Text style={styles.weekLabel}>{w.week}</Text>
                                            <View style={styles.barCol}>
                                                <WeekBar pct={inflowPct} color={Colors.income} />
                                                <WeekBar pct={outflowPct} color={Colors.expense} />
                                            </View>
                                            <View style={styles.weekNums}>
                                                <Text style={[styles.weekNet, { color: w.netCash >= 0 ? Colors.income : Colors.expense }]}>
                                                    {fmt(w.netCash)}
                                                </Text>
                                                <Text style={styles.weekCumLabel}>
                                                    Cum: {fmt(w.cumulativeCash)}
                                                </Text>
                                            </View>
                                        </View>
                                    );
                                })}

                                <View style={styles.legend}>
                                    <View style={styles.legendItem}>
                                        <View style={[styles.legendDot, { backgroundColor: Colors.income }]} />
                                        <Text style={styles.legendLabel}>{t(language, 'cashFlowProjectedInflowLabel')}</Text>
                                    </View>
                                    <View style={styles.legendItem}>
                                        <View style={[styles.legendDot, { backgroundColor: Colors.expense }]} />
                                        <Text style={styles.legendLabel}>{t(language, 'cashFlowProjectedOutflowLabel')}</Text>
                                    </View>
                                </View>
                            </>
                        ) : (
                            <>
                                <View style={styles.table}>
                                    <View style={styles.tableHeaderRow}>
                                        <Text style={[styles.tableHeaderCell, styles.tableColWeek]}>{t(language, 'cashFlowTableWeekHeader')}</Text>
                                        <Text style={[styles.tableHeaderCell, styles.tableColMoney]}>{t(language, 'cashFlowTableOpeningHeader')}</Text>
                                        <Text style={[styles.tableHeaderCell, styles.tableColMoney]}>{t(language, 'cashFlowTableInHeader')}</Text>
                                        <Text style={[styles.tableHeaderCell, styles.tableColMoney]}>{t(language, 'cashFlowTableOutHeader')}</Text>
                                        <Text style={[styles.tableHeaderCell, styles.tableColMoney]}>{t(language, 'cashFlowTableClosingHeader')}</Text>
                                        <Text style={[styles.tableHeaderCell, styles.tableColRunway]}>{t(language, 'cashFlowTableRunwayHeader')}</Text>
                                    </View>
                                    {weeks.map((w, i) => (
                                        <View key={i} style={[styles.tableRow, w.closingCash < 0 && styles.tableRowAlert]}>
                                            <Text style={[styles.tableCell, styles.tableColWeek]}>{w.week}</Text>
                                            <Text style={[styles.tableCell, styles.tableColMoney]}>{fmt(w.openingCash)}</Text>
                                            <Text style={[styles.tableCell, styles.tableColMoney, { color: Colors.income }]}>{fmt(w.projectedInflow)}</Text>
                                            <Text style={[styles.tableCell, styles.tableColMoney, { color: Colors.expense }]}>{fmt(w.projectedOutflow)}</Text>
                                            <Text style={[styles.tableCell, styles.tableColMoney, { fontWeight: '800', color: w.closingCash < 0 ? Colors.expense : Colors.text }]}>{fmt(w.closingCash)}</Text>
                                            <Text style={[styles.tableCell, styles.tableColRunway]}>
                                                {w.closingCash <= 0 ? '—' : Number.isFinite(w.runwayWeeks) ? `${w.runwayWeeks.toFixed(1)}w` : '∞'}
                                            </Text>
                                        </View>
                                    ))}
                                </View>
                                <Text style={styles.tableAssumptions}>
                                    Built from: invoices due each week, your trailing 90-day pattern of ordinary (non-recurring) and recurring transactions, active loan payments, and this month's committed budget where it's higher than recent spend. Runway is that week's closing cash divided by that week's own projected outflow — how long it alone would last with no further income.
                                </Text>
                            </>
                        )}

                        <View style={styles.noteBoxRow}>
                            <Icon name="zap" size={14} color={Colors.primary} />
                            <Text style={styles.noteText}>
                                The fuller a trailing 90 days of recorded transactions, the more accurate this forecast gets -- add more transactions to sharpen it.
                            </Text>
                        </View>

                        {totalInflow === 0 && totalOutflow === 0 && (
                            <View style={styles.alertBanner}>
                                <Icon name="info" size={16} color={Colors.textMuted} />
                                <Text style={[styles.alertText, { color: Colors.textMuted }]}>
                                    Every week shows {fmt(0)} because there's no recorded activity to project from yet — no paid transactions in the last 90 days, no unpaid invoices due soon, no active loans, and no budget set. Record some transactions to see a real forecast here.
                                </Text>
                            </View>
                        )}

                        <NextStepLink
                            emphasis="button"
                            text={usesBudget ? t(language, 'cashFlowReviewBudgetLink') : t(language, 'cashFlowSetBudgetLink')}
                            onPress={() => setCurrentScreen('budget')}
                        />
                    </>
                )}

                {/* ── RUNWAY TAB ── */}
                {tab === 'runway' && (
                    <>
                        {/* "What It Costs To Run Your Business" is deliberately
                            FIRST on this tab -- it's the literal answer to
                            "calculate how much cash is needed to keep
                            operating" (the step that deep-links here), and
                            used to sit below the generic Cash Runway gauge,
                            so landing here showed an unrelated metric before
                            the thing actually promised. The gauge is useful
                            context, not the answer to that specific question. */}
                        <View style={[styles.runwayCard, { borderColor: horizonGap >= 0 ? Colors.income : Colors.expense, alignItems: 'stretch' }]}>
                            <Text style={[styles.runwayLabel, { textAlign: 'center' }]}>{t(language, 'cashFlowCostToRunBusinessTitle')}</Text>
                            <Text style={[styles.card2Val, { fontSize: 24, textAlign: 'center', marginBottom: 2 }]}>
                                {fmt(monthlyOperatingCost)}<Text style={styles.card2Sub}> /month</Text>
                            </Text>
                            <Text style={[styles.runwaySub, { marginBottom: Spacing.md }]}>
                                Your trailing average monthly operating expense — rent, wages, supplies, recurring bills and loan payments — regardless of how much comes in.
                            </Text>

                            <Text style={styles.card2Label}>{t(language, 'cashFlowForecastCashNeededLabel')}</Text>
                            <View style={styles.horizonRow}>
                                {([1, 3, 6] as const).map(m => (
                                    <TouchableOpacity
                                        key={m}
                                        style={[styles.horizonBtn, costHorizonMonths === m && styles.horizonBtnActive]}
                                        onPress={() => setCostHorizonMonths(m)}
                                    >
                                        <Text style={[styles.horizonBtnText, costHorizonMonths === m && styles.horizonBtnTextActive]}>
                                            {m} {m === 1 ? t(language, 'cashFlowMonthUnit') : t(language, 'cashFlowMonthsUnit')}
                                        </Text>
                                    </TouchableOpacity>
                                ))}
                            </View>

                            <View style={styles.runwaySubRow}>
                                <Icon name={horizonGap >= 0 ? 'check-circle' : 'alert-circle'} size={13} color={horizonGap >= 0 ? Colors.income : Colors.expense} />
                                <Text style={[styles.runwaySub, { textAlign: 'left', flex: 1 }]}>
                                    Running the business for {costHorizonMonths} month{costHorizonMonths > 1 ? 's' : ''} needs {fmt(cashNeededForHorizon)}.
                                    {horizonGap >= 0
                                        ? ` Your ${fmt(cashBalance)} balance covers this, leaving ${fmt(horizonGap)}.`
                                        : ` Your ${fmt(cashBalance)} balance falls short by ${fmt(Math.abs(horizonGap))}.`}
                                </Text>
                            </View>

                            <Text style={styles.runwayRangeText}>
                                Of that, {fmt(upcomingPayments4wk)} is already contractually committed in the next 4 weeks (bills, loans, this month's budget).
                            </Text>
                        </View>

                        <View style={[styles.runwayCard, { borderColor: runwayColor }]}>
                            <Text style={styles.runwayLabel}>{t(language, 'cashFlowCashRunwayLabel')}</Text>
                            <RadialGauge
                                displayValue={runwayDisplay.value}
                                label={runwayDisplay.unit}
                                progress={Number.isFinite(runwayDays) ? Math.min(runwayDays / 90, 1) : 1}
                                color={runwayColor}
                                size={128}
                                strokeWidth={10}
                            />
                            <View style={styles.runwaySubRow}>
                                <Icon
                                    name={!Number.isFinite(runwayDays)
                                        ? (hasCashCushion ? 'check-circle' : 'info')
                                        : runwayDays < 30 ? 'alert-circle' : runwayDays < 90 ? 'alert-triangle' : 'check-circle'}
                                    size={13}
                                    color={runwayColor}
                                />
                                <Text style={styles.runwaySub}>
                                    {!Number.isFinite(runwayDays)
                                        ? (hasCashCushion ? t(language, 'cashFlowRunwayStatusNoBurnHistory') : t(language, 'cashFlowRunwayStatusNoDataAtAll'))
                                        : runwayDays < 30
                                        ? t(language, 'cashFlowRunwayStatusCritical')
                                        : runwayDays < 90
                                        ? t(language, 'cashFlowRunwayStatusCaution')
                                        : t(language, 'cashFlowRunwayStatusHealthy')}
                                </Text>
                            </View>

                            {/* The exact day-count above is a point estimate
                                built on one burn-rate trend, not a promise --
                                a realistic range plus how much to trust it,
                                so this doesn't read as more certain than the
                                underlying data actually supports. */}
                            {runwayRange.available && (
                                <Text style={styles.runwayRangeText}>
                                    Realistic range: {runwayRange.headline} · {runwayRange.confidenceLabel} confidence
                                </Text>
                            )}

                            <TouchableOpacity style={styles.runwayWhyBtn} onPress={() => setRunwayWhyOpen(o => !o)}>
                                <Text style={styles.runwayWhyBtnText}>{t(language, 'cashFlowRunwayWhyBuiltOnBtn')}</Text>
                                <Text style={styles.runwayWhyBtnText}>{runwayWhyOpen ? '▲' : '▼'}</Text>
                            </TouchableOpacity>
                            {runwayWhyOpen && (
                                <View style={styles.runwayWhyBox}>
                                    <Text style={styles.runwayWhyLabel}>{t(language, 'cashFlowDefinitionLabel')}</Text>
                                    <Text style={styles.runwayWhyText}>{runwayIntelligence.definition}</Text>

                                    <Text style={styles.runwayWhyLabel}>{t(language, 'cashFlowDataConfidenceLabel')}</Text>
                                    <Text style={styles.runwayWhyText}>{runwayIntelligence.dataQuality.summary}</Text>
                                    {runwayIntelligence.builtOn.map((line, i) => (
                                        <Text key={i} style={styles.runwayWhyBullet}>• {line}</Text>
                                    ))}
                                    {runwayRange.available && (
                                        <Text style={styles.runwayWhyBullet}>
                                            • {runwayRange.confidenceLabel === 'High'
                                                ? 'Your transaction history is clean and well-covered enough that this stays close to the exact figure.'
                                                : runwayRange.confidenceLabel === 'Medium'
                                                ? 'With partial history, treat the exact day-count as a rough midpoint rather than a guarantee.'
                                                : 'With limited or spotty history, this is a wide estimate — log more transactions to narrow it.'}
                                        </Text>
                                    )}

                                    <Text style={styles.runwayWhyLabel}>{t(language, 'cashFlowTriggerLabel')}</Text>
                                    <Text style={[styles.runwayWhyText, { color: Colors.warning, fontWeight: '700' }]}>{runwayIntelligence.trigger}</Text>
                                </View>
                            )}
                        </View>

                        <View style={styles.row2}>
                            <View style={styles.card2}>
                                <Text style={styles.card2Label}>{t(language, 'cashFlowCashBalanceLabel')}</Text>
                                <Text style={[styles.card2Val, { color: Colors.income }]}>{fmt(cashBalance)}</Text>
                                {pocketsTotal > 0 && (
                                    <Text style={styles.card2Sub}>incl. {fmt(pocketsTotal)} in pockets</Text>
                                )}
                            </View>
                            <View style={styles.card2}>
                                <Text style={styles.card2Label}>{t(language, 'cashFlowDailyBurnRateLabel')}</Text>
                                <Text style={[styles.card2Val, { color: Colors.expense }]}>{fmt(dailyBurn)}</Text>
                            </View>
                        </View>

                        <TouchableOpacity style={[styles.dscrCard, { borderColor: dscrColor }]} onPress={() => navigate('loans')} activeOpacity={0.85}>
                            <View style={styles.dscrHeaderRow}>
                                <Icon name="briefcase" size={13} color={Colors.muted} />
                                <Text style={styles.dscrTitle}>{t(language, 'cashFlowDebtCoverageTitle')}</Text>
                                <Text style={[styles.dscrBadge, { color: dscrColor, backgroundColor: dscrColor + '20' }]}>
                                    {dscr.status === 'healthy' ? t(language, 'cashFlowDscrHealthyBadge') : dscr.status === 'warning' ? t(language, 'cashFlowDscrBorderlineBadge') : t(language, 'cashFlowDscrAtRiskBadge')}
                                </Text>
                            </View>
                            <Text style={styles.dscrSummary}>
                                {dscr.totalDebtService <= 0
                                    ? 'No active loan repayments to cover right now.'
                                    : dscr.status === 'healthy'
                                    ? `Income comfortably covers your ${fmt(dscr.totalDebtService)}/year in scheduled loan payments (${dscr.dscr.toFixed(2)}x coverage).`
                                    : dscr.status === 'warning'
                                    ? `Income barely covers your ${fmt(dscr.totalDebtService)}/year in loan payments (${dscr.dscr.toFixed(2)}x) — little room for a bad month.`
                                    : `Income may not fully cover your ${fmt(dscr.totalDebtService)}/year in loan payments (${dscr.dscr.toFixed(2)}x).`}
                                {' '}{t(language, 'cashFlowFullBreakdownLoansLink')}
                            </Text>
                        </TouchableOpacity>

                        {/* Startup Burn Rate -- Gross Burn / Net Burn / a
                            net-burn-based runway, plus what's actually
                            changing it. Distinct from the Cash Runway card
                            above (which assumes revenue stops entirely);
                            this one nets in actual revenue and explains
                            WHY the trend is moving. */}
                        {burnRate.available && (
                            <Collapsible title={`${t(language, 'cashFlowStartupBurnRateTitlePrefix')}${burnRate.headline}`}>
                                <Text style={styles.runwaySub}>{burnRate.narrative}</Text>

                                <View style={[styles.row2, { marginTop: Spacing.md }]}>
                                    <View style={styles.card2}>
                                        <Text style={styles.card2Label}>{t(language, 'cashFlowGrossBurnPerMoLabel')}</Text>
                                        <Text style={[styles.card2Val, { color: Colors.expense }]}>{fmt(burnRate.grossBurn)}</Text>
                                    </View>
                                    <View style={styles.card2}>
                                        <Text style={styles.card2Label}>{t(language, 'cashFlowNetBurnPerMoLabel')}</Text>
                                        <Text style={[styles.card2Val, { color: burnRate.netBurn > 0 ? Colors.expense : Colors.income }]}>
                                            {fmt(burnRate.netBurn)}
                                        </Text>
                                    </View>
                                </View>

                                {burnRate.trend.direction !== 'insufficient-data' && burnRate.trend.driver && (
                                    <>
                                        <Text style={[styles.dscrTitle, { marginTop: Spacing.md, marginBottom: 4 }]}>{t(language, 'cashFlowWhatChangedTitle')}</Text>
                                        {burnRate.trend.driver.revenueGrowthPct !== null && (
                                            <Text style={styles.runwaySub}>
                                                • Revenue {burnRate.trend.driver.revenueGrowthPct >= 0 ? '↑' : '↓'} {Math.abs(burnRate.trend.driver.revenueGrowthPct).toFixed(0)}%
                                            </Text>
                                        )}
                                        {burnRate.trend.driver.topExpenseDrivers.map(d => (
                                            <Text key={d.category} style={styles.runwaySub}>
                                                • {d.category} {d.growthPct !== null && d.growthPct >= 0 ? '↑' : '↓'} {d.growthPct !== null ? Math.abs(d.growthPct).toFixed(0) : '—'}%
                                            </Text>
                                        ))}
                                    </>
                                )}

                                {burnRate.trend.insight && (
                                    <View style={styles.infoCard}>
                                        <Text style={styles.dscrTitle}>{t(language, 'cashFlowQuad360InsightLabel')}</Text>
                                        <Text style={styles.runwaySub}>{burnRate.trend.insight}</Text>
                                    </View>
                                )}
                            </Collapsible>
                        )}

                        <Collapsible title={t(language, 'cashFlowWhatAffectsRunwayTitle')}>
                            {([
                                { icon: 'trending-down' as IconName, text: t(language, 'cashFlowReduceBurnRateTip') },
                                {
                                    icon: 'trending-up' as IconName,
                                    text: atRiskAR > 0
                                        ? `Increase inflow by accelerating invoice collections — ${fmt(atRiskAR)} is currently at high risk of late payment`
                                        : t(language, 'cashFlowIncreaseInflowTip'),
                                },
                                {
                                    icon: 'shield' as IconName,
                                    text: reserveGap > 0
                                        ? `Build a minimum 3-month cash reserve as your safety net — you're ${fmt(reserveGap)} short of that cushion at today's burn rate`
                                        : t(language, 'cashFlowBuildReserveTip'),
                                },
                                { icon: 'refresh-cw' as IconName, text: t(language, 'cashFlowReviewLoanScheduleTip') },
                            ]).map((item, i) => (
                                <View key={i} style={styles.infoRowLine}>
                                    <Icon name={item.icon} size={13} color={Colors.muted} />
                                    <Text style={styles.infoRow}>{item.text}</Text>
                                </View>
                            ))}
                        </Collapsible>

                        <TouchableOpacity style={styles.actionBtn} onPress={() => setCurrentScreen('invoices')}>
                            <Text style={styles.actionBtnText}>{t(language, 'cashFlowChaseInvoicesBtn')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.actionBtn, { backgroundColor: 'rgba(239,68,68,0.12)', borderColor: Colors.expense }]} onPress={() => setCurrentScreen('transactions')}>
                            <Text style={[styles.actionBtnText, { color: Colors.expense }]}>{t(language, 'cashFlowReviewExpensesBtn')}</Text>
                        </TouchableOpacity>
                    </>
                )}

                {/* ── AR RISK TAB ── */}
                {tab === 'ar' && (
                    <>
                        <View style={styles.row2}>
                            <View style={styles.card2}>
                                <Text style={styles.card2Label}>{t(language, 'cashFlowTotalOutstandingArLabel')}</Text>
                                <Text style={[styles.card2Val, { color: Colors.income }]}>{fmt(totalAR)}</Text>
                            </View>
                            <View style={styles.card2}>
                                <Text style={styles.card2Label}>{t(language, 'cashFlowAtRiskArLabel')}</Text>
                                <Text style={[styles.card2Val, { color: Colors.expense }]}>{fmt(atRiskAR)}</Text>
                            </View>
                        </View>

                        {arRisk.length === 0 ? (
                            <View style={styles.emptyBox}>
                                <View style={styles.emptyIconWrap}>
                                    <Icon name="check-circle" size={48} color={Colors.income} />
                                </View>
                                <Text style={styles.emptyTitle}>{t(language, 'cashFlowNoOutstandingInvoicesTitle')}</Text>
                                <Text style={styles.emptyText}>{t(language, 'cashFlowAllInvoicesPaidText')}</Text>
                            </View>
                        ) : (
                            <>
                                <Text style={styles.sectionTitle}>{t(language, 'cashFlowInvoiceCollectionRiskTitle')}</Text>
                                {arRisk.map(({ inv, daysUntilDue, risk }) => (
                                    <View key={inv.id} style={[styles.arCard, {
                                        borderLeftColor: risk === 'high' ? Colors.expense : risk === 'medium' ? Colors.warning : Colors.income
                                    }]}>
                                        <View style={styles.arTop}>
                                            <Text style={styles.arClient}>{inv.clientName}</Text>
                                            <Text style={[styles.arAmount, { color: risk === 'high' ? Colors.expense : Colors.income }]}>
                                                {fmt(inv.total)}
                                            </Text>
                                        </View>
                                        <View style={styles.arBottom}>
                                            <Text style={styles.arRef}>#{inv.invoiceNumber}</Text>
                                            <View style={[styles.riskBadge, {
                                                backgroundColor: risk === 'high' ? 'rgba(239,68,68,0.1)' : risk === 'medium' ? 'rgba(245,158,11,0.1)' : 'rgba(34,197,94,0.1)'
                                            }]}>
                                                <Icon
                                                    name={risk === 'high' ? 'alert-circle' : risk === 'medium' ? 'alert-triangle' : 'check-circle'}
                                                    size={11}
                                                    color={risk === 'high' ? Colors.expense : risk === 'medium' ? Colors.warning : Colors.income}
                                                />
                                                <Text style={[styles.riskText, {
                                                    color: risk === 'high' ? Colors.expense : risk === 'medium' ? Colors.warning : Colors.income
                                                }]}>
                                                    {risk === 'high' ? t(language, 'cashFlowHighRiskBadge') : risk === 'medium' ? t(language, 'cashFlowDueSoonBadge') : t(language, 'cashFlowOnTrackBadge')}
                                                </Text>
                                            </View>
                                            <Text style={styles.arDue}>
                                                {daysUntilDue === null ? '' : daysUntilDue < 0
                                                    ? `${Math.abs(daysUntilDue)}${t(language, 'cashFlowDaysOverdueSuffix')}`
                                                    : `${t(language, 'cashFlowDueInPrefix')}${daysUntilDue}d`}
                                            </Text>
                                        </View>
                                    </View>
                                ))}
                            </>
                        )}

                        <TouchableOpacity style={styles.actionBtn} onPress={() => setCurrentScreen('invoices')}>
                            <Text style={styles.actionBtnText}>{t(language, 'cashFlowManageInvoicesBtn')}</Text>
                        </TouchableOpacity>
                    </>
                )}

                {/* ── BREAK-EVEN TAB ── */}
                {tab === 'breakeven' && (
                    <>
                        <BreakevenAnalysis result={breakeven} currency={sym} />
                        <NextStepLink
                            text={t(language, 'cashFlowBreakEvenCalculatorLink')}
                            onPress={() => navigate('analysis', { tab: 'decide', decideFocusTool: 'breakEvenCalc' })}
                        />
                        <NextStepLink
                            text={t(language, 'cashFlowProfitByCategoryLink')}
                            onPress={() => navigate('growth', { tab: 'drivers' })}
                        />
                    </>
                )}

                {/* ── SAFETY & RESERVE TAB ──
                    Moved here from Reports > Planning > "Cash Flow &
                    Safety", which duplicated this screen as a second "cash
                    flow" destination. Same component, unchanged -- reserve
                    coverage, working capital, receivables aging, an
                    automatic 6-month scenario forecast, and the Rainy-Day
                    Fund Planner. */}
                {tab === 'safety' && (
                    <CashFlowSafety
                        finance={finance}
                        transactions={transactions}
                        invoices={invoices}
                        currency={sym}
                        minReserve={settings.minReserve}
                        inventoryValue={inventoryValueForSafety}
                        cashPockets={cashPockets}
                    />
                )}

                <View style={{ height: 100 }} />
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safe:     { flex: 1, backgroundColor: Colors.bg },
    scroll:   { padding: Spacing.lg },
    tabRow:   { flexDirection: 'row', borderBottomWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bg },
    tab:      { flex: 1, paddingVertical: Spacing.md, alignItems: 'center' },
    tabActive:{ borderBottomWidth: 2, borderColor: Colors.primary },
    tabLabelRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
    tabLabel: { fontSize: 13, color: Colors.muted, fontWeight: '600' },
    tabLabelActive: { color: Colors.primary },

    row3:     { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.md },
    miniCard: { flex: 1, backgroundColor: Colors.card, borderRadius: Radius.md, padding: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    miniLabel:{ fontSize: 10, color: Colors.muted, marginBottom: Spacing.xs },
    miniVal:  { fontSize: 14, fontWeight: '800' },

    alertBanner: { flexDirection: 'row', backgroundColor: 'rgba(239,68,68,0.08)', borderWidth: 1, borderColor: 'rgba(239,68,68,0.2)', borderRadius: 10, padding: Spacing.md, gap: Spacing.sm, marginBottom: Spacing.lg, alignItems: 'flex-start' },
    alertText:   { flex: 1, fontSize: 13, color: Colors.muted, lineHeight: 18 },

    solutionBanner: { backgroundColor: Colors.card, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginBottom: Spacing.lg, ...Shadow.sm },
    solutionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginBottom: Spacing.xs },
    solutionTitle:  { fontSize: 13, fontWeight: '700', color: Colors.text },
    solutionDetail: { fontSize: 12, color: Colors.muted, lineHeight: 17 },

    sectionTitle: { fontSize: 14, fontWeight: '700', color: Colors.text, marginBottom: 10, marginTop: Spacing.sm },

    weeklyHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    viewToggle: { flexDirection: 'row', backgroundColor: Colors.card, borderRadius: Radius.pill, borderWidth: 1, borderColor: Colors.border, padding: 2 },
    viewToggleBtn: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.pill },
    viewToggleBtnActive: { backgroundColor: Colors.primary },
    viewToggleText: { fontSize: 11, fontWeight: '700', color: Colors.muted },
    viewToggleTextActive: { color: '#fff' },

    table: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.md, overflow: 'hidden', marginTop: Spacing.xs },
    tableHeaderRow: { flexDirection: 'row', backgroundColor: Colors.card, paddingVertical: 8, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: Colors.border },
    tableHeaderCell: { fontSize: 10, fontWeight: '700', color: Colors.muted, textTransform: 'uppercase' },
    tableRow: { flexDirection: 'row', paddingVertical: 8, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: Colors.border },
    tableRowAlert: { backgroundColor: 'rgba(239,68,68,0.06)' },
    tableCell: { fontSize: 11, color: Colors.text },
    tableColWeek: { width: 46 },
    tableColMoney: { flex: 1, textAlign: 'right' },
    tableColRunway: { width: 48, textAlign: 'right' },
    tableAssumptions: { fontSize: 10.5, color: Colors.muted, lineHeight: 15, marginTop: Spacing.sm, fontStyle: 'italic' },

    weekRow:      { flexDirection: 'row', alignItems: 'center', marginBottom: 10, gap: Spacing.sm },
    weekRowAlert: { backgroundColor: 'rgba(239,68,68,0.05)', borderRadius: Radius.sm, padding: Spacing.xs },
    weekLabel:    { width: 52, fontSize: 11, color: Colors.muted },
    barCol:       { flex: 1, gap: 3 },
    barTrack:     { height: 6, backgroundColor: Colors.border, borderRadius: 3, overflow: 'hidden' },
    barFill:      { height: '100%', borderRadius: 3 },
    weekNums:     { width: 72, alignItems: 'flex-end' },
    weekNet:      { fontSize: 12, fontWeight: '700' },
    weekCumLabel: { fontSize: 10, color: Colors.muted },

    legend:       { flexDirection: 'row', gap: Spacing.lg, justifyContent: 'center', marginTop: Spacing.md, marginBottom: Spacing.sm },
    legendItem:   { flexDirection: 'row', alignItems: 'center', gap: 6 },
    legendDot:    { width: 10, height: 10, borderRadius: 5 },
    legendLabel:  { fontSize: 12, color: Colors.muted },

    noteBoxRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, backgroundColor: Colors.card, borderRadius: 10, padding: 14, borderWidth: 1, borderColor: Colors.border, marginTop: Spacing.sm },
    noteText: { flex: 1, fontSize: 12, color: Colors.muted, lineHeight: 18 },

    // Runway
    runwayCard:   { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.xxl, borderWidth: 2, marginBottom: Spacing.lg, alignItems: 'center', ...Shadow.sm },
    runwayLabel:  { fontSize: 13, color: Colors.muted, marginBottom: Spacing.sm },
    runwaySubRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginTop: Spacing.sm },
    runwaySub:    { fontSize: 13, color: Colors.muted, textAlign: 'center' },
    runwayRangeText: { fontSize: 11.5, color: Colors.muted, textAlign: 'center', marginTop: 6, fontWeight: '600' },
    runwayWhyBtn: { alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    runwayWhyBtnText: { fontSize: 11.5, fontWeight: '600', color: Colors.muted },
    runwayWhyBox: { alignSelf: 'stretch', backgroundColor: Colors.bg, borderRadius: Radius.md, padding: Spacing.md, marginTop: 8, gap: 2 },
    runwayWhyLabel: { fontSize: 10, fontWeight: '700', color: Colors.muted, textTransform: 'uppercase', letterSpacing: 0.3, marginTop: 8 },
    runwayWhyText: { fontSize: 12, color: Colors.text, lineHeight: 17, textAlign: 'left' },
    runwayWhyBullet: { fontSize: 11, color: Colors.muted, lineHeight: 16, marginTop: 2, textAlign: 'left' },

    horizonRow: { flexDirection: 'row', gap: 8, marginTop: 8, marginBottom: Spacing.md },
    horizonBtn: { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: Radius.pill, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bg },
    horizonBtnActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    horizonBtnText: { fontSize: 12.5, fontWeight: '700', color: Colors.muted },
    horizonBtnTextActive: { color: '#fff' },

    row2:  { flexDirection: 'row', gap: 10, marginBottom: Spacing.lg },
    card2: { flex: 1, backgroundColor: Colors.card, borderRadius: Radius.md, padding: 14, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    card2Label: { fontSize: 11, color: Colors.muted, marginBottom: Spacing.xs },
    card2Val:   { fontSize: 18, fontWeight: '800' },
    card2Sub:   { fontSize: 10, color: Colors.muted, marginTop: 2 },

    dscrCard: { backgroundColor: Colors.card, borderRadius: Radius.md, padding: 14, borderWidth: 1.5, marginBottom: Spacing.lg, ...Shadow.sm },
    dscrHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
    dscrTitle: { fontSize: 13, fontWeight: '700', color: Colors.text },
    dscrBadge: { marginLeft: 'auto', fontSize: 10.5, fontWeight: '800', paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.pill, overflow: 'hidden' },
    dscrSummary: { fontSize: 12.5, color: Colors.muted, lineHeight: 18 },

    infoCard: { backgroundColor: Colors.card, borderRadius: Radius.md, padding: 14, borderWidth: 1, borderColor: Colors.border, marginBottom: Spacing.lg, gap: 10, ...Shadow.sm },
    infoRowLine: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
    infoRow:  { flex: 1, fontSize: 13, color: Colors.muted, lineHeight: 18 },

    actionBtn: { backgroundColor: 'rgba(59,130,246,0.12)', borderWidth: 1, borderColor: Colors.primary, borderRadius: Radius.md, padding: 14, alignItems: 'center', marginBottom: 10 },
    actionBtnText: { fontSize: 14, fontWeight: '700', color: Colors.primary },

    // AR Risk
    arCard: { backgroundColor: Colors.card, borderRadius: Radius.md, padding: 14, borderWidth: 1, borderColor: Colors.border, borderLeftWidth: 4, marginBottom: 10, ...Shadow.sm },
    arTop:  { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
    arClient: { fontSize: 14, fontWeight: '700', color: Colors.text, flex: 1 },
    arAmount: { fontSize: 14, fontWeight: '800' },
    arBottom: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, flexWrap: 'wrap' },
    arRef:    { fontSize: 11, color: Colors.muted },
    riskBadge:{ flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 6, paddingHorizontal: Spacing.sm, paddingVertical: 3 },
    riskText: { fontSize: 11, fontWeight: '700' },
    arDue:    { fontSize: 11, color: Colors.muted, marginLeft: 'auto' },

    emptyBox:      { alignItems: 'center', paddingVertical: Spacing.huge },
    emptyIconWrap: { marginBottom: Spacing.md },
    emptyTitle: { fontSize: 18, fontWeight: '800', color: Colors.text, marginBottom: 6 },
    emptyText:  { fontSize: 14, color: Colors.muted, textAlign: 'center' },
});
