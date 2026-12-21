import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
    SafeAreaView, ScrollView, View, Text, TextInput,
    TouchableOpacity, Modal, StyleSheet, Platform, useWindowDimensions,
    Animated, Easing,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { t, TranslationKey } from '../utils/i18n';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import DateInput from '../components/DateInput';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { GoalType, FinancialGoal, Transaction } from '../types';
import { generateStrategy, goalDefaults, buildNewGoal, computeGoalCheckpoints, GoalCheckpoint, daysUntilDeadline } from '../utils/goals';
import NextStepLink from '../components/NextStepLink';
import { calculateGoalBridge, mapSavedGoalToBridge } from '../utils/goalBridgeEngine';
import { performFinancialDiagnosis } from '../utils/financialDiagnosisEngine';
import { generateActionPlan } from '../utils/actionRecommendationEngine';
import { suggestSolution, ImpactSource } from '../utils/impactChain';
import { getMonthlyExpenseAverage, computeCashFlowForecast, computeRevenueForecast, latestTransactionDate, formatCurrency } from '../utils/finance';
import { showAlert, confirmAction } from '../utils/webAlert';
import { computeRiskRadar } from '../utils/riskRadar';
import { assessGoalRisk, GoalRiskSeverity } from '../utils/goalRiskLinkage';
import { computeExternalFactorsPanel } from '../utils/externalFactorsPanel';
import { buildInventoryGoalSignal } from '../utils/inventoryIntelligence';
import { computeGoalBudgetAlignment, computeGoalForecastAlignment, computeRevenueMarginForecastAlignment } from '../utils/goalAlignment';
import { computeGoalForecastGap } from '../utils/goalForecastGap';
import { localDateStr } from '../utils/localDate';
import { generateId } from '../utils/uuid';
import { canDeleteRecords } from '../utils/rolePermissions';
import { auditEvents } from '../utils/auditLog';
import { isOverdueIncomeTransaction } from '../utils/overdueTransactions';

// Maps each goal type to the closest matching solution category — a
// revenue/margin goal is fundamentally a pricing/growth problem, a cost or
// cash-reserve goal is a budget problem.
const GOAL_TYPE_SOLUTION: Record<GoalType, ImpactSource> = {
    revenue_growth: 'pricing',
    margin_improvement: 'pricing',
    cost_reduction: 'budget',
    cash_reserve: 'budget',
    reduce_overdue_ar: 'expense',
    customer_concentration: 'expense',
    supplier_concentration: 'expense',
    customer_frequency: 'expense',
    custom: 'expense',
};

const GOAL_TYPES: { type: GoalType; labelKey: TranslationKey; icon: IconName; descriptionKey: TranslationKey }[] = [
    { type: 'revenue_growth', labelKey: 'goalTypeRevenueGrowthLabel', icon: 'trending-up', descriptionKey: 'goalTypeRevenueGrowthDesc' },
    { type: 'margin_improvement', labelKey: 'goalTypeMarginImprovementLabel', icon: 'percent', descriptionKey: 'goalTypeMarginImprovementDesc' },
    { type: 'cost_reduction', labelKey: 'goalTypeCostReductionLabel', icon: 'scissors', descriptionKey: 'goalTypeCostReductionDesc' },
    { type: 'cash_reserve', labelKey: 'goalTypeCashReserveLabel', icon: 'save', descriptionKey: 'goalTypeCashReserveDesc' },
    { type: 'reduce_overdue_ar', labelKey: 'goalTypeReduceOverdueArLabel', icon: 'clipboard', descriptionKey: 'goalTypeReduceOverdueArDesc' },
    { type: 'customer_concentration', labelKey: 'goalTypeCustomerConcentrationLabel', icon: 'users', descriptionKey: 'goalTypeCustomerConcentrationDesc' },
    { type: 'supplier_concentration', labelKey: 'goalTypeSupplierConcentrationLabel', icon: 'truck', descriptionKey: 'goalTypeSupplierConcentrationDesc' },
    { type: 'customer_frequency', labelKey: 'goalTypeCustomerFrequencyLabel', icon: 'users', descriptionKey: 'goalTypeCustomerFrequencyDesc' },
    { type: 'custom', labelKey: 'goalTypeCustomLabel', icon: 'target', descriptionKey: 'goalTypeCustomDesc' },
];

const STATUS_COLORS: Record<FinancialGoal['status'], string> = {
    achieved: Colors.income,
    on_track: Colors.income,
    at_risk: Colors.warning,
    off_track: Colors.expense,
};

const STATUS_LABEL_KEY: Record<FinancialGoal['status'], TranslationKey> = {
    achieved: 'goalStatusAchievedLabel',
    on_track: 'onTrack',
    at_risk: 'atRisk',
    off_track: 'offTrack',
};

const PRIORITY_COLORS = { high: Colors.expense, medium: Colors.warning, low: Colors.textMuted };
const PRIORITY_LABEL_KEY: Record<'high' | 'medium' | 'low', TranslationKey> = {
    high: 'goalPriorityHighLabel', medium: 'goalPriorityMediumLabel', low: 'goalPriorityLowLabel',
};

const FEASIBILITY_COLORS: Record<string, string> = { easy: Colors.income, medium: Colors.warning, difficult: Colors.expense };
const FEASIBILITY_LABEL_KEY: Record<string, TranslationKey> = {
    easy: 'goalFeasibilityEasyLabel', medium: 'goalFeasibilityMediumLabel', difficult: 'goalFeasibilityDifficultLabel',
};

const READINESS_BAND_COLORS: Record<string, string> = { Strong: Colors.income, Moderate: Colors.warning, Weak: Colors.expense };
const READINESS_BAND_LABEL_KEY: Record<string, TranslationKey> = {
    Strong: 'goalReadinessStrongLabel', Moderate: 'goalReadinessModerateLabel', Weak: 'goalReadinessWeakLabel',
};

const RISK_SEVERITY_COLORS: Record<GoalRiskSeverity, string> = { high: Colors.expense, medium: Colors.warning, low: Colors.textMuted };
const RISK_SEVERITY_LABEL_KEY: Record<GoalRiskSeverity, TranslationKey> = {
    high: 'goalRiskHighLabel', medium: 'goalRiskMediumLabel', low: 'goalRiskLowLabel',
};

const ALIGNMENT_STATUS_COLORS: Record<string, string> = { aligned: Colors.income, budget_too_high: Colors.expense, no_active_budget: Colors.warning };
const ALIGNMENT_STATUS_LABEL_KEY: Record<string, TranslationKey> = {
    aligned: 'goalAlignedLabel', budget_too_high: 'goalNotAlignedLabel', no_active_budget: 'goalNoBudgetSetLabel',
};

const APPROACH_LABEL_KEY: Record<'revenue-focused' | 'expense-focused' | 'hybrid', TranslationKey> = {
    'revenue-focused': 'goalApproachRevenueFocusedLabel',
    'expense-focused': 'goalApproachExpenseFocusedLabel',
    hybrid: 'goalApproachHybridLabel',
};
const APPROACH_ICON: Record<'revenue-focused' | 'expense-focused' | 'hybrid', IconName> = {
    'revenue-focused': 'trending-up',
    'expense-focused': 'dollar-sign',
    hybrid: 'shuffle',
};

export default function GoalsScreen() {
    const { goals, addGoal, deleteGoal, updateGoal, finance, transactions, invoices, settings, navParams, navigate, setCurrentScreen, loans, inventory, budgets, assets, userRole, isDemoMode, language } = useApp() as ReturnType<typeof useApp>;
    const canDelete = canDeleteRecords(userRole);
    // Reentrancy guard for Create/Save-changes -- a fast double-tap before
    // the modal closes would otherwise call addGoal/updateGoal twice with
    // the same form snapshot, same pattern as savingBillRef in
    // BillsScreen.tsx. Reset only on the corresponding modal-open action,
    // never inside the handler itself.
    const savingGoalRef = useRef(false);
    const { currency } = settings;

    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom
    // sheets so they don't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    const [addModalOpen, setAddModalOpen] = useState(false);
    const [editGoal, setEditGoal]         = useState<FinancialGoal | null>(null);
    // "Custom" goals have no formula to compute currentValue from (see
    // goals.ts's own computeGoalCurrent -- 'custom' just echoes back
    // whatever's stored), so this is the only way a custom goal's progress
    // ever actually moves. Every other goal type recomputes live from
    // transactions on every read and has no need for this.
    const [progressGoal, setProgressGoal] = useState<FinancialGoal | null>(null);
    const [progressValue, setProgressValue] = useState('');
    // Plan modal — merges what used to be two separate destinations (a
    // "View Strategy" modal here, and a full navigate-away to GoalBridgeScreen)
    // into one modal with two tabs, since both answered the same underlying
    // question ("what do I do about this goal?") with overlapping content.
    const [planGoalId, setPlanGoalId] = useState<string | null>(null);
    const [planTab, setPlanTab] = useState<'bridge' | 'strategy' | 'risks' | 'alignment'>('bridge');
    const [selectedType, setSelectedType] = useState<GoalType | null>(null);

    // Form state for new/edit goal
    const [form, setForm] = useState({
        title: '',
        description: '',
        targetValue: '',
        deadline: '',
        percentTarget: '',
    });

    const PCT_TYPES: GoalType[] = ['revenue_growth', 'cost_reduction', 'margin_improvement'];

    // Drives the Add Goal form's "Target Value (...)" label so it names this
    // type's real unit instead of assuming currency for every type except
    // margin_improvement -- that assumption was wrong for customer_concentration
    // and supplier_concentration (both '%', like margin_improvement) and for
    // customer_frequency ('orders/customer/mo'), which showed a currency
    // symbol next to a field whose actual values are a percentage or a small
    // orders-per-month count. goalDefaults' own `unit` is the single source
    // of truth GoalCard and the Goal Bridge plan already key off of.
    const selectedTypeUnit = useMemo(
        () => selectedType ? goalDefaults(selectedType, finance, settings, transactions, loans).unit ?? currency : currency,
        [selectedType, finance, settings, transactions, loans, currency]
    );

    const planGoal = useMemo(
        () => goals.find(g => g.id === planGoalId) ?? null,
        [goals, planGoalId]
    );

    // The one performFinancialDiagnosis call this screen needs, shared by
    // both feasibilityByGoalId (every goal card's preview) and planDiagnosis
    // (the plan modal) below -- they used to run it independently, redoing
    // the same scan whenever the modal was open. Gated the same way both
    // callers were already gated (goal-card preview needs 5+ transactions
    // and at least one goal; the plan modal just needs to be open), so this
    // stays exactly as lazy as before -- an empty/thin-data screen still
    // never runs it.
    const shouldComputeGoalDiagnosis = !!planGoal || (transactions.length >= 5 && goals.length > 0);
    const goalDiagnosis = useMemo(() => {
        if (!shouldComputeGoalDiagnosis) return null;
        return performFinancialDiagnosis(transactions, invoices, finance.cashBalance, getMonthlyExpenseAverage(finance.expense, transactions), settings.currency, loans, inventory, assets, settings.industry);
    }, [shouldComputeGoalDiagnosis, transactions, invoices, finance.cashBalance, finance.expense, settings.currency, loans, inventory, assets]);

    // Feasibility per goal — reuses the same root-cause diagnosis + tactics
    // engine as Goal Bridge, so every goal card shows at a glance whether it's
    // realistic (EASY/MEDIUM/DIFFICULT) and what monthly improvement it needs,
    // instead of only revealing that after tapping into a separate screen.
    const feasibilityByGoalId = useMemo(() => {
        if (transactions.length < 5 || goals.length === 0 || !goalDiagnosis) return {};
        const tactics = generateActionPlan(goalDiagnosis, goalDiagnosis.metrics, settings.currency, [], undefined, transactions);
        const allTactics = [...tactics.immediateActions, ...tactics.shortTermActions, ...tactics.strategicActions];
        const map: Record<string, { feasibility: string; requiredMonthlyImprovement: number; successProbability: number }> = {};
        for (const g of goals) {
            const bridge = calculateGoalBridge(mapSavedGoalToBridge(g), goalDiagnosis.metrics, allTactics, settings.currency);
            map[g.id] = {
                feasibility: bridge.feasibility,
                requiredMonthlyImprovement: bridge.requiredMonthlyImprovement,
                successProbability: bridge.successProbability,
            };
        }
        return map;
    }, [transactions, goals, goalDiagnosis, settings.currency]);

    const strategy = useMemo(
        () => planGoal ? generateStrategy(planGoal, finance, transactions, settings) : null,
        [planGoal, finance, transactions, settings]
    );

    // Shared diagnosis for the plan modal — both the Bridge tab (via
    // .metrics) and the Risks tab (via .diagnoses, see planGoalRisk below)
    // need it; computed once here instead of twice.
    const planDiagnosis = useMemo(() => {
        if (!planGoal) return null;
        return goalDiagnosis;
    }, [planGoal, goalDiagnosis]);

    // Full Goal Bridge computation for the plan modal's Bridge tab — mirrors
    // the retired GoalBridgeScreen's own diagnosis -> tactics -> bridge
    // pipeline exactly (that screen never gated on transaction count, unlike
    // feasibilityByGoalId's lightweight card-preview above).
    const planBridge = useMemo(() => {
        if (!planGoal || !planDiagnosis) return null;
        const tactics = generateActionPlan(planDiagnosis, planDiagnosis.metrics, settings.currency, [], undefined, transactions);
        const allTactics = [...tactics.immediateActions, ...tactics.shortTermActions, ...tactics.strategicActions];
        return calculateGoalBridge(mapSavedGoalToBridge(planGoal), planDiagnosis.metrics, allTactics, settings.currency);
    }, [planGoal, planDiagnosis, settings.currency, transactions]);

    // Fixed, calendar-anchored checkpoints (createdAt -> deadline) for the
    // Milestones list below -- distinct from planBridge.milestones above,
    // which regenerate relative to "now" every time the plan is opened and
    // so have nothing to check a past one against. These don't move, which
    // is what lets a passed checkpoint be compared against where the goal
    // actually stands today. See computeGoalCheckpoints's own doc comment.
    const planCheckpoints = useMemo(
        () => planGoal ? computeGoalCheckpoints(planGoal) : [],
        [planGoal]
    );
    // Same unit convention GoalCard's own fmtUnit uses (currency/%/days/raw
    // unit text by goal.unit) -- used for every value on this Plan modal
    // (milestones below, and the Bridge tab's Required Pace rows above)
    // instead of goalBridgeEngine's own formatGoalMetric, whose narrower
    // 'profit'|'revenue'|'cash'|'margin'|'runway' type union has no case for
    // most real goal types (customer_frequency, supplier_concentration,
    // custom, ...) and silently defaulted all of them to a currency prefix --
    // e.g. "Required Monthly Pace: ₦5" for a goal measured in
    // orders/customer/mo.
    const fmtCheckpointValue = (value: number) => {
        if (!planGoal) return '';
        return planGoal.unit === '%' ? `${value.toFixed(1)}%`
            : planGoal.unit === 'days' ? `${Math.round(value)} days`
            : planGoal.unit === currency ? formatCurrency(value, currency)
            : `${value.toFixed(1)} ${planGoal.unit}`;
    };

    // "What could stop me from reaching THIS goal" — filters the same real
    // diagnosis root-causes and Risk Radar categories shown elsewhere down
    // to whichever ones actually threaten this goal's type, and combines
    // that with Goal Bridge's own successProbability into one Growth
    // Readiness score. See goalRiskLinkage.ts for why nothing here is a
    // fabricated number.
    const planGoalRisk = useMemo(() => {
        if (!planGoal || !planDiagnosis || !planBridge) return null;
        const riskRadar = computeRiskRadar(transactions, loans, settings?.macroAssumptions ?? [], new Date(), assets);
        const externalFactorsPanel = computeExternalFactorsPanel(transactions, settings?.macroAssumptions ?? []);
        const inventorySignal = buildInventoryGoalSignal(inventory, transactions, getMonthlyExpenseAverage(finance.expense, transactions));
        return assessGoalRisk(planGoal.type, planDiagnosis.diagnoses, riskRadar, planBridge.successProbability, externalFactorsPanel, inventorySignal);
    }, [planGoal, planDiagnosis, planBridge, transactions, loans, settings?.macroAssumptions, assets, inventory, finance.expense]);

    // Whether what's actually committed (this month's Budget) and what's
    // actually trending (the near-term Cash Flow Forecast, which already
    // folds the budget in) support this goal -- distinct from planBridge's
    // feasibility-from-pace math and planGoalRisk's external/diagnosis risk,
    // neither of which reads Budget or Forecast data at all.
    const planBudgetAlignment = useMemo(() => {
        if (!planGoal) return null;
        return computeGoalBudgetAlignment(planGoal, budgets, transactions, finance, loans);
    }, [planGoal, budgets, transactions, finance, loans]);

    const planForecastAlignment = useMemo(() => {
        if (!planGoal || planGoal.type !== 'cash_reserve') return null;
        const forecast = computeCashFlowForecast(transactions, loans, invoices, budgets, finance.cashBalance);
        return computeGoalForecastAlignment(planGoal, forecast, finance.cashBalance);
    }, [planGoal, transactions, loans, invoices, budgets, finance.cashBalance]);

    // revenue_growth and margin_improvement compare against the near-term
    // Revenue Forecast instead of the cash-flow forecast above -- see
    // computeRevenueMarginForecastAlignment's own comment for why they
    // need a different forecast shape than cash_reserve does.
    const planRevenueMarginForecastAlignment = useMemo(() => {
        if (!planGoal || (planGoal.type !== 'revenue_growth' && planGoal.type !== 'margin_improvement')) return null;
        // Anchored to the latest transaction date, not real-world "now" --
        // see latestTransactionDate's comment.
        const revenueForecast = computeRevenueForecast(transactions, 3, latestTransactionDate(transactions) ?? undefined);
        return computeRevenueMarginForecastAlignment(planGoal, revenueForecast, budgets, transactions, finance);
    }, [planGoal, transactions, budgets, finance]);

    // "Is Your Forecast On Pace?" above asks whether the current monthly
    // RATE is fast enough; this asks the product-vision question directly
    // -- what TOTAL you'll actually reach by the deadline at that rate,
    // and the gap against the target in real currency. See
    // goalForecastGap.ts's own comment for why the two coexist rather than
    // one replacing the other.
    const planGoalForecastGap = useMemo(() => {
        if (!planGoal || planGoal.type !== 'revenue_growth') return null;
        return computeGoalForecastGap(planGoal, transactions, settings.currency);
    }, [planGoal, transactions, settings.currency]);

    const showAlignmentTab = planGoal?.type === 'cost_reduction' || planGoal?.type === 'cash_reserve'
        || planGoal?.type === 'margin_improvement' || planGoal?.type === 'revenue_growth';

    // Auto-open add modal if navigated here with a goalType param, or the
    // plan modal if navigated here with a goalId — the latter mirrors the
    // deep-link capability the retired GoalBridgeScreen used to offer via
    // its own goalId navParam. Defaults to the Bridge tab, but a caller
    // (e.g. Scoreboard's per-goal readiness link) can request a specific
    // tab via planTab, same as tapping that tab manually would.
    useEffect(() => {
        if (navParams?.goalType) {
            setAddModalOpen(true);
            openAddModal(navParams.goalType, {
                title: navParams?.goalTitle,
                description: navParams?.goalDescription,
                targetValue: navParams?.goalTarget,
                deadline: navParams?.goalDeadline,
            });
        }
        if (navParams?.goalId) {
            setPlanGoalId(navParams.goalId);
            setPlanTab(navParams?.planTab === 'risks' || navParams?.planTab === 'strategy' || navParams?.planTab === 'alignment' ? navParams.planTab : 'bridge');
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // overrides carries a specific title/description/target/deadline from
    // wherever this goal was proposed (an Insights Decision Centre item, an
    // Analysis & Decisions scenario) instead of the generic per-type
    // template goalDefaults() would otherwise fill in -- "Set this as a
    // goal" from a specific finding should open with THAT finding's own
    // numbers prefilled, not a blank template the user has to re-derive by
    // hand.
    const openAddModal = (type: GoalType, overrides?: { title?: string; description?: string; targetValue?: number; deadline?: string }) => {
        savingGoalRef.current = false;
        setSelectedType(type);
        const meta = GOAL_TYPES.find(g => g.type === type)!;
        const defaults = goalDefaults(type, finance, settings, transactions, loans);
        setForm({
            title: overrides?.title ?? defaults.title ?? t(language, meta.labelKey),
            description: overrides?.description ?? defaults.description ?? t(language, meta.descriptionKey),
            // != null (not truthy) -- a legitimate default target of exactly 0
            // (reduce_overdue_ar's "eliminate all overdue AR" is always 0;
            // customer_frequency falls back to 0 when there's no detectable
            // frequency decline to recover from) was previously falsy and so
            // always rendered as an empty field, as if there were no default
            // at all, instead of the real, correct "0".
            targetValue: overrides?.targetValue != null ? String(overrides.targetValue) : defaults.targetValue != null ? String(defaults.targetValue) : '',
            deadline: overrides?.deadline ?? '',
            percentTarget: defaults.percentTarget != null ? String(defaults.percentTarget) : '',
        });
    };

    const handlePercentTargetChange = (pctStr: string) => {
        setForm(f => {
            const pct = parseFloat(pctStr);
            let tv = f.targetValue;
            if (!isNaN(pct) && selectedType) {
                if (selectedType === 'revenue_growth') tv = String(Math.round(finance.income * (1 + pct / 100)));
                else if (selectedType === 'cost_reduction') tv = String(Math.round(finance.expense * (1 - pct / 100)));
                else if (selectedType === 'margin_improvement') tv = String(parseFloat(((isFinite(finance.margin) ? finance.margin : 0) + pct).toFixed(1)));
            }
            return { ...f, percentTarget: pctStr, targetValue: tv };
        });
    };

    const handleTargetValueChange = (tvStr: string) => {
        setForm(f => {
            const tv = parseFloat(tvStr);
            let pct = f.percentTarget;
            if (!isNaN(tv) && selectedType) {
                if (selectedType === 'revenue_growth') pct = finance.income > 0 ? ((tv - finance.income) / finance.income * 100).toFixed(1) : '0';
                else if (selectedType === 'cost_reduction') pct = finance.expense > 0 ? ((finance.expense - tv) / finance.expense * 100).toFixed(1) : '0';
                else if (selectedType === 'margin_improvement') pct = isFinite(finance.margin) ? (tv - finance.margin).toFixed(1) : '0';
            }
            return { ...f, targetValue: tvStr, percentTarget: pct };
        });
    };

    const handleCreate = () => {
        if (savingGoalRef.current) return;
        if (!selectedType) return;
        if (!form.title.trim()) { showAlert('Almost there', 'Give your goal a name first'); return; }
        if (!form.deadline.match(/^\d{4}-\d{2}-\d{2}$/)) { showAlert('Please pick a date', 'Tap the date field and choose your deadline'); return; }
        const tv = parseFloat(form.targetValue);
        if (isNaN(tv)) { showAlert('Please enter an amount', 'Type in the target amount, e.g. 50000'); return; }

        savingGoalRef.current = true;
        const pct = parseFloat(form.percentTarget);
        const title = form.title.trim();
        const newGoal = buildNewGoal({
            type: selectedType,
            title,
            description: form.description.trim(),
            targetValue: tv,
            deadline: form.deadline,
            percentTarget: isNaN(pct) ? undefined : pct,
        }, finance, settings, transactions, loans);
        newGoal.id = generateId();
        addGoal(newGoal);
        if (!isDemoMode) auditEvents.goalCreate(newGoal.id, title);
        setAddModalOpen(false);
        setSelectedType(null);
    };

    const handleDelete = useCallback((id: string, title: string) => {
        if (!canDelete) return;
        confirmAction('Delete Goal', `Remove "${title}"?`, 'Delete', () => {
            deleteGoal(id);
            if (!isDemoMode) auditEvents.goalDelete(id, title);
        });
    }, [deleteGoal, canDelete, isDemoMode]);

    const openEditModal = useCallback((goal: FinancialGoal) => {
        savingGoalRef.current = false;
        setEditGoal(goal);
        setSelectedType(goal.type);
        setForm({ title: goal.title, description: goal.description, targetValue: String(goal.targetValue), deadline: goal.deadline, percentTarget: String(goal.percentTarget ?? '') });
    }, []);

    const openUpdateProgress = useCallback((goal: FinancialGoal) => {
        setProgressGoal(goal);
        setProgressValue(String(goal.currentValue ?? 0));
    }, []);

    const handleSaveProgress = () => {
        if (!progressGoal) return;
        const v = parseFloat(progressValue);
        if (isNaN(v)) { showAlert('Please enter a number', 'Type in where this goal actually stands right now.'); return; }
        updateGoal(progressGoal.id, { currentValue: v });
        setProgressGoal(null);
    };

    // Stable, list-index-independent handlers passed to every GoalCard — see
    // the matching note on LoanCard in LoansScreen.tsx for why this matters:
    // React.memo only skips re-rendering a card when ALL of its props are
    // referentially stable, and a fresh `() => doThing(goal.id)` closure
    // built inline inside `.map()` on every render defeats that regardless
    // of memoization.
    const handlePlanGoal = useCallback((id: string) => { setPlanGoalId(id); setPlanTab('bridge'); }, []);
    const handleExecute = useCallback(() => setCurrentScreen('action-tracker'), [setCurrentScreen]);
    const handleCollect = useCallback(() => navigate('transactions', { filter: 'collect' }), [navigate]);
    const handleSeeFullPicture = useCallback(() => setCurrentScreen('scoreboard'), [setCurrentScreen]);

    const handleEditSave = () => {
        if (savingGoalRef.current) return;
        if (!editGoal) return;
        if (!form.title.trim()) { showAlert('Almost there', 'Give your goal a name first'); return; }
        if (!form.deadline.match(/^\d{4}-\d{2}-\d{2}$/)) { showAlert('Please pick a date', 'Tap the date field and choose your deadline'); return; }
        const tv = parseFloat(form.targetValue);
        if (isNaN(tv)) { showAlert('Please enter an amount', 'Type in the target amount, e.g. 50000'); return; }
        savingGoalRef.current = true;
        const pct = parseFloat(form.percentTarget);
        updateGoal(editGoal.id, { title: form.title.trim(), description: form.description.trim(), targetValue: tv, deadline: form.deadline, percentTarget: isNaN(pct) ? undefined : pct });
        if (!isDemoMode) auditEvents.goalUpdate(editGoal.id);
        setEditGoal(null);
    };

    const daysRemaining = (deadline: string) => {
        const d = daysUntilDeadline(deadline);
        if (d < 0) return t(language, 'overdue');
        if (d === 0) return t(language, 'goalDueTodayLabel');
        return `${d} day${d !== 1 ? 's' : ''} left`;
    };

    // Was filtered inline in JSX (twice for achieved -- once for the
    // "any achieved?" length check, once for the actual .map()) on every
    // render; memoized once here and reused both places.
    const activeGoals = useMemo(() => goals.filter(g => g.status !== 'achieved'), [goals]);
    const achievedGoals = useMemo(() => goals.filter(g => g.status === 'achieved'), [goals]);

    return (
        <SafeAreaView style={styles.safe}>
            <Header />
            <ScrollView style={styles.scroll}>
                <View style={styles.pad}>
                    <Text style={styles.title}>{t(language, 'financialGoals')}</Text>
                    <Text style={styles.subtitle}>
                        Set a measurable target, and know — daily, not just at the end — whether you're actually getting closer, with a personalised strategy to help you get there.
                    </Text>

                    {/* Goals list */}
                    {goals.length === 0 ? (
                        <View style={styles.emptyCard}>
                            <View style={styles.emptyIcon}>
                                <Icon name="target" size={36} color={Colors.textMuted} />
                            </View>
                            <Text style={styles.emptyTitle}>{t(language, 'goalsEmptyTitle')}</Text>
                            <Text style={styles.emptyText}>
                                Add your first goal below. The app will analyse your financials and generate a step-by-step strategy to help you achieve it.
                            </Text>
                        </View>
                    ) : (
                        <>
                            {/* Active goals */}
                            {activeGoals.map(goal => (
                                <GoalCard
                                    key={goal.id}
                                    goal={goal}
                                    currency={currency}
                                    daysRemaining={daysRemaining(goal.deadline)}
                                    feasibility={feasibilityByGoalId[goal.id]}
                                    language={language}
                                    onPlan={handlePlanGoal}
                                    onEdit={openEditModal}
                                    onDelete={canDelete ? handleDelete : undefined}
                                    onExecute={handleExecute}
                                    onCollect={handleCollect}
                                    onSeeFullPicture={handleSeeFullPicture}
                                    onTurnIntoBudget={goal.type === 'cost_reduction' ? () => navigate('budget', { openAutoGenForGoal: true, budgetGoalTarget: goal.targetValue }) : undefined}
                                    onUpdateProgress={openUpdateProgress}
                                />
                            ))}
                            {/* Achieved goals */}
                            {achievedGoals.length > 0 && (
                                <>
                                    <Text style={styles.achievedHeader}>{t(language, 'goalsAchievedHeader')}</Text>
                                    {achievedGoals.map(goal => (
                                        <GoalCard
                                            key={goal.id}
                                            goal={goal}
                                            currency={currency}
                                            daysRemaining={daysRemaining(goal.deadline)}
                                            language={language}
                                            onPlan={handlePlanGoal}
                                            onEdit={openEditModal}
                                            onDelete={canDelete ? handleDelete : undefined}
                                        />
                                    ))}
                                </>
                            )}
                        </>
                    )}

                    {/* Add Goal */}
                    <Text style={styles.sectionTitle}>{t(language, 'goalsAddNewSectionTitle')}</Text>
                    <View style={styles.typeGrid}>
                        {GOAL_TYPES.map(gt => (
                            <TouchableOpacity
                                key={gt.type}
                                style={styles.typeCard}
                                onPress={() => { setAddModalOpen(true); openAddModal(gt.type); }}
                            >
                                <View style={styles.typeIcon}>
                                    <Icon name={gt.icon} size={22} color={Colors.primary} />
                                </View>
                                <Text style={styles.typeLabel}>{t(language, gt.labelKey)}</Text>
                                <Text style={styles.typeDesc}>{t(language, gt.descriptionKey)}</Text>
                            </TouchableOpacity>
                        ))}
                    </View>
                </View>
            </ScrollView>
            <FooterNav />

            {/* Add Goal Modal */}
            <Modal visible={addModalOpen} animationType="slide" transparent onRequestClose={() => setAddModalOpen(false)}>
                <View style={styles.overlay}>
                    <ScrollView keyboardShouldPersistTaps="handled">
                        <View style={[styles.modal, constrainSheetWidth && styles.modalWide]}>
                            <View style={styles.modalTitleRow}>
                                {selectedType && <Icon name={GOAL_TYPES.find(g => g.type === selectedType)!.icon} size={18} color={Colors.textPrimary} />}
                                <Text style={styles.modalTitle}>
                                    {(() => { const gt = GOAL_TYPES.find(g => g.type === selectedType); return gt ? t(language, gt.labelKey) : ''; })()}
                                </Text>
                            </View>

                            <FieldLabel>{t(language, 'goalFieldTitleLabel')}</FieldLabel>
                            <TextInput style={styles.input} value={form.title} onChangeText={v => setForm(f => ({ ...f, title: v }))} placeholder="e.g. Grow revenue to $200k" placeholderTextColor={Colors.muted} />

                            <FieldLabel>{t(language, 'goalFieldDescriptionLabel')}</FieldLabel>
                            <TextInput style={[styles.input, { height: 70 }]} value={form.description} onChangeText={v => setForm(f => ({ ...f, description: v }))} placeholder="Why this goal matters..." placeholderTextColor={Colors.muted} multiline />

                            {selectedType && PCT_TYPES.includes(selectedType) && (
                                <>
                                    <FieldLabel>{t(language, 'goalFieldPercentTargetLabel')}</FieldLabel>
                                    <TextInput style={styles.input} value={form.percentTarget} onChangeText={handlePercentTargetChange} keyboardType="numeric" placeholder="e.g. 20" placeholderTextColor={Colors.muted} />
                                </>
                            )}

                            <FieldLabel>{t(language, 'goalFieldTargetValueLabel')} ({selectedTypeUnit})</FieldLabel>
                            <TextInput style={styles.input} value={form.targetValue} onChangeText={handleTargetValueChange} keyboardType="numeric" placeholder="e.g. 200000" placeholderTextColor={Colors.muted} />

                            <FieldLabel>{t(language, 'goalFieldDeadlineLabel')}</FieldLabel>
                            <DateInput value={form.deadline} onChange={v => setForm(f => ({ ...f, deadline: v }))} />

                            <View style={styles.modalBtns}>
                                <TouchableOpacity style={[styles.modalBtn, { backgroundColor: Colors.muted }]} onPress={() => setAddModalOpen(false)}>
                                    <Text style={styles.modalBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={[styles.modalBtn, { backgroundColor: Colors.primary }]} onPress={handleCreate}>
                                    <Text style={styles.modalBtnText}>{t(language, 'goalCreateBtn')}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    </ScrollView>
                </View>
            </Modal>

            {/* Edit Goal Modal */}
            <Modal visible={!!editGoal} animationType="slide" transparent onRequestClose={() => setEditGoal(null)}>
                <View style={styles.overlay}>
                    <ScrollView keyboardShouldPersistTaps="handled">
                        <View style={[styles.modal, constrainSheetWidth && styles.modalWide]}>
                            <Text style={styles.modalTitle}>{t(language, 'goalEditModalTitle')}</Text>

                            <FieldLabel>{t(language, 'goalFieldTitleLabel')}</FieldLabel>
                            <TextInput style={styles.input} value={form.title} onChangeText={v => setForm(f => ({ ...f, title: v }))} placeholder="Goal title" placeholderTextColor={Colors.muted} />

                            <FieldLabel>{t(language, 'goalFieldDescriptionLabel')}</FieldLabel>
                            <TextInput style={[styles.input, { height: 70 }]} value={form.description} onChangeText={v => setForm(f => ({ ...f, description: v }))} multiline placeholderTextColor={Colors.muted} />

                            {selectedType && PCT_TYPES.includes(selectedType) && (
                                <>
                                    <FieldLabel>{t(language, 'goalFieldPercentTargetLabel')}</FieldLabel>
                                    <TextInput style={styles.input} value={form.percentTarget} onChangeText={handlePercentTargetChange} keyboardType="numeric" placeholder="e.g. 20" placeholderTextColor={Colors.muted} />
                                </>
                            )}

                            <FieldLabel>{t(language, 'goalFieldTargetValueLabel')} ({selectedTypeUnit})</FieldLabel>
                            <TextInput style={styles.input} value={form.targetValue} onChangeText={handleTargetValueChange} keyboardType="numeric" placeholderTextColor={Colors.muted} />

                            <FieldLabel>{t(language, 'goalFieldDeadlineLabel')}</FieldLabel>
                            <DateInput value={form.deadline} onChange={v => setForm(f => ({ ...f, deadline: v }))} />

                            <View style={styles.modalBtns}>
                                <TouchableOpacity style={[styles.modalBtn, { backgroundColor: Colors.muted }]} onPress={() => setEditGoal(null)}>
                                    <Text style={styles.modalBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={[styles.modalBtn, { backgroundColor: Colors.primary }]} onPress={handleEditSave}>
                                    <Text style={styles.modalBtnText}>{t(language, 'saveChanges')}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    </ScrollView>
                </View>
            </Modal>

            {/* Update Progress Modal — custom goals only. Every other goal
                type recomputes currentValue live from transactions
                (computeGoalCurrent, goals.ts); 'custom' has no formula to
                do that with, so this is the only way its progress ever
                moves. */}
            <Modal visible={!!progressGoal} animationType="slide" transparent onRequestClose={() => setProgressGoal(null)}>
                <View style={styles.overlay}>
                    <ScrollView keyboardShouldPersistTaps="handled">
                        <View style={[styles.modal, constrainSheetWidth && styles.modalWide]}>
                            <Text style={styles.modalTitle}>{t(language, 'goalUpdateProgressModalTitle')}</Text>
                            {progressGoal && (
                                <Text style={cardStyles.desc}>
                                    {progressGoal.title} — {t(language, 'goalProgressTargetWord')}{' '}
                                    {progressGoal.unit === '%' ? `${progressGoal.targetValue}%`
                                        : progressGoal.unit === 'days' ? `${Math.round(progressGoal.targetValue)} days`
                                        : progressGoal.unit === currency ? formatCurrency(progressGoal.targetValue, currency)
                                        : `${progressGoal.targetValue} ${progressGoal.unit}`}
                                </Text>
                            )}

                            <FieldLabel>{t(language, 'goalProgressQuestionLabel')}</FieldLabel>
                            <TextInput
                                style={styles.input} value={progressValue} onChangeText={setProgressValue}
                                keyboardType="numeric" placeholder="e.g. 45000" placeholderTextColor={Colors.muted}
                            />

                            <View style={styles.modalBtns}>
                                <TouchableOpacity style={[styles.modalBtn, { backgroundColor: Colors.muted }]} onPress={() => setProgressGoal(null)}>
                                    <Text style={styles.modalBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={[styles.modalBtn, { backgroundColor: Colors.primary }]} onPress={handleSaveProgress}>
                                    <Text style={styles.modalBtnText}>{t(language, 'save')}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    </ScrollView>
                </View>
            </Modal>

            {/* Plan Modal — Bridge (tactics/roadmap/feasibility) + Strategy
                (prioritised actions/daily actions), merged into one
                destination since both used to answer "what do I do about
                this goal?" separately (one as a modal here, one as a whole
                other screen — GoalBridgeScreen, now retired). */}
            <Modal visible={!!planGoalId} animationType="slide" transparent onRequestClose={() => setPlanGoalId(null)}>
                <View style={styles.overlay}>
                    <ScrollView>
                        <View style={[styles.modal, constrainSheetWidth && styles.modalWide]}>
                            {planGoal && (
                                <>
                                    <Text style={styles.modalTitle}>{t(language, 'goalPlanModalTitlePrefix')} {planGoal.title}</Text>

                                    <View style={styles.planTabs}>
                                        <TouchableOpacity
                                            style={[styles.planTab, planTab === 'bridge' && styles.planTabActive]}
                                            onPress={() => setPlanTab('bridge')}
                                        >
                                            <View style={styles.planTabInner}>
                                                <Icon name="compass" size={13} color={planTab === 'bridge' ? '#fff' : Colors.textMuted} />
                                                <Text style={[styles.planTabText, planTab === 'bridge' && styles.planTabTextActive]}>{t(language, 'goalPlanTabBridge')}</Text>
                                            </View>
                                        </TouchableOpacity>
                                        <TouchableOpacity
                                            style={[styles.planTab, planTab === 'strategy' && styles.planTabActive]}
                                            onPress={() => setPlanTab('strategy')}
                                        >
                                            <View style={styles.planTabInner}>
                                                <Icon name="clipboard" size={13} color={planTab === 'strategy' ? '#fff' : Colors.textMuted} />
                                                <Text style={[styles.planTabText, planTab === 'strategy' && styles.planTabTextActive]}>{t(language, 'goalPlanTabStrategy')}</Text>
                                            </View>
                                        </TouchableOpacity>
                                        <TouchableOpacity
                                            style={[styles.planTab, planTab === 'risks' && styles.planTabActive]}
                                            onPress={() => setPlanTab('risks')}
                                        >
                                            <View style={styles.planTabInner}>
                                                <Icon name="alert-triangle" size={13} color={planTab === 'risks' ? '#fff' : Colors.textMuted} />
                                                <Text style={[styles.planTabText, planTab === 'risks' && styles.planTabTextActive]}>{t(language, 'goalPlanTabRisks')}</Text>
                                            </View>
                                        </TouchableOpacity>
                                        {showAlignmentTab && (
                                            <TouchableOpacity
                                                style={[styles.planTab, planTab === 'alignment' && styles.planTabActive]}
                                                onPress={() => setPlanTab('alignment')}
                                            >
                                                <View style={styles.planTabInner}>
                                                    <Icon name="git-merge" size={13} color={planTab === 'alignment' ? '#fff' : Colors.textMuted} />
                                                    <Text style={[styles.planTabText, planTab === 'alignment' && styles.planTabTextActive]}>{t(language, 'goalPlanTabAlignment')}</Text>
                                                </View>
                                            </TouchableOpacity>
                                        )}
                                    </View>

                                    {planTab === 'bridge' && planBridge && (
                                        <>
                                            <View style={[styles.assessmentCard, { borderLeftColor: FEASIBILITY_COLORS[planBridge.feasibility] }]}>
                                                <View style={styles.assessmentHeader}>
                                                    <Text style={styles.assessmentLabel}>{t(language, 'goalFeasibilityAssessmentLabel')}</Text>
                                                    <View style={[styles.feasibilityBadge, { backgroundColor: FEASIBILITY_COLORS[planBridge.feasibility] + '22', borderColor: FEASIBILITY_COLORS[planBridge.feasibility] }]}>
                                                        <Text style={[styles.feasibilityText, { color: FEASIBILITY_COLORS[planBridge.feasibility] }]}>
                                                            {t(language, FEASIBILITY_LABEL_KEY[planBridge.feasibility]).toUpperCase()}
                                                        </Text>
                                                    </View>
                                                </View>

                                                <View style={styles.assessmentRow}>
                                                    <Text style={styles.assessmentRowLabel}>{t(language, 'goalRequiredMonthlyPaceLabel')}:</Text>
                                                    <Text style={styles.assessmentRowValue}>{fmtCheckpointValue(planBridge.requiredMonthlyImprovement)}</Text>
                                                </View>

                                                <View style={styles.assessmentRow}>
                                                    <Text style={styles.assessmentRowLabel}>{t(language, 'goalRequiredWeeklyPaceLabel')}:</Text>
                                                    <Text style={styles.assessmentRowValue}>{fmtCheckpointValue(planBridge.requiredWeeklyImprovement)}</Text>
                                                </View>

                                                <View style={styles.assessmentRow}>
                                                    <Text style={styles.assessmentRowLabel}>{t(language, 'goalRequiredDailyPaceLabel')}:</Text>
                                                    <Text style={styles.assessmentRowValue}>{fmtCheckpointValue(planBridge.requiredDailyImprovement)}</Text>
                                                </View>

                                                <View style={styles.assessmentRow}>
                                                    <Text style={styles.assessmentRowLabel}>{t(language, 'goalRealisticTimelineLabel')}:</Text>
                                                    <Text style={styles.assessmentRowValue}>{planBridge.achievableTimeline} {t(language, 'goalMonthsSuffix')}</Text>
                                                    <Text style={styles.timelineNote}>({planBridge.goal.timelineMonths} {t(language, 'goalMonthTargetLabel')})</Text>
                                                </View>

                                                <View style={styles.assessmentRow}>
                                                    <Text style={styles.assessmentRowLabel}>{t(language, 'goalRecommendedApproachLabel')}:</Text>
                                                    <View style={[styles.approachBadge, { backgroundColor: Colors.primary + '22' }]}>
                                                        <Icon name={APPROACH_ICON[planBridge.recommendedApproach]} size={12} color={Colors.primary} />
                                                        <Text style={styles.approachBadgeText}>{t(language, APPROACH_LABEL_KEY[planBridge.recommendedApproach])}</Text>
                                                    </View>
                                                </View>

                                                <View style={styles.assessmentRow}>
                                                    <Text style={styles.assessmentRowLabel}>{t(language, 'goalSuccessProbabilityLabel')}:</Text>
                                                    <View style={styles.probabilityContainer}>
                                                        <View style={styles.probabilityBar}>
                                                            <View
                                                                style={[
                                                                    styles.probabilityFill,
                                                                    { width: `${planBridge.successProbability * 100}%`, backgroundColor: planBridge.successProbability > 0.6 ? Colors.income : Colors.warning },
                                                                ]}
                                                            />
                                                        </View>
                                                        <Text style={styles.probabilityPercent}>{(planBridge.successProbability * 100).toFixed(0)}%</Text>
                                                    </View>
                                                </View>
                                            </View>

                                            <View style={styles.sectionTitleRow}>
                                                <Icon name="map" size={15} color={Colors.textPrimary} />
                                                <Text style={[styles.sectionTitle, styles.sectionTitleInRow]}>{t(language, 'goalTacticsRoadmapTitle')}</Text>
                                            </View>
                                            {planBridge.tactics.map((allocation, idx) => (
                                                <View key={idx} style={styles.roadmapNode}>
                                                    <View style={styles.timelineNodeContainer}>
                                                        <View style={[styles.timelineNode, { backgroundColor: Colors.primary }]} />
                                                        {idx < planBridge.tactics.length - 1 && <View style={styles.timelineConnector} />}
                                                    </View>
                                                    <View style={styles.roadmapCard}>
                                                        <Text style={styles.roadmapCardTitle}>{allocation.tactic.title}</Text>
                                                        <Text style={styles.roadmapCardMonth}>{t(language, 'goalMonthWord')} {Math.round(allocation.monthStart)}-{Math.round(allocation.monthEnd)}</Text>
                                                        <Text style={[styles.roadmapCardContribution, { color: allocation.tactic.impactType === 'revenue' ? Colors.income : Colors.expense }]}>
                                                            +{formatCurrency(allocation.contributionToGoal, currency)}
                                                        </Text>
                                                    </View>
                                                </View>
                                            ))}

                                            <View style={[styles.sectionTitleRow, { marginTop: 16 }]}>
                                                <Icon name="flag" size={15} color={Colors.textPrimary} />
                                                <Text style={[styles.sectionTitle, styles.sectionTitleInRow]}>{t(language, 'goalMilestonesTitle')}</Text>
                                            </View>
                                            <Text style={styles.strategyFooter}>
                                                Fixed checkpoints from when you set this goal to your deadline -- once a checkpoint's date has passed, it's checked against where you actually stand today.
                                            </Text>
                                            {planCheckpoints.map((checkpoint, idx) => {
                                                const dotColor = checkpoint.state === 'behind' ? Colors.expense : checkpoint.state === 'ahead' ? Colors.income : Colors.primary;
                                                const varianceText = checkpoint.state === 'upcoming'
                                                    ? `${t(language, 'goalDueLabel')} ${checkpoint.date}`
                                                    : checkpoint.state === 'ahead'
                                                    ? `${t(language, 'goalPastCheckpointAheadPrefix')} ${fmtCheckpointValue(checkpoint.varianceValue)} ${t(language, 'goalAheadOfTargetSuffix')}`
                                                    : `${t(language, 'goalPastCheckpointBehindPrefix')} ${fmtCheckpointValue(checkpoint.varianceValue)} ${t(language, 'goalBehindTargetSuffix')}`;
                                                return (
                                                    <View key={idx} style={[styles.milestoneCard, { borderLeftColor: dotColor }]}>
                                                        <View style={styles.milestoneLeft}>
                                                            <View style={[styles.milestoneDot, { backgroundColor: dotColor }]} />
                                                            <View style={styles.milestoneContent}>
                                                                <Text style={styles.milestoneMonth}>{t(language, 'goalMonthWord')} {checkpoint.month}{checkpoint.isFinal ? ` ${t(language, 'goalMilestoneDeadlineSuffix')}` : ''}</Text>
                                                                <Text style={styles.milestoneDescription}>
                                                                    {checkpoint.isFinal ? t(language, 'goalMilestoneAchievedPrefix') : t(language, 'goalMilestoneReachPrefix')} {fmtCheckpointValue(checkpoint.targetValue)}
                                                                </Text>
                                                                <Text style={[styles.milestoneVariance, { color: dotColor }]}>{varianceText}</Text>
                                                            </View>
                                                        </View>
                                                    </View>
                                                );
                                            })}

                                            {/* Not setPlanGoalId(null) first -- this Plan view is a
                                                Modal, and closing it with a slide-out animation in
                                                the same tick as the screen switch races the Modal's
                                                own unmount against the navigation, which on some
                                                devices left the closing Modal visually on top of the
                                                freshly-mounted Action Tracker (reads as "nothing
                                                happened, still on the plan"). GoalsScreen unmounts
                                                entirely on screen change anyway, so planGoalId resets
                                                to its initial value on its own -- no manual reset
                                                needed. */}
                                            <TouchableOpacity style={styles.ctaButton} onPress={() => setCurrentScreen('action-tracker')}>
                                                <Text style={styles.ctaButtonText}>{t(language, 'goalStartExecutingPlanBtn')}</Text>
                                            </TouchableOpacity>
                                        </>
                                    )}

                                    {planTab === 'strategy' && strategy && (
                                        <>
                                            <Text style={styles.strategyIntro}>
                                                {t(language, 'goalStrategyIntroText')}
                                            </Text>

                                            {strategy.actions.map((action, i) => (
                                                <View key={i} style={[styles.actionCard, { borderLeftColor: PRIORITY_COLORS[action.priority] }]}>
                                                    <View style={styles.actionHeader}>
                                                        <View style={[styles.priorityBadge, { backgroundColor: PRIORITY_COLORS[action.priority] + '22' }]}>
                                                            <Text style={[styles.priorityText, { color: PRIORITY_COLORS[action.priority] }]}>
                                                                {t(language, PRIORITY_LABEL_KEY[action.priority]).toUpperCase()}
                                                            </Text>
                                                        </View>
                                                    </View>
                                                    <Text style={styles.actionTitle}>{action.title}</Text>
                                                    <Text style={styles.actionDetail}>{action.detail}</Text>
                                                    {action.metric && (
                                                        <View style={styles.metricPill}>
                                                            <Text style={styles.metricText}>{action.metric}</Text>
                                                        </View>
                                                    )}
                                                </View>
                                            ))}

                                            {/* Daily action plan */}
                                            <DailyActionsSection goal={planGoal} transactions={transactions} currency={currency} />

                                            <Text style={styles.strategyFooter}>
                                                {t(language, 'goalStrategyFooterText')}
                                            </Text>
                                        </>
                                    )}

                                    {planTab === 'risks' && planGoalRisk && (
                                        <>
                                            <View style={[styles.assessmentCard, { borderLeftColor: READINESS_BAND_COLORS[planGoalRisk.readinessBand] }]}>
                                                <View style={styles.assessmentHeader}>
                                                    <Text style={styles.assessmentLabel}>{t(language, 'goalGrowthReadinessLabel')}</Text>
                                                    <View style={[styles.feasibilityBadge, { backgroundColor: READINESS_BAND_COLORS[planGoalRisk.readinessBand] + '22', borderColor: READINESS_BAND_COLORS[planGoalRisk.readinessBand] }]}>
                                                        <Text style={[styles.feasibilityText, { color: READINESS_BAND_COLORS[planGoalRisk.readinessBand] }]}>
                                                            {t(language, READINESS_BAND_LABEL_KEY[planGoalRisk.readinessBand]).toUpperCase()}
                                                        </Text>
                                                    </View>
                                                </View>
                                                <View style={styles.assessmentRow}>
                                                    <View style={styles.probabilityContainer}>
                                                        <View style={styles.probabilityBar}>
                                                            <View
                                                                style={[
                                                                    styles.probabilityFill,
                                                                    { width: `${planGoalRisk.growthReadiness}%`, backgroundColor: READINESS_BAND_COLORS[planGoalRisk.readinessBand] },
                                                                ]}
                                                            />
                                                        </View>
                                                        <Text style={styles.probabilityPercent}>{Math.round(planGoalRisk.growthReadiness)}/100</Text>
                                                    </View>
                                                </View>
                                                <Text style={styles.readinessNarrative}>{planGoalRisk.narrative}</Text>
                                            </View>

                                            <View style={styles.sectionTitleRow}>
                                                <Icon name="alert-triangle" size={15} color={Colors.textPrimary} />
                                                <Text style={[styles.sectionTitle, styles.sectionTitleInRow]}>{t(language, 'goalWhatCouldStopTitle')}</Text>
                                            </View>

                                            {planGoalRisk.risks.length === 0 && (
                                                <Text style={styles.strategyIntro}>{t(language, 'goalNoRisksEmptyText')}</Text>
                                            )}

                                            {planGoalRisk.risks.map((risk, i) => (
                                                <View key={i} style={[styles.actionCard, { borderLeftColor: RISK_SEVERITY_COLORS[risk.severity] }]}>
                                                    <View style={styles.actionHeader}>
                                                        <View style={[styles.priorityBadge, { backgroundColor: RISK_SEVERITY_COLORS[risk.severity] + '22' }]}>
                                                            <Text style={[styles.priorityText, { color: RISK_SEVERITY_COLORS[risk.severity] }]}>
                                                                {t(language, RISK_SEVERITY_LABEL_KEY[risk.severity]).toUpperCase()}
                                                            </Text>
                                                        </View>
                                                    </View>
                                                    <Text style={styles.actionTitle}>{risk.label}</Text>
                                                    <Text style={styles.actionDetail}>{risk.summary}</Text>
                                                    {risk.financialImpact > 0 && (
                                                        <View style={styles.metricPill}>
                                                            <Text style={styles.metricText}>{formatCurrency(risk.financialImpact, currency)} {t(language, 'goalAtStakeSuffix')}</Text>
                                                        </View>
                                                    )}
                                                    <Text style={[styles.actionDetail, { marginTop: 6, fontStyle: 'italic' }]}>→ {risk.action}</Text>
                                                </View>
                                            ))}

                                            {/* Categories relevant to this goal that riskRadar couldn't assess
                                                at all (e.g. Economic Risk needs macro assumptions set in
                                                Settings) -- named explicitly rather than just missing from the
                                                list above, so "no risk shown" never gets mistaken for "no risk
                                                exists." */}
                                            {planGoalRisk.dataGaps.length > 0 && (
                                                <>
                                                    <View style={styles.sectionTitleRow}>
                                                        <Icon name="help-circle" size={15} color={Colors.textMuted} />
                                                        <Text style={[styles.sectionTitle, styles.sectionTitleInRow]}>{t(language, 'goalNotYetAssessedTitle')}</Text>
                                                    </View>
                                                    {planGoalRisk.dataGaps.map((gap, i) => (
                                                        <View key={i} style={[styles.actionCard, { borderLeftColor: Colors.border }]}>
                                                            <Text style={styles.actionTitle}>{gap.label}</Text>
                                                            <Text style={styles.actionDetail}>{gap.note}</Text>
                                                        </View>
                                                    ))}
                                                    <NextStepLink text={t(language, 'goalAddEconomicAssumptionsLink')} onPress={() => setCurrentScreen('settings')} />
                                                </>
                                            )}

                                            <Text style={styles.strategyFooter}>
                                                {t(language, 'goalRisksFooterText')}
                                            </Text>
                                        </>
                                    )}

                                    {planTab === 'alignment' && (
                                        <>
                                            {planBudgetAlignment?.applicable && (
                                                <>
                                                    <View style={styles.sectionTitleRow}>
                                                        <Icon name="git-merge" size={15} color={Colors.textPrimary} />
                                                        <Text style={[styles.sectionTitle, styles.sectionTitleInRow]}>{t(language, 'goalBudgetSupportTitle')}</Text>
                                                    </View>
                                                    <View style={[styles.assessmentCard, { borderLeftColor: ALIGNMENT_STATUS_COLORS[planBudgetAlignment.status!] }]}>
                                                        <View style={styles.assessmentHeader}>
                                                            <Text style={styles.assessmentLabel}>{t(language, 'goalThisMonthsBudgetLabel')}</Text>
                                                            <View style={[styles.feasibilityBadge, { backgroundColor: ALIGNMENT_STATUS_COLORS[planBudgetAlignment.status!] + '22', borderColor: ALIGNMENT_STATUS_COLORS[planBudgetAlignment.status!] }]}>
                                                                <Text style={[styles.feasibilityText, { color: ALIGNMENT_STATUS_COLORS[planBudgetAlignment.status!] }]}>
                                                                    {t(language, ALIGNMENT_STATUS_LABEL_KEY[planBudgetAlignment.status!]).toUpperCase()}
                                                                </Text>
                                                            </View>
                                                        </View>
                                                        <Text style={styles.readinessNarrative}>{planBudgetAlignment.message}</Text>
                                                    </View>
                                                    {planBudgetAlignment.status !== 'aligned' && (
                                                        <NextStepLink text={t(language, 'goalReviewBudgetLink')} onPress={() => setCurrentScreen('budget')} />
                                                    )}
                                                </>
                                            )}

                                            {planForecastAlignment?.applicable && (
                                                <>
                                                    <View style={[styles.sectionTitleRow, { marginTop: 16 }]}>
                                                        <Icon name="trending-up" size={15} color={Colors.textPrimary} />
                                                        <Text style={[styles.sectionTitle, styles.sectionTitleInRow]}>{t(language, 'goalForecastOnPaceTitle')}</Text>
                                                    </View>
                                                    <View style={[styles.assessmentCard, { borderLeftColor: planForecastAlignment.onPace ? Colors.income : Colors.expense }]}>
                                                        <View style={styles.assessmentHeader}>
                                                            <Text style={styles.assessmentLabel}>{t(language, 'goalNearTermCashFlowForecastLabel')}</Text>
                                                            <View style={[styles.feasibilityBadge, { backgroundColor: (planForecastAlignment.onPace ? Colors.income : Colors.expense) + '22', borderColor: planForecastAlignment.onPace ? Colors.income : Colors.expense }]}>
                                                                <Text style={[styles.feasibilityText, { color: planForecastAlignment.onPace ? Colors.income : Colors.expense }]}>
                                                                    {t(language, planForecastAlignment.onPace ? 'goalOnPaceLabel' : 'goalBehindPaceLabel').toUpperCase()}
                                                                </Text>
                                                            </View>
                                                        </View>
                                                        <Text style={styles.readinessNarrative}>{planForecastAlignment.message}</Text>
                                                    </View>
                                                    {!planForecastAlignment.onPace && (
                                                        <NextStepLink text={t(language, 'goalSeeFullCashFlowForecastLink')} onPress={() => setCurrentScreen('cashflow')} />
                                                    )}
                                                </>
                                            )}

                                            {planRevenueMarginForecastAlignment?.applicable && (
                                                <>
                                                    <View style={[styles.sectionTitleRow, { marginTop: 16 }]}>
                                                        <Icon name="trending-up" size={15} color={Colors.textPrimary} />
                                                        <Text style={[styles.sectionTitle, styles.sectionTitleInRow]}>{t(language, 'goalForecastOnPaceTitle')}</Text>
                                                    </View>
                                                    <View style={[styles.assessmentCard, { borderLeftColor: planRevenueMarginForecastAlignment.onPace ? Colors.income : Colors.expense }]}>
                                                        <View style={styles.assessmentHeader}>
                                                            <Text style={styles.assessmentLabel}>{t(language, 'goalNearTermRevenueForecastLabel')}</Text>
                                                            <View style={[styles.feasibilityBadge, { backgroundColor: (planRevenueMarginForecastAlignment.onPace ? Colors.income : Colors.expense) + '22', borderColor: planRevenueMarginForecastAlignment.onPace ? Colors.income : Colors.expense }]}>
                                                                <Text style={[styles.feasibilityText, { color: planRevenueMarginForecastAlignment.onPace ? Colors.income : Colors.expense }]}>
                                                                    {t(language, planRevenueMarginForecastAlignment.onPace ? 'goalOnPaceLabel' : 'goalBehindPaceLabel').toUpperCase()}
                                                                </Text>
                                                            </View>
                                                        </View>
                                                        <Text style={styles.readinessNarrative}>{planRevenueMarginForecastAlignment.message}</Text>
                                                    </View>
                                                    {!planRevenueMarginForecastAlignment.onPace && (
                                                        <NextStepLink text={t(language, 'goalSeeFullRevenueForecastLink')} onPress={() => navigate('future-statements')} />
                                                    )}
                                                </>
                                            )}

                                            {planGoalForecastGap?.available && (
                                                <>
                                                    <View style={[styles.sectionTitleRow, { marginTop: 16 }]}>
                                                        <Icon name="target" size={15} color={Colors.textPrimary} />
                                                        <Text style={[styles.sectionTitle, styles.sectionTitleInRow]}>{t(language, 'goalTargetVsForecastTitle')}</Text>
                                                    </View>
                                                    <View style={[styles.assessmentCard, { borderLeftColor: planGoalForecastGap.gap > 0 ? Colors.expense : Colors.income }]}>
                                                        <Text style={styles.readinessNarrative}>{planGoalForecastGap.headline}</Text>
                                                        {planGoalForecastGap.gap > 0 && (
                                                            <Text style={[styles.readinessNarrative, { marginTop: 6, fontWeight: '700' }]}>
                                                                {t(language, 'goalGapLabel')}: {formatCurrency(planGoalForecastGap.gap, settings.currency)}
                                                            </Text>
                                                        )}
                                                    </View>
                                                    {planGoalForecastGap.prompt && (
                                                        <Text style={[styles.strategyFooter, { fontStyle: 'italic' }]}>{planGoalForecastGap.prompt}</Text>
                                                    )}
                                                </>
                                            )}

                                            <Text style={styles.strategyFooter}>
                                                {t(language, 'goalAlignmentFooterText')}
                                            </Text>
                                        </>
                                    )}

                                    <TouchableOpacity style={[styles.modalBtn, { backgroundColor: Colors.primary, marginTop: 16 }]} onPress={() => setPlanGoalId(null)}>
                                        <Text style={styles.modalBtnText}>{t(language, 'close')}</Text>
                                    </TouchableOpacity>
                                </>
                            )}
                        </View>
                    </ScrollView>
                </View>
            </Modal>
        </SafeAreaView>
    );
}

function DailyActionsSection({ goal, transactions, currency }: { goal: FinancialGoal; transactions: Transaction[]; currency: string }) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    const today = localDateStr();
    const todayTx = transactions.filter(tx => tx.date === today);
    const todayRevenue = todayTx.filter(tx => tx.type === 'income').reduce((s, tx) => s + (Number(tx.amount) || 0), 0);
    // Loan principal excluded -- "today's profit"/"spending budget" below are
    // P&L-style messaging, and principal isn't a cost that can be "paused".
    const todayExpenses = todayTx.filter(tx => tx.type === 'expense').reduce((s, tx) => s + (Number(tx.amount) || 0) - (tx.principalPortion || 0), 0);
    const todayProfit = todayRevenue - todayExpenses;

    const daysLeft = Math.max(1, Math.ceil((new Date(goal.deadline).getTime() - Date.now()) / 86400000));
    const remaining = Math.max(0, goal.targetValue - goal.currentValue);
    const dailyTarget = ['revenue_growth', 'custom'].includes(goal.type) ? remaining / daysLeft : 0;
    const dailyBudget = goal.type === 'cost_reduction' ? goal.targetValue / Math.max(1, daysLeft) : 0;

    // isOverdueIncomeTransaction, not a raw status check -- nothing ever
    // writes status: 'overdue' onto a real transaction, so these always
    // read 0/₦0 regardless of how much AR was genuinely overdue.
    const overdueTotal = transactions.filter(tx => tx.type === 'income' && isOverdueIncomeTransaction(tx)).reduce((s, tx) => s + (Number(tx.amount) || 0), 0);
    const overdueCount = transactions.filter(tx => tx.type === 'income' && isOverdueIncomeTransaction(tx)).length;

    const fmt = (n: number) => formatCurrency(isNaN(n) ? 0 : n, currency);
    // `remaining` below is in the GOAL's OWN unit (could be '%',  'days', or
    // a raw unit like 'orders/customer/mo'), unlike every other figure in
    // this component (today's revenue/expenses/profit, overdue invoices),
    // which are real cash activity and always currency regardless of the
    // goal's own unit. Same 4-branch logic as GoalCard's own fmtUnit -- see
    // that component's comment for why a blanket currency prefix here used
    // to show e.g. "₦15" for what was actually a 15-percentage-point gap.
    const fmtGoalUnit = (value: number) =>
        goal.unit === '%' ? `${value.toFixed(1)}%`
            : goal.unit === 'days' ? `${Math.round(value)} days`
            : goal.unit === currency ? fmt(value)
            : `${value.toFixed(1)} ${goal.unit}`;

    const actions: { num: number; text: string }[] = [];

    if (todayTx.length === 0) {
        actions.push({ num: 1, text: 'Log today\'s sales and expenses — the app can only help if you record what happens each day' });
    }
    if (dailyTarget > 0) {
        if (todayRevenue >= dailyTarget) {
            actions.push({ num: actions.length + 1, text: `✅ Revenue target hit today (${fmt(todayRevenue)} of ${fmt(dailyTarget)}). Keep this pace — ${daysLeft} days left.` });
        } else {
            const gap = dailyTarget - todayRevenue;
            const topCat = [...transactions.filter(tx => tx.type === 'income')]
                .sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0))[0]?.category ?? 'your best product';
            actions.push({ num: actions.length + 1, text: `Make ${fmt(gap)} more today to hit your daily target of ${fmt(dailyTarget)} — focus on ${topCat}` });
        }
    }
    if (dailyBudget > 0 && todayExpenses > dailyBudget) {
        actions.push({ num: actions.length + 1, text: `Spending is ${fmt(todayExpenses - dailyBudget)} over today's budget of ${fmt(dailyBudget)} — pause non-essential purchases` });
    }
    if (overdueTotal > 0) {
        actions.push({ num: actions.length + 1, text: `Chase ${overdueCount} unpaid invoice${overdueCount > 1 ? 's' : ''} — you're owed ${fmt(overdueTotal)}. A quick call or message often gets results.` });
    }
    if (todayProfit > 0 && actions.length < 2) {
        actions.push({ num: actions.length + 1, text: `You made ${fmt(todayProfit)} profit today. Well done! Consistency is how goals get achieved.` });
    }
    if (actions.length === 0) {
        actions.push({ num: 1, text: `You need ${fmtGoalUnit(remaining)} more to hit this goal in ${daysLeft} days. Daily logging keeps you on track.` });
    }

    return (
        <View style={styles.dailyActionsBox}>
            <Text style={styles.dailyActionsTitle}>{t(language, 'goalTodaysActionListTitle')}</Text>
            {actions.slice(0, 3).map((a) => (
                <View key={a.num} style={styles.dailyActionRow}>
                    <View style={styles.dailyActionNum}><Text style={styles.dailyActionNumText}>{a.num}</Text></View>
                    <Text style={styles.dailyActionText}>{a.text}</Text>
                </View>
            ))}
        </View>
    );
}

// React.memo + stable (useCallback'd, list-index-independent) handlers from
// the parent means a card whose own goal/feasibility hasn't changed can
// skip re-rendering entirely when a sibling goal updates or the screen
// re-renders for an unrelated reason (typing in the add-goal form, etc.).
const GoalCard = React.memo(function GoalCard({ goal, currency, daysRemaining, feasibility, language, onPlan, onEdit, onDelete, onExecute, onCollect, onSeeFullPicture, onTurnIntoBudget, onUpdateProgress }: {
    goal: FinancialGoal;
    currency: string;
    daysRemaining: string;
    feasibility?: { feasibility: string; requiredMonthlyImprovement: number; successProbability: number };
    language: ReturnType<typeof useApp>['language'];
    onPlan: (id: string) => void;
    onEdit: (goal: FinancialGoal) => void;
    onDelete?: (id: string, title: string) => void;
    onExecute?: () => void;
    onCollect?: () => void;
    onSeeFullPicture?: () => void;
    onTurnIntoBudget?: () => void;
    onUpdateProgress?: (goal: FinancialGoal) => void;
}) {
    const statusColor = STATUS_COLORS[goal.status];
    const isReduction = goal.type === 'cost_reduction' || goal.type === 'reduce_overdue_ar';

    // Grows the fill in from 0 rather than snapping straight to its final
    // width -- same motion language as Dashboard/Scoreboard's gauges, sized
    // for a linear bar instead of a radial one since this renders in a
    // list (a RadialGauge per card would be a lot of repeated ink for a
    // list this size -- see LoansScreen's single hero DSCR card for where
    // a gauge earns its place instead).
    const progressAnim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        Animated.timing(progressAnim, {
            toValue: Math.min(Math.max(goal.progress || 0, 0), 100),
            duration: 700,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
        }).start();
    }, [goal.progress]);
    // '%' and 'days' are suffixes (64.4%, 90 days), currency is a prefix
    // (₦64.4) — unit was being prepended unconditionally throughout this
    // card, so every percentage goal (margin_improvement) displayed as
    // "%64.4" instead of "64.4%". 'days' (runway goals saved from the Goal
    // Bridge screen) needs the same suffix treatment. Any other unit text
    // (e.g. customer_frequency's 'orders/customer/mo') was previously
    // collapsed into currency too -- it's neither '%'/'days' nor the
    // currency symbol, so it falls through to its own raw-text suffix here
    // instead of a misleading "₦3" for what is actually "3 orders/customer/mo".
    const fmtUnit = (value: number, decimals: number = 0) =>
        goal.unit === '%' ? `${value.toFixed(decimals)}%`
            : goal.unit === 'days' ? `${Math.round(value)} days`
            : goal.unit === currency ? formatCurrency(value, currency)
            : `${value.toFixed(decimals)} ${goal.unit}`;

    const isAchieved = goal.status === 'achieved';
    const feasColor = feasibility?.feasibility === 'easy' ? Colors.income : feasibility?.feasibility === 'medium' ? Colors.warning : Colors.expense;
    return (
        <View style={[cardStyles.card, { borderTopColor: statusColor }, isAchieved && cardStyles.achievedCard]}>
            <View style={cardStyles.header}>
                <View style={cardStyles.titleRow}>
                    {isAchieved && <View style={cardStyles.trophy}><Icon name="award" size={14} color={Colors.income} /></View>}
                    <Text style={cardStyles.title} numberOfLines={2}>{goal.title}</Text>
                </View>
                <View style={[cardStyles.statusBadge, { backgroundColor: statusColor + '22' }]}>
                    <Text style={[cardStyles.statusText, { color: statusColor }]}>{t(language, STATUS_LABEL_KEY[goal.status])}</Text>
                </View>
            </View>

            {goal.description ? <Text style={cardStyles.desc}>{goal.description}</Text> : null}

            {/* Feasibility preview — how realistic is this goal, and what does
                it actually take, without needing to open Goal Bridge first. */}
            {!isAchieved && feasibility && (
                <View style={[cardStyles.feasRow, { borderColor: feasColor + '55', backgroundColor: feasColor + '12' }]}>
                    <Text style={[cardStyles.feasBadge, { color: feasColor }]}>{t(language, FEASIBILITY_LABEL_KEY[feasibility.feasibility]).toUpperCase()}</Text>
                    <Text style={cardStyles.feasText}>
                        {t(language, 'goalNeedsPrefix')} {fmtUnit(Math.abs(feasibility.requiredMonthlyImprovement), 1)}{goal.unit.endsWith('/mo') ? '' : '/mo'} · {(feasibility.successProbability * 100).toFixed(0)}% {t(language, 'goalLikelySuffix')}
                    </Text>
                </View>
            )}

            {!isAchieved && feasibility?.feasibility === 'difficult' && (
                <View style={cardStyles.solutionBox}>
                    <View style={cardStyles.solutionTitleRow}>
                        <Icon name="zap" size={12} color={Colors.textPrimary} />
                        <Text style={cardStyles.solutionTitle}>{suggestSolution(GOAL_TYPE_SOLUTION[goal.type]).title}</Text>
                    </View>
                    <Text style={cardStyles.solutionDetail}>{suggestSolution(GOAL_TYPE_SOLUTION[goal.type]).detail}</Text>
                    {onExecute && <NextStepLink text={t(language, 'goalSeeActionPlanLink')} onPress={onExecute} />}
                    {onSeeFullPicture && <NextStepLink text={t(language, 'goalSeeFullProfitCashPictureLink')} onPress={onSeeFullPicture} />}
                </View>
            )}
            {!isAchieved && goal.type === 'reduce_overdue_ar' && (goal.status === 'off_track' || goal.status === 'at_risk') && onCollect && (
                <NextStepLink text={t(language, 'goalReviewOverdueCollectionsLink')} onPress={onCollect} />
            )}
            {/* Only cost_reduction maps onto an actual spending plan --
                revenue/margin/cash-reserve goals aren't about a specific
                expense category a budget line could track. Routes to
                Budget's own Auto-Generate flow (real per-category
                suggestions from real spending history) pre-opened with
                this goal's target total, rather than inventing a second,
                less-informed category-splitting engine here. */}
            {!isAchieved && goal.type === 'cost_reduction' && onTurnIntoBudget && (
                <NextStepLink text={t(language, 'goalTurnIntoBudgetLink')} onPress={onTurnIntoBudget} />
            )}

            {/* Progress bar + key numbers */}
            {(isNaN(goal.progress) || goal.progress <= 0) ? (
                <Text style={[cardStyles.progressPct, { color: Colors.textMuted, width: 'auto', marginBottom: 12, fontSize: 12 }]}>{t(language, 'goalNotStartedYetLabel')}</Text>
            ) : goal.progress > 100 ? (
                <Text style={[cardStyles.progressPct, { color: Colors.income, width: 'auto', marginBottom: 12, fontSize: 13, fontWeight: 'bold' }]}>
                    {t(language, 'goalAchievedEmojiPrefix')} {(goal.progress ?? 0).toFixed(0)}%
                </Text>
            ) : (
                <View style={cardStyles.progressSection}>
                    <View style={cardStyles.progressTrack}>
                        <Animated.View style={[cardStyles.progressFill, {
                            width: progressAnim.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
                            backgroundColor: statusColor,
                        }]} />
                    </View>
                    <Text style={[cardStyles.progressPct, { color: statusColor }]}>{(goal.progress ?? 0).toFixed(0)}%</Text>
                </View>
            )}
            <View style={cardStyles.bigNumbers}>
                <View style={cardStyles.bigNum}>
                    <Text style={cardStyles.bigNumVal}>{fmtUnit(goal.currentValue ?? 0, 1)}</Text>
                    <Text style={cardStyles.bigNumLabel}>{t(language, 'currentColonLabel')}</Text>
                </View>
                <Text style={cardStyles.bigNumArrow}>→</Text>
                <View style={cardStyles.bigNum}>
                    <Text style={[cardStyles.bigNumVal, { color: statusColor }]}>{fmtUnit(goal.targetValue ?? 0, 1)}</Text>
                    <Text style={cardStyles.bigNumLabel}>{t(language, 'goalTargetLabel')}</Text>
                </View>
            </View>

            {/* Metrics row */}
            <View style={cardStyles.metricsRow}>
                <View style={cardStyles.metric}>
                    <Text style={cardStyles.metricLabel}>{t(language, 'currentColonLabel')}</Text>
                    <Text style={cardStyles.metricValue}>{fmtUnit(goal.currentValue ?? 0, 1)}</Text>
                </View>
                <View style={cardStyles.metric}>
                    <Text style={cardStyles.metricLabel}>{t(language, 'goalBaselineLabel')}</Text>
                    <Text style={cardStyles.metricValue}>{fmtUnit(goal.baselineValue ?? 0, 1)}</Text>
                </View>
                <View style={cardStyles.metric}>
                    <Text style={cardStyles.metricLabel}>{t(language, 'goalTargetLabel')}</Text>
                    <Text style={[cardStyles.metricValue, { color: statusColor }]}>{fmtUnit(goal.targetValue ?? 0, 1)}</Text>
                </View>
                <View style={cardStyles.metric}>
                    <Text style={cardStyles.metricLabel}>{t(language, 'goalFieldDeadlineLabel')}</Text>
                    <Text style={cardStyles.metricValue}>{daysRemaining}</Text>
                </View>
            </View>

            {!isAchieved && goal.type === 'custom' && onUpdateProgress && (
                <TouchableOpacity style={cardStyles.updateProgressBtn} onPress={() => onUpdateProgress(goal)}>
                    <Icon name="edit-3" size={13} color={Colors.primary} />
                    <Text style={cardStyles.updateProgressBtnText}>{t(language, 'goalUpdateProgressModalTitle')}</Text>
                </TouchableOpacity>
            )}

            <View style={cardStyles.actions}>
                <TouchableOpacity style={cardStyles.strategyBtn} onPress={() => onPlan(goal.id)}>
                    <View style={cardStyles.strategyBtnInner}>
                        <Icon name="compass" size={13} color="#fff" />
                        <Text style={cardStyles.strategyBtnText}>{t(language, 'goalViewPlanBtn')}</Text>
                    </View>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => onEdit(goal)} style={{ marginLeft: 12 }}>
                    <Text style={[cardStyles.deleteText, { color: Colors.primary }]}>{t(language, 'edit')}</Text>
                </TouchableOpacity>
                {onDelete && (
                    <TouchableOpacity onPress={() => onDelete(goal.id, goal.title)} style={{ marginLeft: 12 }}>
                        <Text style={cardStyles.deleteText}>{t(language, 'delete')}</Text>
                    </TouchableOpacity>
                )}
            </View>
        </View>
    );
});

function FieldLabel({ children }: { children: React.ReactNode }) {
    return <Text style={styles.label}>{children}</Text>;
}

const cardStyles = StyleSheet.create({
    card: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: 14, borderWidth: 1, borderColor: Colors.border, borderTopWidth: 3, ...Shadow.sm },
    achievedCard: { backgroundColor: 'rgba(16,185,129,0.06)', borderTopColor: Colors.income },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 },
    titleRow: { flexDirection: 'row', flex: 1, alignItems: 'flex-start', marginRight: Spacing.sm },
    trophy: { marginRight: 4 },
    title: { fontSize: 15, fontWeight: 'bold', color: Colors.textPrimary, flex: 1 },
    feasRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, borderWidth: 1, borderRadius: Radius.sm, paddingHorizontal: 10, paddingVertical: 6, marginBottom: 10 },
    feasBadge: { fontSize: 10, fontWeight: '800' },
    feasText: { fontSize: 11, color: Colors.textSecondary, flex: 1 },
    solutionBox:    { backgroundColor: Colors.primary + '10', borderRadius: Radius.sm, padding: 10, marginBottom: 10 },
    solutionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3 },
    solutionTitle:  { fontSize: 12, fontWeight: '700', color: Colors.textPrimary },
    solutionDetail: { fontSize: 11, color: Colors.textSecondary, lineHeight: 16, marginBottom: 4 },
    bigNumbers: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16, marginBottom: 12, backgroundColor: Colors.bg, borderRadius: 10, padding: 10 },
    bigNum: { alignItems: 'center' },
    bigNumVal: { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary },
    bigNumLabel: { fontSize: 10, color: Colors.textMuted, marginTop: 2 },
    bigNumArrow: { fontSize: 18, color: Colors.textMuted },
    statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.pill },
    statusText: { fontSize: 10, fontWeight: 'bold' },
    desc: { fontSize: 12, color: Colors.textMuted, marginBottom: 12, lineHeight: 18 },
    progressSection: { flexDirection: 'row', alignItems: 'center', marginBottom: 12, gap: 8 },
    progressTrack: { flex: 1, height: 8, backgroundColor: Colors.bg, borderRadius: 4, overflow: 'hidden' },
    progressFill: { height: 8, borderRadius: 4 },
    progressPct: { fontSize: 12, fontWeight: 'bold', width: 36, textAlign: 'right' },
    metricsRow: { flexDirection: 'row', marginBottom: 12, gap: 4 },
    metric: { flex: 1, alignItems: 'center' },
    metricLabel: { fontSize: 10, color: Colors.textMuted, marginBottom: 2 },
    metricValue: { fontSize: 11, fontWeight: '600', color: Colors.textPrimary, textAlign: 'center' },
    actions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    strategyBtn: { backgroundColor: Colors.primary, paddingHorizontal: 14, paddingVertical: 7, borderRadius: Radius.sm },
    strategyBtnInner: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    // Bug fix: this button sits on a solid Colors.primary background — the
    // text was using Colors.textPrimary (near-black in the light "Warm
    // Paper" theme), making it illegible. Same class of bug already fixed
    // in LoginScreen/ReportsScreen.
    strategyBtnText: { color: '#fff', fontSize: 12, fontWeight: 'bold' },
    deleteText: { color: Colors.expense, fontSize: 12 },
    updateProgressBtn: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
        borderWidth: 1, borderColor: Colors.primary, borderRadius: Radius.sm,
        paddingVertical: 8, marginBottom: 12,
    },
    updateProgressBtnText: { color: Colors.primary, fontSize: 12.5, fontWeight: '700' },
});

const styles = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg },
    title: { fontSize: 22, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: Spacing.sm },
    subtitle: { fontSize: 13, color: Colors.textMuted, lineHeight: 20, marginBottom: Spacing.xl },
    achievedHeader: { fontSize: 13, fontWeight: '700', color: Colors.income, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 10, marginTop: 4 },
    emptyCard: { backgroundColor: Colors.surface, borderRadius: 14, padding: 28, alignItems: 'center', marginBottom: Spacing.xxl, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    emptyIcon: { alignItems: 'center', marginBottom: 10 },
    emptyTitle: { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: Spacing.sm },
    emptyText: { fontSize: 13, color: Colors.textMuted, textAlign: 'center', lineHeight: 20 },
    sectionTitle: { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: Spacing.md },
    sectionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: Spacing.md },
    sectionTitleInRow: { marginBottom: 0 },
    typeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: Spacing.xl },
    typeCard: {
        backgroundColor: Colors.surface,
        borderRadius: 10,
        padding: 14,
        width: '47%',
        borderWidth: 1,
        borderColor: Colors.border,
        ...Shadow.sm,
    },
    typeIcon: { marginBottom: 6 },
    typeLabel: { fontSize: 13, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    typeDesc: { fontSize: 11, color: Colors.textMuted, lineHeight: 16 },
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' },
    modal: { backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.xxl, paddingBottom: 44 },
    modalWide: { maxWidth: 640, width: '100%', alignSelf: 'center' },
    modalTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: Spacing.lg },
    modalTitle: { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary, textAlign: 'center' },
    label: { fontSize: 12, color: Colors.textSecondary, fontWeight: '600', marginBottom: 6, marginTop: Spacing.md },
    input: {
        backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border,
        borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 10,
        color: Colors.textPrimary, fontSize: 14,
    },
    modalBtns: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.xxl },
    modalBtn: { flex: 1, paddingVertical: 13, borderRadius: Radius.sm, alignItems: 'center' },
    // Bug fix: modalBtn is always given a saturated background (Colors.muted
    // or Colors.primary) inline — Colors.textPrimary text on top of either
    // is illegible in the light "Warm Paper" theme. Same fix as
    // LoginScreen/ReportsScreen.
    modalBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
    strategyIntro: { fontSize: 13, color: Colors.textMuted, marginBottom: Spacing.lg, lineHeight: 20, textAlign: 'center' },
    actionCard: { backgroundColor: Colors.bg, borderRadius: 10, padding: 14, marginBottom: Spacing.md, borderLeftWidth: 4 },
    actionHeader: { marginBottom: 6 },
    priorityBadge: { alignSelf: 'flex-start', paddingHorizontal: Spacing.sm, paddingVertical: 3, borderRadius: Radius.sm },
    priorityText: { fontSize: 10, fontWeight: 'bold' },
    actionTitle: { fontSize: 14, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 6 },
    actionDetail: { fontSize: 13, color: Colors.textSecondary, lineHeight: 20 },
    metricPill: { backgroundColor: Colors.surface, borderRadius: Radius.sm, paddingHorizontal: 10, paddingVertical: 5, marginTop: Spacing.sm, alignSelf: 'flex-start' },
    metricText: { fontSize: 11, color: Colors.primary, fontWeight: '600' },
    strategyFooter: { fontSize: 11, color: Colors.textMuted, textAlign: 'center', marginTop: Spacing.lg, fontStyle: 'italic' },
    dailyActionsBox: { backgroundColor: Colors.bg, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginTop: Spacing.lg, marginBottom: 4 },
    dailyActionsTitle: { fontSize: 9, fontWeight: '700', color: Colors.textMuted, letterSpacing: 1, marginBottom: Spacing.sm },
    dailyActionRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginBottom: Spacing.sm },
    dailyActionNum: { width: 20, height: 20, borderRadius: 10, backgroundColor: Colors.primary, alignItems: 'center', justifyContent: 'center' },
    dailyActionNumText: { fontSize: 10, fontWeight: '700', color: '#fff' },
    dailyActionText: { flex: 1, fontSize: 12, color: Colors.textPrimary, lineHeight: 17 },

    // Plan modal — Bridge tab (adapted from the retired GoalBridgeScreen)
    planTabs: { flexDirection: 'row', backgroundColor: Colors.bg, borderRadius: 10, padding: 4, marginBottom: Spacing.lg, gap: 4 },
    planTab: { flex: 1, paddingVertical: Spacing.sm, borderRadius: Radius.sm, alignItems: 'center' },
    planTabInner: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    planTabActive: { backgroundColor: Colors.primary },
    planTabText: { fontSize: 12, fontWeight: '700', color: Colors.textMuted },
    planTabTextActive: { color: '#fff' },

    assessmentCard: { backgroundColor: Colors.bg, borderRadius: 14, borderLeftWidth: 4, padding: Spacing.lg, marginBottom: Spacing.xl, gap: Spacing.md },
    assessmentHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.sm },
    assessmentLabel: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    feasibilityBadge: { borderRadius: Radius.sm, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1 },
    feasibilityText: { fontSize: 10, fontWeight: '700' },
    assessmentRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    assessmentRowLabel: { fontSize: 12, color: Colors.textSecondary, flex: 1 },
    assessmentRowValue: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    timelineNote: { fontSize: 10, color: Colors.textMuted, marginLeft: 4 },
    approachBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.pill },
    approachBadgeText: { color: Colors.primary, fontWeight: '700', fontSize: 12 },
    probabilityContainer: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, flex: 1 },
    probabilityBar: { flex: 1, height: 6, backgroundColor: Colors.surface, borderRadius: 3, overflow: 'hidden' },
    probabilityFill: { height: '100%' },
    probabilityPercent: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary },
    readinessNarrative: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18, marginTop: 4 },

    roadmapNode: { flexDirection: 'row', gap: Spacing.md, marginBottom: Spacing.sm },
    timelineNodeContainer: { alignItems: 'center', width: 30 },
    timelineNode: { width: 12, height: 12, borderRadius: 6 },
    timelineConnector: { width: 2, height: 30, backgroundColor: Colors.border, marginTop: 4 },
    roadmapCard: { flex: 1, backgroundColor: Colors.bg, borderRadius: 10, padding: Spacing.md, borderLeftWidth: 2, borderLeftColor: Colors.primary },
    roadmapCardTitle: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4 },
    roadmapCardMonth: { fontSize: 10, color: Colors.textMuted, marginBottom: 6 },
    roadmapCardContribution: { fontSize: 12, fontWeight: '700' },

    milestoneCard: { backgroundColor: Colors.bg, borderRadius: Radius.md, padding: Spacing.md, marginBottom: 10, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderLeftWidth: 3, borderLeftColor: Colors.primary },
    milestoneLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
    milestoneDot: { width: 12, height: 12, borderRadius: 6 },
    milestoneContent: { flex: 1 },
    milestoneMonth: { fontSize: 10, color: Colors.textMuted, fontWeight: '600', marginBottom: 2 },
    milestoneDescription: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary },
    milestoneValue: { fontSize: 13, fontWeight: '800', color: Colors.textPrimary },
    milestoneVariance: { fontSize: 11, fontWeight: '700', marginTop: 3 },

    ctaButton: { backgroundColor: Colors.income, borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginTop: Spacing.sm, marginBottom: Spacing.sm },
    ctaButtonText: { fontSize: 14, fontWeight: '700', color: '#fff' },
});
