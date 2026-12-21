import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
    SafeAreaView, ScrollView, View, Text,
    TouchableOpacity, StyleSheet, TextInput, Modal, Platform, useWindowDimensions,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FocusTaskBanner from '../components/FocusTaskBanner';
import FooterNav from '../components/FooterNav';
import { computeBudgetVsActual, getMonthlyExpenseAverage, computeEnhancedPnL, formatCurrency } from '../utils/finance';
import { totalMonthlyLoanBurden } from '../utils/loanMath';
import { performFinancialDiagnosis } from '../utils/financialDiagnosisEngine';
import { generateExpenseReductionActions } from '../utils/actionRecommendationEngine';
import { generateAutoBudget, AutoBudgetSuggestion } from '../utils/budgetEngine';
import { isBudgetPeriodLapsed } from '../utils/budgetPeriod';
import { computeGoalBudgetAlignment } from '../utils/goalAlignment';
import { computeSmartBudgetRevenue } from '../utils/smartBudget';
import { computeBudgetIntelligence } from '../utils/budgetIntelligence';
import { computeBudgetHealth, BudgetHealthFactorKey, BUDGET_HEALTH_SCORE_CUTOFFS } from '../utils/budgetHealth';
import { computeBudgetHealthIntelligence } from '../utils/metricIntelligence';
import NextStepLink from '../components/NextStepLink';
import Collapsible from '../components/Collapsible';
import ProfitCashImpactCard from '../components/ProfitCashImpactCard';
import { computeProfitCashImpact } from '../utils/impactChain';
import { Budget } from '../types';
import { showAlert, confirmAction } from '../utils/webAlert';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { canWriteBusinessData, canDeleteRecords } from '../utils/rolePermissions';
import { t, TranslationKey } from '../utils/i18n';

const BUDGET_HEALTH_FACTOR_LABEL_KEY: Record<BudgetHealthFactorKey, TranslationKey> = {
    forecastAccuracy: 'budgetHealthFactorForecastAccuracy',
    revenuePredictability: 'budgetHealthFactorRevenuePredictability',
    expensePredictability: 'budgetHealthFactorExpensePredictability',
    cashCoverage: 'budgetHealthFactorCashCoverage',
    budgetVariance: 'budgetHealthFactorBudgetVariance',
    reserveAdequacy: 'budgetHealthFactorReserveAdequacy',
    scenarioResilience: 'budgetHealthFactorScenarioResilience',
};
function budgetHealthScoreColor(score: number): string {
    return score >= BUDGET_HEALTH_SCORE_CUTOFFS.healthy ? Colors.income : score >= BUDGET_HEALTH_SCORE_CUTOFFS.warning ? Colors.warning : Colors.expense;
}

const FAVORABILITY_COLOR: Record<'favorable' | 'unfavorable' | 'on_track', string> = {
    favorable: Colors.income, unfavorable: Colors.expense, on_track: Colors.textMuted,
};

const EXPENSE_CATEGORIES = [
    'Office & Admin', 'Salaries', 'Marketing', 'Equipment', 'Software',
    'Rent', 'Utilities', 'Transport', 'Insurance', 'Professional Fees',
    'Supplies', 'Maintenance', 'Travel', 'Training', 'Other',
];

// Budget Strategy (the planning/adjust-and-simulate tool) and Budget
// Intelligence (the narrative/health-score analysis layer) each restate
// revenue/commitments/profit the Overview tab's own Financial Overview
// card and per-category table already show at a glance -- same
// tab-gated-not-stacked pattern Risk Management and Cash Flow already use
// for their own secondary analysis, rather than three overlapping
// "how's my revenue doing" sections stacked in one scroll.
type Tab = 'overview' | 'strategy' | 'intelligence';
const TABS: { key: Tab; icon: IconName; labelKey: TranslationKey }[] = [
    { key: 'overview',     icon: 'list',         labelKey: 'budgetTabOverview' },
    { key: 'strategy',     icon: 'bar-chart-2',  labelKey: 'budgetTabStrategy' },
    { key: 'intelligence', icon: 'zap',          labelKey: 'budgetTabIntelligence' },
];

// Financial Overview's revenue/COGS/asset targets are stored the exact
// same way any other category budget is (a Budget row, matched by
// category name) rather than a new data shape -- same pattern the
// "Loan Repayments" synthesized row already uses to recognize a
// category by name. Reserved so they never collide with a real
// user-named expense category.
const RESERVED_CATEGORY = {
    revenue: 'Revenue Target',
    cogs: 'Cost of Goods Budget',
    asset: 'Asset Purchase Budget',
} as const;
const RESERVED_CATEGORY_SET = new Set<string>(Object.values(RESERVED_CATEGORY));

// One editable target cell in the Financial Overview card -- local text
// state so typing isn't fought by the parent re-rendering on every
// keystroke, committed (via onCommit -> saveReservedTarget) on blur rather
// than per-keystroke so partial input while typing never gets saved as a
// real budget value.
function EditableTargetField({ value, currency, onCommit }: { value: number; currency: string; onCommit: (v: string) => void }) {
    const [text, setText] = useState(value > 0 ? String(Math.round(value)) : '');
    useEffect(() => { setText(value > 0 ? String(Math.round(value)) : ''); }, [value]);
    return (
        <View style={s.overviewInputWrap}>
            <Text style={s.overviewInputPrefix}>{currency}</Text>
            <TextInput
                style={s.overviewInput}
                value={text}
                onChangeText={setText}
                onEndEditing={() => onCommit(text)}
                keyboardType="decimal-pad"
                placeholder="0"
                placeholderTextColor={Colors.textMuted}
            />
        </View>
    );
}

export default function BudgetScreen() {
    const { transactions, budgets: allBudgets, addBudget, updateBudget, deleteBudget, settings, navigate, navParams, finance, loans, invoices, inventory, goals, assets, forecastHistory, userRole, language } = useApp() as ReturnType<typeof useApp>;
    const { currency } = settings;
    const canWrite = canWriteBusinessData(userRole);
    const canDelete = canDeleteRecords(userRole);
    const savingBudgetRef = useRef(false);

    // Financial Overview's Revenue/COGS/Asset targets live in the same
    // Budget[] list (see RESERVED_CATEGORY above), but every pre-existing
    // consumer below -- the per-category table, the Adjust & Simulate list,
    // totalBudgeted, empty-state checks -- expects `budgets` to mean real,
    // user-named expense categories only. Filtering them out here once
    // keeps all of that code unchanged instead of threading an exclusion
    // check through every call site.
    const budgets = useMemo(() => allBudgets.filter(b => !RESERVED_CATEGORY_SET.has(b.category)), [allBudgets]);

    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom
    // sheets so they don't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const monthLabel   = now.toLocaleString('default', { month: 'long', year: 'numeric' });

    const [tab, setTab] = useState<Tab>(
        (['overview', 'strategy', 'intelligence'] as Tab[]).includes(navParams?.tab as Tab) ? (navParams!.tab as Tab) : 'overview'
    );

    const [showForm,    setShowForm]    = useState(false);
    const [editingId,   setEditingId]   = useState<string | null>(null);
    const [category,    setCategory]    = useState('');
    const [amount,      setAmount]      = useState('');
    const [customCat,   setCustomCat]   = useState('');
    const [showCatPick, setShowCatPick] = useState(false);
    const [showAutoGen, setShowAutoGen] = useState(false);
    const [excludedCats, setExcludedCats] = useState<Set<string>>(new Set());
    const [adjustMode, setAdjustMode] = useState(false);
    const [adjustedAmounts, setAdjustedAmounts] = useState<Record<string, string>>({});
    // Which of Smart Budget Builder's three revenue scenarios is currently
    // driving Budget Intelligence's actual-vs-target check and the
    // Auto-Generated Budget's category scaling below -- tapping a scenario
    // cell re-runs both against that number instead of always the base
    // case. Defaults to 'base' to match this screen's prior fixed behavior.
    const [selectedScenario, setSelectedScenario] = useState<'conservative' | 'base' | 'growth'>('base');

    const bva = useMemo(() => computeBudgetVsActual(transactions, budgets, currentMonth), [transactions, budgets, currentMonth]);

    // Smart Budget Builder's revenue half -- see smartBudget.ts's own doc
    // comment. The Financial Overview card below now gives revenue a real,
    // owner-set target (stored the same way any other budget line is, under
    // a reserved category name); once set, that overrides the auto-picked
    // scenario here so Budget Intelligence measures actual revenue against
    // what the owner actually said they're aiming for, not a guess.
    const smartRevenue = useMemo(() => computeSmartBudgetRevenue(transactions, currency), [transactions, currency]);
    const manualRevenueTarget = allBudgets.find(b => b.category === RESERVED_CATEGORY.revenue)?.monthlyAmount;
    const selectedRevenue = manualRevenueTarget && manualRevenueTarget > 0
        ? manualRevenueTarget
        : smartRevenue.available ? smartRevenue.scenarios[selectedScenario] : 0;
    const budgetIntel = useMemo(
        () => computeBudgetIntelligence(transactions, budgets, currentMonth, selectedRevenue, currency),
        [transactions, budgets, currentMonth, selectedRevenue, currency],
    );
    // Budget Health: a separate 0-100 indicator for "how much should this
    // business trust its own budget/forecast right now" -- distinct from
    // the general Financial Health Score, built from signals this app
    // already computes elsewhere. See budgetHealth.ts.
    const budgetHealth = useMemo(
        () => computeBudgetHealth(transactions, budgets, inventory, finance.cashBalance, forecastHistory, currency),
        [transactions, budgets, inventory, finance.cashBalance, forecastHistory, currency],
    );
    // Metric Intelligence pilot -- same Definition/Data-confidence/Trigger
    // treatment as the other seven metrics already covered. Distinct from
    // the "See what makes up the score" factor breakdown below it -- this
    // adds a plain-language definition plus the real 70/45 trigger
    // thresholds the health pill's own color already keys off but never
    // states. See metricIntelligence.ts.
    const budgetHealthIntelligence = useMemo(
        () => computeBudgetHealthIntelligence(budgetHealth, transactions),
        [budgetHealth, transactions],
    );
    const [healthWhyOpen, setHealthWhyOpen] = useState(false);

    // budgets is never empty here and computeBudgetVsActual now filters to
    // the current period only (see finance.ts) -- when every category is
    // from a past period, bva comes back empty even though budgets isn't,
    // which is the moment to say so instead of just showing a bare table.
    const budgetPeriodLapsed = useMemo(() => isBudgetPeriodLapsed(budgets), [budgets]);

    // Does this month's budget actually support any active cost-reduction,
    // cash-reserve, or margin-improvement goal? Those are the goal types a
    // budget can literally help or hurt (see goalAlignment.ts) -- revenue
    // goals have no cost lever to check. Flags the first misaligned one so
    // setting a budget and setting a goal don't silently drift apart.
    const misalignedGoal = useMemo(() => {
        for (const goal of goals ?? []) {
            if (goal.status === 'achieved') continue;
            if (goal.type !== 'cost_reduction' && goal.type !== 'cash_reserve' && goal.type !== 'margin_improvement') continue;
            const alignment = computeGoalBudgetAlignment(goal, budgets, transactions, finance, loans);
            if (alignment.applicable && alignment.status !== 'aligned') {
                return { goal, alignment };
            }
        }
        return null;
    }, [goals, budgets, transactions, finance, loans]);

    const totalBudgeted = budgets.reduce((s, b) => s + b.monthlyAmount, 0);
    const totalActual   = bva.reduce((s, b) => s + b.actual, 0);
    const totalVariance = totalBudgeted - totalActual;
    const overCount     = bva.filter(b => b.status === 'over').length;

    // Active loan repayments are a real monthly cash commitment on top of the
    // budget, so the plan must account for them.
    const loanBurden = totalMonthlyLoanBurden(loans ?? []);

    // Loan repayments are a real monthly commitment (addLoanPayment posts a
    // "Loan Repayment" expense transaction), but they never had a budget
    // category — meaning they never showed up anywhere in this table or the
    // month summary, only as a separate line in the Budget Strategy card
    // below. This synthesizes a "Loan Repayments" row so they're visible
    // and tracked side by side with every other category, unless the user
    // has already manually budgeted a loan-related category themselves.
    const hasManualLoanBudget = budgets.some(b => b.category.toLowerCase().includes('loan'));
    const loanActualThisMonth = transactions
        .filter(tx => tx.type === 'expense' && tx.category === 'Loan Repayment' && (tx.date || '').startsWith(currentMonth))
        .reduce((s, tx) => s + (tx.amount ?? 0), 0);

    // Financial Overview's real actuals -- revenue and cost-of-goods scoped
    // to this period only (not finance.income/.expense, which are
    // all-time cumulative totals), and asset purchases from the real Asset
    // register rather than a guess.
    const monthTransactions = useMemo(
        () => transactions.filter(tx => (tx.date || '').startsWith(currentMonth)),
        [transactions, currentMonth]
    );
    const revenueActualThisMonth = useMemo(
        () => monthTransactions.filter(tx => tx.type === 'income').reduce((s, tx) => s + (tx.amount ?? 0), 0),
        [monthTransactions]
    );
    const monthPnL = useMemo(() => computeEnhancedPnL(monthTransactions, assets), [monthTransactions, assets]);
    const cogsActualThisMonth = monthPnL.cogs;
    const assetPurchasesActualThisMonth = useMemo(
        () => (assets ?? []).filter(a => (a.purchaseDate || '').startsWith(currentMonth)).reduce((s, a) => s + (a.purchaseCost ?? 0), 0),
        [assets, currentMonth]
    );
    const cogsTargetBudget = allBudgets.find(b => b.category === RESERVED_CATEGORY.cogs)?.monthlyAmount ?? 0;
    const assetTargetBudget = allBudgets.find(b => b.category === RESERVED_CATEGORY.asset)?.monthlyAmount ?? 0;

    // Shared save path for the three editable Financial Overview targets --
    // same addBudget/updateBudget calls any other category budget uses, just
    // keyed by the reserved category name instead of a user-picked one.
    const saveReservedTarget = (category: string, valueStr: string) => {
        const amt = parseFloat(valueStr);
        if (isNaN(amt) || amt < 0) return;
        const existing = allBudgets.find(b => b.category === category);
        if (existing) {
            if (existing.monthlyAmount !== amt) updateBudget(existing.id, { monthlyAmount: amt, period: currentMonth });
        } else if (amt > 0) {
            addBudget({ id: '', category, monthlyAmount: amt, period: currentMonth });
        }
    };

    const displayBva = useMemo(() => {
        if (hasManualLoanBudget || loanBurden <= 0) return bva;
        const variance = loanBurden - loanActualThisMonth;
        const variancePct = loanBurden > 0 ? (variance / loanBurden) * 100 : 0;
        const loanRow = {
            category: 'Loan Repayments',
            budgeted: loanBurden,
            actual: loanActualThisMonth,
            variance,
            variancePct,
            status: (Math.abs(variancePct) <= 5 ? 'on_track' : variance < 0 ? 'over' : 'under') as 'on_track' | 'over' | 'under',
        };
        return [loanRow, ...bva];
    }, [bva, hasManualLoanBudget, loanBurden, loanActualThisMonth]);
    const displayTotalBudgeted = totalBudgeted + (hasManualLoanBudget || loanBurden <= 0 ? 0 : loanBurden);
    const displayTotalActual   = displayBva.reduce((s, b) => s + b.actual, 0);
    const displayTotalVariance = displayTotalBudgeted - displayTotalActual;
    const displayOverCount     = displayBva.filter(b => b.status === 'over').length;
    const displayOverAmount    = displayBva.filter(b => b.status === 'over').reduce((s, b) => s + Math.abs(b.variance), 0);

    // Average monthly spend per category from past transactions — used to suggest
    // a realistic budget instead of guessing.
    const pastAvgByCat = useMemo(() => {
        const acc: Record<string, { total: number; months: Set<string> }> = {};
        transactions.filter(tx => tx.type === 'expense').forEach(tx => {
            const cat = (tx.category || 'Other');
            const month = (tx.date || '').slice(0, 7);
            if (!acc[cat]) acc[cat] = { total: 0, months: new Set() };
            acc[cat].total += (tx.amount ?? 0);
            if (month) acc[cat].months.add(month);
        });
        const avg: Record<string, number> = {};
        Object.entries(acc).forEach(([cat, v]) => { avg[cat] = v.total / Math.max(1, v.months.size); });
        return avg;
    }, [transactions]);

    // Budget strategy: how the planned spend sits against revenue, cash & profit.
    const monthlyRevenue = finance?.income ?? 0;
    const cashBalance = finance?.cashBalance ?? 0;
    // Real spending doesn't stop at whatever's been budgeted so far -- a
    // category with no budget line (Rent, Salaries, COGS, ...) still costs
    // real money every month. Without this, totalCommitments/projectedProfit
    // silently treated every unbudgeted category as zero future spend,
    // which for a business that's only budgeted one or two categories (the
    // normal state early on) wildly overstated projected profit against
    // the real actual profit (finance.profit) below it. "Loan Repayment" is
    // excluded since it's already counted via loanBurden.
    const budgetedCatKeys = useMemo(
        () => new Set(budgets.map(b => b.category.trim().toLowerCase())),
        [budgets]
    );
    const unbudgetedActualSpend = useMemo(() => Object.entries(pastAvgByCat)
        .filter(([cat]) => cat.trim().toLowerCase() !== 'loan repayment' && !budgetedCatKeys.has(cat.trim().toLowerCase()))
        .reduce((s, [, avg]) => s + avg, 0),
        [pastAvgByCat, budgetedCatKeys]
    );
    // Total monthly cash commitments = planned spend + loan repayments +
    // real spend in categories that aren't budgeted yet.
    const totalCommitments = totalBudgeted + loanBurden + unbudgetedActualSpend;
    // Projected profit if you spend your full budget and cover loan repayments.
    const projectedProfit = monthlyRevenue - totalCommitments;
    // A safe cap: keep total commitments within revenue (never plan a loss). For
    // a healthy ~20% margin, aim to keep them under 80% of revenue.
    const safeCap = monthlyRevenue * 0.8;
    const overRevenue = totalCommitments > monthlyRevenue;
    const overSafeCap = totalCommitments > safeCap && !overRevenue;
    // safeCap above is a cap on TOTAL commitments (spend + loan repayments +
    // unbudgeted actual spend), which is what overSafeCap correctly checks
    // against. But the "healthy plan" message showed that same number as
    // "Recommended max spend" -- i.e. how much category budget to set --
    // without netting out the loan repayments and unbudgeted spend already
    // baked into totalCommitments. Following that recommendation literally
    // would push total commitments over the very "over safe cap" warning
    // the sentence claims to be avoiding. budgetEngine.ts's own safeCap
    // (used to scale Auto-Generated Budget suggestions) already nets out
    // loanBurden the same way -- this matches that, plus unbudgeted spend.
    const recommendedMaxSpend = Math.max(0, safeCap - loanBurden - unbudgetedActualSpend);

    // Adjust & Simulate: lets a user drag category amounts around and watch
    // the profit/cash effect and solution update live, before committing
    // anything — rather than editing one category at a time and having to
    // mentally recompute the total effect themselves.
    const scrollRef = useRef<ScrollView>(null);
    const openAdjustMode = () => {
        const seed: Record<string, string> = {};
        budgets.forEach(b => { seed[b.id] = String(b.monthlyAmount); });
        setAdjustedAmounts(seed);
        setAdjustMode(true);
        // The adjust panel lives inside the Budget Strategy card, now its
        // own tab -- switch there (reachable from the sticky header's
        // "Adjust" button on any tab) and jump to the top of its content.
        setTab('strategy');
        scrollRef.current?.scrollTo({ y: 0, animated: true });
    };
    const cancelAdjustMode = () => { setAdjustMode(false); setAdjustedAmounts({}); };
    const applyAdjustments = () => {
        budgets.forEach(b => {
            const newAmt = parseFloat(adjustedAmounts[b.id]);
            if (!isNaN(newAmt) && newAmt >= 0 && newAmt !== b.monthlyAmount) {
                updateBudget(b.id, { monthlyAmount: newAmt });
            }
        });
        setAdjustMode(false);
        setAdjustedAmounts({});
    };
    const adjustedTotalBudgeted = adjustMode
        ? budgets.reduce((s, b) => s + (parseFloat(adjustedAmounts[b.id]) || 0), 0)
        : totalBudgeted;
    const adjustedTotalCommitments = adjustedTotalBudgeted + loanBurden + unbudgetedActualSpend;
    const adjustedProjectedProfit = monthlyRevenue - adjustedTotalCommitments;
    const adjustedOverRevenue = adjustedTotalCommitments > monthlyRevenue;
    const adjustedOverSafeCap = adjustedTotalCommitments > safeCap && !adjustedOverRevenue;
    const pastSuggestion = pastAvgByCat[customCat.trim() || category];

    // Concrete reduction tactics for the categories actually driving spend —
    // reuses the same diagnosis + action engine as the AI Advisor, so budget
    // guidance is specific ("negotiate X vendor, target 15% cut") instead of
    // a generic "you're over budget" flag.
    const expenseTactics = useMemo(() => {
        if (transactions.length < 5) return [];
        const diagnosis = performFinancialDiagnosis(transactions, invoices, finance.cashBalance, getMonthlyExpenseAverage(finance.expense, transactions), settings.currency, loans, inventory, assets, settings.industry);
        return generateExpenseReductionActions(diagnosis, diagnosis.metrics, settings.currency).slice(0, 3);
    }, [transactions, invoices, finance.cashBalance, finance.expense, settings.currency, loans, inventory, assets]);

    // Auto-generated budget: sized against forward-looking revenue, scaled
    // down if trailing spend would exceed a safe share of that projection,
    // so it's an actual affordable plan and not just relabeled spending
    // history. Once Smart Budget Builder has a real scenario available,
    // the selected one (see selectedScenario above) drives this directly --
    // picking "Growth" actually re-scales these suggestions, not just the
    // number shown next to them.
    const autoBudget = useMemo(
        () => generateAutoBudget(transactions, finance, loans ?? [], smartRevenue.available ? selectedRevenue : undefined),
        [transactions, finance, loans, smartRevenue.available, selectedRevenue]
    );

    function openAutoGen() {
        setExcludedCats(new Set());
        setShowAutoGen(true);
    }

    // "Turn into a budget" from a cost_reduction goal on GoalsScreen --
    // lands directly on a ready-to-apply plan instead of the owner having
    // to find and tap Auto-Generate themselves.
    useEffect(() => {
        if (navParams?.openAutoGenForGoal) openAutoGen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    function applyAutoBudget() {
        const toApply = autoBudget.suggestions.filter(s => !excludedCats.has(s.category));
        toApply.forEach((s: AutoBudgetSuggestion) => {
            const existing = budgets.find(b => b.category.toLowerCase() === s.category.toLowerCase());
            if (existing) {
                updateBudget(existing.id, { monthlyAmount: s.monthlyAmount, period: currentMonth });
            } else {
                addBudget({ id: '', category: s.category, monthlyAmount: s.monthlyAmount, period: currentMonth });
            }
        });
        setShowAutoGen(false);
    }

    function openAdd() {
        savingBudgetRef.current = false;
        setEditingId(null);
        setCategory('');
        setAmount('');
        setCustomCat('');
        setShowForm(true);
    }

    function openEdit(b: Budget) {
        savingBudgetRef.current = false;
        setEditingId(b.id);
        setCategory(b.category);
        setAmount(String(b.monthlyAmount));
        setCustomCat('');
        setShowForm(true);
    }

    function handleSave() {
        if (savingBudgetRef.current) return;
        if (!canWrite) { showAlert(t(language, 'readOnlyAccessTitle'), 'Setting a budget is not available for this role.'); return; }
        const cat = customCat.trim() || category;
        const amt = parseFloat(amount);
        if (!cat) { showAlert(t(language, 'error'), 'Please select or enter a category.'); return; }
        if (!amt || amt <= 0) { showAlert(t(language, 'error'), 'Please enter a valid amount.'); return; }

        if (!editingId && budgets.find(b => b.category.toLowerCase() === cat.toLowerCase())) {
            showAlert(t(language, 'budgetDuplicateTitle'), `A budget for "${cat}" already exists. Edit the existing one.`);
            return;
        }
        savingBudgetRef.current = true;

        if (editingId) {
            updateBudget(editingId, { category: cat, monthlyAmount: amt, period: currentMonth });
        } else {
            addBudget({ id: '', category: cat, monthlyAmount: amt, period: currentMonth });
        }
        setShowForm(false);
    }

    function handleDelete(id: string, cat: string) {
        if (!canDelete) { showAlert(t(language, 'notAllowedAlertTitle'), 'Deleting a budget is not available for this role.'); return; }
        confirmAction(t(language, 'budgetDeleteBtn'), `Remove budget for "${cat}"?`, t(language, 'delete'), () => deleteBudget(id));
    }

    function statusColor(status: string) {
        if (status === 'over')     return Colors.expense;
        if (status === 'on_track') return Colors.income;
        return Colors.textMuted;
    }

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <View style={s.headerRow}>
                <TouchableOpacity onPress={() => navigate('dashboard')}>
                    <Text style={s.backBtn}>{t(language, 'riskBackToDashboardLabel')}</Text>
                </TouchableOpacity>
                <Text style={s.screenTitle}>{t(language, 'navBudget')}</Text>
                {budgets.length > 0 && (
                    <TouchableOpacity
                        style={[s.autoBtn, adjustMode && { backgroundColor: Colors.primary }]}
                        onPress={() => (adjustMode ? cancelAdjustMode() : openAdjustMode())}
                    >
                        <View style={s.btnIconRow}>
                            <Icon name={adjustMode ? 'x' : 'sliders'} size={13} color={adjustMode ? '#fff' : Colors.primary} />
                            <Text style={[s.autoBtnText, adjustMode && { color: '#fff' }]}>
                                {adjustMode ? t(language, 'budgetCancelAdjustBtn') : t(language, 'budgetAdjustBtn')}
                            </Text>
                        </View>
                    </TouchableOpacity>
                )}
                {transactions.length >= 5 && (
                    <TouchableOpacity style={s.autoBtn} onPress={openAutoGen}>
                        <View style={s.btnIconRow}>
                            <Icon name="cpu" size={13} color={Colors.primary} />
                            <Text style={s.autoBtnText}>{t(language, 'budgetAutoBtn')}</Text>
                        </View>
                    </TouchableOpacity>
                )}
                <TouchableOpacity style={s.addBtn} onPress={openAdd}>
                    <Text style={s.addBtnText}>{t(language, 'addBtnPlus')}</Text>
                </TouchableOpacity>
            </View>
            {navParams?.focusTask && (
                <View style={{ paddingHorizontal: 16 }}>
                    <FocusTaskBanner focusTask={navParams.focusTask} />
                </View>
            )}

            <View style={s.tabBar}>
                {TABS.map(tb => (
                    <TouchableOpacity key={tb.key} style={[s.tab, tab === tb.key && s.tabActive]} onPress={() => setTab(tb.key)}>
                        <Icon name={tb.icon} size={13} color={tab === tb.key ? Colors.primary : Colors.textMuted} />
                        <Text style={[s.tabText, tab === tb.key && s.tabTextActive]}>{t(language, tb.labelKey)}</Text>
                    </TouchableOpacity>
                ))}
            </View>

            <ScrollView ref={scrollRef} style={s.scroll} contentContainerStyle={s.pad}>
                {tab === 'overview' && (
                <>
                {budgetPeriodLapsed && (
                    <TouchableOpacity style={s.lapsedBanner} onPress={openAutoGen} activeOpacity={0.8}>
                        <Icon name="calendar" size={16} color={Colors.warning} />
                        <View style={{ flex: 1 }}>
                            <Text style={s.lapsedBannerTitle}>{t(language, 'budgetLapsedBannerTitlePrefix')} {monthLabel}</Text>
                            <Text style={s.lapsedBannerText}>
                                You've budgeted before, but nothing's active this month — overspending won't be tracked. Tap to auto-generate, or edit a category below to renew it.
                            </Text>
                        </View>
                    </TouchableOpacity>
                )}

                {misalignedGoal && (
                    <TouchableOpacity
                        style={s.goalMisalignBanner}
                        onPress={() => navigate('goals', { goalId: misalignedGoal.goal.id, planTab: 'alignment' })}
                        activeOpacity={0.8}
                    >
                        <Icon name="git-merge" size={16} color={Colors.expense} />
                        <View style={{ flex: 1 }}>
                            <Text style={s.goalMisalignBannerTitle}>{t(language, 'budgetGoalMisalignTitlePrefix')} "{misalignedGoal.goal.title}"</Text>
                            <Text style={s.goalMisalignBannerText}>{misalignedGoal.alignment.message}</Text>
                        </View>
                    </TouchableOpacity>
                )}

                {/* Month summary */}
                <View style={s.summaryCard}>
                    <Text style={s.summaryMonth}>{monthLabel}</Text>
                    <View style={s.summaryRow}>
                        <View style={s.summaryBox}>
                            <Text style={s.summaryLabel}>{t(language, 'budgetSummaryBudgetedLabel')}</Text>
                            <Text style={[s.summaryVal, { color: Colors.primary }]}>{formatCurrency(displayTotalBudgeted, currency)}</Text>
                        </View>
                        <View style={s.summaryDivider} />
                        <View style={s.summaryBox}>
                            <Text style={s.summaryLabel}>{t(language, 'budgetActualLabel')}</Text>
                            <Text style={[s.summaryVal, { color: Colors.expense }]}>{formatCurrency(displayTotalActual, currency)}</Text>
                        </View>
                        <View style={s.summaryDivider} />
                        <View style={s.summaryBox}>
                            <Text style={s.summaryLabel}>{t(language, 'budgetSummaryOverUnderLabel')}</Text>
                            <Text style={[s.summaryVal, { color: displayTotalVariance >= 0 ? Colors.income : Colors.expense }]}>
                                {displayTotalVariance >= 0 ? '+' : ''}{formatCurrency(displayTotalVariance, currency)}
                            </Text>
                        </View>
                    </View>
                    {!hasManualLoanBudget && loanBurden > 0 && (
                        <Text style={s.loanIncludedNote}>{t(language, 'budgetLoanIncludedPrefix')} {formatCurrency(Math.round(loanBurden), currency)}{t(language, 'budgetLoanIncludedSuffix')}</Text>
                    )}
                    {displayOverCount > 0 && (
                        <View style={s.overAlertRow}>
                            <Icon name="alert-triangle" size={13} color={Colors.expense} />
                            <Text style={s.overAlert}>{displayOverCount} categor{displayOverCount > 1 ? 'ies' : 'y'} over budget by {formatCurrency(displayOverAmount, currency)} combined</Text>
                        </View>
                    )}
                </View>

                {/* Financial Overview -- the business's major money lines
                    (Revenue, Cost of Goods, Operating Expenses, Loan
                    Repayments, Asset Purchases) in one place, actual next to
                    target, so a target can be set or adjusted right where
                    it's compared instead of hunting through separate
                    screens for each one. Revenue/COGS/Asset targets are
                    genuinely discretionary -- editable right here. Operating
                    Expenses is a derived total of the per-category budgets
                    in the table below (editing it here would be ambiguous
                    about which category absorbs the change), and Loan
                    Repayments is a real contractual obligation, not
                    something to budget down -- both shown for the same
                    at-a-glance comparison, just not editable from this row. */}
                <View style={s.summaryCard}>
                    <Text style={s.overviewTitle}>{t(language, 'budgetFinancialOverviewTitlePrefix')} {monthLabel}</Text>
                    <View style={s.overviewHeaderRow}>
                        <Text style={[s.overviewHeaderCell, { flex: 1.3 }]}>{t(language, 'budgetColLine')}</Text>
                        <Text style={s.overviewHeaderCell}>{t(language, 'budgetActualLabel')}</Text>
                        <Text style={s.overviewHeaderCell}>{t(language, 'budgetColTarget')}</Text>
                    </View>

                    <View style={s.overviewRow}>
                        <Text style={[s.overviewLabel, { flex: 1.3 }]}>{t(language, 'revenueLabel')}</Text>
                        <Text style={[s.overviewActual, { color: Colors.income }]}>{formatCurrency(Math.round(revenueActualThisMonth), currency)}</Text>
                        <EditableTargetField value={selectedRevenue} currency={currency} onCommit={(v) => saveReservedTarget(RESERVED_CATEGORY.revenue, v)} />
                    </View>
                    {/* A large gap here is expected, not a bug, when the
                        target hasn't been set yet -- it's Quad360's own
                        {selectedScenario}-case suggestion (a trailing
                        average, not this month's number), same disclaimer
                        the Budget Strategy card below already carries for
                        this exact figure. Without it, an auto-suggested
                        number sitting right next to a real "Actual" column
                        reads as if the two should already be close. */}
                    {!(manualRevenueTarget && manualRevenueTarget > 0) && smartRevenue.available && (
                        <Text style={s.overviewHint}>↳ suggested {selectedScenario}-case revenue (a 6-month average, not a figure you've set) — type your own above, or see Budget Strategy below</Text>
                    )}

                    <View style={s.overviewRow}>
                        <Text style={[s.overviewLabel, { flex: 1.3 }]}>{t(language, 'costOfGoodsSoldLabel')}</Text>
                        <Text style={[s.overviewActual, { color: Colors.expense }]}>{formatCurrency(Math.round(cogsActualThisMonth), currency)}</Text>
                        <EditableTargetField value={cogsTargetBudget} currency={currency} onCommit={(v) => saveReservedTarget(RESERVED_CATEGORY.cogs, v)} />
                    </View>

                    <View style={s.overviewRow}>
                        <Text style={[s.overviewLabel, { flex: 1.3 }]}>{t(language, 'operatingExpensesLabel')}</Text>
                        <Text style={[s.overviewActual, { color: Colors.expense }]}>{formatCurrency(Math.round(displayTotalActual - loanActualThisMonth), currency)}</Text>
                        <Text style={s.overviewFixedVal}>{formatCurrency(Math.round(totalBudgeted), currency)}</Text>
                    </View>
                    <Text style={s.overviewHint}>↳ {t(language, 'budgetEditPerCategoryHint')}</Text>

                    <View style={s.overviewRow}>
                        <Text style={[s.overviewLabel, { flex: 1.3 }]}>{t(language, 'budgetLoanRepaymentsLabel')}</Text>
                        <Text style={[s.overviewActual, { color: Colors.expense }]}>{formatCurrency(Math.round(loanActualThisMonth), currency)}</Text>
                        <Text style={s.overviewFixedVal}>{formatCurrency(Math.round(loanBurden), currency)}</Text>
                    </View>
                    {loanBurden > 0 && <Text style={s.overviewHint}>↳ {t(language, 'budgetLoanRegisterHint')}</Text>}

                    <View style={s.overviewRow}>
                        <Text style={[s.overviewLabel, { flex: 1.3 }]}>{t(language, 'budgetAssetPurchasesLabel')}</Text>
                        <Text style={[s.overviewActual, { color: Colors.expense }]}>{formatCurrency(Math.round(assetPurchasesActualThisMonth), currency)}</Text>
                        <EditableTargetField value={assetTargetBudget} currency={currency} onCommit={(v) => saveReservedTarget(RESERVED_CATEGORY.asset, v)} />
                    </View>
                </View>

                <NextStepLink text={t(language, 'budgetSeeFullPlanLink')} onPress={() => setTab('strategy')} />
                <NextStepLink text={t(language, 'budgetSeeNarrativeLink')} onPress={() => setTab('intelligence')} />
                </>
                )}

                {tab === 'strategy' && (
                <>
                {/* Budget Strategy — revenue, cash, and profit impact of the plan.
                    Show whenever there's something meaningful to assess: a budget,
                    an active loan (so its repayment burden is visible), or revenue. */}
                {(budgets.length > 0 || loanBurden > 0 || monthlyRevenue > 0) && (() => {
                    const dCommitments = adjustMode ? adjustedTotalCommitments : totalCommitments;
                    const dProfit      = adjustMode ? adjustedProjectedProfit  : projectedProfit;
                    const dOverRevenue = adjustMode ? adjustedOverRevenue      : overRevenue;
                    const dOverSafeCap = adjustMode ? adjustedOverSafeCap      : overSafeCap;
                    const dBudgeted    = adjustMode ? adjustedTotalBudgeted    : totalBudgeted;
                    // Real current profit (not revenue) — computeProfitCashImpact's severity
                    // check reads "monthlyDelta as a % of currentProfit", so feeding it revenue
                    // here (as this card used to) silently checked "% of revenue" instead,
                    // which flags almost any real budget as "caution" even at a healthy margin,
                    // contradicting the "Healthy plan" verdict shown right above it. Deriving the
                    // delta as dProfit - actualCurrentProfit keeps the displayed projected-profit
                    // figure identical to dProfit above while fixing the severity math.
                    const actualCurrentProfit = finance?.profit ?? 0;
                    return (
                    <View style={s.strategyCard}>
                        <View style={s.strategyHeaderRow}>
                            <View style={s.titleIconRow}>
                                <Icon name="bar-chart-2" size={14} color={Colors.textPrimary} />
                                <Text style={s.strategyTitle}>{t(language, 'budgetStrategyTitle')}</Text>
                            </View>
                            {budgets.length > 0 && !adjustMode && (
                                <TouchableOpacity onPress={openAdjustMode}>
                                    <View style={s.btnIconRow}>
                                        <Icon name="sliders" size={12} color={Colors.primary} />
                                        <Text style={s.adjustToggle}>{t(language, 'budgetAdjustSimulateLink')}</Text>
                                    </View>
                                </TouchableOpacity>
                            )}
                        </View>

                        <View style={s.strategyRow}>
                            <Text style={s.strategyLabel}>{t(language, 'budgetMonthlyRevenueLabel')}</Text>
                            <Text style={s.strategyVal}>{formatCurrency(monthlyRevenue, currency)}</Text>
                        </View>
                        <View style={s.strategyRow}>
                            <Text style={s.strategyLabel}>{t(language, 'budgetCashBalanceLabel')}</Text>
                            <Text style={[s.strategyVal, { color: cashBalance < 0 ? Colors.expense : Colors.textPrimary }]}>{formatCurrency(cashBalance, currency)}</Text>
                        </View>

                        {adjustMode ? (
                            <View style={s.adjustList}>
                                {budgets.map(b => (
                                    <View key={b.id} style={s.adjustRow}>
                                        <Text style={s.adjustCat} numberOfLines={1}>{b.category}</Text>
                                        <View style={s.adjustInputWrap}>
                                            <Text style={s.adjustCurrency}>{currency}</Text>
                                            <TextInput
                                                style={s.adjustInput}
                                                value={adjustedAmounts[b.id] ?? String(b.monthlyAmount)}
                                                onChangeText={v => setAdjustedAmounts(prev => ({ ...prev, [b.id]: v }))}
                                                keyboardType="decimal-pad"
                                            />
                                        </View>
                                    </View>
                                ))}
                            </View>
                        ) : (
                            <View style={s.strategyRow}>
                                <Text style={s.strategyLabel}>{t(language, 'budgetTotalPlannedSpendLabel')}</Text>
                                <Text style={s.strategyVal}>{formatCurrency(dBudgeted, currency)}</Text>
                            </View>
                        )}

                        {loanBurden > 0 && (
                            <View style={s.strategyRow}>
                                <Text style={s.strategyLabel}>{t(language, 'budgetLoanRepaymentsMonthlyLabel')}</Text>
                                <Text style={[s.strategyVal, { color: Colors.expense }]}>{formatCurrency(loanBurden, currency)}</Text>
                            </View>
                        )}
                        {unbudgetedActualSpend > 0 && (
                            <View style={s.strategyRow}>
                                <Text style={s.strategyLabel}>{t(language, 'budgetOtherActualExpensesLabel')}</Text>
                                <Text style={[s.strategyVal, { color: Colors.expense }]}>{formatCurrency(unbudgetedActualSpend, currency)}</Text>
                            </View>
                        )}
                        {(loanBurden > 0 || unbudgetedActualSpend > 0) && (
                            <View style={s.strategyRow}>
                                <Text style={[s.strategyLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'budgetTotalMonthlyCommitmentsLabel')}</Text>
                                <Text style={[s.strategyVal, { fontWeight: '700' }]}>{formatCurrency(dCommitments, currency)}</Text>
                            </View>
                        )}
                        <View style={[s.strategyRow, { borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: 8, marginTop: 4 }]}>
                            <Text style={[s.strategyLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'budgetProjectedProfitLabel')}{loanBurden > 0 ? ` ${t(language, 'budgetAndLoansSuffix')}` : ''}</Text>
                            <Text style={[s.strategyVal, { color: dProfit >= 0 ? Colors.income : Colors.expense, fontWeight: '800' }]}>
                                {formatCurrency(dProfit, currency)}
                            </Text>
                        </View>

                        <View style={[s.strategyVerdict, { backgroundColor: (dOverRevenue ? Colors.expense : dOverSafeCap ? Colors.warning : Colors.income) + '18', borderColor: dOverRevenue ? Colors.expense : dOverSafeCap ? Colors.warning : Colors.income }]}>
                            <Icon name={dOverRevenue || dOverSafeCap ? 'alert-triangle' : 'check-circle'} size={14} color={dOverRevenue ? Colors.expense : dOverSafeCap ? Colors.warning : Colors.income} />
                            <Text style={[s.strategyVerdictText, { color: dOverRevenue ? Colors.expense : dOverSafeCap ? Colors.warning : Colors.income }]}>
                                {dOverRevenue
                                    ? `Your monthly commitments (${formatCurrency(dCommitments, currency)}${loanBurden > 0 ? ', incl. loan repayments' : ''}) exceed monthly revenue — this plans a ${formatCurrency(Math.abs(dProfit), currency)} loss and will draw down cash. Cut about ${formatCurrency((dCommitments - safeCap), currency)} to protect profit.`
                                    : dOverSafeCap
                                        ? `Commitments are within revenue but above the safe cap (${formatCurrency(safeCap, currency)}, 80% of revenue). Leaves a thin ${formatCurrency(dProfit, currency)} profit buffer.`
                                        : `Healthy plan: keeps ${formatCurrency(dProfit, currency)} profit (${monthlyRevenue > 0 ? ((dProfit / monthlyRevenue) * 100).toFixed(0) : 0}% margin). Recommended max spend: ${formatCurrency(recommendedMaxSpend, currency)}${loanBurden > 0 ? ' (after loan repayments)' : ''}.`}
                            </Text>
                        </View>

                        {adjustMode ? (
                            <>
                                <ProfitCashImpactCard
                                    impact={computeProfitCashImpact(actualCurrentProfit, cashBalance, dProfit - actualCurrentProfit)}
                                    source="budget"
                                    currency={currency}
                                    onSeeFullPicture={() => navigate('scoreboard')}
                                />
                                <View style={s.adjustBtnRow}>
                                    <TouchableOpacity style={s.adjustCancelBtn} onPress={cancelAdjustMode}>
                                        <Text style={s.adjustCancelText}>{t(language, 'cancel')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={s.adjustApplyBtn} onPress={applyAdjustments}>
                                        <Text style={s.adjustApplyText}>{t(language, 'budgetApplyChangesBtn')}</Text>
                                    </TouchableOpacity>
                                </View>
                            </>
                        ) : (
                            <>
                                {budgets.length > 0 && (
                                    <NextStepLink text={t(language, 'budgetSeeForecastLink')} onPress={() => navigate('cashflow')} />
                                )}
                                <NextStepLink text={t(language, 'budgetModelGrowthLink')} onPress={() => navigate('reports', { reportSection: 'growth', reportTab: 'growth' })} />
                                {budgets.length > 0 && (
                                    <ProfitCashImpactCard
                                        impact={computeProfitCashImpact(actualCurrentProfit, cashBalance, dProfit - actualCurrentProfit)}
                                        source="budget"
                                        currency={currency}
                                        onSeeFullPicture={() => navigate('scoreboard')}
                                    />
                                )}
                            </>
                        )}
                    </View>
                    );
                })()}

                {/* Concrete reduction tactics for your biggest expense categories */}
                {expenseTactics.length > 0 && (
                    <View style={s.strategyCard}>
                        <View style={s.titleIconRow}>
                            <Icon name="scissors" size={14} color={Colors.textPrimary} />
                            <Text style={s.strategyTitle}>{t(language, 'budgetCostReductionTacticsTitle')}</Text>
                        </View>
                        {expenseTactics.map((tac) => (
                            <View key={tac.id} style={s.tacticRow}>
                                <Text style={s.tacticTitle}>{tac.title}</Text>
                                <Text style={s.tacticRationale}>{tac.rationale}</Text>
                                <View style={s.tacticMetaRow}>
                                    <Text style={[s.tacticMeta, { color: Colors.income, fontWeight: '700' }]}>
                                        {t(language, 'budgetSavePrefix')}{formatCurrency(Math.round(tac.expectedImpact), currency)}
                                    </Text>
                                    <View style={s.tacticMetaIconRow}>
                                        <Icon name="clock" size={10} color={Colors.textMuted} />
                                        <Text style={s.tacticMeta}>{tac.timeframe}</Text>
                                    </View>
                                    <View style={s.tacticMetaIconRow}>
                                        <Icon name="check" size={10} color={Colors.textMuted} />
                                        <Text style={s.tacticMeta}>{(tac.successProbability * 100).toFixed(0)}{t(language, 'budgetLikelySuffix')}</Text>
                                    </View>
                                </View>
                            </View>
                        ))}
                    </View>
                )}
                </>
                )}

                {tab === 'intelligence' && (
                <>
                {/* Budget Intelligence -- Revenue vs. target, Net Cash Flow,
                    a synthesized narrative, a WHY explanation per over
                    -budget category, and (folded in below, not a second
                    scorecard) Budget Health's 0-100 trust score for that
                    same narrative. Doesn't replace the per-category table
                    below (still the place to edit a budget); this is the
                    "don't stop at the table" layer on top of it. */}
                {(budgetIntel.available || budgetHealth.available) && (
                    <View style={s.summaryCard}>
                        <View style={s.sheetTitleRow}>
                            <Icon name="zap" size={16} color={Colors.textPrimary} />
                            <Text style={[s.sheetTitle, { marginBottom: 0, flex: 1 }]}>{t(language, 'budgetIntelligenceTitle')}</Text>
                            {budgetHealth.available && (
                                <View style={[s.budgetHealthPill, { borderColor: budgetHealthScoreColor(budgetHealth.score) }]}>
                                    <Text style={[s.budgetHealthPillText, { color: budgetHealthScoreColor(budgetHealth.score) }]}>
                                        {t(language, 'budgetHealthScorePrefix')} {budgetHealth.score}/100
                                    </Text>
                                </View>
                            )}
                        </View>

                        {budgetIntel.available && <Text style={s.intelNarrative}>{budgetIntel.narrative}</Text>}
                        {budgetHealth.narrative && (
                            <Text style={[s.intelNarrative, { color: Colors.expense }]}>{budgetHealth.narrative}</Text>
                        )}

                        {budgetIntel.revenueLine && (
                            <View style={[s.intelRow, { borderLeftColor: FAVORABILITY_COLOR[budgetIntel.revenueLine.favorability] }]}>
                                <Text style={s.intelRowLabel}>{t(language, 'revenueLabel')}</Text>
                                <Text style={s.intelRowVal}>
                                    {formatCurrency(Math.round(budgetIntel.revenueLine.actual), currency)} vs {formatCurrency(Math.round(budgetIntel.revenueLine.budgeted), currency)} target
                                    {' '}({budgetIntel.revenueLine.variancePct >= 0 ? '+' : ''}{budgetIntel.revenueLine.variancePct.toFixed(0)}%)
                                </Text>
                            </View>
                        )}
                        {budgetIntel.netCashFlowLine && (
                            <View style={[s.intelRow, { borderLeftColor: FAVORABILITY_COLOR[budgetIntel.netCashFlowLine.favorability] }]}>
                                <Text style={s.intelRowLabel}>{t(language, 'budgetNetCashFlowLabel')}</Text>
                                <Text style={s.intelRowVal}>
                                    {formatCurrency(Math.round(budgetIntel.netCashFlowLine.actual), currency)} vs {formatCurrency(Math.round(budgetIntel.netCashFlowLine.budgeted), currency)} planned
                                </Text>
                            </View>
                        )}

                        {budgetIntel.explanations.length > 0 && (
                            <View style={{ marginTop: Spacing.sm }}>
                                <Text style={s.intelWhyLabel}>{t(language, 'budgetWhyLabel')}</Text>
                                {budgetIntel.explanations.map((ex, i) => (
                                    <Text key={i} style={[s.intelWhyText, { color: ex.verdict === 'review-needed' ? Colors.expense : Colors.textSecondary }]}>
                                        {ex.message}
                                    </Text>
                                ))}
                            </View>
                        )}

                        {smartRevenue.available && (
                            <Text style={s.intelFootnote}>
                                Revenue target is Quad360's suggested {selectedScenario} case ({formatCurrency(Math.round(selectedRevenue), currency)}/mo) — not yet something you've set yourself. Change it in Auto-Generate Budget below.
                            </Text>
                        )}

                        {budgetHealth.available && (
                            <>
                                <TouchableOpacity style={s.healthWhyBtn} onPress={() => setHealthWhyOpen(o => !o)}>
                                    <Text style={s.healthWhyBtnText}>{t(language, 'budgetHealthWhyBtnLabel')}</Text>
                                    <Text style={s.healthWhyBtnText}>{healthWhyOpen ? '▲' : '▼'}</Text>
                                </TouchableOpacity>
                                {healthWhyOpen && (
                                    <View style={s.healthWhyBox}>
                                        <Text style={s.healthWhyLabel}>{t(language, 'definitionLabel')}</Text>
                                        <Text style={s.healthWhyText}>{budgetHealthIntelligence.definition}</Text>

                                        <Text style={s.healthWhyLabel}>{t(language, 'dataConfidenceLabel')}</Text>
                                        <Text style={s.healthWhyText}>{budgetHealthIntelligence.dataQuality.summary}</Text>
                                        {budgetHealthIntelligence.builtOn.map((line, i) => (
                                            <Text key={i} style={s.healthWhyBullet}>• {line}</Text>
                                        ))}

                                        <Text style={s.healthWhyLabel}>{t(language, 'triggerLabel')}</Text>
                                        <Text style={[s.healthWhyText, { color: Colors.warning, fontWeight: '700' }]}>⚠️ {budgetHealthIntelligence.trigger}</Text>
                                    </View>
                                )}
                            </>
                        )}

                        {budgetHealth.available && (
                            <Collapsible title={`${t(language, 'budgetSeeWhatMakesUpPrefix')} ${budgetHealth.score}${t(language, 'budgetHealthScoreSuffix')}`}>
                                {budgetHealth.factors.map(f => (
                                    <View
                                        key={f.key}
                                        style={[s.intelRow, { borderLeftColor: f.available ? budgetHealthScoreColor(f.score) : Colors.border }]}
                                    >
                                        <Text style={s.intelRowLabel}>{t(language, BUDGET_HEALTH_FACTOR_LABEL_KEY[f.key])}</Text>
                                        <Text style={s.intelRowVal}>
                                            {f.available ? `${f.score}/100 — ${f.explanation}` : f.explanation}
                                        </Text>
                                    </View>
                                ))}
                            </Collapsible>
                        )}
                    </View>
                )}
                </>
                )}

                {tab === 'overview' && (
                <>
                {/* Budget vs actual table */}
                {budgets.length === 0 && displayBva.length === 0 ? (
                    <View style={s.emptyState}>
                        <Text style={s.emptyTitle}>{t(language, 'budgetEmptyTitle')}</Text>
                        <Text style={s.emptySub}>
                            {transactions.length >= 5
                                ? t(language, 'budgetEmptySubAuto')
                                : t(language, 'budgetEmptySubManual')}
                        </Text>
                        {transactions.length >= 5 && (
                            <TouchableOpacity style={s.emptyBtn} onPress={openAutoGen}>
                                <View style={s.btnIconRow}>
                                    <Icon name="cpu" size={14} color="#fff" />
                                    <Text style={s.emptyBtnText}>{t(language, 'budgetAutoGenerateBtn')}</Text>
                                </View>
                            </TouchableOpacity>
                        )}
                        <TouchableOpacity style={[s.emptyBtn, transactions.length >= 5 && s.emptyBtnSecondary]} onPress={openAdd}>
                            <Text style={[s.emptyBtnText, transactions.length >= 5 && s.emptyBtnTextSecondary]}>{t(language, 'budgetAddManuallyBtn')}</Text>
                        </TouchableOpacity>
                    </View>
                ) : (
                    <>
                        {/* Table header */}
                        <View style={s.tableHeader}>
                            <Text style={[s.th, { flex: 2 }]}>{t(language, 'categoryLabel')}</Text>
                            <Text style={s.th}>{t(language, 'navBudget')}</Text>
                            <Text style={s.th}>{t(language, 'budgetActualLabel')}</Text>
                            <Text style={s.th}>{t(language, 'budgetVsBudgetColLabel')}</Text>
                        </View>

                        {displayBva.map((row, i) => {
                            const budget = budgets.find(b => b.category === row.category);
                            // Show the % over/under from the spender's point of view
                            // (spent more than planned = positive/red "over"), not the
                            // raw budget-remaining variance, which showed confusing
                            // signs like "-100%" for a category that was 100% overspent.
                            const overUnderPct = -row.variancePct;
                            return (
                                <TouchableOpacity key={i} style={[s.tableRow, row.status === 'over' && s.overRow]} onPress={() => budget && openEdit(budget)}>
                                    <View style={[s.statusDot, { backgroundColor: statusColor(row.status) }]} />
                                    <Text style={[s.td, { flex: 2, color: Colors.textPrimary, fontWeight: '600' }]} numberOfLines={1}>{row.category}</Text>
                                    <Text style={[s.td, { color: Colors.textSecondary }]}>{formatCurrency(row.budgeted, currency)}</Text>
                                    <Text style={[s.td, { color: row.status === 'over' ? Colors.expense : Colors.textSecondary }]}>{formatCurrency(row.actual, currency)}</Text>
                                    <Text style={[s.td, { color: statusColor(row.status), fontWeight: '700' }]}>
                                        {overUnderPct >= 0 ? '+' : ''}{overUnderPct.toFixed(0)}% {row.status === 'over' ? t(language, 'budgetStatusOverWord') : row.status === 'under' ? t(language, 'budgetStatusUnderWord') : ''}
                                    </Text>
                                </TouchableOpacity>
                            );
                        })}

                        {/* Show budgets with no transactions */}
                        {budgets
                            .filter(b => !displayBva.find(r => r.category === b.category))
                            .map((b, i) => (
                                <TouchableOpacity key={`no-tx-${i}`} style={s.tableRow} onPress={() => openEdit(b)}>
                                    <View style={[s.statusDot, { backgroundColor: Colors.textMuted }]} />
                                    <Text style={[s.td, { flex: 2, color: Colors.textPrimary, fontWeight: '600' }]} numberOfLines={1}>{b.category}</Text>
                                    <Text style={[s.td, { color: Colors.textSecondary }]}>{formatCurrency(b.monthlyAmount, currency)}</Text>
                                    <Text style={[s.td, { color: Colors.textMuted, fontSize: 10 }]}>{t(language, 'budgetNoSpendingYetLabel')}</Text>
                                    <Text style={[s.td, { color: Colors.textMuted, fontWeight: '700' }]}>-</Text>
                                </TouchableOpacity>
                            ))
                        }
                    </>
                )}

                {/* Over-budget callout — kept short: the full profit/cash effect
                    of the budget as a whole is already shown once above in
                    Budget Strategy, so repeating that same full card per
                    category just duplicated the same numbers over and over.
                    Each callout here only adds what's specific to it: how
                    much this one category overspent, and by how much. */}
                {displayBva.filter(r => r.status === 'over').map((r, i) => {
                    const overage = r.actual - r.budgeted;
                    return (
                        <View key={i} style={s.overCard}>
                            <Text style={s.overCardTitle}>{t(language, 'budgetOverBudgetTitlePrefix')} {r.category}</Text>
                            <Text style={s.overCardText}>
                                Spent {formatCurrency(r.actual, currency)} vs {formatCurrency(r.budgeted, currency)} budget
                                {' '}({Math.abs(r.variancePct).toFixed(0)}% over) — {formatCurrency(Math.round(overage), currency)} extra coming out of profit.
                            </Text>
                        </View>
                    );
                })}
                </>
                )}
            </ScrollView>

            {/* Add/Edit modal */}
            <Modal visible={showForm} transparent animationType="slide" onRequestClose={() => setShowForm(false)}>
                <TouchableOpacity style={s.overlay} activeOpacity={1} onPress={() => setShowForm(false)} />
                <View style={[s.sheet, constrainSheetWidth && s.sheetWide]}>
                    <View style={s.sheetHandle} />
                    <Text style={s.sheetTitle}>{editingId ? t(language, 'budgetEditModalTitle') : t(language, 'budgetAddModalTitle')}</Text>

                    {/* Category picker */}
                    <TouchableOpacity style={s.catSelector} onPress={() => setShowCatPick(v => !v)}>
                        <Text style={[s.catSelectorText, !category && { color: Colors.textMuted }]}>
                            {category || t(language, 'budgetSelectCategoryPlaceholder')}
                        </Text>
                        <Icon name={showCatPick ? 'chevron-up' : 'chevron-down'} size={14} color={Colors.textMuted} />
                    </TouchableOpacity>
                    {showCatPick && (
                        <ScrollView style={s.catList} nestedScrollEnabled>
                            {EXPENSE_CATEGORIES.map(cat => (
                                <TouchableOpacity key={cat} style={[s.catOption, category === cat && s.catOptionActive]} onPress={() => { setCategory(cat); setCustomCat(''); setShowCatPick(false); }}>
                                    <Text style={[s.catOptionText, category === cat && s.catOptionTextActive]}>{cat}</Text>
                                </TouchableOpacity>
                            ))}
                        </ScrollView>
                    )}
                    <TextInput
                        style={s.input}
                        placeholder="Or type custom category..."
                        placeholderTextColor={Colors.textMuted}
                        value={customCat}
                        onChangeText={v => { setCustomCat(v); setCategory(''); }}
                    />
                    <TextInput
                        style={s.input}
                        placeholder={`Monthly budget amount (${currency})`}
                        placeholderTextColor={Colors.textMuted}
                        keyboardType="decimal-pad"
                        value={amount}
                        onChangeText={setAmount}
                    />

                    {/* Suggest a budget from this category's past average spend */}
                    {pastSuggestion > 0 && (
                        <TouchableOpacity
                            style={s.suggestChip}
                            onPress={() => setAmount(String(Math.round(pastSuggestion)))}
                        >
                            <View style={[s.btnIconRow, { alignItems: 'flex-start' }]}>
                                <Icon name="zap" size={12} color={Colors.primary} />
                                <Text style={[s.suggestChipText, { flex: 1 }]}>
                                    {t(language, 'budgetSpentAvgPrefix')}{formatCurrency(Math.round(pastSuggestion), currency)}{t(language, 'budgetSpentAvgSuffix')}
                                </Text>
                            </View>
                        </TouchableOpacity>
                    )}

                    <TouchableOpacity style={s.saveBtn} onPress={handleSave}>
                        <Text style={s.saveBtnText}>{editingId ? t(language, 'saveChanges') : t(language, 'budgetAddModalTitle')}</Text>
                    </TouchableOpacity>

                    {editingId && canDelete && (
                        <TouchableOpacity style={s.deleteBtn} onPress={() => {
                            const b = budgets.find(b => b.id === editingId);
                            if (b) { setShowForm(false); setTimeout(() => handleDelete(b.id, b.category), 300); }
                        }}>
                            <Text style={s.deleteBtnText}>{t(language, 'budgetDeleteBtn')}</Text>
                        </TouchableOpacity>
                    )}
                </View>
            </Modal>

            {/* Auto-generate review modal */}
            <Modal visible={showAutoGen} transparent animationType="slide" onRequestClose={() => setShowAutoGen(false)}>
                <TouchableOpacity style={s.overlay} activeOpacity={1} onPress={() => setShowAutoGen(false)} />
                <View style={[s.sheet, constrainSheetWidth && s.sheetWide]}>
                    <View style={s.sheetHandle} />
                    <View style={s.sheetTitleRow}>
                        <Icon name="cpu" size={16} color={Colors.textPrimary} />
                        <Text style={[s.sheetTitle, { marginBottom: 0 }]}>{t(language, 'budgetAutoGeneratedTitle')}</Text>
                    </View>
                    <Text style={s.autoGenSub}>
                        Based on your last 3 months of spending, sized against{' '}
                        {formatCurrency(Math.round(autoBudget.projectedRevenue), currency)} projected revenue next month
                        {autoBudget.loanBurden > 0 ? ` (after ${formatCurrency(Math.round(autoBudget.loanBurden), currency)}/mo loan repayments)` : ''}.
                    </Text>

                    {/* Opened from a cost_reduction goal on GoalsScreen --
                        checks the suggestion against that goal's own target
                        total (same number goalDefaults set the goal's
                        targetValue to: finance.expense * 0.85) instead of
                        leaving the owner to do that comparison by hand. */}
                    {navParams?.budgetGoalTarget != null && (
                        <View style={[s.goalCheckBox, { borderColor: autoBudget.totalSuggested <= navParams.budgetGoalTarget ? Colors.income : Colors.warning }]}>
                            <Text style={[s.goalCheckText, { color: autoBudget.totalSuggested <= navParams.budgetGoalTarget ? Colors.income : Colors.warning }]}>
                                {autoBudget.totalSuggested <= navParams.budgetGoalTarget
                                    ? `✓ This plan totals ${formatCurrency(Math.round(autoBudget.totalSuggested), currency)}/mo — under your ${formatCurrency(Math.round(navParams.budgetGoalTarget), currency)}/mo goal.`
                                    : `⚠ This plan totals ${formatCurrency(Math.round(autoBudget.totalSuggested), currency)}/mo — ${formatCurrency(Math.round(autoBudget.totalSuggested - navParams.budgetGoalTarget), currency)}/mo over your goal. Exclude or trim a category below to close the gap.`}
                            </Text>
                        </View>
                    )}

                    {/* Smart Budget Builder's revenue half -- "don't ask the
                        owner what revenue to expect, suggest a realistic
                        starting point instead" (smartBudget.ts). Tapping a
                        scenario re-scales the category suggestions below
                        against it (via generateAutoBudget's revenueOverride)
                        and updates Budget Intelligence's actual-vs-target
                        check above to match, instead of always measuring
                        against a fixed "Base" case. */}
                    {smartRevenue.available && (
                        <View style={s.revenueScenarioBox}>
                            <Text style={s.revenueScenarioTitle}>{smartRevenue.recommendationLabel}</Text>
                            <View style={s.revenueScenarioRow}>
                                {(['conservative', 'base', 'growth'] as const).map(key => (
                                    <TouchableOpacity
                                        key={key}
                                        style={[s.revenueScenarioCell, selectedScenario === key && s.revenueScenarioCellBase]}
                                        onPress={() => setSelectedScenario(key)}
                                        activeOpacity={0.7}
                                    >
                                        <Text style={s.revenueScenarioLabel}>{key === 'conservative' ? t(language, 'budgetScenarioConservative') : key === 'base' ? t(language, 'budgetScenarioBase') : t(language, 'budgetScenarioGrowth')}</Text>
                                        <Text style={[s.revenueScenarioVal, selectedScenario === key && { color: Colors.primary }]}>
                                            {formatCurrency(Math.round(smartRevenue.scenarios[key]), currency)}
                                        </Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                            <Text style={s.revenueScenarioFootnote}>
                                Based on your last {smartRevenue.windowMonths} month{smartRevenue.windowMonths !== 1 ? 's' : ''} (revenue {smartRevenue.volatility}
                                {smartRevenue.growthTrendPct !== null ? `, trending ${smartRevenue.growthTrendPct >= 0 ? '+' : ''}${smartRevenue.growthTrendPct.toFixed(0)}%` : ''}).
                            </Text>
                        </View>
                    )}

                    {autoBudget.scaled && (
                        <View style={s.autoGenScaledNote}>
                            <Icon name="alert-triangle" size={14} color={Colors.warning} />
                            <Text style={s.autoGenScaledNoteText}>
                                Your recent spending ({formatCurrency(Math.round(autoBudget.totalRaw), currency)}/mo) is above what your
                                projected revenue can safely support — every category below has been scaled down to fit within
                                {' '}{formatCurrency(Math.round(autoBudget.safeCap), currency)}/mo.
                            </Text>
                        </View>
                    )}

                    <ScrollView style={s.autoGenList} nestedScrollEnabled>
                        {autoBudget.suggestions.map(sug => {
                            const excluded = excludedCats.has(sug.category);
                            return (
                                <TouchableOpacity
                                    key={sug.category}
                                    style={[s.autoGenRow, excluded && s.autoGenRowExcluded]}
                                    onPress={() => setExcludedCats(prev => {
                                        const next = new Set(prev);
                                        if (next.has(sug.category)) next.delete(sug.category); else next.add(sug.category);
                                        return next;
                                    })}
                                >
                                    <Icon name={excluded ? 'square' : 'check-square'} size={16} color={excluded ? Colors.textMuted : Colors.primary} />
                                    <Text style={[s.autoGenCat, excluded && s.autoGenTextExcluded]} numberOfLines={1}>{sug.category}</Text>
                                    <View style={{ alignItems: 'flex-end' }}>
                                        <Text style={[s.autoGenAmt, excluded && s.autoGenTextExcluded]}>
                                            {formatCurrency(sug.monthlyAmount, currency)}
                                        </Text>
                                        {sug.monthlyAmount !== sug.rawAverage && (
                                            <Text style={s.autoGenRaw}>{t(language, 'budgetWasPrefix')} {formatCurrency(sug.rawAverage, currency)}</Text>
                                        )}
                                    </View>
                                </TouchableOpacity>
                            );
                        })}
                    </ScrollView>

                    <View style={s.autoGenTotalRow}>
                        <Text style={s.autoGenTotalLabel}>{t(language, 'budgetTotalBudgetLabel')}</Text>
                        <Text style={s.autoGenTotalVal}>
                            {formatCurrency(autoBudget.suggestions.filter(s2 => !excludedCats.has(s2.category)).reduce((sum, s2) => sum + s2.monthlyAmount, 0), currency)}
                        </Text>
                    </View>

                    <TouchableOpacity style={s.saveBtn} onPress={applyAutoBudget}>
                        <Text style={s.saveBtnText}>{t(language, 'budgetApplyBudgetBtn')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={s.deleteBtn} onPress={() => setShowAutoGen(false)}>
                        <Text style={[s.deleteBtnText, { color: Colors.textMuted }]}>{t(language, 'cancel')}</Text>
                    </TouchableOpacity>
                </View>
            </Modal>

            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe:         { flex: 1, backgroundColor: Colors.bg },
    scroll:       { flex: 1, backgroundColor: Colors.bg },
    pad:          { padding: Spacing.lg, paddingBottom: 100 },

    lapsedBanner: {
        flexDirection: 'row', gap: 10, alignItems: 'flex-start',
        backgroundColor: Colors.warning + '18', borderWidth: 1, borderColor: Colors.warning,
        borderRadius: Radius.md, padding: Spacing.md, marginBottom: Spacing.lg,
        ...Shadow.sm,
    },
    lapsedBannerTitle: { fontSize: 13.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: 3 },
    lapsedBannerText:  { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },

    goalMisalignBanner: {
        flexDirection: 'row', gap: 10, alignItems: 'flex-start',
        backgroundColor: Colors.expense + '18', borderWidth: 1, borderColor: Colors.expense,
        borderRadius: Radius.md, padding: Spacing.md, marginBottom: Spacing.lg,
        ...Shadow.sm,
    },
    goalMisalignBannerTitle: { fontSize: 13.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: 3 },
    goalMisalignBannerText:  { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },

    // flexWrap is the safety net: back-link + title + up to 3 conditional
    // buttons (Adjust/Cancel Adjust, Auto, + Add) don't all fit one row on
    // a phone-width screen -- confirmed clipping "+ Add" off-screen at
    // 320-375px CSS width with even just 2 of the 3 buttons showing.
    headerRow:    { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', rowGap: Spacing.sm, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm, gap: Spacing.md },
    backBtn:      { color: Colors.primary, fontSize: 14 },

    tabBar:       { flexDirection: 'row', backgroundColor: Colors.surface, borderBottomWidth: 1, borderBottomColor: Colors.border },
    tab:          { flex: 1, paddingVertical: 12, alignItems: 'center', gap: 3, flexDirection: 'row', justifyContent: 'center' },
    tabActive:    { borderBottomWidth: 3, borderBottomColor: Colors.primary },
    tabText:      { fontSize: 11.5, color: Colors.textMuted, fontWeight: '600' },
    tabTextActive:{ color: Colors.primary },
    screenTitle:  { flex: 1, fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary },
    addBtn:       { backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingHorizontal: 14, paddingVertical: 7 },
    addBtnText:   { color: '#fff', fontSize: 13, fontWeight: '700' },
    autoBtn:      { backgroundColor: Colors.primary + '18', borderWidth: 1, borderColor: Colors.primary, borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 6 },
    autoBtnText:  { color: Colors.primary, fontSize: 13, fontWeight: '700' },
    btnIconRow:   { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
    titleIconRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },

    summaryCard:   { backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    summaryMonth:  { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginBottom: Spacing.md },
    summaryRow:    { flexDirection: 'row', alignItems: 'center' },
    summaryBox:    { flex: 1, alignItems: 'center' },
    summaryLabel:  { fontSize: 10, color: Colors.textMuted, marginBottom: 4 },
    summaryVal:    { fontSize: 18, fontWeight: 'bold' },
    summaryDivider:{ width: 1, backgroundColor: Colors.border, alignSelf: 'stretch', marginHorizontal: Spacing.sm },
    overAlertRow:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, marginTop: 10 },
    overAlert:     { fontSize: 13, color: Colors.expense, fontWeight: '600', textAlign: 'center' },
    loanIncludedNote: { marginTop: Spacing.sm, fontSize: 11, color: Colors.textMuted, textAlign: 'center' },

    overviewTitle: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary, marginBottom: Spacing.md },
    overviewHeaderRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: Colors.border, paddingBottom: 6, marginBottom: 4 },
    overviewHeaderCell: { flex: 1, fontSize: 10, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase' },
    overviewRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8 },
    overviewLabel: { flex: 1, fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    overviewActual: { flex: 1, fontSize: 13, fontWeight: '700' },
    overviewFixedVal: { flex: 1, fontSize: 13, fontWeight: '700', color: Colors.textSecondary },
    overviewHint: { fontSize: 10.5, color: Colors.textMuted, fontStyle: 'italic', marginTop: -4, marginBottom: 6, marginLeft: 2 },
    overviewInputWrap: { flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: 8, paddingVertical: 4 },
    overviewInputPrefix: { fontSize: 12, color: Colors.textMuted, marginRight: 2 },
    overviewInput: { flex: 1, fontSize: 13, fontWeight: '700', color: Colors.textPrimary, padding: 0 },

    strategyCard:  { backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.lg, borderLeftWidth: 3, borderLeftColor: Colors.primary, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    strategyHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
    strategyTitle: { fontSize: 13, fontWeight: '800', color: Colors.textPrimary },
    adjustToggle:  { fontSize: 12, color: Colors.primary, fontWeight: '700' },

    adjustList:    { marginVertical: 6, gap: 6 },
    adjustRow:     { flexDirection: 'row', alignItems: 'center', gap: 8 },
    adjustCat:     { flex: 1, fontSize: 12, color: Colors.textSecondary },
    adjustInputWrap: { flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.bg, borderRadius: 6, borderWidth: 1, borderColor: Colors.border, paddingHorizontal: 8 },
    adjustCurrency:  { fontSize: 12, color: Colors.textMuted, marginRight: 2 },
    adjustInput:     { width: 90, fontSize: 12, color: Colors.textPrimary, paddingVertical: 6, textAlign: 'right' },

    adjustBtnRow:   { flexDirection: 'row', gap: 10, marginTop: Spacing.md },
    adjustCancelBtn:{ flex: 1, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, paddingVertical: Spacing.md, alignItems: 'center' },
    adjustCancelText:{ color: Colors.textSecondary, fontWeight: '700', fontSize: 13 },
    adjustApplyBtn: { flex: 1, backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: Spacing.md, alignItems: 'center' },
    adjustApplyText:{ color: '#fff', fontWeight: '700', fontSize: 13 },
    strategyRow:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 3 },
    strategyLabel: { fontSize: 12, color: Colors.textSecondary },
    strategyVal:   { fontSize: 12, fontWeight: '700', color: Colors.textPrimary },
    strategyVerdict:     { marginTop: Spacing.md, borderRadius: Radius.sm, borderWidth: 1, padding: 10, flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
    strategyVerdictText: { flex: 1, fontSize: 11, fontWeight: '600', lineHeight: 16 },
    forecastLink:        { marginTop: 10, paddingVertical: Spacing.sm },
    forecastLinkText:    { fontSize: 12, color: Colors.primary, fontWeight: '700', textAlign: 'center' },

    suggestChip:     { backgroundColor: Colors.primary + '15', borderRadius: Radius.sm, paddingVertical: Spacing.sm, paddingHorizontal: 10, marginTop: Spacing.sm, marginBottom: 4 },
    suggestChipText: { fontSize: 11, color: Colors.primary, fontWeight: '600' },

    tacticRow: { paddingVertical: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    tacticTitle: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary, marginBottom: 3 },
    tacticRationale: { fontSize: 11, color: Colors.textSecondary, lineHeight: 16, marginBottom: 6 },
    tacticMetaRow: { flexDirection: 'row', gap: 12 },
    tacticMeta: { fontSize: 10, color: Colors.textMuted, fontWeight: '600' },
    tacticMetaIconRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },

    emptyState:    { alignItems: 'center', paddingVertical: 40 },
    emptyTitle:    { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: Spacing.sm },
    emptySub:      { fontSize: 13, color: Colors.textMuted, textAlign: 'center', marginBottom: 20, lineHeight: 20 },
    emptyBtn:      { backgroundColor: Colors.primary, borderRadius: 10, paddingHorizontal: Spacing.xxl, paddingVertical: Spacing.md, marginBottom: 10 },
    emptyBtnText:  { color: '#fff', fontWeight: '700', fontSize: 14 },
    emptyBtnSecondary:     { backgroundColor: 'transparent', borderWidth: 1, borderColor: Colors.border },
    emptyBtnTextSecondary: { color: Colors.textSecondary },

    autoGenSub:        { fontSize: 12, color: Colors.textSecondary, lineHeight: 18, marginBottom: Spacing.md },
    goalCheckBox:      { borderWidth: 1.5, borderRadius: Radius.md, padding: Spacing.sm, marginBottom: Spacing.md },
    goalCheckText:     { fontSize: 12.5, fontWeight: '600', lineHeight: 18 },
    autoGenScaledNote: { backgroundColor: Colors.warning + '18', borderWidth: 1, borderColor: Colors.warning, borderRadius: Radius.sm, padding: 10, marginBottom: Spacing.md, flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
    autoGenScaledNoteText: { flex: 1, fontSize: 11, color: Colors.warning, fontWeight: '600', lineHeight: 16 },
    autoGenList:       { maxHeight: 320, marginBottom: Spacing.md },
    autoGenRow:        { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: Colors.border, gap: 10 },
    autoGenRowExcluded:{ opacity: 0.45 },
    autoGenCat:        { flex: 1, fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    autoGenAmt:        { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    autoGenRaw:        { fontSize: 10, color: Colors.textMuted },
    autoGenTextExcluded: { color: Colors.textMuted },
    autoGenTotalRow:   { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 10, borderTopWidth: 1, borderTopColor: Colors.border, marginBottom: Spacing.md },
    autoGenTotalLabel: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    autoGenTotalVal:   { fontSize: 15, fontWeight: '800', color: Colors.primary },

    tableHeader:   { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.border, paddingLeft: Spacing.xl },
    th:            { flex: 1, fontSize: 10, color: Colors.textMuted, fontWeight: '700', textAlign: 'right' },

    tableRow:      { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.md, borderBottomWidth: 1, borderBottomColor: 'rgba(51,65,85,0.4)' },
    overRow:       { backgroundColor: 'rgba(239,68,68,0.06)' },
    statusDot:     { width: 8, height: 8, borderRadius: 4, marginRight: Spacing.sm, marginLeft: Spacing.xs },
    td:            { flex: 1, fontSize: 12, textAlign: 'right', color: Colors.textSecondary },

    overCard:      { backgroundColor: 'rgba(239,68,68,0.1)', borderWidth: 1, borderColor: Colors.expense, borderRadius: 10, padding: Spacing.md, marginBottom: 10, ...Shadow.sm },
    overCardTitle: { fontSize: 13, fontWeight: '700', color: Colors.expense, marginBottom: 4 },
    overCardText:  { fontSize: 12, color: Colors.textSecondary },

    intelNarrative:  { fontSize: 13, color: Colors.textPrimary, lineHeight: 19, marginBottom: Spacing.md },
    intelRow:        { borderLeftWidth: 3, borderRadius: 8, backgroundColor: Colors.bg, padding: Spacing.sm, marginBottom: Spacing.sm },
    intelRowLabel:   { fontSize: 10.5, fontWeight: '800', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 2 },
    intelRowVal:     { fontSize: 12.5, color: Colors.textPrimary, fontWeight: '600' },
    intelWhyLabel:   { fontSize: 11, fontWeight: '800', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 },
    intelWhyText:    { fontSize: 12, lineHeight: 17, marginBottom: 6 },
    intelFootnote:   { fontSize: 10.5, color: Colors.textMuted, fontStyle: 'italic', marginTop: 4 },
    budgetHealthPill: { borderWidth: 1.5, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    budgetHealthPillText: { fontSize: 11, fontWeight: '800' },

    healthWhyBtn: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    healthWhyBtnText: { fontSize: 11.5, fontWeight: '600', color: Colors.textMuted },
    healthWhyBox: { backgroundColor: Colors.bg, borderRadius: Radius.md, padding: Spacing.md, marginTop: 8, marginBottom: Spacing.sm, gap: 2 },
    healthWhyLabel: { fontSize: 10, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginTop: 8 },
    healthWhyText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },
    healthWhyBullet: { fontSize: 11, color: Colors.textMuted, lineHeight: 16, marginTop: 2 },

    revenueScenarioBox:       { backgroundColor: Colors.bg, borderRadius: 10, padding: Spacing.md, marginBottom: Spacing.md },
    revenueScenarioTitle:     { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: Spacing.sm },
    revenueScenarioRow:       { flexDirection: 'row', gap: Spacing.sm },
    revenueScenarioCell:      { flex: 1, alignItems: 'center', paddingVertical: Spacing.sm, borderRadius: 8, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border },
    revenueScenarioCellBase:  { borderColor: Colors.primary },
    revenueScenarioLabel:     { fontSize: 10, color: Colors.textMuted, fontWeight: '700', textTransform: 'uppercase', marginBottom: 2 },
    revenueScenarioVal:       { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    revenueScenarioFootnote:  { fontSize: 10.5, color: Colors.textMuted, marginTop: Spacing.sm },

    overlay:      { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' },
    sheet:        { backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.xl, paddingBottom: Spacing.huge, ...Shadow.md },
    sheetWide:    { maxWidth: 560, width: '100%', alignSelf: 'center' },
    sheetHandle:  { width: 40, height: 4, backgroundColor: Colors.border, borderRadius: 2, alignSelf: 'center', marginBottom: Spacing.lg },
    sheetTitle:   { fontSize: 18, fontWeight: '700', color: Colors.textPrimary, marginBottom: Spacing.lg },
    sheetTitleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.lg },

    catSelector:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: Colors.bg, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginBottom: 10 },
    catSelectorText: { fontSize: 14, color: Colors.textPrimary },
    catList:       { maxHeight: 180, backgroundColor: Colors.bg, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, marginBottom: 10 },
    catOption:     { padding: Spacing.md, borderBottomWidth: 1, borderBottomColor: Colors.border },
    catOptionActive: { backgroundColor: 'rgba(37,99,235,0.15)' },
    catOptionText: { fontSize: 14, color: Colors.textSecondary },
    catOptionTextActive: { color: Colors.primary, fontWeight: '700' },

    input:        { backgroundColor: Colors.bg, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, color: Colors.textPrimary, marginBottom: Spacing.md, fontSize: 14 },
    saveBtn:      { backgroundColor: Colors.primary, borderRadius: 10, padding: 14, alignItems: 'center', marginBottom: 10 },
    saveBtnText:  { color: '#fff', fontWeight: '700', fontSize: 15 },
    deleteBtn:    { borderRadius: 10, padding: Spacing.md, alignItems: 'center' },
    deleteBtnText:{ color: Colors.expense, fontWeight: '600', fontSize: 14 },
});
