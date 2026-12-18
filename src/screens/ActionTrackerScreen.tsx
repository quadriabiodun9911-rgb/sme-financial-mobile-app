import React, { useMemo, useState, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, SafeAreaView, TouchableOpacity, Animated, Easing } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import { performFinancialDiagnosis } from '../utils/financialDiagnosisEngine';
import { generateActionPlan, ActionTactic } from '../utils/actionRecommendationEngine';
import {
  initiateTacticTracking, updateTacticProgress, recordTacticOutcome, measureActualImpact,
  canMeasureOutcome, daysUntilMeasurable, OUTCOME_MEASUREMENT_WINDOW_DAYS,
  calculateProgressMetric, evaluateProgressTracker,
  TacticExecution, TacticOutcome, ProgressTracker,
} from '../utils/outcomeTrackingEngine';
import { syncTacticOutcomeSample, loadTacticOutcomeStats, TacticOutcomeStats } from '../utils/tacticOutcomeStats';
import { mergeShownTacticIds, computeRecommendationConversion } from '../utils/recommendationConversion';
import NextStepLink from '../components/NextStepLink';
import { computeCashRunway } from '../utils/cashRunway';
import { getMonthlyExpenseAverage, latestTransactionDate, formatCurrency } from '../utils/finance';
import { showAlert } from '../utils/webAlert';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { localDateStr } from '../utils/localDate';
import { t, TranslationKey } from '../utils/i18n';

const EXECUTIONS_KEY = 'quad360_tactic_executions_v1';
const OUTCOMES_KEY = 'quad360_tactic_outcomes_v1';
const SHOWN_TACTICS_KEY = 'quad360_tactics_shown_v1';

const PROGRESS_TREND_LABELKEY: Record<'accelerating' | 'on-track' | 'lagging', TranslationKey> = {
  accelerating: 'progressTrendAcceleratingLabel', 'on-track': 'progressTrendOnTrackLabel', lagging: 'progressTrendLaggingLabel',
};
const PROGRESS_TREND_COLOR: Record<'accelerating' | 'on-track' | 'lagging', string> = {
  accelerating: Colors.income, 'on-track': Colors.primary, lagging: Colors.warning,
};
const PROGRESS_TREND_ICON: Record<'accelerating' | 'on-track' | 'lagging', IconName> = {
  accelerating: 'trending-up', 'on-track': 'check-circle', lagging: 'alert-triangle',
};
const DIFFICULTY_LABELKEY: Record<'easy' | 'medium' | 'hard', TranslationKey> = {
  easy: 'difficultyEasyLabel', medium: 'difficultyMediumLabel', hard: 'difficultyHardLabel',
};
const IMPACT_TYPE_LABELKEY: Record<'revenue' | 'expense_reduction' | 'cash_improvement', TranslationKey> = {
  revenue: 'revenueIncreaseLabel', expense_reduction: 'monthlySavingsLabel', cash_improvement: 'cashImprovementLabel',
};

// finance.income/expense/profit are all-time cumulative totals, not a
// recent-activity figure — comparing them before/after a few-week tactic
// would barely move and drown out the real signal. This gives
// measureActualImpact a trailing-window snapshot instead, the same window
// computeCashRunway already uses elsewhere in the app for "recent" figures.
// Uses the SAME constant canMeasureOutcome gates on below -- if this window
// and that gate ever drifted apart, a "current" snapshot taken before the
// gate's wait was up would still overlap the baseline window it's being
// compared against.
function trailingSnapshot(transactions: { type: string; amount: number; date: string; status?: string; principalPortion?: number }[]) {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - OUTCOME_MEASUREMENT_WINDOW_DAYS);
  const cutoffStr = localDateStr(cutoff);
  const recent = transactions.filter(tx => tx.date >= cutoffStr && tx.status !== 'pending' && tx.status !== 'overdue');
  const income = recent.filter(tx => tx.type === 'income').reduce((s, tx) => s + (tx.amount ?? 0), 0);
  // Loan principal excluded so a tactic's measured "actual impact" isn't
  // thrown off by an unrelated loan payment landing inside the window.
  const expense = recent.filter(tx => tx.type === 'expense').reduce((s, tx) => s + (tx.amount ?? 0) - (tx.principalPortion || 0), 0);
  return { income, expense, profit: income - expense };
}

// The success-probability bar in one expanded action's detail panel -- owns
// its own Animated.Value so it grows in when the panel opens, matching the
// motion language used for the equivalent bars elsewhere in the app.
function ProbabilityBar({ pct, color }: { pct: number; color: string }) {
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
    <View style={styles.probabilityBar}>
      <Animated.View style={[styles.probabilityFill, {
        backgroundColor: color,
        width: anim.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
      }]} />
    </View>
  );
}

export default function ActionTrackerScreen() {
  const { transactions, invoices, finance, settings, setCurrentScreen, navigate, loans, inventory, assets, language } = useApp() as ReturnType<typeof useApp>;
  const [activeTab, setActiveTab] = useState<'immediate' | 'shortterm' | 'strategic'>('immediate');
  const [expandedActionId, setExpandedActionId] = useState<string | null>(null);

  // Fetched lazily, one tactic at a time, only for whichever card is
  // currently expanded -- not for every tactic on screen, which would fire
  // a network request per card on every load for a stat most won't even
  // look at. null while loading or when there isn't yet enough real data.
  const [communityStats, setCommunityStats] = useState<TacticOutcomeStats | null>(null);
  useEffect(() => {
    setCommunityStats(null);
    if (!expandedActionId) return;
    let cancelled = false;
    loadTacticOutcomeStats(expandedActionId).then(stats => { if (!cancelled) setCommunityStats(stats); });
    return () => { cancelled = true; };
  }, [expandedActionId]);

  // Actually tracks progress — before this, "Start This Action" just showed
  // an alert and remembered nothing: initiateTacticTracking/
  // updateTacticProgress were imported but never called anywhere, so the
  // Action Tracker never tracked a single action. Now persisted locally so
  // status (planned/in-progress/completed) survives an app reload.
  const [executions, setExecutions] = useState<Record<string, TacticExecution>>({});
  const [executionsLoaded, setExecutionsLoaded] = useState(false);

  // The record of what actually happened after a tactic was marked
  // complete — the "what's worked for this business before" memory. Before
  // this, completing a tactic just flipped a status flag with nothing
  // measuring whether it moved the number it targeted, so the app could
  // never tell a business owner what had actually worked for them.
  const [outcomes, setOutcomes] = useState<TacticOutcome[]>([]);
  const [outcomesLoaded, setOutcomesLoaded] = useState(false);

  // Every distinct tactic id this business has ever had recommended to it,
  // across every visit -- the "shown" half of the shown-vs-acted-on funnel
  // computeRecommendationConversion needs (recommendationConversion.ts).
  // executions/outcomes above only ever contain tactics that WERE acted on;
  // nothing else in the app remembers what was merely recommended.
  const [shownTacticIds, setShownTacticIds] = useState<string[]>([]);
  const [shownTacticIdsLoaded, setShownTacticIdsLoaded] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(EXECUTIONS_KEY)
      .then(raw => { if (raw) setExecutions(JSON.parse(raw)); })
      .catch(() => {})
      .finally(() => setExecutionsLoaded(true));
    AsyncStorage.getItem(OUTCOMES_KEY)
      .then(raw => { if (raw) setOutcomes(JSON.parse(raw)); })
      .catch(() => {})
      .finally(() => setOutcomesLoaded(true));
    AsyncStorage.getItem(SHOWN_TACTICS_KEY)
      .then(raw => { if (raw) setShownTacticIds(JSON.parse(raw)); })
      .catch(() => {})
      .finally(() => setShownTacticIdsLoaded(true));
  }, []);

  useEffect(() => {
    if (!executionsLoaded) return;
    AsyncStorage.setItem(EXECUTIONS_KEY, JSON.stringify(executions)).catch(() => {});
  }, [executions, executionsLoaded]);

  useEffect(() => {
    if (!outcomesLoaded) return;
    AsyncStorage.setItem(OUTCOMES_KEY, JSON.stringify(outcomes)).catch(() => {});
  }, [outcomes, outcomesLoaded]);

  useEffect(() => {
    if (!shownTacticIdsLoaded) return;
    AsyncStorage.setItem(SHOWN_TACTICS_KEY, JSON.stringify(shownTacticIds)).catch(() => {});
  }, [shownTacticIds, shownTacticIdsLoaded]);

  const startTracking = (action: ActionTactic) => {
    const today = localDateStr();
    setExecutions(prev => ({ ...prev, [action.id]: initiateTacticTracking(action, today, trailingSnapshot(transactions), diagnosis.overallHealth) }));
  };

  const advanceTracking = (action: ActionTactic, pct: number) => {
    setExecutions(prev => {
      const existing = prev[action.id] ?? initiateTacticTracking(action, localDateStr(), trailingSnapshot(transactions), diagnosis.overallHealth);
      const updated = updateTacticProgress(existing, `${pct}%`, pct);
      // Marking a tactic "completed" here does NOT measure its outcome --
      // see the measurement effect below for why (the trailing-window
      // baseline/current overlap problem) and when it actually gets measured.
      return { ...prev, [action.id]: updated };
    });
  };

  const succeededOutcomes = outcomes.filter(o => o.succeeded);
  const trackRecord = useMemo(() => [...outcomes].reverse().slice(0, 5), [outcomes]);
  // Same trailing-30-day-paid-expenses runway used everywhere else in the
  // app — this used to divide finance.expense (an all-time cumulative
  // total) by 30, which understated daily burn (and so overstated runway)
  // more the longer a business had been recording transactions.
  const cashRunwayDays = useMemo(() => computeCashRunway(transactions, finance.cashBalance, latestTransactionDate(transactions) ?? new Date()).runwayDays, [transactions, finance.cashBalance]);

  const diagnosis = useMemo(() => {
    return performFinancialDiagnosis(
      transactions,
      invoices,
      finance.cashBalance,
      getMonthlyExpenseAverage(finance.expense, transactions),
      settings.currency,
      loans,
      inventory,
      assets,
      settings.industry
    );
  }, [transactions, invoices, finance, settings, loans, inventory, assets]);

  // Measures a completed tactic's outcome once -- and only once -- enough
  // time has passed since it started for the comparison to mean anything
  // (canMeasureOutcome; see the note on OUTCOME_MEASUREMENT_WINDOW_DAYS in
  // outcomeTrackingEngine.ts). Runs on every visit to this screen rather
  // than at the moment of completion, since that moment is usually too soon.
  // Uses only what was captured on the execution at start time (baseline,
  // expectedImpact, impactType), not the live action plan -- by the time
  // this fires, the tactic that triggered it may no longer be recommended
  // at all (the underlying problem it addressed may already be resolved).
  useEffect(() => {
    if (!executionsLoaded || !outcomesLoaded) return;
    const today = localDateStr();
    const newlyMeasurable = Object.values(executions).filter(
      e => e.baseline && canMeasureOutcome(e, today) && !outcomes.some(o => o.tacticId === e.tacticId)
    );
    if (newlyMeasurable.length === 0) return;

    const current = trailingSnapshot(transactions);
    const newOutcomes = newlyMeasurable.map(execution => {
      const tacticLike = {
        id: execution.tacticId,
        title: execution.tacticTitle,
        expectedImpact: execution.expectedImpact ?? 0,
        impactType: execution.impactType ?? 'cash_improvement' as const,
        category: execution.category ?? 'operations' as const,
      };
      const actualImpact = measureActualImpact(tacticLike, execution.baseline!, current);
      const health = execution.healthAtStart !== undefined
        ? { before: execution.healthAtStart, after: diagnosis.overallHealth }
        : undefined;
      // Same income/expense/profit selection measureActualImpact just used
      // above, re-expressed as a baseline/target/current/trend metric --
      // this is what lets formatOutcomeReport show which specific number
      // moved, not just the net impact figure.
      const metricField = tacticLike.impactType === 'revenue' ? 'income' : tacticLike.impactType === 'expense_reduction' ? 'expense' : 'profit';
      const metric = calculateProgressMetric(tacticLike, current[metricField], execution.baseline![metricField]);
      return recordTacticOutcome(execution, tacticLike, actualImpact, [metric], [], health);
    });
    setOutcomes(prev => [...prev, ...newOutcomes]);
    // Anonymous cross-business sample for each -- feeds the community
    // success-rate stat shown below (see tacticOutcomeStats.ts). Local
    // outcome tracking above is the real record for this business; this is
    // purely additive.
    newOutcomes.forEach(o => syncTacticOutcomeSample(o.tacticId, o.succeeded, o.impactPercentage));
    // transactions/diagnosis deliberately included -- a fresh visit with
    // updated numbers is exactly what should re-check eligibility and
    // trigger measurement once the window has passed.
  }, [executions, executionsLoaded, outcomesLoaded, transactions, diagnosis.overallHealth]);

  // What this business actually did before feeds back into what gets
  // recommended and how urgently — the closing link of the loop.
  const outcomeHistory = useMemo(
    () => outcomes.map(o => ({ tacticId: o.tacticId, succeeded: o.succeeded, impactPercentage: o.impactPercentage, completionDate: o.completionDate })),
    [outcomes]
  );

  const actionPlan = useMemo(() => {
    return generateActionPlan(diagnosis, diagnosis.metrics, settings.currency, outcomeHistory, settings.primaryGoal, transactions);
  }, [diagnosis, settings.currency, outcomeHistory, settings.primaryGoal, transactions]);

  // Records that this render's recommended tactics were actually shown --
  // the only place in the app a tactic id is ever seen before (or without)
  // being acted on, so this is the only place the "shown" set can be built.
  useEffect(() => {
    if (!shownTacticIdsLoaded) return;
    const allTactics = [...actionPlan.immediateActions, ...actionPlan.shortTermActions, ...actionPlan.strategicActions];
    setShownTacticIds(prev => {
      const merged = mergeShownTacticIds(prev, allTactics);
      return merged.length === prev.length ? prev : merged;
    });
  }, [actionPlan, shownTacticIdsLoaded]);

  // Land on whichever tab actually has actions instead of always defaulting
  // to "Immediate" — a warning-but-not-critical account often has zero
  // immediate/crisis actions, so the default view was an empty page even
  // though This Month and Quarter had real actions waiting.
  const hasAutoSelected = React.useRef(false);
  useEffect(() => {
    if (hasAutoSelected.current) return;
    if (actionPlan.immediateActions.length > 0) { hasAutoSelected.current = true; return; }
    if (actionPlan.shortTermActions.length > 0) { setActiveTab('shortterm'); hasAutoSelected.current = true; }
    else if (actionPlan.strategicActions.length > 0) { setActiveTab('strategic'); hasAutoSelected.current = true; }
  }, [actionPlan]);

  const getPriorityColor = (priority: number) => {
    if (priority >= 8) return Colors.expense;
    if (priority >= 6) return Colors.warning;
    return Colors.primary;
  };

  const getDifficultyColor = (difficulty: string) => {
    if (difficulty === 'easy') return Colors.income;
    if (difficulty === 'medium') return Colors.warning;
    return Colors.expense;
  };

  const tabData = {
    immediate: { actions: actionPlan.immediateActions, label: 'Do This Week' },
    shortterm: { actions: actionPlan.shortTermActions, label: 'This Month' },
    strategic: { actions: actionPlan.strategicActions, label: 'This Quarter' },
  };

  // A tactic's `prerequisite` field is just another tactic's internal id
  // (e.g. 'crisis-collections') -- this resolves it to the real tactic
  // (for its title) and which tab it lives under, so the Prerequisite
  // panel can show a human-readable name and jump straight to it instead
  // of printing the raw id as if it were the instruction itself.
  const prereqLookup = useMemo(() => {
    const map = new Map<string, { tactic: ActionTactic; tab: 'immediate' | 'shortterm' | 'strategic' }>();
    (['immediate', 'shortterm', 'strategic'] as const).forEach(tabKey => {
      for (const tactic of tabData[tabKey].actions) map.set(tactic.id, { tactic, tab: tabKey });
    });
    return map;
  }, [actionPlan]);

  const currentTabData = tabData[activeTab];
  const executionList = Object.values(executions);
  const inProgressCount = executionList.filter(e => e.status === 'in-progress').length;
  const completedCount = executionList.filter(e => e.status === 'completed').length;
  const abandonedCount = executionList.filter(e => e.status === 'abandoned').length;
  const conversion = computeRecommendationConversion(shownTacticIds, executionList, outcomes);

  // Overall pace across every tactic ever started here, not scoped to a
  // single goal (tactics aren't tied to one) -- omitting goalTargetDate
  // makes evaluateProgressTracker fall back to its own "50% expected at
  // the midpoint" default, exactly the case this is.
  const progressTracker = useMemo(() => {
    if (executionList.length === 0) return null;
    const earliestStart = executionList.reduce((min, e) => e.startDate < min ? e.startDate : min, executionList[0].startDate);
    const tracker: ProgressTracker = {
      startDate: earliestStart,
      currentDate: localDateStr(),
      executions: executionList,
      outcomes,
      overallProgress: 0,
      progressTrend: 'on-track',
      recommendedAdjustments: [],
      completedTactics: completedCount,
      activeTactics: inProgressCount,
      abandonedTactics: abandonedCount,
    };
    return evaluateProgressTracker(tracker);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [executions, outcomes, completedCount, inProgressCount, abandonedCount]);

  return (
    <SafeAreaView style={styles.safe}>
      <Header />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.pad}>
        {/* Title */}
        <View style={styles.titleRow}>
          <Icon name="zap" size={20} color={Colors.textPrimary} />
          <Text style={styles.title}>{t(language, 'actionTrackerTitle')}</Text>
        </View>
        <Text style={styles.subtitle}>{t(language, 'actionTrackerSubtitle')}</Text>

        {/* Total Impact Banner */}
        <View style={styles.impactBanner}>
          <View style={styles.impactBannerTextRow}>
            <Icon name="dollar-sign" size={13} color={Colors.textSecondary} />
            <Text style={styles.impactBannerText}>
              {actionPlan.immediateActions.length + actionPlan.shortTermActions.length + actionPlan.strategicActions.length} {t(language, 'tacticsIdentifiedAcrossSuffix')}
            </Text>
          </View>
          <Text style={styles.impactBannerValue}>
            +{formatCurrency(actionPlan.estimatedTotalImpact, settings.currency)} {t(language, 'potentialSuffix')}
          </Text>
          {(inProgressCount > 0 || completedCount > 0) && (
            <View style={styles.impactBannerTrackedRow}>
              {completedCount > 0 && (
                <View style={styles.trackedItem}>
                  <Icon name="check-circle" size={11} color={Colors.textSecondary} />
                  <Text style={styles.impactBannerTracked}>{completedCount} {t(language, 'completedSuffix')}</Text>
                </View>
              )}
              {inProgressCount > 0 && (
                <View style={styles.trackedItem}>
                  <View style={styles.progressDot} />
                  <Text style={styles.impactBannerTracked}>{inProgressCount} {t(language, 'inProgressSuffix')}</Text>
                </View>
              )}
            </View>
          )}
        </View>

        {/* Did surfacing a recommendation actually change what the owner
            did -- the product's own success metric (see
            recommendationConversion.ts), distinct from the Track Record
            card below (which only covers tactics that WERE started).
            Shown once at least one recommendation has ever been
            surfaced -- i.e. essentially always once this screen has
            rendered once, but never before that. */}
        {conversion.shown > 0 && (
          <View style={styles.trackRecordCard}>
            <View style={[styles.titleRow, { marginBottom: 3 }]}>
              <Icon name="zap" size={15} color={Colors.textPrimary} />
              <Text style={styles.trackRecordTitle}>{t(language, 'doesThisChangeWhatYouDoTitle')}</Text>
            </View>
            <Text style={styles.trackRecordSub}>
              You've acted on {conversion.actedOn} of {conversion.shown} recommendation{conversion.shown === 1 ? '' : 's'} we've surfaced
              {conversion.conversionRate !== null ? ` (${Math.round(conversion.conversionRate * 100)}%)` : ''}.
            </Text>
          </View>
        )}

        {/* Overall Progress — the pace of everything started here, not one
            tactic. Shown once at least one tactic has ever been started
            (planned tactics with no execution yet have nothing to pace). */}
        {progressTracker && (
          <View style={styles.trackRecordCard}>
            <View style={[styles.titleRow, { marginBottom: 3 }]}>
              <Icon name="activity" size={15} color={Colors.textPrimary} />
              <Text style={styles.trackRecordTitle}>{t(language, 'overallProgressTitle')}</Text>
            </View>
            <View style={styles.progressHeaderRow}>
              <Text style={styles.progressPct}>{progressTracker.overallProgress}%</Text>
              <View style={[styles.trendBadge, { backgroundColor: PROGRESS_TREND_COLOR[progressTracker.progressTrend] + '22' }]}>
                <Icon name={PROGRESS_TREND_ICON[progressTracker.progressTrend]} size={12} color={PROGRESS_TREND_COLOR[progressTracker.progressTrend]} />
                <Text style={[styles.trendBadgeText, { color: PROGRESS_TREND_COLOR[progressTracker.progressTrend] }]}>
                  {t(language, PROGRESS_TREND_LABELKEY[progressTracker.progressTrend])}
                </Text>
              </View>
            </View>
            <Text style={styles.trackRecordSub}>
              {progressTracker.completedTactics} {t(language, 'completedSuffix')} · {progressTracker.activeTactics} {t(language, 'inProgressSuffix')}
              {progressTracker.abandonedTactics > 0 ? ` · ${progressTracker.abandonedTactics} ${t(language, 'abandonedSuffix')}` : ''}
            </Text>
            {progressTracker.recommendedAdjustments.slice(0, 2).map((rec, i) => (
              // The trend badge above already carries the icon for this --
              // strip the engine's own leading emoji so it isn't repeated.
              <Text key={i} style={styles.progressRecommendation}>{rec.replace(/^[^\w]+\s*/u, '')}</Text>
            ))}
          </View>
        )}

        {/* Track Record — what's actually worked for this business before,
            not just what's planned. Empty until at least one tactic has
            been carried through to completion and measured. */}
        {trackRecord.length > 0 && (
          <View style={styles.trackRecordCard}>
            <View style={[styles.titleRow, { marginBottom: 3 }]}>
              <Icon name="trending-up" size={15} color={Colors.textPrimary} />
              <Text style={styles.trackRecordTitle}>{t(language, 'whatsWorkedForYouBeforeTitle')}</Text>
            </View>
            <Text style={styles.trackRecordSub}>
              {succeededOutcomes.length} of {outcomes.length} completed tactic{outcomes.length === 1 ? '' : 's'} hit at least 60% of its target impact.
            </Text>
            {trackRecord.map((o, i) => (
              <View key={o.tacticId + i} style={styles.trackRecordRow}>
                <View style={{ marginRight: 8, marginTop: 1 }}>
                  <Icon name={o.succeeded ? 'check-circle' : 'alert-triangle'} size={16} color={o.succeeded ? Colors.income : Colors.warning} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.trackRecordTacticTitle}>{o.tacticTitle}</Text>
                  <Text style={styles.trackRecordDetail}>
                    {o.succeeded
                      ? `Delivered ${formatCurrency(o.actualImpact, settings.currency)} — worth doing again.`
                      : o.expectedImpact > 0
                        ? `Delivered ${formatCurrency(o.actualImpact, settings.currency)} of a ${formatCurrency(o.expectedImpact, settings.currency)} target.`
                        : `Not enough of a baseline yet to measure this one reliably.`}
                  </Text>
                  {o.healthDelta !== undefined && (
                    <Text style={[styles.trackRecordHealth, { color: o.healthDelta >= 0 ? Colors.income : Colors.expense }]}>
                      {t(language, 'businessHealthColonLabel')} {o.healthBefore} → {o.healthAfter} ({o.healthDelta >= 0 ? '+' : ''}{o.healthDelta})
                    </Text>
                  )}
                </View>
              </View>
            ))}
            <NextStepLink text={t(language, 'seeReflectedInBusinessHealthScoreLink')} onPress={() => setCurrentScreen('scoreboard')} />
          </View>
        )}

        {/* Tab Navigation */}
        <View style={styles.tabContainer}>
          <TouchableOpacity
            style={[styles.tab, activeTab === 'immediate' && styles.tabActive]}
            onPress={() => setActiveTab('immediate')}
          >
            <View style={styles.tabLabelRow}>
              <Icon name="alert-circle" size={11} color={activeTab === 'immediate' ? '#fff' : Colors.textSecondary} />
              <Text style={[styles.tabLabel, activeTab === 'immediate' && styles.tabLabelActive]}>
                {t(language, 'immediateTabLabel')}
              </Text>
            </View>
            <Text style={[styles.tabCount, activeTab === 'immediate' && styles.tabCountActive]}>
              {tabData.immediate.actions.length}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tab, activeTab === 'shortterm' && styles.tabActive]}
            onPress={() => setActiveTab('shortterm')}
          >
            <View style={styles.tabLabelRow}>
              <Icon name="calendar" size={11} color={activeTab === 'shortterm' ? '#fff' : Colors.textSecondary} />
              <Text style={[styles.tabLabel, activeTab === 'shortterm' && styles.tabLabelActive]}>
                {t(language, 'thisMonthLabel')}
              </Text>
            </View>
            <Text style={[styles.tabCount, activeTab === 'shortterm' && styles.tabCountActive]}>
              {tabData.shortterm.actions.length}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tab, activeTab === 'strategic' && styles.tabActive]}
            onPress={() => setActiveTab('strategic')}
          >
            <View style={styles.tabLabelRow}>
              <Icon name="target" size={11} color={activeTab === 'strategic' ? '#fff' : Colors.textSecondary} />
              <Text style={[styles.tabLabel, activeTab === 'strategic' && styles.tabLabelActive]}>
                {t(language, 'quarterTabLabel')}
              </Text>
            </View>
            <Text style={[styles.tabCount, activeTab === 'strategic' && styles.tabCountActive]}>
              {tabData.strategic.actions.length}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Actions List */}
        <View style={styles.actionsList}>
          {currentTabData.actions.length > 0 ? (
            currentTabData.actions.map((action, idx) => (
              <TouchableOpacity
                key={idx}
                style={[
                  styles.actionItem,
                  expandedActionId === action.id && styles.actionItemExpanded,
                ]}
                onPress={() =>
                  setExpandedActionId(expandedActionId === action.id ? null : action.id)
                }
                activeOpacity={0.7}
              >
                {/* Collapsed View */}
                <View style={styles.actionItemHeader}>
                  <View style={styles.actionItemLeft}>
                    <View style={[styles.priorityDot, { backgroundColor: getPriorityColor(action.priority) }]} />
                    <View style={styles.actionItemTitleContainer}>
                      <Text style={styles.actionItemTitle}>{action.title}</Text>
                      <View style={styles.actionItemMeta}>
                        <View style={[styles.difficultyBadge, { backgroundColor: getDifficultyColor(action.difficulty) + '22', borderColor: getDifficultyColor(action.difficulty) }]}>
                          <Text style={[styles.difficultyText, { color: getDifficultyColor(action.difficulty) }]}>
                            {t(language, DIFFICULTY_LABELKEY[action.difficulty])}
                          </Text>
                        </View>
                        <Text style={styles.timeframeText}>{action.timelineWeeks} {t(language, 'weeksSuffix')}</Text>
                        {executions[action.id] && (
                          <View style={[styles.statusBadge, { backgroundColor: (executions[action.id].status === 'completed' ? Colors.income : Colors.primary) + '22' }]}>
                            <View style={styles.statusBadgeRow}>
                              <Icon
                                name={executions[action.id].status === 'completed' ? 'check-circle' : 'circle'}
                                size={9}
                                color={executions[action.id].status === 'completed' ? Colors.income : Colors.primary}
                              />
                              <Text style={[styles.statusBadgeText, { color: executions[action.id].status === 'completed' ? Colors.income : Colors.primary }]}>
                                {executions[action.id].status === 'completed' ? t(language, 'completedStatusBadgeLabel') : `${executions[action.id].progressPercentage}${t(language, 'pctInProgressSuffix')}`}
                              </Text>
                            </View>
                          </View>
                        )}
                      </View>
                    </View>
                  </View>
                  <View style={{ marginTop: 4 }}>
                    <Icon name={expandedActionId === action.id ? 'chevron-down' : 'chevron-right'} size={14} color={Colors.textMuted} />
                  </View>
                </View>

                {/* Expanded View */}
                {expandedActionId === action.id && (
                  <View style={styles.actionItemDetails}>
                    <View style={styles.detailSection}>
                      <Text style={styles.detailLabel}>{t(language, 'descriptionFieldLabel')}</Text>
                      <Text style={styles.detailText}>{action.description}</Text>
                    </View>

                    <View style={styles.detailSection}>
                      <Text style={styles.detailLabel}>{t(language, 'expectedImpactLabel')}</Text>
                      <Text style={[styles.detailValue, { color: action.impactType === 'revenue' ? Colors.income : Colors.expense }]}>
                        +{formatCurrency(action.expectedImpact, settings.currency)}
                      </Text>
                      <Text style={styles.detailSubtext}>
                        {t(language, IMPACT_TYPE_LABELKEY[action.impactType])}
                      </Text>
                    </View>

                    <View style={styles.detailSection}>
                      <Text style={styles.detailLabel}>{t(language, 'rationaleLabel')}</Text>
                      <Text style={styles.detailText}>{action.rationale}</Text>
                    </View>

                    {action.pastAttempt && (
                      <View style={[styles.detailSection, { backgroundColor: (action.pastAttempt.succeeded ? Colors.income : Colors.warning) + '12', borderLeftWidth: 3, borderLeftColor: action.pastAttempt.succeeded ? Colors.income : Colors.warning }]}>
                        <View style={styles.detailLabelRow}>
                          <Icon name={action.pastAttempt.succeeded ? 'check-circle' : 'alert-triangle'} size={11} color={action.pastAttempt.succeeded ? Colors.income : Colors.warning} />
                          <Text style={[styles.detailLabel, { color: action.pastAttempt.succeeded ? Colors.income : Colors.warning }]}>
                            {t(language, 'youTriedThisBeforeLabel')}
                          </Text>
                        </View>
                        <Text style={styles.detailText}>
                          {action.pastAttempt.succeeded
                            ? `It worked — hit ${action.pastAttempt.impactPercentage.toFixed(0)}% of target on ${action.pastAttempt.completionDate}. Bumped up in priority.`
                            : `It underperformed — only ${Math.max(0, action.pastAttempt.impactPercentage).toFixed(0)}% of target on ${action.pastAttempt.completionDate}. Lowered in priority; consider a different approach this time.`}
                        </Text>
                      </View>
                    )}

                    <View style={styles.detailSection}>
                      <Text style={styles.detailLabel}>{t(language, 'stepsLabel')} ({action.steps.length})</Text>
                      {action.steps.map((step, stepIdx) => (
                        <View key={stepIdx} style={styles.stepItem}>
                          <Text style={styles.stepNumber}>{stepIdx + 1}.</Text>
                          <Text style={styles.stepText}>{step}</Text>
                        </View>
                      ))}
                    </View>

                    <View style={styles.detailSection}>
                      <Text style={styles.detailLabel}>{t(language, 'successProbabilityLabel')}</Text>
                      <ProbabilityBar
                        pct={action.successProbability * 100}
                        color={action.successProbability > 0.7 ? Colors.income : action.successProbability > 0.4 ? Colors.warning : Colors.expense}
                      />
                      <Text style={styles.probabilityText}>
                        {(action.successProbability * 100).toFixed(0)}{t(language, 'pctLikelyToSucceedSuffix')}
                      </Text>
                      {communityStats && expandedActionId === action.id && (
                        <Text style={styles.communityStatText}>
                          Businesses that tried this typically achieved {communityStats.avgImpactPct.toFixed(0)}% of target
                          ({communityStats.successRatePct.toFixed(0)}% succeeded, based on {communityStats.sampleCount} results)
                        </Text>
                      )}
                    </View>

                    {action.blockers && action.blockers.length > 0 && (
                      <View style={[styles.detailSection, { backgroundColor: Colors.expense + '12', borderLeftWidth: 3, borderLeftColor: Colors.expense }]}>
                        <View style={styles.detailLabelRow}>
                          <Icon name="alert-triangle" size={11} color={Colors.expense} />
                          <Text style={[styles.detailLabel, { color: Colors.expense }]}>{t(language, 'potentialBlockersLabel')}</Text>
                        </View>
                        {action.blockers.map((blocker, idx) => (
                          <Text key={idx} style={styles.blockerText}>• {blocker}</Text>
                        ))}
                      </View>
                    )}

                    {action.prerequisite && (() => {
                      const prereq = prereqLookup.get(action.prerequisite);
                      return (
                        <View style={[styles.detailSection, { backgroundColor: Colors.primary + '12', borderLeftWidth: 3, borderLeftColor: Colors.primary }]}>
                          <View style={styles.detailLabelRow}>
                            <Icon name="link" size={11} color={Colors.primary} />
                            <Text style={[styles.detailLabel, { color: Colors.primary }]}>{t(language, 'prerequisiteLabel')}</Text>
                          </View>
                          <Text style={styles.detailText}>{t(language, 'completeThisFirstPrefix')} {prereq?.tactic.title || action.prerequisite}</Text>
                          {prereq && (
                            <NextStepLink
                              text={`${t(language, 'goToQuotedPrefix')} "${prereq.tactic.title}"`}
                              onPress={() => { setActiveTab(prereq.tab); setExpandedActionId(prereq.tactic.id); }}
                            />
                          )}
                        </View>
                      );
                    })()}

                    {action.screen && (
                      <NextStepLink
                        text={action.actionLabel || t(language, 'goDoThisBtn')}
                        emphasis="button"
                        onPress={() => navigate(action.screen!, { ...action.screenParams, focusTask: action.title })}
                      />
                    )}

                    {!executions[action.id] ? (
                      <TouchableOpacity
                        style={styles.startButton}
                        onPress={() => {
                          startTracking(action);
                          const steps = action.steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
                          showAlert(action.title, steps || 'No steps listed for this action.');
                        }}
                      >
                        <View style={styles.btnIconRow}>
                          <Icon name="play" size={12} color="#fff" />
                          <Text style={styles.startButtonText}>{t(language, 'startThisActionBtn')}</Text>
                        </View>
                      </TouchableOpacity>
                    ) : executions[action.id].status !== 'completed' ? (
                      <View style={styles.trackRow}>
                        <TouchableOpacity style={styles.trackBtn} onPress={() => advanceTracking(action, 50)}>
                          <Text style={styles.trackBtnText}>{t(language, 'halfwayThereBtn')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.trackBtn, styles.trackBtnComplete]} onPress={() => advanceTracking(action, 100)}>
                          <View style={styles.btnIconRow}>
                            <Icon name="check" size={12} color="#fff" />
                            <Text style={[styles.trackBtnText, { color: '#fff' }]}>{t(language, 'markCompleteBtn')}</Text>
                          </View>
                        </TouchableOpacity>
                      </View>
                    ) : outcomes.some(o => o.tacticId === action.id) ? (
                      <View style={styles.completedBanner}>
                        <View style={styles.btnIconRow}>
                          <Icon name="check-circle" size={13} color={Colors.income} />
                          <Text style={styles.completedBannerText}>{t(language, 'completedImpactMeasuredText')}</Text>
                        </View>
                      </View>
                    ) : (
                      <View style={styles.completedBanner}>
                        <View style={styles.btnIconRow}>
                          <Icon name="clock" size={13} color={Colors.income} />
                          <Text style={styles.completedBannerText}>
                            {`Completed — measuring real impact in ${daysUntilMeasurable(executions[action.id])} day${daysUntilMeasurable(executions[action.id]) === 1 ? '' : 's'} (needs a full ${OUTCOME_MEASUREMENT_WINDOW_DAYS}-day window to compare against).`}
                          </Text>
                        </View>
                      </View>
                    )}
                  </View>
                )}
              </TouchableOpacity>
            ))
          ) : (
            <View style={styles.emptyState}>
              <Text style={styles.emptyStateText}>{t(language, 'noActionsInThisTimeframeText')}</Text>
              <Text style={styles.emptyStateSubtext}>{t(language, 'checkAnotherPeriodText')}</Text>
            </View>
          )}
        </View>

        {/* Key Metrics to Track */}
        <View style={styles.section}>
          <View style={[styles.titleRow, { marginBottom: Spacing.md }]}>
            <Icon name="bar-chart-2" size={14} color={Colors.textPrimary} />
            <Text style={styles.sectionTitle}>{t(language, 'keyMetricsToMonitorTitle')}</Text>
          </View>
          <View style={styles.metricsToTrack}>
            <View style={styles.metricToTrackBox}>
              <View style={styles.metricToTrackIconWrap}>
                <Icon name="dollar-sign" size={22} color={Colors.textMuted} />
              </View>
              <Text style={styles.metricToTrackName}>{t(language, 'cashPositionLabel')}</Text>
              <Text style={styles.metricToTrackValue}>{formatCurrency(finance.cashBalance, settings.currency)}</Text>
            </View>
            <View style={styles.metricToTrackBox}>
              <View style={styles.metricToTrackIconWrap}>
                <Icon name="trending-up" size={22} color={Colors.textMuted} />
              </View>
              <Text style={styles.metricToTrackName}>{t(language, 'runwayLabel')}</Text>
              <Text style={styles.metricToTrackValue}>{Number.isFinite(cashRunwayDays) ? cashRunwayDays : '∞'} {t(language, 'daysSuffix')}</Text>
            </View>
            <View style={styles.metricToTrackBox}>
              <View style={styles.metricToTrackIconWrap}>
                <Icon name="bar-chart-2" size={22} color={Colors.textMuted} />
              </View>
              <Text style={styles.metricToTrackName}>{t(language, 'statProfit')}</Text>
              <Text style={[styles.metricToTrackValue, { color: finance.profit > 0 ? Colors.income : Colors.expense }]}>
                {formatCurrency(finance.profit, settings.currency)}
              </Text>
            </View>
          </View>
          <NextStepLink text={t(language, 'seeNumbersProjectedForwardLink')} onPress={() => setCurrentScreen('cashflow')} />
        </View>
      </ScrollView>
      <FooterNav />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.bg },
  scroll: { flex: 1 },
  pad: { padding: Spacing.lg, paddingBottom: 100 },
  title: { fontSize: 24, fontWeight: '700', color: Colors.textPrimary },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.xs },
  subtitle: { fontSize: 13, color: Colors.textMuted, marginBottom: Spacing.lg },

  impactBanner: {
    backgroundColor: Colors.primary + '15',
    borderRadius: Radius.md,
    padding: 14,
    marginBottom: Spacing.xl,
    borderLeftWidth: 3,
    borderLeftColor: Colors.primary,
    borderWidth: 1,
    borderColor: Colors.border,
    ...Shadow.sm,
  },
  impactBannerTextRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.xs, marginBottom: Spacing.xs },
  impactBannerText: { flex: 1, fontSize: 12, color: Colors.textSecondary },
  impactBannerValue: { fontSize: 18, fontWeight: '800', color: Colors.primary },
  impactBannerTrackedRow: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.sm },
  trackedItem: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  progressDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: Colors.primary },
  impactBannerTracked: { fontSize: 11, color: Colors.textSecondary, fontWeight: '600' },

  progressHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 4 },
  progressPct: { fontSize: 24, fontWeight: '800', color: Colors.textPrimary },
  trendBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.pill },
  trendBadgeText: { fontSize: 11, fontWeight: '700' },
  progressRecommendation: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginTop: 4 },

  trackRecordCard: {
    backgroundColor: Colors.surface,
    borderRadius: Radius.md,
    padding: 14,
    marginBottom: Spacing.xl,
    borderWidth: 1,
    borderColor: Colors.border,
    ...Shadow.sm,
  },
  trackRecordTitle: { fontSize: 14.5, fontWeight: '700', color: Colors.textPrimary },
  trackRecordSub: { fontSize: 12, color: Colors.textSecondary, marginBottom: 10 },
  trackRecordRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 6, borderTopWidth: 1, borderTopColor: Colors.border },
  trackRecordTacticTitle: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
  trackRecordDetail: { fontSize: 12, color: Colors.textSecondary, marginTop: 2, lineHeight: 16 },
  trackRecordHealth: { fontSize: 11, fontWeight: '700', marginTop: 3 },

  tabContainer: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.lg },
  tab: { flex: 1, paddingVertical: 10, paddingHorizontal: Spacing.md, borderRadius: 10, backgroundColor: Colors.surface, alignItems: 'center', borderWidth: 1, borderColor: Colors.border },
  tabActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
  tabLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  tabLabel: { fontSize: 11, fontWeight: '600', color: Colors.textSecondary },
  tabLabelActive: { color: '#fff' },
  tabCount: { fontSize: 16, fontWeight: '800', color: Colors.textPrimary, marginTop: 2 },
  tabCountActive: { color: '#fff' },

  actionsList: { marginBottom: Spacing.xxl },
  actionItem: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: 10, borderLeftWidth: 3, borderLeftColor: Colors.primary, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
  actionItemExpanded: { borderLeftColor: Colors.primary },
  actionItemHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  actionItemLeft: { flex: 1, flexDirection: 'row', gap: 10 },
  priorityDot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  actionItemTitleContainer: { flex: 1 },
  actionItemTitle: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginBottom: 6 },
  actionItemMeta: { flexDirection: 'row', gap: Spacing.sm, alignItems: 'center' },
  difficultyBadge: { paddingHorizontal: Spacing.sm, paddingVertical: 3, borderRadius: Radius.pill, borderWidth: 1 },
  difficultyText: { fontSize: 9, fontWeight: '700' },
  timeframeText: { fontSize: 10, color: Colors.textMuted },

  actionItemDetails: { marginTop: Spacing.md, paddingTop: Spacing.md, borderTopWidth: 1, borderTopColor: Colors.border, gap: Spacing.md },
  detailSection: { gap: 4 },
  detailLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  detailLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase' },
  detailText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 18 },
  detailValue: { fontSize: 18, fontWeight: '800' },
  detailSubtext: { fontSize: 10, color: Colors.textMuted },
  stepItem: { flexDirection: 'row', paddingVertical: 6, gap: Spacing.sm },
  stepNumber: { fontSize: 11, fontWeight: '700', color: Colors.primary, minWidth: 20 },
  stepText: { fontSize: 12, color: Colors.textSecondary, flex: 1, lineHeight: 17 },
  probabilityBar: { height: 6, backgroundColor: Colors.bg, borderRadius: 3, overflow: 'hidden', marginVertical: 4 },
  probabilityFill: { height: '100%' },
  probabilityText: { fontSize: 10, color: Colors.textMuted },
  communityStatText: { fontSize: 10, color: Colors.textSecondary, marginTop: 6, fontStyle: 'italic' },
  blockerText: { fontSize: 11, color: Colors.expense, marginVertical: 3 },
  startButton: { backgroundColor: Colors.income, borderRadius: 10, paddingVertical: Spacing.md, alignItems: 'center', marginTop: 4 },
  startButtonText: { fontSize: 13, fontWeight: '700', color: '#fff' },
  btnIconRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  statusBadge: { paddingHorizontal: Spacing.sm, paddingVertical: 3, borderRadius: Radius.pill },
  statusBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  statusBadgeText: { fontSize: 10, fontWeight: '700' },
  trackRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: 4 },
  trackBtn: { flex: 1, borderRadius: 10, paddingVertical: Spacing.md, alignItems: 'center', borderWidth: 1, borderColor: Colors.primary },
  trackBtnComplete: { backgroundColor: Colors.income, borderColor: Colors.income },
  trackBtnText: { fontSize: 12, fontWeight: '700', color: Colors.primary },
  completedBanner: { backgroundColor: Colors.income + '18', borderRadius: 10, paddingVertical: Spacing.md, alignItems: 'center', marginTop: 4 },
  completedBannerText: { fontSize: 13, fontWeight: '700', color: Colors.income },

  emptyState: { alignItems: 'center', paddingVertical: 40 },
  emptyStateText: { fontSize: 14, fontWeight: '700', color: Colors.textMuted },
  emptyStateSubtext: { fontSize: 12, color: Colors.textMuted, marginTop: 4 },

  section: { marginBottom: Spacing.xl },
  sectionTitle: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
  metricsToTrack: { flexDirection: 'row', gap: 10 },
  metricToTrackBox: { flex: 1, backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.md, alignItems: 'center', borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
  metricToTrackIconWrap: { marginBottom: 6 },
  metricToTrackName: { fontSize: 10, color: Colors.textMuted, fontWeight: '600', marginBottom: 4 },
  metricToTrackValue: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
});
