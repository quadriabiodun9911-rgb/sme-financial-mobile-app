import React, { useMemo, useState, useRef, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, SafeAreaView, TouchableOpacity, useWindowDimensions, Platform, Animated, Easing } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { useDiagnosis } from '../contexts/OptimizedContexts';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FocusTaskBanner from '../components/FocusTaskBanner';
import FooterNav from '../components/FooterNav';
import LowDataNotice from '../components/LowDataNotice';
import NextStepLink from '../components/NextStepLink';
import Icon, { IconName } from '../components/ui/Icon';
import RadialGauge from '../components/RadialGauge';
import { computeRiskScore, RISK_BAND_STYLE, getMonthlyExpenseAverage, computeWeeklyCFOSummary, computeFinancingReadinessScore, formatCurrency } from '../utils/finance';
import { computeRiskRadar, RiskLevel } from '../utils/riskRadar';
import { computeReadinessDelta } from '../utils/readinessHistory';
import { computeHealthScoreDelta } from '../utils/healthScoreHistory';
import { computeBusinessExposure, computeBusinessResilience, describeHealthResilienceGap, ExposureLevel } from '../utils/businessExposure';
import { computeEconomicRiskAssessment, EconomicRiskBand } from '../utils/economicRiskAssessment';
import { performFinancialDiagnosis, computeRevenueRecurringPct } from '../utils/financialDiagnosisEngine';
import { computeFinancialHealthPillars, diagnoseFinancialHealth, PillarStatus } from '../utils/financialHealthPillars';
import { computeFinancialResilience, ResilienceStatus } from '../utils/cashReservePlanning';
import { computeResilienceTrend } from '../utils/resilienceTrend';
import { computeCashReserveIntelligence } from '../utils/metricIntelligence';
import { computeQualityOfGrowth } from '../utils/qualityOfGrowth';
import DirectionVsStatusCard from '../components/DirectionVsStatusCard';
import { computeFinancialChangeExplanation } from '../utils/financialChangeExplanation';
import { computeDirectionVsStatus } from '../utils/directionVsStatus';
import { analyzeTrend } from '../utils/trendAnalysis';
import { buildFinancialBehaviour } from '../utils/businessFinancialDNA';
import { computeExpenseLeaks } from '../utils/expenseLeakDetection';
import { computeUnusualSpending } from '../utils/unusualSpending';
import { computeFinancialLeaks, LeakSeverity } from '../utils/financialLeaks';
import { generateActionPlan } from '../utils/actionRecommendationEngine';
import { calculateGoalBridge, mapSavedGoalToBridge } from '../utils/goalBridgeEngine';
import { assessGoalRisk, GoalRiskAssessment } from '../utils/goalRiskLinkage';
import { computeExternalFactorsPanel } from '../utils/externalFactorsPanel';
import { buildInventoryGoalSignal } from '../utils/inventoryIntelligence';
import { computeDataQuality } from '../utils/dataQuality';
import { computeLendingCapacityEstimate } from '../utils/lendingCapacity';
import { buildFinancingFitInput } from '../utils/financingFit';
import { computeInventoryValue } from '../utils/stockVelocity';
import { recommendFinancingTypes, recommendAlternativeCapital } from '../utils/financingRecommendation';
import { buildDiagnosticDimensions } from '../utils/diagnosticDimensions';
import BusinessHealthReportCard from '../components/BusinessHealthReportCard';
import { GoalStatus } from '../types';
import { t, TranslationKey } from '../utils/i18n';

const BAND_COLOR: Record<string, string> = {
    Excellent: Colors.income,
    Strong: '#10b981',
    Moderate: Colors.warning,
    Weak: '#fb923c',
    Critical: Colors.expense,
};

const RISK_LEVEL_META: Record<RiskLevel, { color: string }> = {
    high:      { color: Colors.expense },
    medium:    { color: Colors.warning },
    low:       { color: Colors.income },
    'no-data': { color: Colors.textMuted },
};

const FACTOR_STATUS_COLOR: Record<string, string> = { good: Colors.income, warning: Colors.warning, danger: Colors.expense };
const PILLAR_STATUS_COLOR: Record<PillarStatus, string> = { good: Colors.income, warning: Colors.warning, danger: Colors.expense };
const LEAK_SEVERITY_COLOR: Record<LeakSeverity, string> = { critical: Colors.expense, warning: Colors.warning, info: Colors.textMuted };
const RESILIENCE_STATUS_META: Record<ResilienceStatus, { color: string }> = {
    good: { color: Colors.income },
    warning: { color: Colors.warning },
    danger: { color: Colors.expense },
};

const EXPOSURE_LEVEL_META: Record<ExposureLevel, { color: string }> = {
    high:    { color: Colors.expense },
    medium:  { color: Colors.warning },
    low:     { color: Colors.income },
    unknown: { color: Colors.textMuted },
};

const RESILIENCE_BAND_COLOR: Record<string, string> = {
    Strong: Colors.income,
    Moderate: Colors.warning,
    Weak: Colors.expense,
};

const ECONOMIC_RISK_BAND_COLOR: Record<EconomicRiskBand, string> = {
    Low: Colors.income,
    Moderate: Colors.warning,
    Elevated: '#fb923c',
    High: Colors.expense,
    Unknown: Colors.textMuted,
};

const READINESS_BAND_COLORS: Record<GoalRiskAssessment['readinessBand'], string> = {
    Strong: Colors.income,
    Moderate: Colors.warning,
    Weak: Colors.expense,
};

// Same band names as READINESS_BAND_COLORS above, but the TranslationKey
// each one's displayed text is read from -- kept as a separate map since
// that one stays string->color and this one is string->key.
const READINESS_BAND_LABELKEY: Record<GoalRiskAssessment['readinessBand'], TranslationKey> = {
    Strong: 'strongLabel',
    Moderate: 'scoreboardRiskModerateLabel',
    Weak: 'weakLabel',
};

const GOAL_STATUS_META: Record<GoalStatus, { labelKey: TranslationKey; color: string }> = {
    on_track:  { labelKey: 'onTrack',  color: Colors.income },
    at_risk:   { labelKey: 'atRisk',   color: Colors.warning },
    off_track: { labelKey: 'offTrack', color: Colors.expense },
    achieved:  { labelKey: 'scoreboardGoalStatusAchievedLabel',  color: Colors.primary },
};

/**
 * The Scoreboard — "how is my business doing right now," in one glance.
 * Every prior audit of this app found the same real signals (health score,
 * risk radar, readiness trend, goal progress) scattered across the
 * Dashboard, Credit-Worthiness, and Business Passport, with Passport itself
 * deliberately framed as a lender-facing report rather than an everyday
 * check-in. This is a thin composition layer like Passport is -- it computes
 * nothing new, it just pulls the same canonical numbers (computeRiskScore,
 * computeRiskRadar, computeReadinessDelta, goals) into one non-lender-framed
 * screen, and links onward to each one's full detail screen rather than
 * duplicating it.
 */
// One active goal's progress bar -- owns its own Animated.Value so it grows
// in independently, matching the motion language used elsewhere.
function GoalBar({ pct, color }: { pct: number; color: string }) {
    const anim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        Animated.timing(anim, {
            toValue: Math.min(100, Math.max(0, pct)),
            duration: 600,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
        }).start();
    }, [pct]);
    return (
        <View style={s.goalBarTrack}>
            <Animated.View style={[s.goalBarFill, {
                backgroundColor: color,
                width: anim.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
            }]} />
        </View>
    );
}

export default function ScoreboardScreen() {
    const { transactions, invoices, loans, inventory, finance, settings, goals, readinessHistory, healthScoreHistory, navigate, setCurrentScreen, assets, navParams, budgets, user, receivableWriteOffs, language } = useApp() as ReturnType<typeof useApp>;
    const { currency } = settings;

    // Every colored dot on this screen already carries a real, computed
    // explanation (RiskFactor.explanation / ExposureFactor.detail /
    // RiskCategory.summary) -- it just wasn't surfaced anywhere. Tapping a
    // chip reveals its own real text right underneath it; tapping it again
    // (or another chip) closes it. One shared key namespaced by section so
    // only one explanation is open across the whole screen at a time.
    const [expandedChip, setExpandedChip] = useState<string | null>(null);
    const toggleChip = (key: string) => setExpandedChip(prev => (prev === key ? null : key));

    // Default view: the health score hero plus a condensed "what needs
    // attention" summary, with the other 6 cards (Pillars, Direction vs
    // Status, Cash Reserve, Leaks, Shock Resilience, Risk Radar, Goals)
    // behind an explicit "See full breakdown" -- 8 stacked cards each built
    // from a different engine was the densest first screen in the app, with
    // no depth control at all (unlike Reports' own Simple/Detailed split).
    // A returning user who wants the full picture is one tap away; a new
    // user isn't handed all of it at once by default.
    const [simpleView, setSimpleView] = useState(true);

    // Desktop-optimized layout: the 7 supporting cards below the Health
    // Score hero flow into a 2-column grid on a wide viewport instead of
    // stacking single-file, using the app column's width (1040px) the same
    // way DashboardScreen's isWideDashboard does. Same 1000px breakpoint --
    // two ~490px cards need real room each.
    const { width: scoreboardWidth } = useWindowDimensions();
    const isWideScoreboard = Platform.OS === 'web' && scoreboardWidth >= 1000;

    const risk = useMemo(() => computeRiskScore(finance, loans, transactions, inventory), [finance, loans, transactions, inventory]);
    const bandMeta = useMemo(() => ({ ...RISK_BAND_STYLE[risk.band], color: BAND_COLOR[risk.band] }), [risk.band]);
    const readinessDelta = useMemo(() => computeReadinessDelta(readinessHistory), [readinessHistory]);
    // Same aggregate trend the Business Health Report card below reads --
    // computed once here, not inside the card, so Financial Assessment and
    // Scoreboard both feed it the exact same healthScoreHistory read.
    const healthScoreDelta = useMemo(() => computeHealthScoreDelta(healthScoreHistory), [healthScoreHistory]);

    // sharedDiagnosis (DiagnosisContext, computed once in App.tsx) covers
    // the overwhelming majority of real usage; the fallback below only
    // applies for the <5-transaction case DiagnosisContext returns null
    // for. Same pattern FinancialAssessmentScreen already uses -- never a
    // second, independently-computed diagnosis.
    const sharedDiagnosis = useDiagnosis();
    const diagnosis = useMemo(() => {
        if (sharedDiagnosis) return sharedDiagnosis;
        return performFinancialDiagnosis(
            transactions,
            invoices,
            finance.cashBalance,
            getMonthlyExpenseAverage(finance.expense, transactions),
            currency,
            loans,
            inventory,
            assets,
            settings.industry,
        );
    }, [sharedDiagnosis, transactions, invoices, finance, currency, loans, inventory, assets, settings.industry]);

    // This Week's Performance -- formerly Fractional CFO's "Pulse" tab.
    // That tab's own Debt & Risk Score card was a straight duplicate of the
    // score above (dropped entirely); "Watch Out For"/"Recommended Actions"
    // duplicated this screen's own "What Needs Attention" card and
    // Insights' Decision Centre (also dropped). Only the one thing with no
    // real duplicate survives: the week-over-week income/spending/cash
    // -runway read and the single highest-priority focus line, both of
    // which belong right next to the score they're a performance pulse on.
    const weeklySummary = useMemo(() => computeWeeklyCFOSummary(transactions, goals, loans, finance), [transactions, goals, loans, finance]);
    const todayFocus: string = useMemo(() => {
        const margin = finance.income > 0 ? (finance.profit / finance.income) * 100 : 0;
        if (weeklySummary.cashRunwayDays < 30) return t(language, 'scoreboardFocusChaseInvoices');
        if (finance.profit < 0) return t(language, 'scoreboardFocusReviewExpenses');
        if (weeklySummary.weeklyChange < -5) return t(language, 'scoreboardFocusReachCustomers');
        if (margin < 10 && finance.income > 0) return t(language, 'scoreboardFocusLowMargins');
        return t(language, 'scoreboardFocusHealthy');
    }, [weeklySummary, finance, language]);

    // Same RadialGauge + count-up treatment DashboardScreen's own Business
    // Health card already got -- this hero card is exactly where its "See
    // full breakdown & trend" link lands, so keeping this one flat text
    // would read as a downgrade on arrival rather than a continuation.
    // Animates from whatever it currently shows (not a reset-to-0 restart),
    // since the score is a live value that can shift after every
    // transaction, not a one-off "generate" event.
    const scoreAnim = useRef(new Animated.Value(0)).current;
    const [animatedScore, setAnimatedScore] = useState(0);
    useEffect(() => {
        const id = scoreAnim.addListener(({ value }) => setAnimatedScore(Math.round(value)));
        Animated.timing(scoreAnim, { toValue: Math.round(risk.score), duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => scoreAnim.removeListener(id);
    }, [risk.score]);

    const riskRadar = useMemo(
        () => computeRiskRadar(transactions, loans, settings?.macroAssumptions ?? [], new Date(), assets),
        [transactions, loans, settings?.macroAssumptions, assets],
    );

    const exposure = useMemo(
        () => computeBusinessExposure(transactions, loans, inventory, settings?.macroAssumptions ?? [], finance, settings?.nextTaxDeadline, currency),
        [transactions, loans, inventory, settings?.macroAssumptions, finance, settings?.nextTaxDeadline, currency],
    );
    const resilience = useMemo(() => computeBusinessResilience(exposure), [exposure]);
    const resilienceGap = useMemo(() => describeHealthResilienceGap(risk.score, resilience), [risk.score, resilience]);

    // Economic Risk Assessment -- quantifies (not just labels) exposure to
    // the specific economic shocks SMEs face: cost/inflation pressure,
    // demand, liquidity, inventory, debt, supplier concentration and
    // customer credit risk, each as a 0-100 score built from a real,
    // standardized shock rather than a guess. Complements Shock Resilience
    // above (which asks "how much would ANY bad event hurt") with specific,
    // named economic categories and a ₦ stress-impact figure for each.
    const economicRisk = useMemo(
        () => computeEconomicRiskAssessment(transactions, loans, inventory, invoices, receivableWriteOffs, finance, settings?.macroAssumptions ?? [], currency),
        [transactions, loans, inventory, invoices, receivableWriteOffs, finance, settings?.macroAssumptions, currency],
    );

    // Financial Health Score, regrouped into the product-vision document's
    // 8-pillar taxonomy -- see financialHealthPillars.ts's own doc comment
    // for why this is a relabeling of the SAME risk/resilience numbers
    // above, not a second score. The three narrative extras are each cheap,
    // pure, transactions-only reads (no gating needed the way the goal-risk
    // diagnosis above requires 5+ transactions).
    const trend = useMemo(() => analyzeTrend(transactions), [transactions]);
    const behaviour = useMemo(() => buildFinancialBehaviour(transactions, loans, trend), [transactions, loans, trend]);
    const expenseLeaks = useMemo(() => computeExpenseLeaks(transactions, currency), [transactions, currency]);
    const unusualSpending = useMemo(() => computeUnusualSpending(transactions, currency), [transactions, currency]);
    const revenueRecurringPct = useMemo(() => computeRevenueRecurringPct(transactions), [transactions]);
    // "Instead of merely showing expenses, Quad360 finds problems" -- see
    // financialLeaks.ts's own doc comment for why each of the 5 leak types
    // is a reframing of a signal that already exists elsewhere, not a new
    // independently-tuned computation.
    const financialLeaks = useMemo(() => computeFinancialLeaks(transactions, loans, currency), [transactions, loans, currency]);
    const pillars = useMemo(
        () => computeFinancialHealthPillars(risk, transactions, resilience, {
            revenueVolatility: behaviour.revenueVolatility,
            revenueRecurringPct,
            expenseLeakCount: expenseLeaks.available ? expenseLeaks.recurringGroups.length : undefined,
            unusualSpendingCount: unusualSpending.available ? unusualSpending.flags.length : undefined,
        }),
        [risk, transactions, resilience, behaviour, revenueRecurringPct, expenseLeaks, unusualSpending],
    );

    // Cash Reserve Planning -- "businesses should keep 3 months of cash" as
    // an actual, business-specific metric (essential monthly expenses vs.
    // current reserve vs. what THIS business's own revenue volatility says
    // it should hold), not generic advice. See cashReservePlanning.ts.
    const financialResilience = useMemo(
        () => computeFinancialResilience(transactions, finance.cashBalance),
        [transactions, finance.cashBalance],
    );
    // The multi-point sequence a single current-vs-baseline delta can't
    // show -- "2.1 -> 2.8 -> 3.4 months" reads as real, ongoing progress in
    // a way one comparison doesn't. See resilienceTrend.ts.
    const resilienceTrend = useMemo(
        () => computeResilienceTrend(transactions, assets, loans),
        [transactions, assets, loans],
    );
    // Metric Intelligence pilot -- same Definition/Owner-confidence/Trigger
    // treatment as Business Health/Financing Readiness/Cash Runway/DSCR.
    // See metricIntelligence.ts for exactly what's reused vs new.
    const reserveIntelligence = useMemo(
        () => computeCashReserveIntelligence(financialResilience, transactions),
        [financialResilience, transactions],
    );
    const [reserveWhyOpen, setReserveWhyOpen] = useState(false);
    // Gated the same way the Quality of Growth tab already gates itself
    // (needs 2 full years of history) -- only used here to pull its own
    // already-vetted receivables/cash-conversion flags into the pillar
    // diagnosis below, never recomputed.
    const growthQuality = useMemo(() => computeQualityOfGrowth(transactions, assets, loans, settings.macroAssumptions ?? []), [transactions, assets, loans, settings.macroAssumptions]);
    const changeExplanation = useMemo(() => computeFinancialChangeExplanation(transactions, assets, loans), [transactions, assets, loans]);

    // The remaining inputs buildDiagnosticDimensions needs for the Business
    // Health Report below -- exact same calls/args FinancialAssessmentScreen
    // already makes for its own copy of this report.
    const directionVsStatus = useMemo(() => computeDirectionVsStatus(risk, growthQuality), [risk, growthQuality]);
    const financingReadinessScore = useMemo(() => computeFinancingReadinessScore(risk.factors).score, [risk.factors]);
    const fitInput = useMemo(
        () => buildFinancingFitInput(transactions, loans, settings, user),
        [transactions, loans, settings, user],
    );
    const lendingCapacity = useMemo(() => {
        if (transactions.length < 5) return null;
        const dataQuality = computeDataQuality(transactions, settings.industry);
        const inventoryValue = computeInventoryValue(inventory);
        return computeLendingCapacityEstimate({
            overallCreditScore: financingReadinessScore,
            avgMonthlyRevenue: fitInput.avgMonthlyRevenue,
            dscr: diagnosis.metrics.dscr,
            hasReliableData: dataQuality.confidence !== 'none' && dataQuality.confidence !== 'limited',
            inventoryValue,
        });
    }, [transactions, settings, financingReadinessScore, diagnosis.metrics.dscr, inventory, fitInput]);
    const financingRecommendations = useMemo(() => {
        if (transactions.length < 5) return [];
        return recommendFinancingTypes(
            { fitInput, invoices, assets, readinessTrend: readinessDelta?.trend ?? null, transactions, inventory },
            currency,
        );
    }, [transactions, fitInput, invoices, assets, readinessDelta, inventory, currency]);

    // Same alternative-capital advisory FinancialAssessmentScreen computes --
    // see recommendAlternativeCapital's own comment.
    const alternativeCapital = useMemo(
        () => recommendAlternativeCapital(fitInput, transactions, currency),
        [fitInput, transactions, currency],
    );

    // "Your Business Health Report" -- the exact same buildDiagnosticDimensions
    // call FinancialAssessmentScreen makes, fed from this screen's own
    // already-computed inputs, so the two screens can never show a second,
    // independently-computed version of this report.
    const { report: businessHealthReport } = useMemo(
        () => buildDiagnosticDimensions({
            diagnosis,
            currency,
            directionVsStatus,
            riskRadar,
            resilience,
            reserveCoverageMonths: financialResilience.available ? financialResilience.reserveCoverageMonths : null,
            financingReadinessScore,
            lendingCapacity,
            financingRecommendations,
            alternativeCapital,
            transactions,
            loans,
            invoices,
            budgets,
        }),
        [diagnosis, currency, directionVsStatus, riskRadar, resilience, financialResilience, financingReadinessScore, lendingCapacity, financingRecommendations, alternativeCapital, transactions, loans, invoices, budgets],
    );

    // If the owner already set up a goal matching what this report would
    // suggest, show its real, already-tracked progress -- same lookup
    // FinancialAssessmentScreen uses for its own copy of this report.
    const trackedGoalForReport = useMemo(
        () => (businessHealthReport.suggestedGoalType
            ? goals.find(g => g.type === businessHealthReport.suggestedGoalType && g.status !== 'achieved') ?? null
            : null),
        [goals, businessHealthReport.suggestedGoalType],
    );
    // Budgeting connects directly to the Financial Health Score: strongest/
    // weakest pillar plus the concrete facts behind them, instead of the
    // score and the budgeting-adjacent signals living as separate features.
    const healthDiagnosis = useMemo(
        () => diagnoseFinancialHealth(pillars, financialResilience, growthQuality),
        [pillars, financialResilience, growthQuality],
    );

    // Same worsened/improved factors CreditWorthinessScreen lists in full,
    // condensed into the single flowing sentence next to the score itself
    // ("fell from 76 to 72 primarily because...") -- the list view answers
    // "what changed", this answers "why", right where the score already is.
    const scoreChangeReason = useMemo(() => {
        if (!readinessDelta || readinessDelta.trend === 'stable') return null;
        const movers = readinessDelta.trend === 'declining' ? readinessDelta.worsenedFactors : readinessDelta.improvedFactors;
        if (movers.length === 0) return null;
        const names = movers.slice(0, 2).map(f => f.name.toLowerCase());
        return names.length === 1 ? names[0] : `${names[0]} and ${names[1]}`;
    }, [readinessDelta]);

    const goalCounts = useMemo(() => {
        const counts: Record<GoalStatus, number> = { on_track: 0, at_risk: 0, off_track: 0, achieved: 0 };
        goals.forEach(g => { counts[g.status] = (counts[g.status] ?? 0) + 1; });
        return counts;
    }, [goals]);
    const activeGoals = useMemo(() => goals.filter(g => g.status !== 'achieved').slice(0, 3), [goals]);

    // "What could stop THIS goal" for each goal shown above -- same real
    // diagnosis/risk-radar/bridge pipeline GoalsScreen's Plan modal already
    // runs, gated the same way (< 5 transactions makes the diagnosis too
    // noisy to be worth it). Kept to the 3 goals actually rendered rather
    // than every goal, since this recomputes a full goal-bridge per goal.
    const goalRiskByGoalId = useMemo(() => {
        if (transactions.length < 5 || activeGoals.length === 0) return {};
        const avgMonthlyExpense = getMonthlyExpenseAverage(finance.expense, transactions);
        const externalFactorsPanel = computeExternalFactorsPanel(transactions, settings?.macroAssumptions ?? []);
        const inventorySignal = buildInventoryGoalSignal(inventory, transactions, avgMonthlyExpense);
        const tactics = generateActionPlan(diagnosis, diagnosis.metrics, currency, [], undefined, transactions);
        const allTactics = [...tactics.immediateActions, ...tactics.shortTermActions, ...tactics.strategicActions];
        const map: Record<string, GoalRiskAssessment> = {};
        for (const g of activeGoals) {
            const bridge = calculateGoalBridge(mapSavedGoalToBridge(g), diagnosis.metrics, allTactics, currency);
            map[g.id] = assessGoalRisk(g.type, diagnosis.diagnoses, riskRadar, bridge.successProbability, externalFactorsPanel, inventorySignal);
        }
        return map;
    }, [transactions, diagnosis, finance, currency, inventory, activeGoals, riskRadar, settings?.macroAssumptions]);

    // The single most useful thing to say about goals at a glance: which one
    // is least ready, in its own words -- not a repeat of every goal's list.
    const mostAtRiskGoal = useMemo(() => {
        let worst: { goal: typeof activeGoals[number]; risk: GoalRiskAssessment } | null = null;
        for (const g of activeGoals) {
            const risk = goalRiskByGoalId[g.id];
            if (!risk) continue;
            if (!worst || risk.growthReadiness < worst.risk.growthReadiness) worst = { goal: g, risk };
        }
        return worst;
    }, [activeGoals, goalRiskByGoalId]);

    // Simple View's condensed summary -- the single highest-signal line
    // pulled from each of the cards Simple View hides, never a new
    // computation of its own. Capped at 3 so this reads as "the headlines,"
    // not a shorter version of the same 6-card wall.
    const topAttentionItems = useMemo(() => {
        const items: { key: string; icon: IconName; label: string; text: string }[] = [];
        if (financialLeaks.available && financialLeaks.leaks.length > 0) {
            items.push({ key: 'leak', icon: 'alert-triangle', label: financialLeaks.leaks[0].label, text: financialLeaks.leaks[0].headline });
        }
        if (riskRadar.topRisks.length > 0) {
            items.push({ key: 'risk', icon: 'radio', label: t(language, 'scoreboardBiggestRiskLabel'), text: riskRadar.topRisks[0].summary });
        }
        items.push({
            key: 'pillar', icon: 'grid', label: t(language, 'scoreboardWeakestAreaLabel'),
            text: `${healthDiagnosis.weakestPillar.label} (${healthDiagnosis.weakestPillar.score}/100) ${t(language, 'scoreboardHoldingScoreBackSuffix')}`,
        });
        if (mostAtRiskGoal) {
            items.push({ key: 'goal', icon: 'target', label: mostAtRiskGoal.goal.title, text: mostAtRiskGoal.risk.narrative });
        }
        return items.slice(0, 3);
    }, [financialLeaks, riskRadar, healthDiagnosis, mostAtRiskGoal, language]);

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <FocusTaskBanner focusTask={navParams?.focusTask} />
                <View style={s.titleRow}>
                    <Icon name="activity" size={20} color={Colors.textPrimary} />
                    <Text style={s.title}>{t(language, 'navScoreboard')}</Text>
                </View>
                <Text style={s.subtitle}>
                    {t(language, 'scoreboardSubtitle')}
                </Text>

                {/* Scoreboard is the in-app "how am I doing" view; Business
                    Passport is the shareable version of the same identity --
                    a PDF a lender or investor can actually read, with its
                    own export flow. One link out instead of a second bottom
                    tab, now that Scoreboard is the tab. */}
                <NextStepLink text={t(language, 'scoreboardExportPassportLink')} onPress={() => navigate('business-passport')} />

                <LowDataNotice transactionCount={transactions.length} label="your Scoreboard" />

                {/* Health score hero */}
                <View style={[s.scoreCard, { borderColor: bandMeta.color }]}>
                    <Text style={s.scoreCardLabel}>{t(language, 'scoreboardHealthScoreEyebrow')}</Text>
                    <View style={s.scoreRow}>
                        <RadialGauge
                            displayValue={String(animatedScore)}
                            label="/ 100"
                            progress={animatedScore / 100}
                            color={bandMeta.color}
                            size={72}
                            strokeWidth={7}
                        />
                        <View style={[s.bandBadge, { backgroundColor: bandMeta.color + '22' }]}>
                            <Text style={[s.bandBadgeText, { color: bandMeta.color }]}>{bandMeta.emoji} {bandMeta.label} · {risk.grade}</Text>
                        </View>
                    </View>
                    <View style={s.factorChipsRow}>
                        {risk.factors.map(f => {
                            const key = `health:${f.name}`;
                            const isOpen = expandedChip === key;
                            return (
                                <TouchableOpacity key={f.name} style={[s.factorChip, isOpen && s.factorChipOpen]} onPress={() => toggleChip(key)} activeOpacity={0.7}>
                                    <View style={[s.factorDot, { backgroundColor: FACTOR_STATUS_COLOR[f.status] }]} />
                                    <Text style={s.factorChipText}>{f.name}</Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                    {risk.factors.map(f => expandedChip === `health:${f.name}` && (
                        <Text key={f.name} style={s.chipExplanation}>{f.explanation}</Text>
                    ))}
                    <Text style={s.chipHint}>{t(language, 'scoreboardDotChipHint')}</Text>

                    {readinessHistory.length < 2 ? (
                        <Text style={s.trendNote}>
                            {readinessHistory.length === 0
                                ? t(language, 'scoreboardTrendNoneYetText')
                                : t(language, 'scoreboardTrendFirstSnapshotText')}
                        </Text>
                    ) : readinessDelta && (
                        <Text style={[
                            s.trendNote,
                            { color: readinessDelta.trend === 'improving' ? Colors.income : readinessDelta.trend === 'declining' ? Colors.expense : Colors.textSecondary },
                        ]}>
                            {readinessDelta.trend === 'improving' && `Improved from ${readinessDelta.fromScore} → ${readinessDelta.toScore} over ${readinessDelta.periodLabel}${scoreChangeReason ? `, mainly thanks to ${scoreChangeReason}` : ''}.`}
                            {readinessDelta.trend === 'declining' && `Dropped from ${readinessDelta.fromScore} → ${readinessDelta.toScore} over ${readinessDelta.periodLabel}${scoreChangeReason ? `, primarily because of ${scoreChangeReason}` : ''}.`}
                            {readinessDelta.trend === 'stable' && `Holding steady (${readinessDelta.fromScore} → ${readinessDelta.toScore}) over ${readinessDelta.periodLabel}.`}
                        </Text>
                    )}

                    {resilienceGap && (
                        <Text style={[s.trendNote, { color: Colors.textSecondary, fontStyle: 'italic' }]}>{resilienceGap}</Text>
                    )}

                    <TouchableOpacity style={s.linkRow} onPress={() => setCurrentScreen('credit-worthiness')}>
                        <Text style={s.linkText}>{t(language, 'scoreboardSeeReadinessTrendLink')}</Text>
                    </TouchableOpacity>
                </View>

                {/* "Your Business Health Report" -- same shared component,
                    same buildDiagnosticDimensions call, FinancialAssessment
                    renders under its own score card. Never a second,
                    independently-computed version of this report. */}
                <BusinessHealthReportCard
                    report={businessHealthReport}
                    healthScoreDelta={healthScoreDelta}
                    trackedGoal={trackedGoalForReport}
                    navigate={navigate}
                />

                {/* This Week's Performance -- see weeklySummary/todayFocus
                    above for why this moved here from Fractional CFO's
                    Pulse tab. Always visible (not behind simpleView) since
                    it's the same "glance at this every time" prominence
                    the score hero above has. */}
                <View style={s.card}>
                    <View style={s.cardHeaderRow}>
                        <Icon name="activity" size={14} color={Colors.textMuted} />
                        <Text style={s.cardTitle}>{t(language, 'scoreboardWeeklyPerformanceTitle')}</Text>
                    </View>
                    <Text style={[s.cardBodyText, { fontWeight: '700', color: Colors.textPrimary, marginBottom: Spacing.sm }]}>{todayFocus}</Text>
                    <View style={s.weeklyStatsRow}>
                        <View style={s.weeklyStatBox}>
                            <Text style={s.weeklyStatLabel}>{t(language, 'totalIncome')}</Text>
                            <Text style={[s.weeklyStatVal, { color: Colors.income }]}>{formatCurrency(weeklySummary.thisWeekIncome, currency)}</Text>
                            <Text style={[s.weeklyStatSub, { color: weeklySummary.weeklyChange >= 0 ? Colors.income : Colors.expense }]}>
                                {weeklySummary.weeklyChange >= 0 ? '▲' : '▼'} {Math.abs(weeklySummary.weeklyChange).toFixed(1)}%
                            </Text>
                        </View>
                        <View style={s.weeklyStatDivider} />
                        <View style={s.weeklyStatBox}>
                            <Text style={s.weeklyStatLabel}>{t(language, 'scoreboardSpendingLabel')}</Text>
                            <Text style={[s.weeklyStatVal, { color: Colors.expense }]}>{formatCurrency(weeklySummary.thisWeekExpense, currency)}</Text>
                            <Text style={s.weeklyStatSub}>{t(language, 'scoreboardLastWeekPrefix')} {formatCurrency(weeklySummary.lastWeekExpense, currency)}</Text>
                        </View>
                        <View style={s.weeklyStatDivider} />
                        <View style={s.weeklyStatBox}>
                            <Text style={s.weeklyStatLabel}>{t(language, 'cashFlowCashRunwayLabel')}</Text>
                            <Text style={[s.weeklyStatVal, { color: weeklySummary.cashRunwayDays < 30 ? Colors.expense : Colors.income, fontSize: 13 }]}>
                                {weeklySummary.cashRunwayDays > 365 ? t(language, 'scoreboardVeryHealthyLabel') : weeklySummary.cashRunwayDays > 90 ? `${Math.round(weeklySummary.cashRunwayDays / 30)} ${t(language, 'monthsWord')}` : weeklySummary.cashRunwayDays > 0 ? `${weeklySummary.cashRunwayDays} ${t(language, 'daysSuffix')}` : t(language, 'scoreboardRunwayUnknownLabel')}
                            </Text>
                            <Text style={s.weeklyStatSub}>{t(language, 'scoreboardOfCashLeftSuffix')}</Text>
                        </View>
                    </View>
                </View>

                {simpleView ? (
                    <>
                        {/* Simple View's whole reason to exist: one card,
                            the highest-signal line from each of the 6 cards
                            below, instead of handing over all of them at
                            once. Never a new computation -- every line here
                            already exists somewhere in the full breakdown. */}
                        <View style={s.card}>
                            <View style={s.cardHeaderRow}>
                                <Icon name="zap" size={14} color={Colors.textMuted} />
                                <Text style={s.cardTitle}>{t(language, 'scoreboardAttentionTitle')}</Text>
                            </View>
                            {topAttentionItems.length === 0 ? (
                                <Text style={s.cardBodyText}>{t(language, 'scoreboardNothingUrgentText')}</Text>
                            ) : (
                                topAttentionItems.map(item => (
                                    <View key={item.key} style={s.attentionRow}>
                                        <Icon name={item.icon} size={14} color={Colors.textMuted} />
                                        <View style={{ flex: 1 }}>
                                            <Text style={s.attentionLabel}>{item.label}</Text>
                                            <Text style={s.attentionText}>{item.text}</Text>
                                        </View>
                                    </View>
                                ))
                            )}
                        </View>
                        <TouchableOpacity style={s.linkRow} onPress={() => setSimpleView(false)}>
                            <Text style={s.linkText}>{t(language, 'scoreboardSeeFullBreakdownLink')}</Text>
                        </TouchableOpacity>
                    </>
                ) : (
                <>
                <TouchableOpacity style={s.linkRow} onPress={() => setSimpleView(true)}>
                    <Text style={s.linkText}>{t(language, 'scoreboardBackToSimpleViewLink')}</Text>
                </TouchableOpacity>

                {/* The 7 supporting cards below flow into a 2-column grid on
                    a wide viewport (isWideScoreboard) instead of stacking --
                    the Health Score hero above stays full-width as the
                    screen's lead element, same pattern as Dashboard keeping
                    its own hero prominent above its 2-column row. */}
                <View style={isWideScoreboard && s.scoreboardGrid}>

                {/* Financial Health Score, by pillar -- the exact same score
                    above, broken down a second way (Cash Health, Working
                    Capital folding in Inventory, Revenue Health isolating
                    customer concentration specifically, etc.) instead of
                    computeRiskScore's own factor names. Same tap-to-expand
                    pattern as the chips above. */}
                <View style={[s.card, isWideScoreboard && s.scoreboardGridItem]}>
                    <View style={s.cardHeaderRow}>
                        <Icon name="grid" size={14} color={Colors.textMuted} />
                        <Text style={s.cardTitle}>{t(language, 'scoreboardPillarsTitle')}</Text>
                    </View>
                    <View style={s.factorChipsRow}>
                        {pillars.pillars.map(p => {
                            const key = `pillar:${p.key}`;
                            const isOpen = expandedChip === key;
                            return (
                                <TouchableOpacity key={p.key} style={[s.factorChip, isOpen && s.factorChipOpen]} onPress={() => toggleChip(key)} activeOpacity={0.7}>
                                    <View style={[s.factorDot, { backgroundColor: PILLAR_STATUS_COLOR[p.status] }]} />
                                    <Text style={s.factorChipText}>{p.label}</Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                    {pillars.pillars.map(p => expandedChip === `pillar:${p.key}` && (
                        <Text key={p.key} style={s.chipExplanation}>{p.score}/100 — {p.explanation}</Text>
                    ))}
                    <Text style={s.chipHint}>{t(language, 'scoreboardPillarChipHint')}</Text>

                    {/* Budgeting connects directly to the score above, not as
                        a separate feature -- this is the diagnosis: which
                        pillar is strongest/weakest, plus the concrete facts
                        (reserve months, receivables outpacing revenue, cash
                        conversion weakening) that explain why, each one only
                        shown once the underlying engine has enough data to
                        support it. See diagnoseFinancialHealth. */}
                    <View style={s.diagnosisBox}>
                        <Text style={s.diagnosisText}>
                            {t(language, 'scoreboardStrongestAreaPrefix')} <Text style={s.diagnosisStrong}>{healthDiagnosis.strongestPillar.label}</Text>.
                            {' '}{t(language, 'scoreboardWeakestAreaPrefix')} <Text style={s.diagnosisStrong}>{healthDiagnosis.weakestPillar.label}</Text>.
                        </Text>
                        {healthDiagnosis.notes.map((note, i) => (
                            <Text key={i} style={s.diagnosisNote}>• {note}</Text>
                        ))}
                    </View>
                </View>

                <View style={isWideScoreboard && s.scoreboardGridItem}>
                    <DirectionVsStatusCard risk={risk} growthQuality={growthQuality} changeExplanation={changeExplanation} />
                </View>

                {/* Cash Reserve Planning -- "how many months of essential
                    expenses would our current cash reserve actually cover,
                    and what SHOULD this specific business be holding" --
                    instead of generic "keep 3 months of cash" advice. See
                    cashReservePlanning.ts. */}
                <View style={[s.card, isWideScoreboard && s.scoreboardGridItem]}>
                    <View style={s.cardHeaderRow}>
                        <Icon name="shield" size={14} color={Colors.textMuted} />
                        <Text style={s.cardTitle}>{t(language, 'scoreboardCashReserveTitle')}</Text>
                    </View>
                    {financialResilience.available ? (
                        <>
                            <View style={s.resilienceRow}>
                                <Text style={s.resilienceLabel}>{t(language, 'scoreboardEssentialExpensesLabel')}</Text>
                                <Text style={s.resilienceValue}>{formatCurrency(financialResilience.essentialMonthlyExpenses, currency)}</Text>
                            </View>
                            <View style={s.resilienceRow}>
                                <Text style={s.resilienceLabel}>{t(language, 'scoreboardCurrentReserveLabel')}</Text>
                                <Text style={s.resilienceValue}>{formatCurrency(financialResilience.currentReserve, currency)}</Text>
                            </View>
                            <View style={s.resilienceRow}>
                                <Text style={s.resilienceLabel}>{t(language, 'scoreboardReserveCoverageLabel')}</Text>
                                <Text style={s.resilienceValue}>
                                    {Number.isFinite(financialResilience.reserveCoverageMonths) ? `${financialResilience.reserveCoverageMonths.toFixed(1)} ${t(language, 'monthsWord')}` : t(language, 'scoreboardNoOngoingBurnLabel')}
                                </Text>
                            </View>
                            <View style={[s.resilienceBadge, { backgroundColor: RESILIENCE_STATUS_META[financialResilience.status].color + '18' }]}>
                                <View style={[s.factorDot, { backgroundColor: RESILIENCE_STATUS_META[financialResilience.status].color }]} />
                                <Text style={[s.resilienceBadgeText, { color: RESILIENCE_STATUS_META[financialResilience.status].color }]}>
                                    {financialResilience.headline}
                                </Text>
                            </View>
                            <Text style={s.cardBodyText}>{financialResilience.assessment}</Text>

                            {/* The sequence itself, not just a current-vs-
                                baseline delta -- "what I'm doing is working"
                                reads as true from watching several points
                                move, not from one before/after comparison.
                                Only shown once there's an actual sequence to
                                show (2+ months with a real coverage number). */}
                            {resilienceTrend.filter(p => p.reserveCoverageMonths !== null).length >= 2 && (
                                <View style={s.resilienceTrendRow}>
                                    <Text style={s.resilienceTrendLabel}>{t(language, 'scoreboardReserveCoverageTrendLabel')}</Text>
                                    <Text style={s.resilienceTrendValue}>
                                        {resilienceTrend.map(p => p.reserveCoverageMonths !== null ? `${p.reserveCoverageMonths.toFixed(1)} mo` : '—').join('  →  ')}
                                    </Text>
                                </View>
                            )}

                            {/* Same "watch several points move" framing, for
                                debt -- only shown once there's ever been a
                                real balance to track (an all-zero trend
                                would just be noise for a debt-free business). */}
                            {resilienceTrend.length >= 2 && resilienceTrend.some(p => p.loansOutstanding > 0) && (
                                <View style={s.resilienceTrendRow}>
                                    <Text style={s.resilienceTrendLabel}>{t(language, 'scoreboardOutstandingDebtTrendLabel')}</Text>
                                    <Text style={s.resilienceTrendValue}>
                                        {resilienceTrend.map(p => formatCurrency(p.loansOutstanding, currency)).join('  →  ')}
                                    </Text>
                                </View>
                            )}
                        </>
                    ) : (
                        <Text style={s.cardBodyText}>{financialResilience.assessment}</Text>
                    )}

                    <TouchableOpacity style={s.resilienceWhyBtn} onPress={() => setReserveWhyOpen(o => !o)}>
                        <Text style={s.resilienceWhyBtnText}>{t(language, 'whyWhatBuiltOn')}</Text>
                        <Text style={s.resilienceWhyBtnText}>{reserveWhyOpen ? '▲' : '▼'}</Text>
                    </TouchableOpacity>
                    {reserveWhyOpen && (
                        <View style={s.resilienceWhyBox}>
                            <Text style={s.resilienceWhyLabel}>{t(language, 'definitionLabel')}</Text>
                            <Text style={s.resilienceWhyText}>{reserveIntelligence.definition}</Text>

                            <Text style={s.resilienceWhyLabel}>{t(language, 'dataConfidenceLabel')}</Text>
                            <Text style={s.resilienceWhyText}>{reserveIntelligence.dataQuality.summary}</Text>
                            {reserveIntelligence.builtOn.map((line, i) => (
                                <Text key={i} style={s.resilienceWhyBullet}>• {line}</Text>
                            ))}

                            <Text style={s.resilienceWhyLabel}>{t(language, 'triggerLabel')}</Text>
                            <Text style={[s.resilienceWhyText, { color: Colors.warning, fontWeight: '700' }]}>⚠️ {reserveIntelligence.trigger}</Text>
                        </View>
                    )}
                </View>

                {/* Financial Leaks -- "where is my money leaking", not just
                    "here are my expenses". Each leak below is a plain
                    -language finding with a quantified impact, reusing
                    signals already computed for the pillars above (see
                    financialLeaks.ts). Only rendered once real leaks are
                    found -- a clean business shouldn't see an empty
                    "leaks" card. */}
                {financialLeaks.available && financialLeaks.leaks.length > 0 && (
                    <View style={[s.card, isWideScoreboard && s.scoreboardGridItem]}>
                        <View style={s.cardHeaderRow}>
                            <Icon name="alert-triangle" size={14} color={Colors.textMuted} />
                            <Text style={s.cardTitle}>{t(language, 'scoreboardFinancialLeaksTitle')}</Text>
                        </View>
                        <Text style={s.cardBodyText}>{t(language, 'scoreboardLeaksBodyText')}</Text>
                        {financialLeaks.leaks.map(leak => (
                            <View key={leak.key} style={[s.leakRow, { borderLeftColor: LEAK_SEVERITY_COLOR[leak.severity] }]}>
                                <Text style={s.leakLabel}>{leak.label}</Text>
                                <Text style={s.leakHeadline}>{leak.headline}</Text>
                                <Text style={s.leakDetail}>{leak.detail}</Text>
                                <Text style={[s.leakImpact, { color: LEAK_SEVERITY_COLOR[leak.severity] }]}>{leak.estimatedImpact}</Text>
                            </View>
                        ))}
                    </View>
                )}

                {/* Business Exposure & Resilience -- complements Health:
                    Health asks "is the business doing well", this asks
                    "how much would one bad event hurt it". Not wrapped in a
                    navigating TouchableOpacity like the cards around it --
                    score, band, biggest exposure and the full per-factor
                    breakdown (via the chips below) are already all shown
                    right here, and Risk Management has no Shock Resilience
                    section to send a tap to; a card that already shows its
                    own full detail shouldn't also claim to lead somewhere
                    deeper that doesn't exist. */}
                <View style={[s.card, isWideScoreboard && s.scoreboardGridItem]}>
                    <View style={s.cardHeaderRow}>
                        <Icon name="shield" size={14} color={Colors.textMuted} />
                        <Text style={s.cardTitle}>{t(language, 'scoreboardShockResilienceTitle')}</Text>
                        <View style={[s.bandBadge, { backgroundColor: RESILIENCE_BAND_COLOR[resilience.band] + '22', marginLeft: 'auto' }]}>
                            <Text style={[s.bandBadgeText, { color: RESILIENCE_BAND_COLOR[resilience.band] }]}>
                                {resilience.score} · {resilience.band}
                            </Text>
                        </View>
                    </View>
                    <Text style={s.cardBodyText}>How much a single bad event — a lost customer, a rate move, slow-moving stock — would hurt the business right now. (Risk Radar below draws on some of the same underlying numbers, but reports their CURRENT level rather than the damage a shock would do.)</Text>
                    <View style={[s.factorChipsRow, { marginTop: Spacing.sm }]}>
                        {exposure.factors.map(f => {
                            const key = `exposure:${f.key}`;
                            const isOpen = expandedChip === key;
                            return (
                                <TouchableOpacity
                                    key={f.key}
                                    style={[s.factorChip, isOpen && s.factorChipOpen]}
                                    onPress={() => toggleChip(key)}
                                    activeOpacity={0.7}
                                >
                                    <View style={[s.factorDot, { backgroundColor: EXPOSURE_LEVEL_META[f.level].color }]} />
                                    <Text style={s.factorChipText}>{f.label.replace(' Exposure', '')}</Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                    {exposure.factors.map(f => expandedChip === `exposure:${f.key}` && (
                        <Text key={f.key} style={s.chipExplanation}>{f.detail}</Text>
                    ))}
                    {resilience.topConcerns.length > 0 && (
                        <Text style={s.cardBodyText}>
                            <Text style={{ fontWeight: '700', color: Colors.textPrimary }}>{t(language, 'scoreboardBiggestExposurePrefix')} </Text>
                            {resilience.topConcerns[0].detail}
                        </Text>
                    )}
                </View>

                {/* Economic Risk Assessment -- quantifies, per named economic
                    category, how exposed the business is (Exposure), how
                    hard a standardized shock would hit it (Sensitivity), and
                    the resulting ₦ effect (Impact), rather than only a
                    low/medium/high label. Shock Resilience above answers
                    "how much would ANY bad event hurt" across a broader set
                    of signals; this answers "which SPECIFIC economic risk,
                    and how big", with the category-level math shown in each
                    chip's explanation. */}
                <View style={[s.card, isWideScoreboard && s.scoreboardGridItem]}>
                    <View style={s.cardHeaderRow}>
                        <Icon name="trending-up" size={14} color={Colors.textMuted} />
                        <Text style={s.cardTitle}>{t(language, 'scoreboardEconomicRiskTitle')}</Text>
                        {economicRisk.available && (
                            <View style={[s.bandBadge, { backgroundColor: ECONOMIC_RISK_BAND_COLOR[economicRisk.overallBand] + '22', marginLeft: 'auto' }]}>
                                <Text style={[s.bandBadgeText, { color: ECONOMIC_RISK_BAND_COLOR[economicRisk.overallBand] }]}>
                                    {economicRisk.overallScore}/100 · {economicRisk.overallBand}
                                </Text>
                            </View>
                        )}
                    </View>
                    <Text style={s.cardBodyText}>{economicRisk.headline}</Text>
                    <View style={[s.factorChipsRow, { marginTop: Spacing.sm }]}>
                        {economicRisk.categories.map(c => {
                            const key = `econrisk:${c.key}`;
                            const isOpen = expandedChip === key;
                            return (
                                <TouchableOpacity
                                    key={c.key}
                                    style={[s.factorChip, isOpen && s.factorChipOpen]}
                                    onPress={() => toggleChip(key)}
                                    activeOpacity={0.7}
                                >
                                    <View style={[s.factorDot, { backgroundColor: ECONOMIC_RISK_BAND_COLOR[c.band] }]} />
                                    <Text style={s.factorChipText}>{c.label}{c.available ? ` · ${c.score}` : ''}</Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                    {economicRisk.categories.map(c => expandedChip === `econrisk:${c.key}` && (
                        <Text key={c.key} style={s.chipExplanation}>{c.narrative}</Text>
                    ))}
                    {economicRisk.available && (
                        <Text style={s.cardBodyText}>
                            <Text style={{ fontWeight: '700', color: Colors.textPrimary }}>{t(language, 'scoreboardRecommendedActionPrefix')} </Text>
                            {economicRisk.recommendedAction}
                        </Text>
                    )}
                </View>

                {/* Risk Radar */}
                <TouchableOpacity style={[s.card, isWideScoreboard && s.scoreboardGridItem]} onPress={() => setCurrentScreen('risk-management')} activeOpacity={0.85}>
                    <View style={s.cardHeaderRow}>
                        <Icon name="radio" size={14} color={Colors.textMuted} />
                        <Text style={s.cardTitle}>{t(language, 'riskRadarTitle')}</Text>
                        <View style={[s.bandBadge, { backgroundColor: RISK_LEVEL_META[riskRadar.overallLevel].color + '22', marginLeft: 'auto' }]}>
                            <Text style={[s.bandBadgeText, { color: RISK_LEVEL_META[riskRadar.overallLevel].color }]}>
                                {riskRadar.overallLevel === 'high' ? t(language, 'scoreboardRiskHighLabel') : riskRadar.overallLevel === 'medium' ? t(language, 'scoreboardRiskModerateLabel') : t(language, 'scoreboardRiskLowLabel')}
                            </Text>
                        </View>
                    </View>
                    <Text style={s.cardBodyText}>Where things stand right now across debt, concentration, seasonality and cash flow — Shock Resilience above uses some of the same signals to ask a different question: how much a bad event would hurt.</Text>
                    <View style={s.factorChipsRow}>
                        {riskRadar.categories.map(c => {
                            const key = `radar:${c.key}`;
                            const isOpen = expandedChip === key;
                            return (
                                <TouchableOpacity
                                    key={c.key}
                                    style={[s.factorChip, isOpen && s.factorChipOpen]}
                                    onPress={(e) => { e.stopPropagation(); toggleChip(key); }}
                                    activeOpacity={0.7}
                                >
                                    <View style={[s.factorDot, { backgroundColor: RISK_LEVEL_META[c.level].color }]} />
                                    <Text style={s.factorChipText}>{c.label}</Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                    {riskRadar.categories.map(c => expandedChip === `radar:${c.key}` && (
                        <Text key={c.key} style={s.chipExplanation}>{c.summary}</Text>
                    ))}
                    {riskRadar.topRisks.length > 0 ? (
                        <Text style={s.cardBodyText}>
                            <Text style={{ fontWeight: '700', color: Colors.textPrimary }}>{t(language, 'scoreboardBiggestRiskPrefix')} </Text>
                            {riskRadar.topRisks[0].summary}
                        </Text>
                    ) : (
                        <Text style={s.cardBodyText}>{t(language, 'scoreboardNoRiskStandingOutText')}</Text>
                    )}
                </TouchableOpacity>

                {/* Goals -- the header (tap -> Goals screen) and the
                    per-goal risk note (tap -> that goal's Risks tab) are
                    separate tap targets, not nested, so a tap on one never
                    also fires the other. */}
                <View style={[s.card, isWideScoreboard && s.scoreboardGridItem]}>
                    <TouchableOpacity onPress={() => setCurrentScreen('goals')} activeOpacity={0.85}>
                        <View style={s.cardHeaderRow}>
                            <Icon name="target" size={14} color={Colors.textMuted} />
                            <Text style={s.cardTitle}>{t(language, 'goals')}</Text>
                        </View>
                        {goals.length === 0 && (
                            <Text style={s.cardBodyText}>{t(language, 'scoreboardNoGoalsYetText')}</Text>
                        )}
                    </TouchableOpacity>
                    {goals.length > 0 && (
                        <>
                            <View style={s.factorChipsRow}>
                                {(['on_track', 'at_risk', 'off_track', 'achieved'] as GoalStatus[])
                                    .filter(st => goalCounts[st] > 0)
                                    .map(st => (
                                        <View key={st} style={s.factorChip}>
                                            <View style={[s.factorDot, { backgroundColor: GOAL_STATUS_META[st].color }]} />
                                            <Text style={s.factorChipText}>{goalCounts[st]} {t(language, GOAL_STATUS_META[st].labelKey)}</Text>
                                        </View>
                                    ))}
                            </View>
                            {activeGoals.map(g => {
                                const goalRisk = goalRiskByGoalId[g.id];
                                return (
                                    <View key={g.id} style={s.goalRow}>
                                        <View style={s.goalTitleRow}>
                                            <Text style={s.goalTitle} numberOfLines={1}>{g.title}</Text>
                                            {goalRisk && (
                                                <View style={[s.readinessPill, { backgroundColor: READINESS_BAND_COLORS[goalRisk.readinessBand] + '22' }]}>
                                                    <Text style={[s.readinessPillText, { color: READINESS_BAND_COLORS[goalRisk.readinessBand] }]}>
                                                        {t(language, READINESS_BAND_LABELKEY[goalRisk.readinessBand])}
                                                    </Text>
                                                </View>
                                            )}
                                        </View>
                                        <GoalBar pct={g.progress} color={GOAL_STATUS_META[g.status].color} />
                                    </View>
                                );
                            })}

                            {mostAtRiskGoal && (
                                <TouchableOpacity
                                    style={s.goalRiskNote}
                                    onPress={() => navigate('goals', { goalId: mostAtRiskGoal.goal.id, planTab: 'risks' })}
                                >
                                    <Text style={s.goalRiskNoteText}>
                                        <Text style={{ fontWeight: '700', color: Colors.textPrimary }}>{mostAtRiskGoal.goal.title}: </Text>
                                        {mostAtRiskGoal.risk.narrative} {t(language, 'scoreboardSeeWhatCouldStopSuffix')}
                                    </Text>
                                </TouchableOpacity>
                            )}
                        </>
                    )}
                </View>

                </View>
                </>
                )}

                <TouchableOpacity style={s.linkRow} onPress={() => setCurrentScreen('business-timeline')}>
                    <Text style={s.linkText}>{t(language, 'scoreboardSeeBusinessStoryLink')}</Text>
                </TouchableOpacity>

                <TouchableOpacity style={s.linkRow} onPress={() => setCurrentScreen('dashboard')}>
                    <Text style={s.linkText}>{t(language, 'scoreboardSeeDashboardPrioritiesLink')}</Text>
                </TouchableOpacity>
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: 16, paddingBottom: 100 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
    title: { fontSize: 22, fontWeight: '700', color: Colors.textPrimary },
    subtitle: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginBottom: 16 },

    scoreCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1.5, ...Shadow.sm },
    scoreCardLabel: { fontSize: 10.5, fontWeight: '800', color: Colors.textMuted, letterSpacing: 0.8, marginBottom: Spacing.sm },
    scoreRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, marginBottom: Spacing.md },
    bandBadge: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: Radius.pill },
    bandBadgeText: { fontSize: 12, fontWeight: '800' },
    trendNote: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginTop: Spacing.sm },

    card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    // flexWrap, not a manually-paired row -- cards vary in height (Financial
    // Leaks only renders with real leaks, Goals grows with the goal count),
    // so a wrap-based grid lets each card just flow into the next available
    // slot instead of me having to hand-pair every card into fixed rows.
    scoreboardGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.md },
    // marginBottom: 0 overrides card's own marginBottom -- the grid's own
    // `gap` handles spacing in both directions once wrapped, so the two
    // shouldn't stack.
    scoreboardGridItem: { width: '48%', minWidth: 320, marginBottom: 0 },
    cardHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: Spacing.sm },
    cardTitle: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    cardBodyText: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18 },

    weeklyStatsRow: { flexDirection: 'row', alignItems: 'center' },
    weeklyStatBox: { flex: 1, alignItems: 'center' },
    weeklyStatDivider: { width: 1, height: 36, backgroundColor: Colors.border },
    weeklyStatLabel: { fontSize: 10.5, color: Colors.textMuted, fontWeight: '600', marginBottom: 2 },
    weeklyStatVal: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary },
    weeklyStatSub: { fontSize: 10, color: Colors.textMuted, marginTop: 2 },

    factorChipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: Spacing.sm },
    factorChip: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: Colors.bg, borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: Colors.border },
    factorChipOpen: { borderColor: Colors.primary, backgroundColor: Colors.primary + '11' },
    factorDot: { width: 7, height: 7, borderRadius: 4 },
    factorChipText: { fontSize: 10.5, fontWeight: '600', color: Colors.textSecondary },
    chipExplanation: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: Spacing.sm, marginTop: -2, marginBottom: Spacing.sm },
    chipHint: { fontSize: 10, color: Colors.textMuted, fontStyle: 'italic', marginTop: -4, marginBottom: Spacing.sm },

    goalRow: { marginTop: Spacing.sm },
    goalTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
    goalTitle: { flex: 1, fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginRight: Spacing.sm },
    goalBarTrack: { height: 6, borderRadius: 3, backgroundColor: Colors.bg, overflow: 'hidden' },
    goalBarFill: { height: '100%', borderRadius: 3 },
    readinessPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: Radius.pill },
    readinessPillText: { fontSize: 9.5, fontWeight: '800' },
    goalRiskNote: { marginTop: Spacing.md, paddingTop: Spacing.md, borderTopWidth: 1, borderTopColor: Colors.border },
    goalRiskNoteText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },

    attentionRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 8, borderTopWidth: 1, borderTopColor: Colors.border },
    attentionLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 2 },
    attentionText: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18 },

    diagnosisBox: { marginTop: Spacing.sm, paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.border },
    diagnosisText: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18, marginBottom: 4 },
    diagnosisStrong: { fontWeight: '700', color: Colors.textPrimary },
    diagnosisNote: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginTop: 2 },

    resilienceRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 5 },
    resilienceLabel: { fontSize: 12.5, color: Colors.textSecondary },
    resilienceValue: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    resilienceBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 5, borderRadius: Radius.pill, marginTop: Spacing.sm, marginBottom: Spacing.sm },
    resilienceTrendRow: { marginTop: Spacing.sm, paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.border },
    resilienceTrendLabel: { fontSize: 10.5, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 4 },
    resilienceTrendValue: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    resilienceBadgeText: { fontSize: 12, fontWeight: '700' },
    resilienceWhyBtn: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    resilienceWhyBtnText: { fontSize: 11.5, fontWeight: '600', color: Colors.textMuted },
    resilienceWhyBox: { backgroundColor: Colors.bg, borderRadius: Radius.md, padding: Spacing.md, marginTop: 8, gap: 2 },
    resilienceWhyLabel: { fontSize: 10, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginTop: 8 },
    resilienceWhyText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },
    resilienceWhyBullet: { fontSize: 11, color: Colors.textMuted, lineHeight: 16, marginTop: 2 },

    leakRow: { borderLeftWidth: 3, borderRadius: Radius.sm, backgroundColor: Colors.bg, padding: Spacing.sm, marginTop: Spacing.sm },
    leakLabel: { fontSize: 10, fontWeight: '800', color: Colors.textMuted, letterSpacing: 0.5, textTransform: 'uppercase', marginBottom: 2 },
    leakHeadline: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginBottom: 3, lineHeight: 18 },
    leakDetail: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginBottom: 5 },
    leakImpact: { fontSize: 12, fontWeight: '700' },

    linkRow: { paddingVertical: Spacing.sm, marginBottom: Spacing.sm },
    linkText: { fontSize: 12.5, color: Colors.primary, fontWeight: '700' },
});
