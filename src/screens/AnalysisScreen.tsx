import React, { useState, useMemo, useRef } from 'react';
import {
    SafeAreaView, ScrollView, View, Text, TouchableOpacity,
    StyleSheet, TextInput,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { t } from '../utils/i18n';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FocusTaskBanner from '../components/FocusTaskBanner';
import FooterNav from '../components/FooterNav';
import Icon, { IconName } from '../components/ui/Icon';
import BeforeYouDecideContent from '../components/BeforeYouDecideContent';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { localDateStr } from '../utils/localDate';
import { Screen } from '../types';
import {
    analyseRootCause,
    modelHireStaff,
    modelRevenueChange,
    modelNewLoan,
    modelPriceIncrease,
    modelCostCut,
    modelNewProduct,
    modelCombinedScenario,
    computeMonthlyBaseline,
    ScenarioResult,
    CombinedScenarioResult,
    CombinedLever,
} from '../utils/analysis';
import { ReportPeriod, formatCurrency } from '../utils/finance';
import { computeLiveLoanBalance } from '../utils/debtRatios';
import {
    projectScenarioCashTrajectory,
    assessScenarioRisk,
    describeExistingDebtLoad,
    ScenarioRiskFlag,
} from '../utils/scenarioProjection';

type Tab = 'diagnosis' | 'scenarios' | 'decide';
type ScenarioType = 'hire' | 'revenue' | 'loan' | 'price' | 'cost' | 'product' | 'combine';

// Scenario results used to live only in component state -- close the tab
// and the decision you just modeled was gone, with no way to hold two
// options side by side (e.g. "hire staff" vs "raise prices" to cover the
// same gap). Saving keeps a name + the exact result up to MAX_SAVED_SCENARIOS
// at a time, mirroring the pattern CashFlowStressTester already uses for its
// own saved what-ifs.
interface SavedAnalysisScenario {
    id: string;
    name: string;
    scenarioType: ScenarioType;
    result: ScenarioResult | CombinedScenarioResult;
}
const MAX_SAVED_SCENARIOS = 4;

function fmtRunway(days: number): string {
    if (days >= 999) return 'Very healthy';
    if (days <= 0) return 'Cash at risk';
    if (days < 30) return `${days} days`;
    if (days < 60) return '1 month';
    const months = Math.round(days / 30);
    if (months < 12) return `${months} months`;
    const years = Math.floor(months / 12);
    const rem = months % 12;
    if (rem === 0) return `${years} year${years > 1 ? 's' : ''}`;
    return `${years}y ${rem}m`;
}

// ─── Scenario input forms ──────────────────────────────────────────────────────
function HireForm({ onRun, currency }: { onRun: (r: ScenarioResult) => void; currency: string }) {
    const { finance, transactions, language } = useApp();
    const monthly = useMemo(() => computeMonthlyBaseline(transactions, finance), [transactions, finance]);
    const [salary, setSalary] = useState('');
    return (
        <View>
            <Text style={s.formLabel}>{t(language, 'hireMonthlySalaryLabel')} ({currency})</Text>
            <TextInput style={s.input} placeholder="e.g. 3000" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={salary} onChangeText={setSalary} />
            <TouchableOpacity style={[s.runBtn, !salary && s.runBtnDisabled]} disabled={!salary} onPress={() => onRun(modelHireStaff(monthly, parseFloat(salary) || 0, currency))}>
                <Text style={s.runBtnText}>{t(language, 'analysisRunScenarioButton')}</Text>
            </TouchableOpacity>
        </View>
    );
}

function RevenueForm({ onRun, currency }: { onRun: (r: ScenarioResult) => void; currency: string }) {
    const { finance, transactions, language } = useApp();
    const monthly = useMemo(() => computeMonthlyBaseline(transactions, finance), [transactions, finance]);
    const [pct, setPct] = useState('');
    const presets = [-30, -20, -10, 10, 20, 30];
    return (
        <View>
            <Text style={s.formLabel}>{t(language, 'revenueChangePercentLabel')}</Text>
            <View style={s.presetRow}>
                {presets.map(p => (
                    <TouchableOpacity key={p} style={[s.preset, pct === String(p) && s.presetActive]} onPress={() => setPct(String(p))}>
                        <Text style={[s.presetText, pct === String(p) && s.presetTextActive]}>{p > 0 ? '+' : ''}{p}%</Text>
                    </TouchableOpacity>
                ))}
            </View>
            <TextInput style={s.input} placeholder="or type a custom %" placeholderTextColor={Colors.textMuted} keyboardType="numeric" value={pct} onChangeText={setPct} />
            <TouchableOpacity style={[s.runBtn, !pct && s.runBtnDisabled]} disabled={!pct} onPress={() => onRun(modelRevenueChange(monthly, parseFloat(pct) || 0, currency))}>
                <Text style={s.runBtnText}>{t(language, 'analysisRunScenarioButton')}</Text>
            </TouchableOpacity>
        </View>
    );
}

function LoanForm({ onRun, currency }: { onRun: (r: ScenarioResult) => void; currency: string }) {
    const { finance, transactions, loans, language } = useApp();
    const monthly = useMemo(() => computeMonthlyBaseline(transactions, finance), [transactions, finance]);
    const existingDebtNote = useMemo(() => describeExistingDebtLoad(computeLiveLoanBalance(loans), currency), [loans, currency]);
    const [principal, setPrincipal] = useState('');
    const [rate, setRate]           = useState('');
    const [term, setTerm]           = useState('');
    const ready = principal && rate && term;
    return (
        <View>
            {existingDebtNote && <Text style={s.existingDebtNote}>{existingDebtNote}</Text>}
            <Text style={s.formLabel}>{t(language, 'loanAmountLabel')} ({currency})</Text>
            <TextInput style={s.input} placeholder="e.g. 50000" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={principal} onChangeText={setPrincipal} />
            <Text style={s.formLabel}>{t(language, 'annualInterestRateLabel')}</Text>
            <TextInput style={s.input} placeholder="e.g. 15" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={rate} onChangeText={setRate} />
            <Text style={s.formLabel}>{t(language, 'termMonthsLabel')}</Text>
            <TextInput style={s.input} placeholder="e.g. 24" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={term} onChangeText={setTerm} />
            <TouchableOpacity style={[s.runBtn, !ready && s.runBtnDisabled]} disabled={!ready} onPress={() => onRun(modelNewLoan(monthly, parseFloat(principal) || 0, parseFloat(rate) || 0, parseInt(term) || 1, currency))}>
                <Text style={s.runBtnText}>{t(language, 'analysisRunScenarioButton')}</Text>
            </TouchableOpacity>
        </View>
    );
}

function PriceForm({ onRun, currency }: { onRun: (r: ScenarioResult) => void; currency: string }) {
    const { finance, transactions, language } = useApp();
    const monthly = useMemo(() => computeMonthlyBaseline(transactions, finance), [transactions, finance]);
    const [pct, setPct] = useState('');
    const presets = [5, 10, 15, 20, 25];
    return (
        <View>
            <Text style={s.formLabel}>{t(language, 'priceIncreaseLabel')}</Text>
            <View style={s.presetRow}>
                {presets.map(p => (
                    <TouchableOpacity key={p} style={[s.preset, pct === String(p) && s.presetActive]} onPress={() => setPct(String(p))}>
                        <Text style={[s.presetText, pct === String(p) && s.presetTextActive]}>+{p}%</Text>
                    </TouchableOpacity>
                ))}
            </View>
            <TextInput style={s.input} placeholder="or type a custom %" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={pct} onChangeText={setPct} />
            <TouchableOpacity style={[s.runBtn, !pct && s.runBtnDisabled]} disabled={!pct} onPress={() => onRun(modelPriceIncrease(monthly, parseFloat(pct) || 0, currency))}>
                <Text style={s.runBtnText}>{t(language, 'analysisRunScenarioButton')}</Text>
            </TouchableOpacity>
        </View>
    );
}

function CostForm({ onRun, currency }: { onRun: (r: ScenarioResult) => void; currency: string }) {
    const { finance, transactions, language } = useApp();
    const monthly = useMemo(() => computeMonthlyBaseline(transactions, finance), [transactions, finance]);
    const [cat, setCat]     = useState('');
    const [amount, setAmount] = useState('');

    // Presets used to suggest 20% of a category's ALL-TIME total spend as a
    // one-off "amount to cut" — since the cut is now applied against a real
    // monthly expense baseline, that suggested a monthly cut many times
    // larger than the category's actual monthly spend. Divides by the
    // number of distinct recorded months instead, so the suggestion is a
    // real monthly average.
    const topCats = useMemo(() => {
        const m = new Map<string, number>();
        // Loan principal isn't a cuttable operating cost (only interest is)
        // -- excluded so "Category to cut" never suggests trimming 20% off
        // a loan repayment, same exclusion as computePeriodMetrics below.
        transactions.filter(tx => tx.type === 'expense').forEach(tx => {
            const c = tx.category || 'Uncategorized';
            m.set(c, (m.get(c) ?? 0) + (tx.amount ?? 0) - (tx.principalPortion || 0));
        });
        const monthsSet = new Set(transactions.map(tx => (tx.date || '').slice(0, 7)).filter(Boolean));
        const monthCount = Math.max(1, monthsSet.size);
        return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c, total]) => [c, total / monthCount] as [string, number]);
    }, [transactions]);

    return (
        <View>
            <Text style={s.formLabel}>{t(language, 'categoryToCutLabel')}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
                {topCats.map(([c, a]) => (
                    <TouchableOpacity key={c} style={[s.preset, cat === c && s.presetActive]} onPress={() => { setCat(c); setAmount(String(Math.round(a * 0.2))); }}>
                        <Text style={[s.presetText, cat === c && s.presetTextActive]}>{c}</Text>
                    </TouchableOpacity>
                ))}
            </ScrollView>
            <TextInput style={s.input} placeholder="Category name" placeholderTextColor={Colors.textMuted} value={cat} onChangeText={setCat} />
            <Text style={s.formLabel}>{t(language, 'amountToCutPerMonthLabel')} ({currency})</Text>
            <TextInput style={s.input} placeholder="e.g. 500" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
            <TouchableOpacity style={[s.runBtn, (!cat || !amount) && s.runBtnDisabled]} disabled={!cat || !amount} onPress={() => onRun(modelCostCut(monthly, cat, parseFloat(amount) || 0, currency))}>
                <Text style={s.runBtnText}>{t(language, 'analysisRunScenarioButton')}</Text>
            </TouchableOpacity>
        </View>
    );
}

function ProductForm({ onRun, currency }: { onRun: (r: ScenarioResult) => void; currency: string }) {
    const { finance, transactions, language } = useApp();
    const monthly = useMemo(() => computeMonthlyBaseline(transactions, finance), [transactions, finance]);
    const [name, setName]       = useState('');
    const [price, setPrice]     = useState('');
    const [unitCost, setUnitCost] = useState('');
    const [unitsSold, setUnitsSold] = useState('');
    const ready = name && price && unitsSold;
    return (
        <View>
            <Text style={s.formLabel}>{t(language, 'productServiceNameLabel')}</Text>
            <TextInput style={s.input} placeholder="e.g. Premium Plan" placeholderTextColor={Colors.textMuted} value={name} onChangeText={setName} />
            <Text style={s.formLabel}>{t(language, 'sellingPricePerUnitLabel')} ({currency})</Text>
            <TextInput style={s.input} placeholder="e.g. 150" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={price} onChangeText={setPrice} />
            <Text style={s.formLabel}>{t(language, 'costPerUnitLabel')} ({currency}) — {t(language, 'optional')}</Text>
            <TextInput style={s.input} placeholder="e.g. 60" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={unitCost} onChangeText={setUnitCost} />
            <Text style={s.formLabel}>{t(language, 'unitsSoldPerMonthLabel')}</Text>
            <TextInput style={s.input} placeholder="e.g. 20" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={unitsSold} onChangeText={setUnitsSold} />
            <TouchableOpacity style={[s.runBtn, !ready && s.runBtnDisabled]} disabled={!ready} onPress={() => onRun(modelNewProduct(monthly, name, parseFloat(price) || 0, parseFloat(unitCost) || 0, parseInt(unitsSold) || 0, currency))}>
                <Text style={s.runBtnText}>{t(language, 'analysisRunScenarioButton')}</Text>
            </TouchableOpacity>
        </View>
    );
}

// Lets multiple levers be combined into one scenario — e.g. "raise prices
// 20% AND cut salary costs" — instead of only ever modelling one change at a
// time. Each lever is a checkbox that reveals its own inputs; only enabled
// levers with valid values are included when the scenario runs.
function CombineForm({ onRun, currency }: { onRun: (r: CombinedScenarioResult) => void; currency: string }) {
    const { finance, transactions, loans, language } = useApp();
    const monthly = useMemo(() => computeMonthlyBaseline(transactions, finance), [transactions, finance]);
    const existingDebtNote = useMemo(() => describeExistingDebtLoad(computeLiveLoanBalance(loans), currency), [loans, currency]);

    const [revenueOn, setRevenueOn] = useState(false);
    const [revenuePct, setRevenuePct] = useState('');

    const [costOn, setCostOn] = useState(false);
    const [costLabel, setCostLabel] = useState('');
    const [costDelta, setCostDelta] = useState('');

    const [loanOn, setLoanOn] = useState(false);
    const [loanPrincipal, setLoanPrincipal] = useState('');
    const [loanRate, setLoanRate] = useState('');
    const [loanTerm, setLoanTerm] = useState('');

    const revenueValid = revenueOn && revenuePct !== '' && !isNaN(parseFloat(revenuePct));
    const costValid = costOn && costLabel.trim() !== '' && costDelta !== '' && !isNaN(parseFloat(costDelta));
    const loanValid = loanOn && loanPrincipal !== '' && loanRate !== '' && loanTerm !== ''
        && !isNaN(parseFloat(loanPrincipal)) && !isNaN(parseFloat(loanRate)) && !isNaN(parseInt(loanTerm, 10));
    const anyValid = revenueValid || costValid || loanValid;

    const runCombined = () => {
        const levers: CombinedLever[] = [];
        if (revenueValid) {
            const pct = parseFloat(revenuePct);
            levers.push({ type: 'revenue', label: `Revenue/Price ${pct >= 0 ? '+' : ''}${pct}%`, revenuePct: pct });
        }
        if (costValid) {
            const delta = parseFloat(costDelta);
            levers.push({ type: 'cost', label: `${delta >= 0 ? '+' : ''}${formatCurrency(Math.abs(delta), currency)} ${costLabel.trim()}`, costDelta: delta });
        }
        if (loanValid) {
            levers.push({
                type: 'loan',
                label: `Loan ${formatCurrency(parseFloat(loanPrincipal), currency)} @ ${loanRate}%`,
                loanPrincipal: parseFloat(loanPrincipal),
                loanRatePercent: parseFloat(loanRate),
                loanTermMonths: parseInt(loanTerm) || 1,
            });
        }
        onRun(modelCombinedScenario(monthly, levers, currency));
    };

    return (
        <View>
            <Text style={s.combineHint}>{t(language, 'combineHintText')}</Text>

            {/* Revenue / price lever */}
            <TouchableOpacity style={s.leverToggle} onPress={() => setRevenueOn(v => !v)}>
                <Icon name={revenueOn ? 'check-square' : 'square'} size={16} color={Colors.primary} />
                <Icon name="trending-up" size={14} color={Colors.textPrimary} />
                <Text style={s.leverLabel}>{t(language, 'changeRevenuePricesLabel')}</Text>
            </TouchableOpacity>
            {revenueOn && (
                <TextInput style={s.input} placeholder="e.g. 20 for +20%, -10 for -10%" placeholderTextColor={Colors.textMuted} keyboardType="numeric" value={revenuePct} onChangeText={setRevenuePct} />
            )}

            {/* Cost lever (covers salary cuts, new hires, any cost change) */}
            <TouchableOpacity style={s.leverToggle} onPress={() => setCostOn(v => !v)}>
                <Icon name={costOn ? 'check-square' : 'square'} size={16} color={Colors.primary} />
                <Icon name="scissors" size={14} color={Colors.textPrimary} />
                <Text style={s.leverLabel}>{t(language, 'changeCostLabel')}</Text>
            </TouchableOpacity>
            {costOn && (
                <>
                    <TextInput style={s.input} placeholder="What cost? e.g. Salaries" placeholderTextColor={Colors.textMuted} value={costLabel} onChangeText={setCostLabel} />
                    <TextInput style={s.input} placeholder={`Monthly ${currency} change — negative to reduce, e.g. -500`} placeholderTextColor={Colors.textMuted} keyboardType="numeric" value={costDelta} onChangeText={setCostDelta} />
                </>
            )}

            {/* Loan lever */}
            <TouchableOpacity style={s.leverToggle} onPress={() => setLoanOn(v => !v)}>
                <Icon name={loanOn ? 'check-square' : 'square'} size={16} color={Colors.primary} />
                <Icon name="briefcase" size={14} color={Colors.textPrimary} />
                <Text style={s.leverLabel}>{t(language, 'analysisTakeALoanLabel')}</Text>
            </TouchableOpacity>
            {loanOn && (
                <>
                    {existingDebtNote && <Text style={s.existingDebtNote}>{existingDebtNote}</Text>}
                    <TextInput style={s.input} placeholder={`Loan amount (${currency})`} placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={loanPrincipal} onChangeText={setLoanPrincipal} />
                    <TextInput style={s.input} placeholder="Annual interest rate (%)" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={loanRate} onChangeText={setLoanRate} />
                    <TextInput style={s.input} placeholder="Term (months)" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" value={loanTerm} onChangeText={setLoanTerm} />
                </>
            )}

            <TouchableOpacity style={[s.runBtn, !anyValid && s.runBtnDisabled]} disabled={!anyValid} onPress={runCombined}>
                <Text style={s.runBtnText}>{t(language, 'analysisRunCombinedScenarioButton')}</Text>
            </TouchableOpacity>
        </View>
    );
}

// ─── Scenario result card ──────────────────────────────────────────────────────
const RISK_FLAG_COLOR: Record<ScenarioRiskFlag['severity'], string> = {
    warning: Colors.warning,
    critical: Colors.expense,
};

const PROJECTION_CHECKPOINTS = [1, 3, 6, 12];

function ScenarioResultCard({ result, currency, currentCashBalance, navigate }: { result: ScenarioResult | CombinedScenarioResult; currency: string; currentCashBalance: number; navigate: (screen: Screen, params?: any) => void }) {
    const { language } = useApp();
    const breakdown = (result as CombinedScenarioResult).breakdown;
    const good = result.profitImpact >= 0;
    const recommend = result.newProfit >= 0 && result.profitImpact >= 0;

    const projection = useMemo(
        () => projectScenarioCashTrajectory(result, currentCashBalance),
        [result, currentCashBalance]
    );
    const riskFlags = useMemo(() => assessScenarioRisk(result, projection), [result, projection]);

    return (
        <View style={s.resultCard}>
            {/* YES / NO banner */}
            <View style={[s.yesNoBanner, { backgroundColor: recommend ? Colors.income + '22' : Colors.expense + '22', borderColor: recommend ? Colors.income : Colors.expense }]}>
                <View style={s.yesNoRow}>
                    <Icon name={recommend ? 'check-circle' : 'alert-triangle'} size={16} color={recommend ? Colors.income : Colors.expense} />
                    <Text style={[s.yesNoText, { color: recommend ? Colors.income : Colors.expense }]}>
                        {recommend ? t(language, 'goForItLabel') : t(language, 'thinkTwiceLabel')}
                    </Text>
                </View>
                <Text style={[s.yesNoSub, { color: recommend ? Colors.income : Colors.expense }]}>
                    {recommend ? t(language, 'goodMoveSubtext') : t(language, 'reviewRisksSubtext')}
                </Text>
                {/* Only offered once the model actually says GO FOR IT --
                    turning a "THINK TWICE" result into a goal would be
                    encouraging the owner to chase a plan this same card
                    just warned against. 'custom' type (not a specific
                    revenue/margin/cost/cash type) since a scenario can be
                    any mix of levers (see combine) with no single formula
                    goalDefaults could apply -- title/description/target
                    come straight from this result's own already-computed
                    numbers instead. */}
                {recommend && (
                    <TouchableOpacity
                        style={s.setGoalBtn}
                        onPress={() => navigate('goals', {
                            goalType: 'custom',
                            goalTitle: result.label,
                            goalDescription: result.verdict,
                            goalTarget: Math.round(result.newProfit),
                            goalDeadline: localDateStr(new Date(Date.now() + 90 * 86400000)),
                        })}
                    >
                        <Text style={[s.setGoalBtnText, { color: recommend ? Colors.income : Colors.expense }]}>{t(language, 'setGoalButton')}</Text>
                    </TouchableOpacity>
                )}
            </View>

            <Text style={s.resultLabel}>{result.label}</Text>

            {/* Cash-safety flags — computed from the same 12-month projection
                as the trajectory table below, so they always agree with it. */}
            {riskFlags.length > 0 && (
                <View style={{ marginBottom: 14 }}>
                    {riskFlags.map((f, i) => (
                        <View key={i} style={[s.riskFlagBox, { borderColor: RISK_FLAG_COLOR[f.severity], backgroundColor: RISK_FLAG_COLOR[f.severity] + '15' }]}>
                            <Icon name="alert-triangle" size={13} color={RISK_FLAG_COLOR[f.severity]} />
                            <Text style={[s.riskFlagText, { color: RISK_FLAG_COLOR[f.severity] }]}>{f.text}</Text>
                        </View>
                    ))}
                </View>
            )}

            {/* Per-lever breakdown — only present for combined scenarios */}
            {breakdown && breakdown.length > 0 && (
                <View style={s.breakdownBox}>
                    <Text style={s.breakdownHeader}>{t(language, 'howEachFactorContributedHeading')}</Text>
                    {breakdown.map((b, i) => (
                        <View key={i} style={s.breakdownRow}>
                            <Text style={s.breakdownLabel} numberOfLines={1}>{b.label}</Text>
                            <Text style={[s.breakdownVal, { color: b.profitImpact >= 0 ? Colors.income : Colors.expense }]}>
                                {b.profitImpact >= 0 ? '+' : ''}{formatCurrency(b.profitImpact, currency)}
                            </Text>
                        </View>
                    ))}
                </View>
            )}

            {/* Impact summary */}
            <View style={s.impactRow}>
                <View style={s.impactBox}>
                    <Text style={s.impactLbl}>{t(language, 'profitChangeLabel')}</Text>
                    <Text style={[s.impactVal, { color: good ? Colors.income : Colors.expense }]}>
                        {good ? '+' : ''}{formatCurrency(result.profitImpact, currency)}
                    </Text>
                </View>
                <View style={s.impactBox}>
                    <Text style={s.impactLbl}>{t(language, 'newMarginLabel')}</Text>
                    <Text style={[s.impactVal, { color: result.newMargin >= 0 ? Colors.income : Colors.expense }]}>
                        {result.newMargin.toFixed(1)}%
                    </Text>
                </View>
                <View style={s.impactBox}>
                    <Text style={s.impactLbl}>{t(language, 'moneyLastsLabel')}</Text>
                    <Text style={[s.impactVal, { color: result.newCashRunway < 30 ? Colors.expense : Colors.income }]}>
                        {fmtRunway(result.newCashRunway)}
                    </Text>
                </View>
            </View>

            {/* Before vs after */}
            <View style={s.compareRow}>
                <View style={s.compareCol}>
                    <Text style={s.compareLbl}>{t(language, 'analysisBeforeLabel')}</Text>
                    <Text style={[s.compareVal, { color: result.baseProfit >= 0 ? Colors.income : Colors.expense }]}>
                        {formatCurrency(result.baseProfit, currency)}
                    </Text>
                    <Text style={s.compareMargin}>{result.baseMargin.toFixed(1)}% {t(language, 'marginLabel')}</Text>
                </View>
                <Text style={s.compareArrow}>→</Text>
                <View style={s.compareCol}>
                    <Text style={s.compareLbl}>{t(language, 'analysisAfterLabel')}</Text>
                    <Text style={[s.compareVal, { color: result.newProfit >= 0 ? Colors.income : Colors.expense }]}>
                        {formatCurrency(result.newProfit, currency)}
                    </Text>
                    <Text style={s.compareMargin}>{result.newMargin.toFixed(1)}% {t(language, 'marginLabel')}</Text>
                </View>
            </View>

            {/* 12-month cash trajectory — this month's Before/After only shows
                the immediate impact; this projects both forward assuming the
                new monthly profit holds steady, so a decision that looks fine
                today but erodes cash over a year is visible before you commit
                to it. Linear on purpose (see scenarioProjection.ts) — not a
                growth forecast, just this decision's number held constant. */}
            <View style={s.trajectoryBox}>
                <Text style={s.trajectoryTitle}>{t(language, 'twelveMonthCashTrajectoryTitle')}</Text>
                <View style={s.trajectoryHeaderRow}>
                    <Text style={[s.trajectoryCell, s.trajectoryHeaderText, { flex: 0.8 }]}>{t(language, 'monthTableHeader')}</Text>
                    <Text style={[s.trajectoryCell, s.trajectoryHeaderText]}>{t(language, 'withoutThisColumnHeader')}</Text>
                    <Text style={[s.trajectoryCell, s.trajectoryHeaderText]}>{t(language, 'withThisColumnHeader')}</Text>
                </View>
                {PROJECTION_CHECKPOINTS.map(m => {
                    const point = projection[m - 1];
                    if (!point) return null;
                    return (
                        <View key={m} style={s.trajectoryRow}>
                            <Text style={[s.trajectoryCell, { flex: 0.8, fontWeight: '700', color: Colors.textPrimary }]}>{m}</Text>
                            <Text style={[s.trajectoryCell, { color: point.baselineCash >= 0 ? Colors.textSecondary : Colors.expense }]}>
                                {formatCurrency(point.baselineCash, currency)}
                            </Text>
                            <Text style={[s.trajectoryCell, { color: point.scenarioCash >= 0 ? Colors.income : Colors.expense, fontWeight: '700' }]}>
                                {formatCurrency(point.scenarioCash, currency)}
                            </Text>
                        </View>
                    );
                })}
            </View>

            {/* Verdict */}
            <View style={[s.verdictBox, { borderColor: good ? Colors.income : Colors.expense }]}>
                <View style={s.verdictRow}>
                    <Icon name={good ? 'check-circle' : 'alert-triangle'} size={14} color={good ? Colors.income : Colors.expense} />
                    <Text style={[s.verdictText, { color: good ? Colors.income : Colors.expense }]}>
                        {result.verdict}
                    </Text>
                </View>
            </View>

            {/* Risks */}
            {result.risks.length > 0 && (
                <View style={{ marginTop: 10 }}>
                    <Text style={s.riskHeader}>{t(language, 'risksToConsiderHeading')}</Text>
                    {result.risks.map((r, i) => <Text key={i} style={s.riskItem}>• {r}</Text>)}
                </View>
            )}

            {/* Opportunities */}
            {result.opportunities.length > 0 && (
                <View style={{ marginTop: 10 }}>
                    <Text style={s.oppHeader}>{t(language, 'opportunitiesHeading')}</Text>
                    {result.opportunities.map((o, i) => <Text key={i} style={s.oppItem}>→ {o}</Text>)}
                </View>
            )}
        </View>
    );
}

// ─── Main screen ───────────────────────────────────────────────────────────────
export default function AnalysisScreen() {
    const { transactions, finance, settings, navigate, navParams, invoices, loans, inventory, assets, language } = useApp();
    const { currency } = settings;

    // Lets a deep link (e.g. "I want to grow" → What if?, or "Test an idea"
    // → Decide) land directly on the right tab instead of always defaulting
    // to Why?.
    const initialTab: Tab = (navParams?.tab === 'scenarios' || navParams?.tab === 'diagnosis' || navParams?.tab === 'decide') ? navParams.tab : 'diagnosis';
    const [tab, setTab]             = useState<Tab>(initialTab);
    // Lets a deep-link into the Decide tab (e.g. navParams.decideFocusTool)
    // scroll straight to the one specific calculator it's pointing at,
    // instead of leaving the owner to find it themselves among ~8 cards --
    // force-opening a Collapsible further down the page is invisible if
    // nobody scrolls that far.
    const decideScrollRef = useRef<ScrollView>(null);
    const [period, setPeriod]       = useState<ReportPeriod>('month');
    const [scenarioType, setScenarioType] = useState<ScenarioType>('combine');
    const [scenarioResults, setScenarioResults] = useState<Partial<Record<ScenarioType, ScenarioResult | CombinedScenarioResult>>>({});
    const [savedScenarios, setSavedScenarios] = useState<SavedAnalysisScenario[]>([]);
    const [saveNameDraft, setSaveNameDraft] = useState('');

    const analysis = useMemo(
        () => analyseRootCause(transactions, period, settings, finance, invoices, loans, inventory, assets),
        [transactions, period, settings, finance, invoices, loans, inventory, assets]
    );

    const hasData = transactions.length >= 2;

    const severityColor = analysis.severity === 'positive' ? Colors.income
        : analysis.severity === 'warning' ? Colors.warning
        : analysis.severity === 'critical' ? Colors.expense
        : Colors.textMuted;

    const severityIcon: IconName = analysis.severity === 'positive' ? 'check-circle'
        : analysis.severity === 'warning' ? 'alert-triangle'
        : analysis.severity === 'critical' ? 'alert-circle'
        : 'info';

    const PERIODS: { key: ReportPeriod; label: string }[] = [
        { key: 'month', label: t(language, 'analysisPeriodMonthlyLabel') },
        { key: 'quarter', label: t(language, 'analysisPeriodQuarterlyLabel') },
        { key: 'year', label: t(language, 'analysisPeriodYearlyLabel') },
    ];

    const TABS: { key: Tab; label: string; icon: IconName }[] = [
        { key: 'diagnosis', label: t(language, 'analysisWhyTabLabel'), icon: 'search' },
        { key: 'scenarios', label: t(language, 'analysisWhatIfTabLabel'), icon: 'help-circle' },
        { key: 'decide', label: t(language, 'sectionDecide'), icon: 'check-circle' },
    ];

    const SCENARIOS: { key: ScenarioType; label: string; icon: IconName }[] = [
        { key: 'combine', label: t(language, 'combineFactorsLabel'),  icon: 'sliders' },
        { key: 'hire',    label: t(language, 'hireStaffLabel'),       icon: 'user' },
        { key: 'revenue', label: t(language, 'revenueChangeLabel'),   icon: 'trending-up' },
        { key: 'loan',    label: t(language, 'analysisTakeALoanLabel'), icon: 'briefcase' },
        { key: 'price',   label: t(language, 'raisePricesLabel'),     icon: 'dollar-sign' },
        { key: 'cost',    label: t(language, 'cutCostsLabel'),        icon: 'scissors' },
        { key: 'product', label: t(language, 'newProductLabel'),      icon: 'plus-circle' },
    ];

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <View style={s.headerRow}>
                <TouchableOpacity onPress={() => navigate('dashboard')}>
                    <Text style={s.backBtn}>← {t(language, 'dashboard')}</Text>
                </TouchableOpacity>
                <Text style={s.screenTitle}>{t(language, 'analysisScreenTitle')}</Text>
            </View>
            {navParams?.focusTask && (
                <View style={{ paddingHorizontal: 16 }}>
                    <FocusTaskBanner focusTask={navParams.focusTask} />
                </View>
            )}

            {/* Tab bar */}
            <View style={s.tabBar}>
                {TABS.map(tb => (
                    <TouchableOpacity key={tb.key} style={[s.tab, tab === tb.key && s.tabActive]} onPress={() => setTab(tb.key)}>
                        <View style={s.tabInner}>
                            <Icon name={tb.icon} size={14} color={tab === tb.key ? Colors.primary : Colors.textMuted} />
                            <Text style={[s.tabText, tab === tb.key && s.tabTextActive]}>{tb.label}</Text>
                        </View>
                    </TouchableOpacity>
                ))}
            </View>

            <ScrollView ref={decideScrollRef} style={s.scroll} contentContainerStyle={s.pad}>

                {/* ── DIAGNOSIS TAB ─────────────────────────────────────────── */}
                {tab === 'diagnosis' && (
                    <>
                        {!hasData ? (
                            <View style={s.emptyState}>
                                <View style={s.emptyIcon}>
                                    <Icon name="search" size={48} color={Colors.textMuted} />
                                </View>
                                <Text style={s.emptyTitle}>{t(language, 'addTransactionsToUnlockDiagnosisTitle')}</Text>
                                <Text style={s.emptyBody}>Once you have at least 2 months of data, Quad360 will automatically explain why your profit, revenue, and costs are changing.</Text>
                            </View>
                        ) : (
                            <>
                                {/* Period selector */}
                                <View style={s.periodRow}>
                                    {PERIODS.map(p => (
                                        <TouchableOpacity key={p.key} style={[s.periodBtn, period === p.key && s.periodActive]} onPress={() => setPeriod(p.key)}>
                                            <Text style={[s.periodText, period === p.key && s.periodTextActive]}>{p.label}</Text>
                                        </TouchableOpacity>
                                    ))}
                                </View>

                                {/* Primary cause banner */}
                                <View style={[s.causeBanner, { borderColor: severityColor }]}>
                                    <View style={s.causeLabelRow}>
                                        <Icon name={severityIcon} size={14} color={severityColor} />
                                        <Text style={[s.causeLabel, { color: severityColor }]}>{t(language, 'whyProfitChangingLabel')}</Text>
                                    </View>
                                    <Text style={[s.causeText, { color: severityColor }]}>{analysis.primaryCause}</Text>
                                </View>

                                {/* Numbers: current vs previous */}
                                <View style={s.compareCard}>
                                    <Text style={s.cardTitle}>{t(language, 'thisPeriodVsLastPeriodTitle')}</Text>
                                    <View style={s.metricsGrid}>
                                        {[
                                            { label: t(language, 'revenueLabel'), cur: analysis.currentIncome, prv: analysis.previousIncome, good: true },
                                            { label: t(language, 'costsTableHeader'),   cur: analysis.currentExpense, prv: analysis.previousExpense, good: false },
                                            { label: t(language, 'statProfit'),  cur: analysis.currentProfit,  prv: analysis.previousProfit,  good: true },
                                        ].map(m => {
                                            const change = m.cur - m.prv;
                                            const isGood = m.good ? change >= 0 : change <= 0;
                                            return (
                                                <View key={m.label} style={s.metricCell}>
                                                    <Text style={s.metricCellLabel}>{m.label}</Text>
                                                    <Text style={[s.metricCellVal, { color: m.good ? (m.cur >= 0 ? Colors.income : Colors.expense) : Colors.expense }]}>
                                                        {formatCurrency(m.cur, currency)}
                                                    </Text>
                                                    <Text style={[s.metricCellChange, { color: isGood ? Colors.income : Colors.expense }]}>
                                                        {change >= 0 ? '▲' : '▼'} {formatCurrency(Math.abs(change), currency)}
                                                    </Text>
                                                    <Text style={s.metricCellPrv}>{t(language, 'wasPrefixLabel')} {formatCurrency(m.prv, currency)}</Text>
                                                </View>
                                            );
                                        })}
                                    </View>
                                </View>

                                {/* Diagnosis */}
                                <View style={s.diagCard}>
                                    <View style={s.cardTitleRow}>
                                        <Icon name="clipboard" size={13} color={Colors.textSecondary} />
                                        <Text style={[s.cardTitle, s.cardTitleInRow]}>{t(language, 'whatsHappeningInBusinessTitle')}</Text>
                                    </View>
                                    {analysis.diagnosis.map((d, i) => (
                                        <Text key={i} style={s.diagLine}>{d}</Text>
                                    ))}
                                </View>

                                {/* Income drivers */}
                                {analysis.incomeDrivers.length > 0 && (
                                    <View style={s.driverCard}>
                                        <Text style={s.cardTitle}>{t(language, 'whatsBringingMoneyInTitle')}</Text>
                                        {analysis.incomeDrivers.slice(0, 5).map((d, i) => (
                                            <View key={i} style={s.driverRow}>
                                                <View style={{ flex: 1 }}>
                                                    <Text style={s.driverCat}>{d.category}</Text>
                                                    <Text style={s.driverCur}>{formatCurrency(d.current, currency)} <Text style={s.driverPrv}>{t(language, 'wasPrefixLabel')} {formatCurrency(d.previous, currency)}</Text></Text>
                                                </View>
                                                <Text style={[s.driverChange, { color: d.impact === 'positive' ? Colors.income : Colors.expense }]}>
                                                    {d.change >= 0 ? '+' : ''}{formatCurrency(d.change, currency)}
                                                </Text>
                                            </View>
                                        ))}
                                    </View>
                                )}

                                {/* Expense drivers */}
                                {analysis.expenseDrivers.length > 0 && (
                                    <View style={s.driverCard}>
                                        <Text style={s.cardTitle}>{t(language, 'whatsCostingYouMostTitle')}</Text>
                                        {analysis.expenseDrivers.slice(0, 5).map((d, i) => (
                                            <View key={i} style={s.driverRow}>
                                                <View style={{ flex: 1 }}>
                                                    <Text style={s.driverCat}>{d.category}</Text>
                                                    <Text style={s.driverCur}>{formatCurrency(d.current, currency)} <Text style={s.driverPrv}>{t(language, 'wasPrefixLabel')} {formatCurrency(d.previous, currency)}</Text></Text>
                                                </View>
                                                <Text style={[s.driverChange, { color: d.impact === 'positive' ? Colors.income : Colors.expense }]}>
                                                    {d.change >= 0 ? '+' : ''}{formatCurrency(d.change, currency)}
                                                </Text>
                                            </View>
                                        ))}
                                    </View>
                                )}

                                {/* Recommendations */}
                                <View style={s.recsCard}>
                                    <View style={s.cardTitleRow}>
                                        <Icon name="check-circle" size={13} color={Colors.textSecondary} />
                                        <Text style={[s.cardTitle, s.cardTitleInRow]}>{t(language, 'whatYouShouldDoTitle')}</Text>
                                    </View>
                                    {analysis.recommendations.map((r, i) => (
                                        <View key={i} style={s.recRow}>
                                            <Text style={s.recNum}>{i + 1}</Text>
                                            <Text style={s.recText}>{r}</Text>
                                        </View>
                                    ))}
                                </View>
                            </>
                        )}
                    </>
                )}

                {/* ── SCENARIOS TAB ─────────────────────────────────────────── */}
                {tab === 'scenarios' && (
                    <>
                        <Text style={s.sectionTitle}>{t(language, 'whatIfSectionTitle')}</Text>
                        <Text style={s.sectionSub}>Model a decision before you make it. See the exact profit, margin, and cash runway impact.</Text>

                        {/* These levers are deliberately generic (a hypothetical
                            loan/hire/price change), not tied to a specific product
                            or existing loan. For scenarios grounded in real data,
                            these two are the better tool. The Decide tab alongside
                            this one overlaps most with the Hire/Loan levers here --
                            this stays the open sandbox for exploring and saving any
                            combination of levers, Decide is the guided, decision
                            -specific stress test once you know which real decision
                            you're actually facing (it used to be a separate "Before
                            You Decide" nav item with a cross-link chip here; folded
                            into a tab on this same screen instead once two adjacent
                            top-level nav entries read as duplicates of each other). */}
                        <View style={s.crossLinkRow}>
                            <TouchableOpacity style={s.crossLinkChip} onPress={() => navigate('inventory', { tab: 'pricing' })}>
                                <Icon name="tag" size={12} color={Colors.primary} />
                                <Text style={s.crossLinkText}>{t(language, 'realPerProductPricingLink')}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={s.crossLinkChip} onPress={() => navigate('reports', { reportSection: 'growth', reportTab: 'growth' })}>
                                <Icon name="trending-up" size={12} color={Colors.primary} />
                                <Text style={s.crossLinkText}>{t(language, 'multiMonthTrajectoryLink')}</Text>
                            </TouchableOpacity>
                            {/* These levers give an instant, one-off result;
                                Forecast's own What If? instead adjusts an
                                ongoing growth-rate assumption that compounds
                                across the full multi-month projection -- a
                                different question ("what would this one
                                decision do right now" vs "how does this
                                change the trajectory"), pointed at explicitly
                                rather than left for the owner to discover two
                                different "what if a loan" tools on their own. */}
                            <TouchableOpacity style={s.crossLinkChip} onPress={() => navigate('future-statements', { tab: 'whatIf' })}>
                                <Icon name="trending-up" size={12} color={Colors.primary} />
                                <Text style={s.crossLinkText}>{t(language, 'howThisPlaysOutLink')}</Text>
                            </TouchableOpacity>
                        </View>

                        {/* Scenario type picker */}
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 16 }}>
                            {SCENARIOS.map(sc => (
                                <TouchableOpacity
                                    key={sc.key}
                                    style={[s.scTab, scenarioType === sc.key && s.scTabActive]}
                                    onPress={() => setScenarioType(sc.key)}
                                >
                                    <View style={s.scTabIcon}>
                                        <Icon name={sc.icon} size={20} color={scenarioType === sc.key ? '#fff' : Colors.textMuted} />
                                    </View>
                                    <Text style={[s.scTabText, scenarioType === sc.key && s.scTabTextActive]}>{sc.label}</Text>
                                </TouchableOpacity>
                            ))}
                        </ScrollView>

                        {/* Form */}
                        <View style={s.formCard}>
                            {scenarioType === 'combine' && <CombineForm currency={currency} onRun={r => setScenarioResults(p => ({ ...p, combine: r }))} />}
                            {scenarioType === 'hire'    && <HireForm    currency={currency} onRun={r => setScenarioResults(p => ({ ...p, hire: r }))} />}
                            {scenarioType === 'revenue' && <RevenueForm currency={currency} onRun={r => setScenarioResults(p => ({ ...p, revenue: r }))} />}
                            {scenarioType === 'loan'    && <LoanForm    currency={currency} onRun={r => setScenarioResults(p => ({ ...p, loan: r }))} />}
                            {scenarioType === 'price'   && <PriceForm   currency={currency} onRun={r => setScenarioResults(p => ({ ...p, price: r }))} />}
                            {scenarioType === 'cost'    && <CostForm    currency={currency} onRun={r => setScenarioResults(p => ({ ...p, cost: r }))} />}
                            {scenarioType === 'product' && <ProductForm currency={currency} onRun={r => setScenarioResults(p => ({ ...p, product: r }))} />}
                        </View>

                        {/* Result — persists per scenario type */}
                        {scenarioResults[scenarioType] && (
                            <>
                                <ScenarioResultCard result={scenarioResults[scenarioType]!} currency={currency} currentCashBalance={finance.cashBalance} navigate={navigate} />

                                {savedScenarios.length < MAX_SAVED_SCENARIOS && (
                                    <View style={s.saveRow}>
                                        <TextInput
                                            style={s.saveInput}
                                            value={saveNameDraft}
                                            onChangeText={setSaveNameDraft}
                                            placeholder={`Name this decision (e.g. "Hire a sales rep")`}
                                            placeholderTextColor={Colors.textMuted}
                                        />
                                        <TouchableOpacity
                                            style={s.saveBtn}
                                            onPress={() => {
                                                const result = scenarioResults[scenarioType]!;
                                                setSavedScenarios(prev => [...prev, {
                                                    id: `${Date.now()}`,
                                                    name: saveNameDraft.trim() || SCENARIOS.find(sc => sc.key === scenarioType)?.label || t(language, 'analysisScenarioFallbackLabel'),
                                                    scenarioType,
                                                    result,
                                                }]);
                                                setSaveNameDraft('');
                                            }}
                                        >
                                            <Text style={s.saveBtnText}>{t(language, 'analysisSaveAndCompareButton')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                )}
                            </>
                        )}

                        {/* Saved decisions — side by side, so "hire staff" and
                            "raise prices" (two different ways to close the same
                            gap) can be weighed against each other instead of
                            only ever seen one at a time. */}
                        {savedScenarios.length > 0 && (
                            <View style={s.compareSection}>
                                <Text style={s.compareTitle}>{t(language, 'yourSavedDecisionsHeading')}</Text>
                                {savedScenarios.map(sc => (
                                    <View key={sc.id} style={[s.savedCompareCard, { borderLeftColor: sc.result.newProfit >= sc.result.baseProfit ? Colors.income : Colors.expense }]}>
                                        <View style={s.compareHeader}>
                                            <View style={{ flex: 1 }}>
                                                <Text style={s.compareName}>{sc.name}</Text>
                                                <Text style={s.compareKind}>{SCENARIOS.find(tb => tb.key === sc.scenarioType)?.label ?? sc.scenarioType}</Text>
                                            </View>
                                            <TouchableOpacity onPress={() => setSavedScenarios(prev => prev.filter(x => x.id !== sc.id))}>
                                                <Text style={s.compareRemove}>✕</Text>
                                            </TouchableOpacity>
                                        </View>
                                        <View style={s.compareStatRow}>
                                            <View style={s.compareStatCol}>
                                                <Text style={s.compareStatLabel}>{t(language, 'statProfit')}</Text>
                                                <Text style={[s.compareStatVal, { color: sc.result.profitImpact >= 0 ? Colors.income : Colors.expense }]}>
                                                    {sc.result.profitImpact >= 0 ? '+' : ''}{formatCurrency(sc.result.profitImpact, currency)}
                                                </Text>
                                            </View>
                                            <View style={s.compareStatCol}>
                                                <Text style={s.compareStatLabel}>{t(language, 'marginLabel')}</Text>
                                                <Text style={s.compareStatVal}>{sc.result.newMargin.toFixed(1)}%</Text>
                                            </View>
                                            <View style={s.compareStatCol}>
                                                <Text style={s.compareStatLabel}>{t(language, 'runwayLabel')}</Text>
                                                <Text style={[s.compareStatVal, { color: sc.result.newCashRunway < 30 ? Colors.expense : Colors.textPrimary }]}>{fmtRunway(sc.result.newCashRunway)}</Text>
                                            </View>
                                        </View>
                                    </View>
                                ))}
                            </View>
                        )}
                    </>
                )}

                {/* ── DECIDE TAB ────────────────────────────────────────────── —
                    formerly its own "Before You Decide" nav item; see
                    BeforeYouDecideContent's own doc comment for why it moved
                    here instead of staying a separate screen with a
                    cross-link. */}
                {tab === 'decide' && <BeforeYouDecideContent scrollRef={decideScrollRef} />}

            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe:        { flex: 1, backgroundColor: Colors.bg },
    scroll:      { flex: 1 },
    pad:         { padding: Spacing.lg, paddingBottom: 100 },
    headerRow:   { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm, gap: Spacing.md },
    backBtn:     { color: Colors.primary, fontSize: 14 },
    screenTitle: { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary },

    tabBar:       { flexDirection: 'row', backgroundColor: Colors.surface, borderBottomWidth: 1, borderBottomColor: Colors.border },
    tab:          { flex: 1, paddingVertical: 13, alignItems: 'center' },
    tabInner:     { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
    tabActive:    { borderBottomWidth: 3, borderBottomColor: Colors.primary },
    tabText:      { fontSize: 14, color: Colors.textMuted, fontWeight: '600' },
    tabTextActive:{ color: Colors.primary },

    emptyState: { alignItems: 'center', justifyContent: 'center', padding: Spacing.huge },
    emptyIcon:  { marginBottom: Spacing.lg },
    emptyTitle: { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary, textAlign: 'center', marginBottom: 10 },
    emptyBody:  { fontSize: 13, color: Colors.textMuted, textAlign: 'center', lineHeight: 20 },

    periodRow:      { flexDirection: 'row', gap: Spacing.sm, marginBottom: 14 },
    periodBtn:      { flex: 1, paddingVertical: Spacing.sm, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, alignItems: 'center', backgroundColor: Colors.surface },
    periodActive:   { backgroundColor: Colors.primary, borderColor: Colors.primary },
    periodText:     { fontSize: 13, color: Colors.textMuted, fontWeight: '600' },
    periodTextActive:{ color: '#fff' },

    causeBanner: { borderWidth: 2, borderRadius: 12, padding: 14, marginBottom: 14, backgroundColor: Colors.surface, ...Shadow.sm },
    causeLabelRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.xs },
    causeLabel:  { fontSize: 11, fontWeight: '800', letterSpacing: 0.8 },
    causeText:   { fontSize: 15, fontWeight: '700', lineHeight: 22 },

    compareCard: { backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardTitle:   { fontSize: 13, fontWeight: '700', color: Colors.textSecondary, marginBottom: Spacing.md, textTransform: 'uppercase', letterSpacing: 0.5 },
    cardTitleRow:{ flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.md },
    cardTitleInRow: { marginBottom: 0 },
    metricsGrid: { flexDirection: 'row' },
    metricCell:       { flex: 1, alignItems: 'center' },
    metricCellLabel:  { fontSize: 10, color: Colors.textMuted, marginBottom: Spacing.xs },
    metricCellVal:    { fontSize: 15, fontWeight: 'bold' },
    metricCellChange: { fontSize: 11, fontWeight: '700', marginTop: 2 },
    metricCellPrv:    { fontSize: 9, color: Colors.textMuted, marginTop: 1 },

    diagCard:  { backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    diagLine:  { fontSize: 14, color: Colors.textPrimary, lineHeight: 22, marginBottom: Spacing.sm },

    driverCard: { backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    driverRow:  { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.border },
    driverCat:  { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    driverCur:  { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    driverPrv:  { color: Colors.textMuted },
    driverChange:{ fontSize: 13, fontWeight: '700' },

    recsCard:  { backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    recRow:    { flexDirection: 'row', gap: 10, marginBottom: Spacing.md, alignItems: 'flex-start' },
    recNum:    { width: 22, height: 22, borderRadius: 11, backgroundColor: Colors.primary, textAlign: 'center', fontSize: 11, fontWeight: '800', color: '#fff', lineHeight: 22 },
    recText:   { flex: 1, fontSize: 13, color: Colors.textPrimary, lineHeight: 20 },

    sectionTitle: { fontSize: 20, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    sectionSub:   { fontSize: 13, color: Colors.textMuted, marginBottom: Spacing.lg, lineHeight: 20 },

    scTab:         { alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, marginRight: Spacing.sm, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.surface },
    scTabActive:   { backgroundColor: Colors.primary, borderColor: Colors.primary },
    scTabIcon:     { marginBottom: Spacing.xs },
    scTabText:     { fontSize: 11, color: Colors.textMuted, fontWeight: '600' },
    scTabTextActive:{ color: '#fff' },

    formCard:  { backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    formLabel: { fontSize: 12, color: Colors.textMuted, marginBottom: 6, marginTop: 10 },
    input:     { backgroundColor: Colors.bg, borderColor: Colors.border, borderWidth: 1, borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 11, color: Colors.textPrimary, fontSize: 14, marginBottom: Spacing.xs },
    presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: 10 },
    preset:    { paddingHorizontal: Spacing.md, paddingVertical: 6, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bg },
    presetActive:  { backgroundColor: Colors.primary, borderColor: Colors.primary },
    presetText:    { fontSize: 12, color: Colors.textSecondary },
    presetTextActive:{ color: '#fff', fontWeight: '700' },
    runBtn:        { backgroundColor: Colors.primary, paddingVertical: 13, borderRadius: 10, alignItems: 'center', marginTop: 14, ...Shadow.sm },
    runBtnDisabled:{ opacity: 0.4 },
    runBtnText:    { color: '#fff', fontWeight: 'bold', fontSize: 15 },

    resultCard:    { backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    yesNoBanner:   { borderWidth: 2, borderRadius: 10, padding: Spacing.md, marginBottom: 14, alignItems: 'center' },
    yesNoRow:      { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    yesNoText:     { fontSize: 16, fontWeight: '800', letterSpacing: 1 },
    yesNoSub:      { fontSize: 12, marginTop: 4, textAlign: 'center' },
    setGoalBtn:    { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border + '55', alignSelf: 'stretch', alignItems: 'center' },
    setGoalBtnText: { fontSize: 12.5, fontWeight: '700' },
    resultLabel:   { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 14 },
    impactRow:     { flexDirection: 'row', marginBottom: 14, borderBottomWidth: 1, borderBottomColor: Colors.border, paddingBottom: 14 },
    impactBox:     { flex: 1, alignItems: 'center' },
    impactLbl:     { fontSize: 10, color: Colors.textMuted, marginBottom: Spacing.xs },
    impactVal:     { fontSize: 16, fontWeight: 'bold' },
    compareRow:    { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, marginBottom: 14 },
    compareCol:    { flex: 1, alignItems: 'center', backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: 10 },
    compareLbl:    { fontSize: 10, color: Colors.textMuted, marginBottom: Spacing.xs },
    compareVal:    { fontSize: 16, fontWeight: 'bold' },
    compareMargin: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    compareArrow:  { fontSize: 20, color: Colors.textMuted },
    verdictBox:    { borderWidth: 1, borderRadius: 10, padding: Spacing.md, marginBottom: Spacing.sm },
    verdictRow:    { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
    verdictText:   { flex: 1, fontSize: 13, lineHeight: 20, fontWeight: '600' },
    riskHeader:    { fontSize: 12, fontWeight: '700', color: Colors.expense, marginBottom: 6 },
    riskItem:      { fontSize: 12, color: Colors.textSecondary, lineHeight: 20, marginBottom: Spacing.xs },
    oppHeader:     { fontSize: 12, fontWeight: '700', color: Colors.income, marginBottom: 6 },
    oppItem:       { fontSize: 12, color: Colors.textSecondary, lineHeight: 20, marginBottom: Spacing.xs },

    combineHint:   { fontSize: 12, color: Colors.textMuted, marginBottom: Spacing.md, lineHeight: 18 },
    leverToggle:   { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: 10, marginTop: 6 },
    leverLabel:    { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },

    breakdownBox:    { backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: Spacing.md, marginBottom: 14 },
    breakdownHeader: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, marginBottom: Spacing.sm, textTransform: 'uppercase', letterSpacing: 0.5 },
    breakdownRow:    { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: Spacing.xs },
    breakdownLabel:  { flex: 1, fontSize: 12, color: Colors.textSecondary, marginRight: Spacing.sm },
    breakdownVal:    { fontSize: 12, fontWeight: '700' },

    existingDebtNote: { fontSize: 11.5, color: Colors.textMuted, fontStyle: 'italic', marginBottom: 10, lineHeight: 16 },

    riskFlagBox:  { flexDirection: 'row', alignItems: 'flex-start', gap: 8, borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 8 },
    riskFlagText: { flex: 1, fontSize: 12, fontWeight: '600', lineHeight: 17 },

    crossLinkRow:   { gap: 8, marginBottom: 16 },
    crossLinkChip:  { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: 12, paddingVertical: 9 },
    crossLinkText:  { fontSize: 11.5, color: Colors.primary, fontWeight: '600' },

    trajectoryBox:       { backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: Spacing.md, marginBottom: 14 },
    trajectoryTitle:     { fontSize: 11, fontWeight: '700', color: Colors.textMuted, marginBottom: Spacing.sm, textTransform: 'uppercase', letterSpacing: 0.5 },
    trajectoryHeaderRow: { flexDirection: 'row', paddingBottom: 6, marginBottom: 4, borderBottomWidth: 1, borderBottomColor: Colors.border },
    trajectoryHeaderText:{ fontSize: 10, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase' },
    trajectoryRow:       { flexDirection: 'row', paddingVertical: 6 },
    trajectoryCell:      { flex: 1, fontSize: 12.5 },

    saveRow:   { flexDirection: 'row', gap: 8, marginBottom: 16 },
    saveInput: { flex: 1, backgroundColor: Colors.surface, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, color: Colors.textPrimary },
    saveBtn:   { backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingHorizontal: 14, justifyContent: 'center' },
    saveBtnText:{ color: '#fff', fontSize: 12.5, fontWeight: '700' },

    compareSection:  { marginBottom: 16 },
    compareTitle:    { fontSize: 15, fontWeight: '800', color: Colors.textPrimary, marginBottom: 10 },
    savedCompareCard:{ backgroundColor: Colors.surface, borderRadius: 12, borderLeftWidth: 4, borderWidth: 1, borderColor: Colors.border, padding: 12, marginBottom: 10, ...Shadow.sm },
    compareHeader:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 },
    compareName:     { fontSize: 13.5, fontWeight: '700', color: Colors.textPrimary },
    compareKind:     { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    compareRemove:   { fontSize: 14, color: Colors.textMuted, paddingHorizontal: 4 },
    compareStatRow:  { flexDirection: 'row' },
    compareStatCol:  { flex: 1, alignItems: 'center' },
    compareStatLabel:{ fontSize: 10, color: Colors.textMuted, marginBottom: 2 },
    compareStatVal:  { fontSize: 13.5, fontWeight: '800', color: Colors.textPrimary },
});
