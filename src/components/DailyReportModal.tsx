import React, { useState } from 'react';
import {
    Modal, View, Text, TouchableOpacity, TextInput, ScrollView, StyleSheet, Platform, useWindowDimensions,
} from 'react-native';
import { Colors } from '../theme/colors';
import Icon, { IconName } from './ui/Icon';
import { Transaction, FinancialGoal, FinanceData, BusinessSettings } from '../types';
import { Invoice } from '../types';
import { localDateStr } from '../utils/localDate';
import { computeDailyGoalTargets } from '../utils/dailyGoalTarget';
import { computeCashReconciliation } from '../utils/cashReconciliation';
import { isOverdueIncomeTransaction } from '../utils/overdueTransactions';

interface Props {
    visible: boolean;
    onClose: () => void;
    transactions: Transaction[];
    goals: FinancialGoal[];
    finance: FinanceData;
    settings: BusinessSettings;
    currency: string;
}

export default function DailyReportModal({ visible, onClose, transactions, goals, finance, settings, currency }: Props) {
    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom
    // sheet so it doesn't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    // Purely local and ephemeral -- never persisted, same as every other
    // figure in this modal, which is entirely recomputed from `transactions`
    // on open. A count the cashier types in here is a one-time check against
    // today's own numbers, not a record anything else in the app reads back.
    const [actualCashCounted, setActualCashCounted] = useState('');

    const today = new Date();
    const todayStr = localDateStr(today);
    const dateLabel = today.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const cashRecon = computeCashReconciliation(transactions, todayStr);
    const countedNum = parseFloat(actualCashCounted);
    const hasCount = !isNaN(countedNum);
    const variance = hasCount ? Math.round((countedNum - cashRecon.expectedNetChange) * 100) / 100 : 0;

    // Today's numbers
    const todayTxns = transactions.filter(t => t.date === todayStr);
    const todayRevenue = todayTxns.filter(t => t.type === 'income').reduce((s, t) => s + (Number(t.amount) || 0), 0);
    // Loan principal excluded -- this feeds a "today's profit" P&L verdict.
    const todayExpenses = todayTxns.filter(t => t.type === 'expense').reduce((s, t) => s + (Number(t.amount) || 0) - (Number(t.principalPortion) || 0), 0);
    const todayProfit = todayRevenue - todayExpenses;
    const todaySales = todayTxns.length;

    // Active goal
    const activeGoal = goals.find(g => g.status !== 'achieved' && (g.type === 'revenue_growth' || g.type === 'custom' || g.type === 'margin_improvement' || g.type === 'cost_reduction'));

    // Daily targets from active goal -- same gated-by-goal-type, progress-aware
    // calculation DailyTargetCard uses, so the two don't disagree about the
    // same goal's "today's target" (see computeDailyGoalTargets).
    let dailyRevenueTarget = 0;
    let dailyCostBudget = 0;
    let dailyProfitTarget = 0;
    if (activeGoal) {
        const targets = computeDailyGoalTargets(activeGoal, today);
        dailyRevenueTarget = targets.dailyRevenueTarget;
        dailyCostBudget = targets.dailyCostBudget;
        dailyProfitTarget = targets.dailyProfitTarget;
    }

    // Verdicts
    const revenueOk = dailyRevenueTarget === 0 || todayRevenue >= dailyRevenueTarget;
    const expenseOk = dailyCostBudget === 0 || todayExpenses <= dailyCostBudget;
    const profitPositive = todayProfit > 0;

    let verdict = '';
    let verdictIcon: IconName = 'alert-triangle';
    let verdictColor = Colors.warning;
    if (todaySales === 0) {
        verdictIcon = 'alert-triangle'; verdictColor = Colors.warning;
        verdict = 'No transactions logged today. Make sure to record all your sales and expenses.';
    } else if (revenueOk && expenseOk) {
        verdictIcon = 'check-circle'; verdictColor = Colors.income;
        verdict = 'Great day! You hit your revenue target and stayed within budget.';
    } else if (revenueOk || profitPositive) {
        verdictIcon = 'alert-triangle'; verdictColor = Colors.warning;
        verdict = 'Decent day — but there\'s room to improve. Check your action plan below.';
    } else {
        verdictIcon = 'x-circle'; verdictColor = Colors.expense;
        verdict = 'Tough day. Don\'t worry — tomorrow is a fresh start. See your action plan below.';
    }

    const fmt = (n: number) => {
        const v = isNaN(n) ? 0 : n;
        return `${currency}${Math.round(v).toLocaleString()}`;
    };

    // `remaining` below is in the GOAL's OWN unit, unlike every other figure
    // in this component (today's revenue/expenses/profit, overdue invoices),
    // which are real cash activity and always currency regardless of the
    // goal's own unit. A margin_improvement goal's remaining is a
    // percentage-point gap and a custom goal's can be any owner-defined
    // unit -- same 4-branch currency/%/days/raw-unit convention already
    // established by GoalCard's fmtUnit and GoalsScreen's fmtGoalUnit/
    // fmtCheckpointValue, applied here so this independent "action plan"
    // reimplementation doesn't drift back into the same bug those already
    // fixed (e.g. "you need ₦15 more" for a 15-percentage-point margin gap).
    const fmtGoalUnit = (goal: FinancialGoal, value: number) => {
        const v = isNaN(value) ? 0 : value;
        return goal.unit === '%' ? `${v.toFixed(1)}%`
            : goal.unit === 'days' ? `${Math.round(v)} days`
            : goal.unit === currency ? fmt(v)
            : `${v.toFixed(1)} ${goal.unit}`;
    };

    // Action plan
    const actions: string[] = [];

    // Overdue invoices / transactions
    // isOverdueIncomeTransaction, not a raw status check -- nothing ever
    // writes status: 'overdue' onto a real transaction, so these always
    // read 0 regardless of how much AR was genuinely overdue.
    const overdueInvoiceCount = transactions.filter(t => t.type === 'income' && isOverdueIncomeTransaction(t)).length;
    const overdueInvoiceTotal = transactions.filter(t => t.type === 'income' && isOverdueIncomeTransaction(t)).reduce((s, t) => s + (Number(t.amount) || 0), 0);

    if (todaySales === 0) {
        actions.push('Log all your sales tomorrow — it only takes 30 seconds per sale');
    } else if (!revenueOk && dailyRevenueTarget > 0) {
        const topIncomeCategory = todayTxns.filter(t => t.type === 'income').sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0))[0]?.category || 'your top category';
        const gap = dailyRevenueTarget - todayRevenue;
        actions.push(`Try to make at least ${currency}${Math.round(isNaN(gap) ? 0 : gap).toLocaleString()} more tomorrow — focus on ${topIncomeCategory}`);
    }

    if (!expenseOk && dailyCostBudget > 0) {
        const over = todayExpenses - dailyCostBudget;
        actions.push(`Keep spending under ${currency}${Math.round(isNaN(dailyCostBudget) ? 0 : dailyCostBudget).toLocaleString()} tomorrow — you went ${currency}${Math.round(isNaN(over) ? 0 : over).toLocaleString()} over today`);
    }

    if (overdueInvoiceCount > 0) {
        actions.push(`Follow up on ${overdueInvoiceCount} unpaid invoice${overdueInvoiceCount !== 1 ? 's' : ''} — you\'re owed ${currency}${Math.round(isNaN(overdueInvoiceTotal) ? 0 : overdueInvoiceTotal).toLocaleString()}`);
    }

    if (profitPositive && revenueOk && expenseOk && activeGoal) {
        const deadline = new Date(activeGoal.deadline);
        const daysLeft = Math.max(1, Math.ceil((deadline.getTime() - today.getTime()) / 86400000));
        const remaining = Math.max(0, activeGoal.targetValue - activeGoal.currentValue);
        actions.push(`Great day! Keep it up — you need ${fmtGoalUnit(activeGoal, remaining)} more to hit your ${activeGoal.title} by the deadline (${daysLeft} days left)`);
    }

    if (profitPositive && todayProfit > 0) {
        actions.push(`You made ${currency}${Math.round(isNaN(todayProfit) ? 0 : todayProfit).toLocaleString()} profit today. Well done!`);
    }

    // Ensure at least one action
    if (actions.length === 0) {
        actions.push('Keep logging your transactions daily — consistency is key to understanding your business');
    }

    // Keep only 3 actions
    const topActions = actions.slice(0, 3);

    const pct = (actual: number, target: number) => {
        if (!target) return '';
        const p = Math.round((actual / target) * 100);
        return ` (target: ${fmt(target)} — ${isNaN(p) ? 0 : p}%)`;
    };

    const expensePct = (actual: number, budget: number) => {
        if (!budget) return '';
        const over = actual - budget;
        if (over <= 0) return ` (budget: ${fmt(budget)} — under budget)`;
        const p = Math.round((over / budget) * 100);
        return ` (budget: ${fmt(budget)} — ${isNaN(p) ? 0 : p}% over)`;
    };

    return (
        <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
            <View style={s.overlay}>
                <View style={[s.sheet, constrainSheetWidth && s.sheetWide]}>
                    <ScrollView showsVerticalScrollIndicator={false}>
                        {/* Header */}
                        <Text style={s.heading}>End of Day — {dateLabel}</Text>
                        <View style={s.divider} />

                        {/* Today's Summary */}
                        <Text style={s.sectionTitle}>TODAY'S SUMMARY</Text>
                        <View style={s.summaryBlock}>
                            <View style={s.summaryRow}>
                                <Text style={s.summaryKey}>Revenue:</Text>
                                <Text style={[s.summaryVal, { color: Colors.income }]}>
                                    {fmt(todayRevenue)}{dailyRevenueTarget > 0 ? pct(todayRevenue, dailyRevenueTarget) : ''}
                                </Text>
                            </View>
                            <View style={s.summaryRow}>
                                <Text style={s.summaryKey}>Expenses:</Text>
                                <Text style={[s.summaryVal, { color: todayExpenses <= dailyCostBudget ? Colors.textPrimary : Colors.expense }]}>
                                    {fmt(todayExpenses)}{dailyCostBudget > 0 ? expensePct(todayExpenses, dailyCostBudget) : ''}
                                </Text>
                            </View>
                            <View style={s.summaryRow}>
                                <Text style={s.summaryKey}>Profit:</Text>
                                <Text style={[s.summaryVal, { color: todayProfit >= 0 ? Colors.income : Colors.expense }]}>
                                    {todayProfit >= 0 ? '+' : ''}{fmt(todayProfit)}{dailyProfitTarget > 0 ? pct(todayProfit, dailyProfitTarget) : ''}
                                </Text>
                            </View>
                            <View style={s.summaryRow}>
                                <Text style={s.summaryKey}>Sales logged:</Text>
                                <Text style={s.summaryVal}>{todaySales} transaction{todaySales !== 1 ? 's' : ''}</Text>
                            </View>
                        </View>

                        {/* Cash Reconciliation */}
                        {cashRecon.anyCashActivity && (
                            <>
                                <Text style={s.sectionTitle}>CASH RECONCILIATION</Text>
                                <View style={s.summaryBlock}>
                                    <View style={s.summaryRow}>
                                        <Text style={s.summaryKey}>Cash sales:</Text>
                                        <Text style={[s.summaryVal, { color: Colors.income }]}>{fmt(cashRecon.cashIn)}</Text>
                                    </View>
                                    <View style={s.summaryRow}>
                                        <Text style={s.summaryKey}>Cash paid out:</Text>
                                        <Text style={[s.summaryVal, { color: Colors.expense }]}>{fmt(cashRecon.cashOut)}</Text>
                                    </View>
                                    <View style={s.summaryRow}>
                                        <Text style={s.summaryKey}>Expected in drawer:</Text>
                                        <Text style={s.summaryVal}>{cashRecon.expectedNetChange >= 0 ? '+' : ''}{fmt(cashRecon.expectedNetChange)}</Text>
                                    </View>
                                    {cashRecon.byStaff.length > 0 && (
                                        <View style={s.byStaffBlock}>
                                            {cashRecon.byStaff.map(entry => (
                                                <View key={entry.staffId} style={s.summaryRow}>
                                                    <Text style={s.byStaffName}>{entry.name}</Text>
                                                    <Text style={s.byStaffVal}>{entry.expectedNetChange >= 0 ? '+' : ''}{fmt(entry.expectedNetChange)}</Text>
                                                </View>
                                            ))}
                                        </View>
                                    )}
                                    <Text style={s.cashCountLabel}>Actual cash counted (optional)</Text>
                                    <TextInput
                                        style={s.cashCountInput}
                                        value={actualCashCounted}
                                        onChangeText={setActualCashCounted}
                                        keyboardType="numeric"
                                        placeholder={fmt(cashRecon.expectedNetChange)}
                                        placeholderTextColor={Colors.textMuted}
                                    />
                                    {hasCount && (
                                        <Text style={[s.varianceText, { color: variance === 0 ? Colors.income : Colors.expense }]}>
                                            {variance === 0
                                                ? 'Matches exactly.'
                                                : variance > 0
                                                    ? `${fmt(variance)} over -- more cash counted than expected.`
                                                    : `${fmt(Math.abs(variance))} short -- less cash counted than expected.`}
                                        </Text>
                                    )}
                                </View>
                            </>
                        )}

                        {/* Verdict */}
                        <Text style={s.sectionTitle}>HOW DID YOU DO?</Text>
                        <View style={s.verdictBlock}>
                            <Icon name={verdictIcon} size={22} color={verdictColor} />
                            <Text style={s.verdictText}>{verdict}</Text>
                        </View>

                        {/* Action plan */}
                        <Text style={s.sectionTitle}>TOMORROW'S ACTION PLAN</Text>
                        {topActions.map((action, i) => (
                            <View key={i} style={s.actionRow}>
                                <Text style={s.actionNum}>{i + 1}.</Text>
                                <Text style={s.actionText}>{action}</Text>
                            </View>
                        ))}

                        {/* Close button */}
                        <TouchableOpacity style={s.closeBtn} onPress={onClose}>
                            <Text style={s.closeBtnText}>Close</Text>
                        </TouchableOpacity>
                    </ScrollView>
                </View>
            </View>
        </Modal>
    );
}

const s = StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' },
    sheet: { backgroundColor: Colors.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 24, paddingBottom: 44, maxHeight: '90%' },
    sheetWide: { maxWidth: 560, width: '100%', alignSelf: 'center' },
    heading: { fontSize: 17, fontWeight: 'bold', color: Colors.textPrimary, textAlign: 'center', marginBottom: 12 },
    divider: { height: 1, backgroundColor: Colors.border, marginBottom: 16 },
    sectionTitle: { fontSize: 10, fontWeight: '800', color: Colors.textMuted, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 10, marginTop: 4 },
    summaryBlock: { backgroundColor: Colors.bg, borderRadius: 10, padding: 14, marginBottom: 16 },
    summaryRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 },
    summaryKey: { fontSize: 13, color: Colors.textSecondary, fontWeight: '600', minWidth: 90 },
    summaryVal: { fontSize: 13, color: Colors.textPrimary, fontWeight: '700', flex: 1, textAlign: 'right', flexWrap: 'wrap' },
    verdictBlock: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: Colors.bg, borderRadius: 10, padding: 14, marginBottom: 16 },
    verdictText: { fontSize: 13, color: Colors.textSecondary, flex: 1, lineHeight: 20 },
    actionRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 10 },
    actionNum: { fontSize: 14, fontWeight: 'bold', color: Colors.primary, minWidth: 20 },
    actionText: { fontSize: 13, color: Colors.textSecondary, flex: 1, lineHeight: 20 },
    closeBtn: { backgroundColor: Colors.primary, paddingVertical: 14, borderRadius: 10, alignItems: 'center', marginTop: 20 },
    closeBtnText: { color: Colors.textPrimary, fontWeight: 'bold', fontSize: 15 },
    cashCountLabel: { fontSize: 11, fontWeight: '600', color: Colors.textSecondary, marginTop: 10, marginBottom: 6 },
    cashCountInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, color: Colors.textPrimary, backgroundColor: Colors.surface },
    varianceText: { fontSize: 12, fontWeight: '700', marginTop: 8 },
    byStaffBlock: { paddingLeft: 10, marginBottom: 4 },
    byStaffName: { fontSize: 12, color: Colors.textMuted, fontWeight: '500' },
    byStaffVal: { fontSize: 12, color: Colors.textSecondary, fontWeight: '600' },
});
