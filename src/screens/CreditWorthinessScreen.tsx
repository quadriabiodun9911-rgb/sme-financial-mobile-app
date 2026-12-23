import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    SafeAreaView, ScrollView, View, Text, TouchableOpacity, StyleSheet, Animated, Easing, Dimensions,
} from 'react-native';
import RadialGauge from '../components/RadialGauge';
import { useApp } from '../contexts/AppContext';
import { monthlyPayment as calcMonthlyPayment } from '../utils/loanMath';
import { showAlert } from '../utils/webAlert';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import LowDataNotice from '../components/LowDataNotice';
import NextStepLink from '../components/NextStepLink';
import Collapsible from '../components/Collapsible';
import { generatePDF, sharePDF } from '../utils/pdfExport';
import { buildLenderSummaryExport, buildFundingReadinessPackExport } from '../utils/lenderSummaryExport';
import { buildDebtServiceCoverageSummary } from '../utils/covenantTracking';
import { computeDSCR, computeRiskScore, computeFinancingReadinessScore, computeAssetCurrentValue, computeWorkingCapitalMetrics, RiskScore, RISK_BAND_STYLE, getMonthlyExpenseAverage, formatCurrency } from '../utils/finance';
import { computeLendingCapacityEstimate } from '../utils/lendingCapacity';
import { computeReadinessDelta } from '../utils/readinessHistory';
import { computeDataQuality } from '../utils/dataQuality';
import { computeInventoryValue } from '../utils/stockVelocity';
import { computeLeverageRatios, computeLiveLoanBalance } from '../utils/debtRatios';
import { buildFiveCsAssessment } from '../utils/fiveCsOfCredit';
import { buildFundingReadinessPack } from '../utils/fundingReadiness';
import { performFinancialDiagnosis } from '../utils/financialDiagnosisEngine';
import { generateActionPlan } from '../utils/actionRecommendationEngine';
import { calculateGoalBridge, mapSavedGoalToBridge } from '../utils/goalBridgeEngine';
import { assessGoalRisk, GoalRiskAssessment } from '../utils/goalRiskLinkage';
import { computeExternalFactorsPanel } from '../utils/externalFactorsPanel';
import { buildInventoryGoalSignal } from '../utils/inventoryIntelligence';
import { computeRiskRadar } from '../utils/riskRadar';
import { computeForecastSummary } from '../utils/forecastSummary';
import { computeForwardFinancingReadiness } from '../utils/forwardFinancingReadiness';
import { computeQualityOfGrowth } from '../utils/qualityOfGrowth';
import { computeAllTimeMonthlyBuckets } from '../utils/trendAnalysis';
import { computeDynamicFinancingReadiness, ReadinessDirection } from '../utils/dynamicFinancingReadiness';
import { computeFinancialChangeExplanation } from '../utils/financialChangeExplanation';
import { computeFinancingReadinessIntelligence, computeLendingCapacityIntelligence } from '../utils/metricIntelligence';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { ESTIMATE_NOT_GUARANTEE, RANGE_NOT_OFFER } from '../utils/legalDisclaimers';
import { t, TranslationKey } from '../utils/i18n';

const READINESS_DIRECTION_LABEL: Record<ReadinessDirection, TranslationKey> = {
    improving: 'improvingLabel',
    deteriorating: 'creditWorthinessDirectionDeterioratingLabel',
    mixed: 'creditWorthinessDirectionMixedLabel',
    stable: 'creditWorthinessDirectionStableLabel',
    'not-yet-established': 'creditWorthinessDirectionNotYetEstablishedLabel',
};
const READINESS_DIRECTION_ARROW: Record<ReadinessDirection, string> = {
    improving: '↗', deteriorating: '↘', mixed: '↔', stable: '→', 'not-yet-established': '·',
};
const READINESS_DIRECTION_COLOR: Record<ReadinessDirection, string> = {
    improving: Colors.income, deteriorating: Colors.expense, mixed: Colors.warning, stable: Colors.textSecondary, 'not-yet-established': Colors.textMuted,
};

const FP_STATUS_LABEL: Record<string, TranslationKey> = { good: 'creditWorthinessStrongStatus', warning: 'watchLabel', danger: 'creditWorthinessHighRiskLabel' };
const FP_STATUS_COLOR: Record<string, string> = { good: Colors.income, warning: Colors.warning, danger: Colors.expense };
const FP_BAND_COLOR: Record<string, string> = {
    Excellent: Colors.income,
    Strong: '#10b981',
    Moderate: Colors.warning,
    Weak: '#fb923c',
    Critical: Colors.expense,
};
const DSCR_STATUS_COLOR: Record<'healthy' | 'warning' | 'danger', string> = { healthy: Colors.income, warning: Colors.warning, danger: Colors.expense };

function fmtCompact(currency: string, amount: number): string {
    // Sign goes BEFORE the currency symbol ("-₦1.5M"), not between it and
    // the number ("₦-1.5M") -- matters here since netProfit legitimately
    // goes negative for a struggling business.
    const sign = amount < 0 ? '-' : '';
    const abs = Math.abs(amount);
    if (abs >= 1000000) return `${sign}${currency}${(abs / 1000000).toFixed(1)}M`;
    if (abs >= 1000) return `${sign}${currency}${(abs / 1000).toFixed(0)}K`;
    return `${sign}${formatCurrency(abs, currency)}`;
}

type PageTab = 'profile' | 'funding-pack';

// A single animated fill bar, reused for every factor/priority/goal-risk row
// on this screen (and the Visibility Score bar) -- each instance owns its
// own Animated.Value so it grows in independently rather than snapping to
// its final width, matching the motion language used elsewhere in the app.
function AnimatedBar({ pct, color, trackStyle, fillStyle }: {
    pct: number; color: string; trackStyle: object; fillStyle: object;
}) {
    const anim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        Animated.timing(anim, {
            toValue: Math.min(Math.max(pct, 0), 100),
            duration: 600,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
        }).start();
    }, [pct]);
    return (
        <View style={trackStyle}>
            <Animated.View style={[fillStyle, {
                backgroundColor: color,
                width: anim.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
            }]} />
        </View>
    );
}

export default function CreditWorthinessScreen() {
    const { user, finance, transactions, invoices, loans, navigate, navParams, settings, inventory, assets, readinessHistory, goals, language } = useApp() as ReturnType<typeof useApp>;
    const { currency } = settings;
    const [tab, setTab] = useState<PageTab>(navParams?.tab === 'funding-pack' ? 'funding-pack' : 'profile');
    // Same Simple/Detailed split as ScoreboardScreen -- this screen carries
    // 8 sections deep on lender-facing framework knowledge (DSCR, the Five
    // C's, visibility scoring) most first-time owners have no reason to
    // already know. Defaults to Simple: the credit score card plus the two
    // most actionable facts (financing readiness direction, top factor to
    // fix), with everything else one tap away rather than handed over at
    // once.
    const [simpleView, setSimpleView] = useState(true);

    // Deep-link from Loans / Business Passport ("See the full Funding
    // Readiness Pack") — re-applies even if this screen instance stays
    // mounted across the navigation.
    useEffect(() => {
        if (navParams?.tab === 'funding-pack') setTab('funding-pack');
    }, [navParams]);

    // Calculate credit factors
    const creditFactors = useMemo(() => {
        const factors = [];

        // 1. Payment History (30% weight)
        const totalDuePayments = loans.reduce((sum, l) => {
            const paid = (l.payments ?? []).reduce((s: number, p: any) => s + (p.amount || 0), 0);
            // Shared, 0%-interest-safe amortization calc (the inline formula
            // here divided by zero — Infinity/NaN denominator — for any
            // interest-free loan, e.g. Trade Credit).
            const monthlyPayment = calcMonthlyPayment(l.principal, l.interestRate, l.termMonths);
            const expectedPayments = Math.floor((new Date().getTime() - new Date(l.startDate).getTime()) / (1000 * 60 * 60 * 24 * 30)) * monthlyPayment;
            return sum + Math.max(0, expectedPayments - paid);
        }, 0);

        // No loans ever taken means no payment record to judge — that's
        // "unscored," not "a perfect record." Scoring it 100/Excellent would
        // treat a brand-new borrower identically to a proven on-time payer.
        if (loans.length === 0) {
            factors.push({
                name: t(language, 'paymentHistoryTitle'),
                score: 50,
                weight: 0.3,
                description: t(language, 'creditWorthinessNoLoanHistoryDesc'),
                status: t(language, 'creditWorthinessNotYetScoredStatus'),
                tips: [
                    'This factor updates once you have loan repayment history',
                    'On-time payments build this score over time',
                ],
            });
        } else {
            const isOnTimePayment = totalDuePayments === 0 ? 100 : Math.max(0, 100 - (totalDuePayments / (currency === '₦' ? 500000 : 5000) * 10));
            factors.push({
                name: t(language, 'paymentHistoryTitle'),
                score: isOnTimePayment,
                weight: 0.3,
                description: t(language, 'creditWorthinessOnTimePaymentsDesc'),
                status: isOnTimePayment >= 80 ? t(language, 'creditWorthinessExcellentStatus') : isOnTimePayment >= 60 ? t(language, 'creditWorthinessGoodStatus') : t(language, 'creditWorthinessNeedsWorkStatus'),
                tips: [
                    'Pay all invoices on time',
                    'Set up payment reminders',
                    'Automate recurring payments',
                ],
            });
        }

        // 2. Credit Utilization (25% weight)
        const availableCredit = (user?.avgMonthlyProfit || 0) * 6; // 6 months of profit = available credit
        // Same computeLiveLoanBalance() the Five C's/leverage section below
        // uses — the inline version this replaced summed every loan
        // regardless of status (including paid_off/defaulted) and never
        // floored an individual loan at 0, so Credit Utilization could
        // silently disagree with — or even go negative relative to — the
        // "how much is owed" figure shown elsewhere on this same screen.
        const currentDebt = computeLiveLoanBalance(loans);

        // No positive profit history means there's no basis to size available
        // credit — treating that as "0% utilized" scored it a false 100/
        // Excellent for businesses that are currently unprofitable or brand
        // new, not for businesses using credit responsibly.
        if (availableCredit <= 0) {
            factors.push({
                name: t(language, 'creditWorthinessCreditUtilizationName'),
                score: 50,
                weight: 0.25,
                description: t(language, 'creditWorthinessNotEnoughProfitHistoryDesc'),
                status: t(language, 'creditWorthinessNotYetScoredStatus'),
                tips: [
                    'Build a positive average monthly profit to unlock this factor',
                    'Keep debt below 30% of available credit once it is scored',
                ],
            });
        } else {
            const creditUtilization = (currentDebt / availableCredit) * 100;
            const utilizationScore = Math.max(0, 100 - (creditUtilization * 1.5)); // Lower is better

            factors.push({
                name: t(language, 'creditWorthinessCreditUtilizationName'),
                // Score is risk-adjusted (100 = using none of your available
                // credit, 0 = maxed out or over) — NOT the raw utilization %,
                // so the description spells out the actual % to avoid reading
                // a low/0 score as "0% used" (which would sound good, not bad).
                score: utilizationScore,
                weight: 0.25,
                description: `${t(language, 'creditWorthinessUsingCreditPrefix')}${Math.min(999, Math.round(creditUtilization))}%${t(language, 'creditWorthinessOfAvailableCreditSuffix')}`,
                status: utilizationScore >= 80 ? t(language, 'creditWorthinessExcellentStatus') : utilizationScore >= 60 ? t(language, 'creditWorthinessGoodStatus') : t(language, 'creditWorthinessHighRiskStatus'),
                tips: [
                    'Keep debt below 30% of available credit',
                    'Pay down loans when possible',
                    'Avoid taking multiple loans at once',
                ],
            });
        }

        // 3. Business Age & Stability (20% weight)
        const businessAge = user?.daysActive || 0;
        const ageScore = Math.min(100, (businessAge / 365) * 100);

        factors.push({
            name: t(language, 'creditWorthinessBusinessStabilityName'),
            score: ageScore,
            weight: 0.2,
            description: t(language, 'creditWorthinessBusinessAgeConsistencyDesc'),
            status: ageScore >= 80 ? t(language, 'creditWorthinessEstablishedStatus') : ageScore >= 50 ? t(language, 'creditWorthinessGrowingStatus') : t(language, 'creditWorthinessEarlyStageStatus'),
            tips: [
                'Maintain consistent revenue',
                'Document all transactions',
                'Build transaction history',
            ],
        });

        // 4. Cash Flow Health (15% weight)
        const runway = finance.runway || 0;
        // Infinite runway (no burn recorded) only earns full marks when
        // there's real cash behind it -- at ₦0 cash there's no cushion to
        // score, just no data yet, and this used to silently score 100
        // ("6 months runway = 100 score") for a brand new, empty account.
        const runwayScore = Number.isFinite(runway)
            ? Math.min(100, (runway / 180) * 100)
            : (finance.cashBalance > 0 ? 100 : 0);

        factors.push({
            name: t(language, 'creditWorthinessCashFlowHealthName'),
            score: runwayScore,
            weight: 0.15,
            description: t(language, 'creditWorthinessLiquidityRunwayDesc'),
            status: runwayScore >= 80 ? t(language, 'creditWorthinessStrongStatus') : runwayScore >= 50 ? t(language, 'creditWorthinessAdequateStatus') : t(language, 'creditWorthinessWeakStatus'),
            tips: [
                'Maintain emergency fund (3-6 months)',
                'Collect invoices promptly',
                'Reduce payment terms from suppliers',
            ],
        });

        // Revenue Growth (10% weight) -- a genuine trend (trailing 3-month
        // average vs. the 3 months before that), not the revenue LEVEL used
        // by the Revenue Level lender checkpoint below. A business with
        // flat but high revenue used to score "Strong Growth" here purely
        // because it was already big, which stated something false about
        // what the number meant.
        const revenueMonths = computeAllTimeMonthlyBuckets(transactions);
        let growthScore = 50;
        let growthStatus = t(language, 'creditWorthinessNotYetScoredStatus');
        let growthDescription = t(language, 'creditWorthinessNeedsSixMonthsDesc');
        if (revenueMonths.length >= 6) {
            const recent3 = revenueMonths.slice(-3);
            const prior3 = revenueMonths.slice(-6, -3);
            const recentAvg = recent3.reduce((s, m) => s + m.revenue, 0) / 3;
            const priorAvg = prior3.reduce((s, m) => s + m.revenue, 0) / 3;
            if (priorAvg > 0) {
                const growthPct = ((recentAvg - priorAvg) / priorAvg) * 100;
                growthScore = Math.max(0, Math.min(100, 50 + growthPct * 2.5)); // +/-20% growth maps to 0/100
                growthStatus = growthPct >= 10 ? t(language, 'creditWorthinessStrongGrowthStatus') : growthPct >= -5 ? t(language, 'creditWorthinessModerateStatus') : t(language, 'creditWorthinessNeedsGrowthStatus');
                // Left in English: multiple interpolation points (direction word + percentage) make a clean prefix/suffix split risky for grammar in other languages.
                growthDescription = `Revenue trending ${growthPct >= 0 ? 'up' : 'down'} ${Math.abs(growthPct).toFixed(0)}% (last 3 months vs. the 3 before)`;
            } else {
                growthScore = recentAvg > 0 ? 100 : 50;
                growthStatus = recentAvg > 0 ? t(language, 'creditWorthinessStrongGrowthStatus') : t(language, 'creditWorthinessNotYetScoredStatus');
                growthDescription = recentAvg > 0 ? t(language, 'creditWorthinessNewRevenueDesc') : t(language, 'creditWorthinessNoRevenueRecordedDesc');
            }
        }

        factors.push({
            name: t(language, 'creditWorthinessRevenueGrowthName'),
            score: growthScore,
            weight: 0.1,
            description: growthDescription,
            status: growthStatus,
            tips: [
                'Increase sales channels',
                'Expand customer base',
                'Improve profit margins',
            ],
        });

        return factors;
    }, [user, finance, transactions, loans, currency, language]);

    // The canonical 7-pillar score — the same number Financial Health, the
    // CFO screen, Business Financial DNA, and the Funding Readiness Pack
    // all show. This screen used to compute its own separate weighted sum
    // from the 5 factors below (Payment History/Credit Utilization/
    // Business Stability/Cash Flow Health/Revenue Growth) — a different
    // number from every other "how healthy is this business" screen in the
    // app. Those 5 factors are still shown (see "Additional Lender
    // Signals" below) since Payment History and Credit Utilization reflect
    // real repayment behavior the canonical score doesn't capture — they
    // just no longer drive the headline number.
    const risk = useMemo(() => computeRiskScore(finance, loans, transactions, inventory), [finance, loans, transactions, inventory]);
    const overallCreditScore = risk.score;

    const creditScoreAnim = useRef(new Animated.Value(0)).current;
    const [animatedCreditScore, setAnimatedCreditScore] = useState(0);
    useEffect(() => {
        const id = creditScoreAnim.addListener(({ value }) => setAnimatedCreditScore(value));
        Animated.timing(creditScoreAnim, { toValue: overallCreditScore, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => creditScoreAnim.removeListener(id);
    }, [overallCreditScore]);

    const BAND_COLOR: Record<RiskScore['band'], string> = {
        Excellent: Colors.income,
        Strong: '#10b981',
        Moderate: Colors.warning,
        Weak: '#fb923c',
        Critical: Colors.expense,
    };
    const creditRating = useMemo(
        () => ({ ...RISK_BAND_STYLE[risk.band], color: BAND_COLOR[risk.band] }),
        [risk.band]
    );

    const topFactors = useMemo(() => {
        return [...risk.factors].sort((a, b) => a.score - b.score).slice(0, 2);
    }, [risk.factors]);

    // "What could stop this business from reaching its own growth goals" —
    // same real diagnosis + Risk Radar + Goal Bridge pipeline GoalsScreen's
    // Risks tab uses (see goalRiskLinkage.ts), surfaced here too since a
    // lender assessing this business's readiness should see whether it's
    // steering around its own real risks, not just its historical score.
    // Gated the same way GoalsScreen gates its diagnosis call.
    const activeGoals = useMemo(() => goals.filter(g => g.status !== 'achieved'), [goals]);
    const goalRiskByGoalId = useMemo(() => {
        if (transactions.length < 5 || activeGoals.length === 0) return {};
        const avgMonthlyExpense = getMonthlyExpenseAverage(finance.expense, transactions);
        const diagnosis = performFinancialDiagnosis(transactions, invoices, finance.cashBalance, avgMonthlyExpense, currency, loans, inventory, assets, settings?.industry);
        const riskRadar = computeRiskRadar(transactions, loans, settings?.macroAssumptions ?? [], new Date(), assets);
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
    }, [transactions, invoices, finance, currency, loans, inventory, assets, activeGoals, settings?.macroAssumptions]);

    // Same currency-aware ratio Payment History above already uses (₦500k
    // : $5k) -- a business's monthly revenue and "Revenue Growth" trend
    // above are compared against a real amount, not a Naira figure that
    // silently makes the bar 100x too high or too low once someone isn't
    // pricing in Naira.
    const revenueLevelThreshold = currency === '₦' ? 200000 : 2000;

    // Same conditions rendered by the "What Lenders Look For" checkpoints
    // below — kept in one place so the exported summary and the on-screen
    // checklist can never disagree.
    const lenderCheckpoints = useMemo(() => [
        { label: t(language, 'creditWorthinessCreditScoreCheckLabel'), met: overallCreditScore >= 70, description: t(language, 'creditWorthinessCreditScoreCheckDesc') },
        { label: t(language, 'paymentHistoryTitle'), met: (creditFactors[0]?.score ?? 0) >= 80, description: t(language, 'creditWorthinessPaymentHistoryCheckDesc') },
        // finance.cashBalance > 0 guard: an infinite runway (no burn
        // recorded) shouldn't satisfy this checkpoint on a ₦0-cash account
        // — that's no data, not 3+ months of real cushion — and this feeds
        // the exported lender-ready summary, not just the on-screen list.
        { label: t(language, 'creditWorthinessCashFlowCheckLabel'), met: finance.cashBalance > 0 && !!(finance.runway && finance.runway >= 90), description: t(language, 'creditWorthinessCashFlowCheckDesc') },
        // Left in English: mixes a dynamic formatted-currency threshold with
        // a long explanatory aside (comparing against the Revenue Growth
        // factor) -- splitting this cleanly risks broken grammar elsewhere.
        { label: t(language, 'creditWorthinessRevenueLevelCheckLabel'), met: (user?.avgMonthlyRevenue || 0) >= revenueLevelThreshold, description: `${formatCurrency(revenueLevelThreshold, currency)}+ monthly revenue -- a different check from the Revenue Growth factor above, which looks at trend rather than size` },
        { label: t(language, 'creditWorthinessBusinessAgeCheckLabel'), met: (user?.daysActive || 0) >= 90, description: t(language, 'creditWorthinessBusinessAgeCheckDesc') },
        { label: t(language, 'creditWorthinessDebtRatioCheckLabel'), met: (creditFactors[1]?.score ?? 0) >= 70, description: t(language, 'creditWorthinessDebtRatioCheckDesc') },
    ], [overallCreditScore, creditFactors, finance.cashBalance, finance.runway, user?.avgMonthlyRevenue, user?.daysActive, currency, revenueLevelThreshold, language]);

    // Visibility Score: how much of this business's real history the app
    // (and by extension a lender) can actually see — reuses the same
    // coverage math dataQuality.ts already computes elsewhere, framed the
    // way a fintech underwriting engine frames it: not "is the score good"
    // but "how much of the business is visible in the first place."
    const dataQuality = useMemo(() => computeDataQuality(transactions, settings.industry), [transactions, settings.industry]);

    // Estimated Lending Capacity: an illustrative range, not a real offer —
    // Quad360 has no visibility into any actual lender's pricing, so this
    // must never look like a quote. hasReliableData gates it separately
    // from the credit score itself, same "unscored vs. actually poor"
    // distinction used throughout the credit factors above.
    const dscrResult = useMemo(() => computeDSCR(transactions, loans), [transactions, loans]);
    // For the exported Lender-Ready Summary's own Debt Service Coverage
    // section -- see covenantTracking.ts's own doc comment on why a
    // lender-facing document should show this directly, not just the
    // Debt factor's abstracted score.
    const debtServiceCoverage = useMemo(() => buildDebtServiceCoverageSummary(transactions, loans), [transactions, loans]);
    const inventoryValue = useMemo(() => computeInventoryValue(inventory), [inventory]);
    // Forward-Looking Financing Readiness -- "here's what's likely to
    // happen" alongside the trailing figures above. Built on the same
    // 12-month forecast the Forecast screen itself shows (computeForecastSummary),
    // never a second, independently-tuned projection. See forwardFinancingReadiness.ts.
    const forecastSummary12m = useMemo(
        () => computeForecastSummary(transactions, loans, finance, '12m', [], settings?.macroAssumptions ?? [], undefined, inventory, []),
        [transactions, loans, finance, settings?.macroAssumptions, inventory],
    );
    const forwardReadiness = useMemo(
        () => computeForwardFinancingReadiness(forecastSummary12m.cashFlowMonths, forecastSummary12m.headline.expectedRevenue, forecastSummary12m.monthsInPeriod, dscrResult),
        [forecastSummary12m, dscrResult],
    );
    // Reweighted toward debt-service coverage and liquidity -- what actually
    // predicts repayment ability -- rather than the general Credit-
    // Worthiness score above, which intentionally stays the same canonical
    // "how healthy is this business" number shown everywhere else. Same
    // underlying factor scores, just a different aggregation for the one
    // downstream calculation (how much could this business realistically
    // borrow) where that distinction actually matters.
    const financingReadiness = useMemo(() => computeFinancingReadinessScore(risk.factors), [risk.factors]);

    // The two scores on this screen answer genuinely different questions --
    // Financing Readiness: is the business actually healthy? Visibility
    // Score: can that health be PROVEN from the records on file? A business
    // can be strong on one and weak on the other, and reading just one
    // number in isolation hides which situation it's actually in. This
    // synthesizes both into the one sentence a reader needs first.
    const readinessWeakestFactor = useMemo(
        () => risk.factors.length > 0 ? [...risk.factors].sort((a, b) => a.score - b.score)[0] : null,
        [risk.factors],
    );
    const readinessSituation = useMemo(() => {
        const businessHealthy = financingReadiness.band !== 'Weak' && financingReadiness.band !== 'Critical';
        const evidenceClear = dataQuality.confidence === 'strong' || dataQuality.confidence === 'partial';
        if (businessHealthy && evidenceClear) {
            return {
                icon: 'check-circle' as IconName, color: Colors.income,
                title: t(language, 'creditWorthinessSituationStrongTitle'),
                text: `Your financing readiness (${financingReadiness.band.toLowerCase()}) and your records (${dataQuality.summary.toLowerCase()}) both hold up. This is a reasonable time to explore financing if you need it.`,
            };
        }
        if (businessHealthy && !evidenceClear) {
            return {
                icon: 'eye' as IconName, color: Colors.warning,
                title: t(language, 'creditWorthinessSituationHealthyUnprovenTitle'),
                text: `Financing readiness is ${financingReadiness.band.toLowerCase()}, but your records are thin (${dataQuality.summary.toLowerCase()}). A lender can't trust a picture it can't verify. Keep logging consistently — this is usually the faster of the two things to fix.`,
            };
        }
        if (!businessHealthy && evidenceClear) {
            return {
                icon: 'alert-triangle' as IconName, color: Colors.expense,
                title: t(language, 'creditWorthinessSituationClearStrainTitle'),
                text: `Your data is detailed enough for a lender to trust it, and what it shows is ${financingReadiness.band.toLowerCase()} financing readiness${readinessWeakestFactor ? `, mainly from ${readinessWeakestFactor.name.toLowerCase()}` : ''}. Worth addressing before pursuing new financing, not after.`,
            };
        }
        return {
            icon: 'help-circle' as IconName, color: Colors.textMuted,
            title: t(language, 'creditWorthinessSituationUnknownTitle'),
            text: `There's too little recorded history to judge your financial health or how a lender would read your records. Keep logging transactions — both pictures get clearer together.`,
        };
    }, [financingReadiness.band, dataQuality.confidence, dataQuality.summary, readinessWeakestFactor, language]);
    // Dynamic Financing Readiness -- the score above, plus which way it's
    // moving and the real evidence behind that, instead of a flat number.
    // growthQuality and topDiagnosis are each computed once here (not
    // reused from goalRiskByGoalId above, which only runs when there's an
    // active goal to assess) since this card should show regardless of
    // whether the business has set any goals. See dynamicFinancingReadiness.ts.
    const growthQuality = useMemo(() => computeQualityOfGrowth(transactions, assets, loans, settings.macroAssumptions ?? []), [transactions, assets, loans, settings.macroAssumptions]);
    const topDiagnosis = useMemo(() => {
        const d = performFinancialDiagnosis(transactions, invoices, finance.cashBalance, getMonthlyExpenseAverage(finance.expense, transactions), currency, loans, inventory, assets, settings?.industry);
        return d.diagnoses[0] ?? null;
    }, [transactions, invoices, finance, currency, loans, inventory, assets, settings?.industry]);
    // Temporary vs Structural -- when Cash is improving while Debt is
    // deteriorating below, names the real, provable reason if one exists
    // (supplier-payment deferral, a fresh loan draw) instead of leaving
    // "Cash improving" to read as unqualified good news. See
    // financialChangeExplanation.ts for exactly what it can and can't prove.
    const changeExplanation = useMemo(() => computeFinancialChangeExplanation(transactions, assets, loans), [transactions, assets, loans]);
    const dynamicReadiness = useMemo(
        () => computeDynamicFinancingReadiness(financingReadiness, growthQuality, forwardReadiness, topDiagnosis, changeExplanation),
        [financingReadiness, growthQuality, forwardReadiness, topDiagnosis, changeExplanation],
    );
    // Metric Intelligence pilot -- same Definition/Owner-confidence/Trigger
    // treatment as the Dashboard's Business Health Score. See
    // metricIntelligence.ts for exactly what's reused vs new.
    const readinessIntelligence = useMemo(
        () => computeFinancingReadinessIntelligence(financingReadiness, transactions),
        [financingReadiness, transactions],
    );
    const [readinessWhyOpen, setReadinessWhyOpen] = useState(false);
    const lendingCapacityHasReliableData = dataQuality.confidence !== 'none' && dataQuality.confidence !== 'limited';
    const lendingCapacity = useMemo(() => computeLendingCapacityEstimate({
        overallCreditScore: financingReadiness.score,
        avgMonthlyRevenue: user?.avgMonthlyRevenue || 0,
        dscr: dscrResult.dscr,
        hasReliableData: lendingCapacityHasReliableData,
        inventoryValue,
    }), [financingReadiness.score, user?.avgMonthlyRevenue, dscrResult.dscr, lendingCapacityHasReliableData, inventoryValue]);
    // Metric Intelligence pilot -- same Definition/Data-confidence/Trigger
    // treatment as Financing Readiness above. Mirrors
    // computeLendingCapacityEstimate's own gate order (data reliability,
    // then DSCR, then credit-score tier) so it can never explain a
    // different reason than the estimate itself actually used.
    const lendingCapacityIntelligence = useMemo(
        () => computeLendingCapacityIntelligence(
            { estimate: lendingCapacity, overallCreditScore: financingReadiness.score, dscr: dscrResult.dscr, hasReliableData: lendingCapacityHasReliableData },
            transactions,
        ),
        [lendingCapacity, financingReadiness.score, dscrResult.dscr, lendingCapacityHasReliableData, transactions],
    );
    const [capacityWhyOpen, setCapacityWhyOpen] = useState(false);

    // Readiness trend -- null until there's a second snapshot to compare
    // against (roughly a week after the first one is recorded).
    const readinessDelta = useMemo(() => computeReadinessDelta(readinessHistory), [readinessHistory]);

    // The Five C's of Credit — the classic framework the canonical score
    // above is often read against. Built from the same already-computed
    // numbers on this screen (DSCR, inventory value) plus leverage/net
    // worth, which the weighted score doesn't include at all.
    // AR/AP folded in the same way LoansAndDebt (Reports > Loans & Debt) and
    // Reports > "What I Own & Owe" already do, so Capital's net worth agrees
    // with those screens instead of a narrower figure.
    const wcMetrics = useMemo(() => computeWorkingCapitalMetrics(transactions, invoices), [transactions, invoices]);
    const leverage = useMemo(
        () => computeLeverageRatios(finance, loans, wcMetrics.accountsReceivable, wcMetrics.accountsPayable, inventoryValue),
        [finance, loans, wcMetrics, inventoryValue],
    );
    const assetBookValue = useMemo(
        () => assets.filter(a => a.status === 'active').reduce((s, a) => s + computeAssetCurrentValue(a), 0),
        [assets],
    );
    const fiveCs = useMemo(
        () => buildFiveCsAssessment(risk, dscrResult, leverage, inventoryValue, assetBookValue, currency),
        [risk, dscrResult, leverage, inventoryValue, assetBookValue, currency],
    );

    const [exporting, setExporting] = useState(false);

    const handleExportLenderSummary = async () => {
        setExporting(true);
        try {
            const exportData = buildLenderSummaryExport({
                businessName: user?.businessName || 'Your Business',
                currency,
                overallCreditScore,
                creditRatingLabel: creditRating.label,
                // The canonical 8-factor breakdown, not the 5 supplementary
                // factors — this has to match the score shown above it, and
                // only the canonical factors actually sum to that score.
                factors: risk.factors.map(f => ({
                    name: f.name,
                    score: f.score,
                    weight: f.weight / 100,
                    description: f.status === 'good' ? t(language, 'creditWorthinessStrongStatus') : f.status === 'warning' ? t(language, 'watchLabel') : t(language, 'creditWorthinessHighRiskLabel'),
                    status: f.status === 'good' ? t(language, 'creditWorthinessStrongStatus') : f.status === 'warning' ? t(language, 'watchLabel') : t(language, 'creditWorthinessHighRiskLabel'),
                })),
                checkpoints: lenderCheckpoints,
                runwayDays: finance.runway || 0,
                avgMonthlyRevenue: user?.avgMonthlyRevenue || 0,
                daysActive: user?.daysActive || 0,
                generatedAt: new Date(),
                dataConfidenceSummary: dataQuality.summary,
                reconciliationSummary: settings.lastReconciledAt
                    ? `Bank statement reconciled ${settings.lastReconciledAt}${settings.lastReconciliationMatchedPct !== undefined ? ` — ${settings.lastReconciliationMatchedPct}% of statement lines matched to recorded transactions` : ''}`
                    : undefined,
                debtServiceCoverage,
            });
            const filePath = await generatePDF(exportData);
            await sharePDF(filePath, exportData.title);
        } catch (error) {
            showAlert(t(language, 'exportFailedTitle'), 'Could not generate the lender-ready summary. Please try again.');
        } finally {
            setExporting(false);
        }
    };

    // Funding Pack tab — a document-oriented view built for a specific
    // funding application (financial profile snapshot, 12-month trend,
    // supporting-documents checklist), as opposed to the Credit Profile
    // tab's ongoing "how do I improve my score" framing. Shares the same
    // canonical risk score via buildFundingReadinessPack -> computeRiskScore.
    const pack = useMemo(
        () => buildFundingReadinessPack(transactions, invoices, loans, inventory, assets, finance, settings, user?.businessName || 'Your Business'),
        [transactions, invoices, loans, inventory, assets, finance, settings, user?.businessName],
    );
    const maxTrendRevenue = Math.max(1, ...pack.trend.map(m => Math.max(m.revenue, m.expense)));

    const handleExportFundingPack = async () => {
        setExporting(true);
        try {
            const exportData = buildFundingReadinessPackExport(pack, currency);
            const filePath = await generatePDF(exportData);
            await sharePDF(filePath, exportData.title);
        } catch {
            showAlert(t(language, 'exportFailedTitle'), 'Could not generate the Funding Readiness Pack. Please try again.');
        } finally {
            setExporting(false);
        }
    };

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <TouchableOpacity onPress={() => navigate('dashboard')}>
                    <Text style={{ color: Colors.primary, fontSize: 14, marginBottom: 12 }}>{t(language, 'backToDashboardArrow')}</Text>
                </TouchableOpacity>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <Icon name="credit-card" size={22} color={Colors.textPrimary} />
                  <Text style={[s.title, { marginBottom: 0 }]}>{t(language, 'creditWorthinessScreenTitle')}</Text>
                </View>
                <Text style={s.subtitle}>{t(language, 'creditWorthinessScreenSubtitle')}</Text>

                {dataQuality.confidence !== 'none' && (
                    <View style={[s.situationCard, { borderLeftColor: readinessSituation.color }]}>
                        <View style={s.situationHeaderRow}>
                            <Icon name={readinessSituation.icon} size={16} color={readinessSituation.color} />
                            <Text style={[s.situationTitle, { color: readinessSituation.color }]}>{readinessSituation.title}</Text>
                        </View>
                        <Text style={s.situationText}>{readinessSituation.text}</Text>
                    </View>
                )}

                <View style={s.tabRow}>
                    <TouchableOpacity style={[s.tabBtn, tab === 'profile' && s.tabBtnActive]} onPress={() => setTab('profile')}>
                        <Text style={[s.tabBtnText, tab === 'profile' && s.tabBtnTextActive]}>{t(language, 'creditWorthinessProfileTabLabel')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[s.tabBtn, tab === 'funding-pack' && s.tabBtnActive]} onPress={() => setTab('funding-pack')}>
                        <Text style={[s.tabBtnText, tab === 'funding-pack' && s.tabBtnTextActive]}>{t(language, 'creditWorthinessFundingPackTabLabel')}</Text>
                    </TouchableOpacity>
                </View>

                {tab === 'profile' ? (
                <>
                <LowDataNotice transactionCount={transactions.length} label={t(language, 'creditWorthinessLowDataLabel')} />

                <TouchableOpacity style={s.exportButton} onPress={handleExportLenderSummary} disabled={exporting}>
                    {!exporting && <Icon name="file-text" size={15} color="#fff" />}
                    <Text style={s.exportButtonText}>{exporting ? t(language, 'preparingEllipsis') : t(language, 'creditWorthinessExportLenderSummaryBtn')}</Text>
                </TouchableOpacity>
                <Text style={s.exportHint}>
                    {t(language, 'creditWorthinessLenderExportHint')}
                </Text>

                {/* Overall Score Card */}
                <View style={[s.scoreCard, { borderTopColor: creditRating.color, borderTopWidth: 4 }]}>
                    <Text style={s.scoreEmoji}>{creditRating.emoji}</Text>
                    <Text style={s.scoreLabel}>{t(language, 'creditWorthinessScoreCardLabel')}</Text>
                    <RadialGauge
                        displayValue={`${Math.round(animatedCreditScore)}`}
                        label="/100"
                        progress={overallCreditScore / 100}
                        color={creditRating.color}
                        size={120}
                        strokeWidth={10}
                    />
                    <Text style={[s.scoreRating, { marginTop: Spacing.md }]}>{creditRating.label} {t(language, 'creditWorthinessProfileTabLabel')}</Text>

                    {/* Score Composition — this score IS computeRiskScore
                        (overallCreditScore = risk.score above), and the
                        full factor-by-factor breakdown with explanations
                        (risk.factors, tap-to-expand) lives on the
                        Scoreboard's own Business Health Score card, not
                        Risk Management (which covers Risk Radar/
                        concentration/seasonal/economic -- a different
                        breakdown entirely); this links to where that
                        content actually is instead of re-rendering it. */}
                    <NextStepLink text={t(language, 'creditWorthinessSeeFactorBreakdownLink')} onPress={() => navigate('scoreboard')} />
                </View>

                {simpleView && (
                    <>
                        {/* Simple View's whole reason to exist: the two most
                            actionable facts from the sections below --
                            never a new computation, both already exist
                            further down -- instead of the full 8-section
                            lender-framework breakdown at once. */}
                        <View style={s.section}>
                            <SectionTitle icon="zap" text={t(language, 'creditWorthinessWhatMattersNowTitle')} />
                            <Text style={s.readinessBlockLabel}>{t(language, 'financingReadinessLabel')}</Text>
                            <Text style={s.readinessSummary}>
                                <Text style={{ fontWeight: '800', color: FP_BAND_COLOR[dynamicReadiness.band] }}>{dynamicReadiness.score}/100 · {dynamicReadiness.band}</Text>
                                {' '}{READINESS_DIRECTION_ARROW[dynamicReadiness.direction]} {t(language, READINESS_DIRECTION_LABEL[dynamicReadiness.direction])} — {dynamicReadiness.directionSummary}
                            </Text>
                            {topFactors.length > 0 && (
                                <>
                                    <Text style={[s.readinessBlockLabel, { marginTop: 10 }]}>{t(language, 'creditWorthinessTopPriorityLabel')}</Text>
                                    <Text style={s.readinessSummary}>
                                        <Text style={{ fontWeight: '800' }}>{topFactors[0].name}</Text>
                                        {' '}— {topFactors[0].status === 'danger' ? t(language, 'creditWorthinessHighRiskLower') : t(language, 'creditWorthinessWatchLower')}, {Math.round(topFactors[0].weight)}{t(language, 'creditWorthinessPercentOfScoreSuffix')}
                                    </Text>
                                </>
                            )}
                        </View>
                        <TouchableOpacity style={s.linkRow} onPress={() => setSimpleView(false)}>
                            <Text style={s.linkText}>{t(language, 'creditWorthinessSeeFullBreakdownLink')}</Text>
                        </TouchableOpacity>
                    </>
                )}

                {!simpleView && (
                <>
                <TouchableOpacity style={s.linkRow} onPress={() => setSimpleView(true)}>
                    <Text style={s.linkText}>{t(language, 'creditWorthinessBackToSummaryLink')}</Text>
                </TouchableOpacity>

                {/* Financing Readiness -- a distinct question from the Credit
                    Score above ("how healthy is this business overall" vs
                    "how ready is it specifically to service financing"),
                    reweighted toward debt coverage and liquidity
                    (financingReadiness = computeFinancingReadinessScore, was
                    already computed for lendingCapacity below but never
                    actually shown on its own). Direction, strengths, risks
                    and evidence all come from computeDynamicFinancingReadiness
                    -- see dynamicFinancingReadiness.ts for exactly what each
                    one reuses. */}
                <View style={s.section}>
                    <SectionTitle icon="target" text={t(language, 'financingReadinessLabel')} />
                    <View style={s.readinessHeaderRow}>
                        <Text style={[s.readinessScore, { color: FP_BAND_COLOR[dynamicReadiness.band] }]}>{dynamicReadiness.score}</Text>
                        <View style={[s.readinessBandBadge, { backgroundColor: FP_BAND_COLOR[dynamicReadiness.band] + '22' }]}>
                            <Text style={[s.readinessBandText, { color: FP_BAND_COLOR[dynamicReadiness.band] }]}>{dynamicReadiness.band}</Text>
                        </View>
                        <Text style={[s.readinessDirection, { color: READINESS_DIRECTION_COLOR[dynamicReadiness.direction] }]}>
                            {READINESS_DIRECTION_ARROW[dynamicReadiness.direction]} {t(language, READINESS_DIRECTION_LABEL[dynamicReadiness.direction])}
                        </Text>
                    </View>
                    <Text style={s.readinessSummary}>{dynamicReadiness.directionSummary}</Text>

                    {dynamicReadiness.strengths.length > 0 && (
                        <View style={s.readinessBlock}>
                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessStrengthsLabel')}</Text>
                            {dynamicReadiness.strengths.map((line, i) => (
                                <Text key={i} style={[s.readinessBullet, { color: Colors.income }]}>{line}</Text>
                            ))}
                        </View>
                    )}

                    {dynamicReadiness.risks.length > 0 && (
                        <View style={s.readinessBlock}>
                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessRisksLabel')}</Text>
                            {dynamicReadiness.risks.map((line, i) => (
                                <Text key={i} style={[s.readinessBullet, { color: Colors.warning }]}>{line}</Text>
                            ))}
                        </View>
                    )}

                    {dynamicReadiness.evidenceOfImprovement.length > 0 && (
                        <View style={s.readinessBlock}>
                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessEvidenceOfImprovementLabel')}</Text>
                            {dynamicReadiness.evidenceOfImprovement.map((line, i) => (
                                <Text key={i} style={[s.readinessBullet, { color: Colors.income }]}>{line}</Text>
                            ))}
                        </View>
                    )}

                    {dynamicReadiness.unresolvedIssues.length > 0 && (
                        <View style={s.readinessBlock}>
                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessUnresolvedLabel')}</Text>
                            {dynamicReadiness.unresolvedIssues.map((line, i) => (
                                <Text key={i} style={[s.readinessBullet, { color: Colors.expense }]}>{line}</Text>
                            ))}
                        </View>
                    )}

                    {dynamicReadiness.nextMilestone && (
                        <View style={s.readinessMilestoneBox}>
                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessNextMilestoneLabel')}</Text>
                            <Text style={s.readinessMilestoneText}>{dynamicReadiness.nextMilestone}</Text>
                        </View>
                    )}

                    <TouchableOpacity style={s.readinessWhyBtn} onPress={() => setReadinessWhyOpen(o => !o)}>
                        <Text style={s.readinessWhyBtnText}>{t(language, 'creditWorthinessWhyBuiltOnBtn')}</Text>
                        <Icon name={readinessWhyOpen ? 'chevron-up' : 'chevron-down'} size={13} color={Colors.textMuted} />
                    </TouchableOpacity>
                    {readinessWhyOpen && (
                        <View style={s.readinessWhyBox}>
                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessDefinitionLabel')}</Text>
                            <Text style={s.readinessWhyText}>{readinessIntelligence.definition}</Text>

                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessDataConfidenceLabel')}</Text>
                            <Text style={s.readinessWhyText}>{readinessIntelligence.dataQuality.summary}</Text>
                            {readinessIntelligence.builtOn.map((line, i) => (
                                <Text key={i} style={s.readinessWhyBullet}>• {line}</Text>
                            ))}

                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessTriggerLabel')}</Text>
                            <Text style={[s.readinessWhyText, { color: Colors.warning, fontWeight: '700' }]}>{readinessIntelligence.trigger}</Text>
                        </View>
                    )}
                </View>

                {/* The Five C's of Credit — the classic lender framework the
                    score above is often read against. Honest about which
                    of the five it can and can't actually evidence. */}
                <View style={s.fiveCsCard}>
                    <SectionTitle icon="list" text={t(language, 'creditWorthinessFiveCsTitle')} />
                    <Text style={s.visibilitySub}>
                        {t(language, 'creditWorthinessFiveCsSubtext')}
                    </Text>
                    {fiveCs.map((c, idx) => (
                        <View key={c.name} style={[s.fiveCRow, idx === fiveCs.length - 1 && { borderBottomWidth: 0 }]}>
                            <View style={s.fiveCHeader}>
                                <Text style={s.fiveCName}>{idx + 1}. {c.name}</Text>
                                <View style={[s.fiveCBadge, { backgroundColor: (c.evidenced ? Colors.income : Colors.textMuted) + '22' }]}>
                                    <Text style={[s.fiveCBadgeText, { color: c.evidenced ? Colors.income : Colors.textMuted }]}>
                                        {c.evidenced ? t(language, 'creditWorthinessEvidencedLabel') : t(language, 'creditWorthinessNotEvidencedLabel')}
                                    </Text>
                                </View>
                            </View>
                            <Text style={s.fiveCQuestion}>{c.question}</Text>
                            <Text style={s.fiveCSummary}>{c.summary}</Text>
                        </View>
                    ))}

                    {/* Additional Lender Signals used to be a whole separate
                        section below -- it's the same idea as the Five C's
                        above (real repayment behavior and credit
                        utilization the canonical score doesn't capture),
                        just at the individual-factor level instead of
                        grouped by C, so it belongs in the same card as
                        supporting detail, not a second scroll away. Tucked
                        behind a tap (info-density audit flagged this as two
                        full enumerated lists stacked with no disclosure) --
                        the Five C's above already gives the grouped summary
                        most owners need; this is the detail underneath it. */}
                    <Collapsible title={t(language, 'creditWorthinessSeeIndividualSignalsLink')}>
                        {creditFactors.map((factor, idx) => (
                            <View key={idx} style={s.factorCard}>
                                <View style={s.factorHeader}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.factorName}>{factor.name}</Text>
                                        <Text style={s.factorDescription}>{factor.description}</Text>
                                    </View>
                                    <View style={{ alignItems: 'flex-end' }}>
                                        <Text style={[s.factorScore, { color: factor.score >= 70 ? Colors.income : Colors.warning }]}>
                                            {Math.round(factor.score)}
                                        </Text>
                                        <Text style={s.factorStatus}>{factor.status}</Text>
                                    </View>
                                </View>
                                <AnimatedBar
                                    pct={factor.score}
                                    color={factor.score >= 70 ? Colors.income : Colors.warning}
                                    trackStyle={s.progressBar}
                                    fillStyle={s.progressFill}
                                />
                            </View>
                        ))}
                    </Collapsible>
                </View>

                {/* Visibility Score */}
                <View style={s.visibilityCard}>
                    <SectionTitle icon="eye" text={t(language, 'creditWorthinessVisibilityScoreTitle')} />
                    <Text style={s.visibilitySub}>
                        {t(language, 'creditWorthinessVisibilitySubtext')}
                    </Text>
                    <View style={s.visibilityRow}>
                        <AnimatedBar
                            pct={dataQuality.coveragePct}
                            color={dataQuality.confidence === 'strong' ? Colors.income : dataQuality.confidence === 'partial' ? Colors.warning : Colors.expense}
                            trackStyle={s.visibilityBar}
                            fillStyle={s.visibilityBarFill}
                        />
                        <Text style={s.visibilityPct}>{Math.round(dataQuality.coveragePct)}%</Text>
                    </View>
                    <Text style={s.visibilityDetail}>{dataQuality.summary}</Text>
                    {dataQuality.confidence !== 'strong' && (
                        <View style={s.visibilityUnlockBox}>
                            <Text style={s.visibilityUnlockText}>
                                {dataQuality.confidence === 'none' && t(language, 'creditWorthinessUnlockAddTransactionsText')}
                                {dataQuality.confidence === 'limited' && t(language, 'creditWorthinessUnlockKeepLoggingText')}
                                {dataQuality.confidence === 'partial' && (lendingCapacity.tier === 'not-yet-bankable'
                                    ? t(language, 'creditWorthinessUnlockFewMoreMonthsText')
                                    : t(language, 'creditWorthinessUnlockMoreMonthsText'))}
                            </Text>
                        </View>
                    )}
                </View>

                {/* Estimated Lending Capacity */}
                <View style={[s.capacityCard, lendingCapacity.tier === 'not-yet-bankable' && s.capacityCardMuted]}>
                    <SectionTitle icon="dollar-sign" text={t(language, 'creditWorthinessLendingCapacityTitle')} />
                    <Text style={s.capacitySub}>{RANGE_NOT_OFFER}</Text>
                    {lendingCapacity.maxAmount > 0 ? (
                        <>
                            <Text style={s.capacityRange}>
                                {formatCurrency(lendingCapacity.minAmount, currency)} – {formatCurrency(lendingCapacity.maxAmount, currency)}
                            </Text>
                            <View style={s.capacityMetaRow}>
                                <Text style={s.capacityMeta}>{t(language, 'creditWorthinessTierLabel')} <Text style={s.capacityMetaVal}>{lendingCapacity.tierLabel}</Text></Text>
                                <Text style={s.capacityMeta}>{t(language, 'creditWorthinessMaxTenureLabel')} <Text style={s.capacityMetaVal}>{lendingCapacity.maxTenureMonths} {t(language, 'creditWorthinessMonthsSuffix')}</Text></Text>
                            </View>
                            <Text style={s.capacityRate}>{lendingCapacity.rateTierLabel}</Text>
                        </>
                    ) : (
                        <>
                            <Text style={s.capacityUnavailable}>{lendingCapacity.tierLabel} — {lendingCapacity.reason}</Text>
                            {/* A loan isn't the only lever here -- a business
                                that isn't bankable yet can still build its
                                own buffer instead of waiting on a lender, or
                                look at financing shaped differently than a
                                standard loan (e.g. the inventory-backed range
                                above, or invoice-based products). Only shown
                                in this "not qualified yet" branch -- a
                                business that already has a real range above
                                doesn't need to be redirected away from it. */}
                            <NextStepLink text={t(language, 'creditWorthinessBuildCashReserveLink')} onPress={() => navigate('cashflow')} />
                            <NextStepLink text={t(language, 'creditWorthinessSeeOtherFinancingOptionsLink')} onPress={() => navigate('financing-marketplace')} />
                        </>
                    )}

                    {lendingCapacity.inventoryBacked && (
                        <View style={s.inventoryBackedBox}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 6 }}>
                              <Icon name="package" size={12} color={Colors.textSecondary} />
                              <Text style={[s.inventoryBackedTitle, { marginBottom: 0 }]}>{t(language, 'creditWorthinessInventoryBackedTitle')}</Text>
                            </View>
                            <Text style={s.capacityRange}>
                                {formatCurrency(lendingCapacity.inventoryBacked.minAmount, currency)} – {formatCurrency(lendingCapacity.inventoryBacked.maxAmount, currency)}
                            </Text>
                            {/* Left in English: three separate interpolation
                                points (stock value, advance-rate range, and a
                                fully dynamic trailing reason clause) make a
                                clean prefix/suffix split too risky for
                                grammar in the other languages. */}
                            <Text style={s.inventoryBackedNote}>
                                Based on {formatCurrency(inventoryValue, currency)} of stock on hand, at a conservative {lendingCapacity.inventoryBacked.advanceRatePctRange[0]}–{lendingCapacity.inventoryBacked.advanceRatePctRange[1]}% advance rate. {lendingCapacity.inventoryBacked.reason}
                            </Text>
                        </View>
                    )}

                    <TouchableOpacity style={s.readinessWhyBtn} onPress={() => setCapacityWhyOpen(o => !o)}>
                        <Text style={s.readinessWhyBtnText}>{t(language, 'creditWorthinessWhyBuiltOnBtn')}</Text>
                        <Icon name={capacityWhyOpen ? 'chevron-up' : 'chevron-down'} size={13} color={Colors.textMuted} />
                    </TouchableOpacity>
                    {capacityWhyOpen && (
                        <View style={s.readinessWhyBox}>
                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessDefinitionLabel')}</Text>
                            <Text style={s.readinessWhyText}>{lendingCapacityIntelligence.definition}</Text>

                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessDataConfidenceLabel')}</Text>
                            <Text style={s.readinessWhyText}>{lendingCapacityIntelligence.dataQuality.summary}</Text>
                            {lendingCapacityIntelligence.builtOn.map((line, i) => (
                                <Text key={i} style={s.readinessWhyBullet}>• {line}</Text>
                            ))}

                            <Text style={s.readinessBlockLabel}>{t(language, 'creditWorthinessTriggerLabel')}</Text>
                            <Text style={[s.readinessWhyText, { color: Colors.warning, fontWeight: '700' }]}>{lendingCapacityIntelligence.trigger}</Text>
                        </View>
                    )}

                    {/* Forward-Looking Financing Readiness -- the range above
                        is backward-looking capacity ("what your history
                        supports"); this is the forward-looking half of the
                        same "how much/how ready" question, so it belongs in
                        the same card, not a separate scroll away. */}
                    {forwardReadiness.available && (
                        <>
                            <Text style={[s.capacitySub, { marginTop: Spacing.md, fontWeight: '700', color: Colors.textPrimary }]}>
                                {t(language, 'creditWorthinessForwardLookingSubtext')}
                            </Text>
                            <View style={s.improvementCard}>
                                <View style={s.improvementHeader}>
                                    <Text style={s.improvementName}>{t(language, 'creditWorthinessBaseCaseLabel')}</Text>
                                    <Text style={[s.improvementScore, { color: DSCR_STATUS_COLOR[forwardReadiness.base.dscrStatus] }]}>
                                        {forwardReadiness.base.dscr >= 999 ? '∞' : `${forwardReadiness.base.dscr.toFixed(1)}×`}
                                    </Text>
                                </View>
                                <Text style={s.improvementDescription}>
                                    {t(language, 'creditWorthinessBaseCaseRevenueLabel')} {formatCurrency(forwardReadiness.baseCaseRevenue, currency)}{'\n'}
                                    {t(language, 'creditWorthinessExpectedCashFlowLabel')} {formatCurrency(forwardReadiness.base.annualizedOperatingCashFlow, currency)}{'\n'}
                                    {t(language, 'creditWorthinessExpectedDscrLabel')} {forwardReadiness.base.dscr >= 999 ? t(language, 'creditWorthinessNoScheduledDebtServiceText') : `${forwardReadiness.base.dscr.toFixed(1)}×`}
                                </Text>
                            </View>
                            <View style={s.improvementCard}>
                                <View style={s.improvementHeader}>
                                    <Text style={s.improvementName}>{t(language, 'creditWorthinessDownsidePrefix')}{forwardReadiness.downsideRevenueDropPct}{t(language, 'creditWorthinessRevenueSuffixClose')}</Text>
                                    <Text style={[s.improvementScore, { color: forwardReadiness.downsideStaysPositive ? Colors.income : Colors.expense }]}>
                                        {forwardReadiness.downsideStaysPositive ? t(language, 'creditWorthinessStaysPositiveLabel') : t(language, 'creditWorthinessTurnsNegativeLabel')}
                                    </Text>
                                </View>
                                <Text style={s.improvementDescription}>
                                    {t(language, 'creditWorthinessOperatingCashFlowLabel')} {formatCurrency(forwardReadiness.downside.annualizedOperatingCashFlow, currency)}{'\n'}
                                    {t(language, 'creditWorthinessDebtServiceCoverageLabel')} {forwardReadiness.downside.dscr >= 999 ? t(language, 'creditWorthinessNoScheduledDebtServiceText') : `${forwardReadiness.downside.dscr.toFixed(1)}×`}
                                </Text>
                            </View>
                        </>
                    )}
                </View>

                {/* Readiness Over Time */}
                <View style={s.section}>
                    <SectionTitle icon="trending-up" text={t(language, 'creditWorthinessReadinessOverTimeTitle')} />
                    {readinessHistory.length === 0 && (
                        <Text style={s.trendEmpty}>
                            {t(language, 'creditWorthinessTrendEmptyFirstText')}
                        </Text>
                    )}
                    {readinessHistory.length === 1 && (
                        <Text style={s.trendEmpty}>
                            {t(language, 'creditWorthinessTrendEmptySecondText')}
                        </Text>
                    )}
                    {readinessHistory.length > 1 && (
                        <>
                            <View style={s.trendChartArea}>
                                {readinessHistory.map((snap, i) => {
                                    const isLast = i === readinessHistory.length - 1;
                                    const barH = Math.max((snap.score / 100) * 64, 4);
                                    return (
                                        <View key={snap.id} style={s.trendBarCol}>
                                            <View style={s.trendBarTrack}>
                                                <View style={[s.trendBar, { height: barH, backgroundColor: isLast ? Colors.primary : Colors.primary + '55' }]} />
                                            </View>
                                            {isLast && <Text style={s.trendBarValue}>{snap.score}</Text>}
                                        </View>
                                    );
                                })}
                            </View>
                            {readinessDelta && (
                                <>
                                    <Text style={[
                                        s.trendSummary,
                                        { color: readinessDelta.trend === 'improving' ? Colors.income : readinessDelta.trend === 'declining' ? Colors.expense : Colors.textSecondary },
                                    ]}>
                                        {readinessDelta.trend === 'improving' && `Your readiness improved from ${readinessDelta.fromScore} → ${readinessDelta.toScore} over ${readinessDelta.periodLabel}.`}
                                        {readinessDelta.trend === 'declining' && `Your readiness dropped from ${readinessDelta.fromScore} → ${readinessDelta.toScore} over ${readinessDelta.periodLabel}.`}
                                        {readinessDelta.trend === 'stable' && `Your readiness has stayed roughly steady (${readinessDelta.fromScore} → ${readinessDelta.toScore}) over ${readinessDelta.periodLabel}.`}
                                    </Text>
                                    {(readinessDelta.improvedFactors.length > 0 || readinessDelta.worsenedFactors.length > 0) && (
                                        <View style={s.trendFactorsBox}>
                                            {readinessDelta.improvedFactors.map(f => (
                                                <Text key={f.name} style={s.trendFactorGood}>{f.name} {t(language, 'creditWorthinessImprovedSuffix')} ({f.from} → {f.to})</Text>
                                            ))}
                                            {readinessDelta.worsenedFactors.map(f => (
                                                <Text key={f.name} style={s.trendFactorBad}>{f.name} {t(language, 'creditWorthinessWeakenedSuffix')} ({f.from} → {f.to})</Text>
                                            ))}
                                        </View>
                                    )}
                                </>
                            )}
                            <Text style={s.trendFootnote}>{t(language, 'creditWorthinessTrendFootnoteText')}</Text>
                        </>
                    )}
                </View>

                {/* Areas to Improve */}
                {topFactors.length > 0 && (
                    <View style={s.section}>
                        <SectionTitle icon="zap" text={t(language, 'creditWorthinessTopPrioritiesTitle')} />
                        {topFactors.map((factor, idx) => (
                            <View key={idx} style={s.improvementCard}>
                                <View style={s.improvementHeader}>
                                    <Text style={s.improvementName}>{factor.name}</Text>
                                    <Text style={[s.improvementScore, { color: factor.score >= 70 ? Colors.income : Colors.warning }]}>
                                        {Math.round(factor.score)}
                                    </Text>
                                </View>
                                <Text style={s.improvementDescription}>
                                    {factor.status === 'danger' ? t(language, 'creditWorthinessHighRiskLabel') : t(language, 'watchLabel')} — {Math.round(factor.weight)}{t(language, 'creditWorthinessPercentOfScoreSuffix')}
                                </Text>
                                <AnimatedBar
                                    pct={factor.score}
                                    color={factor.score >= 70 ? Colors.income : Colors.warning}
                                    trackStyle={s.progressBar}
                                    fillStyle={s.progressFill}
                                />
                            </View>
                        ))}
                    </View>
                )}

                {/* Growth Goals & Risk — what could stop THIS business from
                    reaching its own stated goals, not just general business
                    risk. Same real diagnosis + Risk Radar + Goal Bridge
                    pipeline GoalsScreen's Risks tab uses (see
                    goalRiskLinkage.ts). Only shown when there's a real active
                    goal to assess. */}
                {activeGoals.length > 0 && (
                    <View style={s.section}>
                        <SectionTitle icon="target" text={t(language, 'growthGoalsRiskSectionTitle')} />
                        {activeGoals.map(g => {
                            const goalRisk = goalRiskByGoalId[g.id];
                            if (!goalRisk) return null;
                            return (
                                <View key={g.id} style={s.improvementCard}>
                                    <View style={s.improvementHeader}>
                                        <Text style={s.improvementName}>{g.title}</Text>
                                        <Text style={[s.improvementScore, { color: FP_BAND_COLOR[goalRisk.readinessBand] }]}>
                                            {Math.round(goalRisk.growthReadiness)}
                                        </Text>
                                    </View>
                                    <Text style={s.improvementDescription}>{goalRisk.narrative}</Text>
                                    <AnimatedBar
                                        pct={goalRisk.growthReadiness}
                                        color={FP_BAND_COLOR[goalRisk.readinessBand]}
                                        trackStyle={s.progressBar}
                                        fillStyle={s.progressFill}
                                    />
                                </View>
                            );
                        })}
                        <NextStepLink text={t(language, 'seeGoalRiskBreakdownLink')} onPress={() => navigate('goals')} />
                    </View>
                )}

                {/* Lender Requirements -- checked against this business's
                    own numbers, kept as the headline content. The generic
                    "how to improve" tips below used to be a separate full
                    box; they're static advice (not read from this
                    business's data), so they're worth keeping but not
                    worth the same always-visible weight as the checklist
                    above -- tucked behind a tap instead. */}
                <View style={s.section}>
                    <SectionTitle icon="search" text={t(language, 'creditWorthinessWhatLendersLookForTitle')} />
                    {lenderCheckpoints.map((c, idx) => (
                        <LenderCheckpoint key={idx} label={c.label} status={c.met} description={c.description} />
                    ))}
                    {/* Same finance.cashBalance guard as the Cash Flow checkpoint
                        above -- an infinite runway on ₦0 cash must still
                        surface this nudge, not hide it. */}
                    {!(finance.cashBalance > 0 && finance.runway && finance.runway >= 90) && (
                        <NextStepLink text={t(language, 'creditWorthinessImproveCashRunwayLink')} onPress={() => navigate('cashflow')} />
                    )}
                    <Collapsible title={t(language, 'creditWorthinessHowToImproveTitle')}>
                        <TipItem icon="credit-card" text={t(language, 'creditWorthinessTipPaymentsOnTime')} />
                        <TipItem icon="bar-chart-2" text={t(language, 'creditWorthinessTipCreditUtilization')} />
                        <TipItem icon="trending-up" text={t(language, 'creditWorthinessTipConsistentRevenue')} />
                        <TipItem icon="dollar-sign" text={t(language, 'creditWorthinessTipCashReserves')} />
                        <TipItem icon="file-text" text={t(language, 'creditWorthinessTipDocumentRecords')} />
                        <TipItem icon="target" text={t(language, 'creditWorthinessTipShowGrowth')} />
                    </Collapsible>
                </View>
                </>
                )}
                </>
                ) : (
                <>
                <Text style={fp.subtitle}>
                    {t(language, 'creditWorthinessFundingPackSubtitle')}
                </Text>

                <LowDataNotice transactionCount={transactions.length} label={t(language, 'creditWorthinessFundingPackLowDataLabel')} />

                <TouchableOpacity style={s.exportButton} onPress={handleExportFundingPack} disabled={exporting}>
                    {!exporting && <Icon name="file-text" size={15} color="#fff" />}
                    <Text style={s.exportButtonText}>{exporting ? t(language, 'preparingEllipsis') : t(language, 'creditWorthinessExportFundingPackBtn')}</Text>
                </TouchableOpacity>
                <Text style={s.exportHint}>{t(language, 'creditWorthinessFundingPackExportHint')}</Text>

                {/* Business Financial Profile */}
                <View style={fp.card}>
                    <Text style={fp.cardTitle}>{t(language, 'creditWorthinessBusinessFinancialProfileTitle')}</Text>
                    <Text style={fp.businessName}>{pack.businessName}</Text>
                    <View style={fp.profileGrid}>
                        <FpProfileStat label={t(language, 'revenueTtmLabel')} value={fmtCompact(currency, pack.profile.revenue)} />
                        <FpProfileStat label={t(language, 'grossProfitLabel')} value={fmtCompact(currency, pack.profile.grossProfit)} sub={`${pack.profile.grossMargin.toFixed(0)}% ${t(language, 'creditWorthinessMarginSuffix')}`} />
                        <FpProfileStat label={t(language, 'netProfitLabel')} value={fmtCompact(currency, pack.profile.netProfit)} color={pack.profile.netProfit >= 0 ? Colors.income : Colors.expense} />
                        <FpProfileStat label={t(language, 'cashWord')} value={fmtCompact(currency, pack.profile.cash)} />
                        <FpProfileStat label={t(language, 'receivablesLabel')} value={fmtCompact(currency, pack.profile.receivables)} />
                        <FpProfileStat label={t(language, 'debtLabel')} value={fmtCompact(currency, pack.profile.debt)} sub={pack.profile.debtCurrentPortion > 0 ? `${fmtCompact(currency, pack.profile.debtCurrentPortion)} ${t(language, 'creditWorthinessDueWithin1yrSuffix')}` : undefined} />
                    </View>
                </View>

                {/* Financial performance */}
                <View style={fp.card}>
                    <Text style={fp.cardTitle}>{t(language, 'creditWorthinessFinancialPerformanceTitle')}</Text>
                    {pack.trend.length === 0 ? (
                        <Text style={fp.emptyText}>{t(language, 'notEnoughHistoryForTrendText')}</Text>
                    ) : (
                        <View style={fp.trendChart}>
                            {pack.trend.map(m => (
                                <View key={m.month} style={fp.trendCol}>
                                    <View style={fp.trendBars}>
                                        <View style={[fp.trendBar, { height: `${Math.max(2, (m.revenue / maxTrendRevenue) * 100)}%`, backgroundColor: Colors.income }]} />
                                        <View style={[fp.trendBar, { height: `${Math.max(2, (m.expense / maxTrendRevenue) * 100)}%`, backgroundColor: Colors.expense }]} />
                                    </View>
                                    <Text style={fp.trendLabel}>{m.month.slice(5)}</Text>
                                </View>
                            ))}
                        </View>
                    )}
                    <View style={fp.trendLegend}>
                        <FpLegendDot color={Colors.income} label={t(language, 'revenueLabel')} />
                        <FpLegendDot color={Colors.expense} label={t(language, 'totalExpenses')} />
                    </View>
                </View>

                {/* Risk profile */}
                <View style={fp.card}>
                    <Text style={fp.cardTitle}>{t(language, 'creditWorthinessRiskProfileTitle')}</Text>
                    {pack.riskProfile.map(f => (
                        <View key={f.name} style={fp.riskRow}>
                            <View style={[fp.legendDot, { backgroundColor: FP_STATUS_COLOR[f.status], marginRight: 8 }]} />
                            <Text style={fp.riskLabel}>{f.name}</Text>
                            <Text style={[fp.riskStatus, { color: FP_STATUS_COLOR[f.status] }]}>{t(language, FP_STATUS_LABEL[f.status])}</Text>
                        </View>
                    ))}
                </View>

                {/* Funding readiness score */}
                <View style={[fp.scoreCard, { borderTopColor: FP_BAND_COLOR[pack.band] }]}>
                    <Text style={fp.cardTitle}>{t(language, 'creditWorthinessFundingReadinessTitle')}</Text>
                    <Text style={[fp.scoreValue, { color: FP_BAND_COLOR[pack.band] }]}>{pack.score}/100 — {pack.band}</Text>
                    <Text style={fp.scoreCaveat}>
                        {t(language, 'creditWorthinessFundingReadinessCaveat')}
                    </Text>
                    <NextStepLink text={t(language, 'creditWorthinessSeeWhatsHoldingBackLink')} onPress={() => navigate('financial-assessment')} />
                    <NextStepLink text={t(language, 'creditWorthinessSeeFinancingProductsLink')} onPress={() => navigate('financing-marketplace')} />
                </View>

                {/* Top actions + after-improvement projection — same
                    prioritized fixes performFinancialDiagnosis surfaces
                    elsewhere (e.g. the Business Passport), reused here so a
                    lender reading this document sees not just the score but
                    what specifically is holding it back and roughly how
                    much fixing it would move the needle. Hidden entirely
                    when there's too little history for a diagnosis. */}
                {pack.topActions.length > 0 && (
                    <View style={fp.card}>
                        <Text style={fp.cardTitle}>{t(language, 'creditWorthinessWhatsHoldingBackTitle')}</Text>
                        {pack.topActionImpacts.map((item, idx) => (
                            <View key={idx} style={fp.actionRow}>
                                <Text style={fp.actionNumber}>{idx + 1}</Text>
                                <View style={{ flex: 1 }}>
                                    <Text style={fp.actionText}>{item.action}</Text>
                                    {(item.profitImpact > 0 || item.cashImpact > 0) && (
                                        <Text style={fp.actionImpactText}>
                                            {t(language, 'creditWorthinessIfNotSolvedPrefix')}{' '}
                                            {item.profitImpact > 0 && `${fmtCompact(currency, item.profitImpact)}${t(language, 'creditWorthinessPerMonthOffProfitSuffix')}`}
                                            {item.profitImpact > 0 && item.cashImpact > 0 && item.cashImpact !== item.profitImpact ? ' · ' : ''}
                                            {item.cashImpact > 0 && item.cashImpact !== item.profitImpact && `${fmtCompact(currency, item.cashImpact)} ${t(language, 'creditWorthinessTiedUpInCashSuffix')}`}
                                        </Text>
                                    )}
                                </View>
                            </View>
                        ))}
                        {pack.improvementProjection && (
                            <View style={fp.improvementBlock}>
                                <Text style={fp.improvementLabel}>{t(language, 'creditWorthinessIfAddressedLabel')}</Text>
                                <View style={fp.improvementScoreRow}>
                                    <Text style={fp.improvementCurrent}>{pack.improvementProjection.currentScore}</Text>
                                    <Icon name="arrow-right" size={13} color={Colors.textMuted} />
                                    <Text style={[fp.improvementProjected, { color: FP_BAND_COLOR[pack.improvementProjection.projectedBand] }]}>
                                        {pack.improvementProjection.projectedScore}
                                    </Text>
                                    <Text style={fp.improvementProjectedBand}>({pack.improvementProjection.projectedBand})</Text>
                                </View>
                                <Text style={fp.improvementCaveat}>{ESTIMATE_NOT_GUARANTEE}</Text>
                            </View>
                        )}
                    </View>
                )}

                {/* Supporting documents */}
                <View style={fp.card}>
                    <Text style={fp.cardTitle}>{t(language, 'creditWorthinessSupportingDocumentsTitle')}</Text>
                    <Text style={fp.docsHint}>
                        {t(language, 'creditWorthinessDocsHintText')}
                    </Text>
                    {pack.documents.map(d => (
                        <View key={d.id} style={fp.docRow}>
                            <Icon name={d.ready ? 'check-circle' : 'alert-triangle'} size={14} color={d.ready ? Colors.income : Colors.warning} />
                            <View style={{ flex: 1 }}>
                                <Text style={fp.docLabel}>{d.label}</Text>
                                <Text style={fp.docDetail}>{d.detail}</Text>
                            </View>
                        </View>
                    ))}
                </View>
                </>
                )}
            </ScrollView>

            <FooterNav />
        </SafeAreaView>
    );
}

function FpProfileStat({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
    return (
        <View style={fp.profileBox}>
            <Text style={fp.profileLabel}>{label}</Text>
            <Text style={[fp.profileValue, color ? { color } : null]}>{value}</Text>
            {sub ? <Text style={fp.profileSub}>{sub}</Text> : null}
        </View>
    );
}

function FpLegendDot({ color, label }: { color: string; label: string }) {
    return (
        <View style={fp.legendRow}>
            <View style={[fp.legendDot, { backgroundColor: color }]} />
            <Text style={fp.legendText}>{label}</Text>
        </View>
    );
}

function LenderCheckpoint({ label, status, description }: { label: string; status: boolean; description: string }) {
    return (
        <View style={s.checkpoint}>
            <View style={[s.checkpointIcon, { backgroundColor: status ? Colors.income + '20' : Colors.expense + '20' }]}>
                <Icon name={status ? 'check-circle' : 'alert-circle'} size={18} color={status ? Colors.income : Colors.expense} />
            </View>
            <View style={{ flex: 1 }}>
                <Text style={s.checkpointLabel}>{label}</Text>
                <Text style={s.checkpointDesc}>{description}</Text>
            </View>
        </View>
    );
}

function SectionTitle({ icon, text }: { icon: IconName; text: string }) {
    return (
        <View style={s.sectionTitleRow}>
            <Icon name={icon} size={15} color={Colors.textMuted} />
            <Text style={[s.sectionTitle, { marginBottom: 0 }]}>{text}</Text>
        </View>
    );
}

function TipItem({ icon, text }: { icon: IconName; text: string }) {
    return (
        <View style={s.tipItem}>
            <View style={s.tipIconBox}><Icon name={icon} size={15} color={Colors.primary} /></View>
            <Text style={s.tipText}>{text}</Text>
        </View>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: 16, paddingBottom: 80 },
    title: { fontSize: 28, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    subtitle: { fontSize: 14, color: Colors.textSecondary, marginBottom: 16 },
    situationCard: { backgroundColor: Colors.card, borderRadius: 14, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: Colors.border, borderLeftWidth: 4, ...Shadow.sm },
    situationHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
    situationTitle: { fontSize: 14.5, fontWeight: '800', flex: 1 },
    situationText: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18 },
    tabRow: { flexDirection: 'row', gap: 8, marginBottom: 16 },
    tabBtn: { flex: 1, paddingVertical: 10, borderRadius: 10, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border, alignItems: 'center' },
    tabBtnActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    tabBtnText: { fontSize: 13, fontWeight: '700', color: Colors.textMuted },
    tabBtnTextActive: { color: '#fff' },
    exportButton: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 13, alignItems: 'center', marginBottom: 6, flexDirection: 'row', justifyContent: 'center', gap: 8 },
    exportButtonText: { color: '#fff', fontSize: 14, fontWeight: '700' },
    exportHint: { fontSize: 11.5, color: Colors.textMuted, marginBottom: 20, lineHeight: 16 },
    fiveCsCard: { backgroundColor: Colors.surface, borderRadius: 12, padding: 16, marginBottom: 20, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    fiveCRow: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: Colors.border },
    fiveCHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 },
    fiveCName: { fontSize: 13.5, fontWeight: '700', color: Colors.textPrimary },
    fiveCBadge: { borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
    fiveCBadgeText: { fontSize: 10, fontWeight: '700' },
    fiveCQuestion: { fontSize: 11.5, color: Colors.textMuted, fontStyle: 'italic', marginBottom: 5 },
    fiveCSummary: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },

    visibilityCard: { backgroundColor: Colors.surface, borderRadius: 12, padding: 16, marginBottom: 20, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    visibilitySub: { fontSize: 12, color: Colors.textSecondary, marginBottom: 14, lineHeight: 17 },
    visibilityRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    visibilityBar: { flex: 1, height: 10, backgroundColor: Colors.muted, borderRadius: 5, overflow: 'hidden' },
    visibilityBarFill: { height: 10, borderRadius: 5 },
    visibilityPct: { fontSize: 16, fontWeight: '800', color: Colors.textPrimary, width: 48, textAlign: 'right' },
    visibilityDetail: { fontSize: 11.5, color: Colors.textMuted, marginTop: 8 },
    visibilityUnlockBox: { marginTop: 10, backgroundColor: Colors.bg, borderRadius: 8, padding: 10, borderWidth: 1, borderColor: Colors.border },
    visibilityUnlockText: { fontSize: 11.5, color: Colors.textSecondary, lineHeight: 16 },
    capacityCard: { backgroundColor: Colors.surface, borderRadius: 12, padding: 16, marginBottom: 20, borderLeftWidth: 4, borderLeftColor: Colors.income, ...Shadow.sm },
    capacityCardMuted: { borderLeftColor: Colors.textMuted },
    capacitySub: { fontSize: 11.5, color: Colors.textMuted, marginBottom: 12, lineHeight: 16, fontStyle: 'italic' },
    capacityRange: { fontSize: 24, fontWeight: '800', color: Colors.textPrimary, marginBottom: 8 },
    capacityMetaRow: { flexDirection: 'row', gap: 20, marginBottom: 6 },
    capacityMeta: { fontSize: 12, color: Colors.textSecondary },
    capacityMetaVal: { fontWeight: '700', color: Colors.textPrimary },
    capacityRate: { fontSize: 12.5, color: Colors.textSecondary, marginTop: 4 },
    capacityUnavailable: { fontSize: 13, color: Colors.textSecondary, lineHeight: 19 },
    inventoryBackedBox: { marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: Colors.border },
    inventoryBackedTitle: { fontSize: 12.5, fontWeight: '700', color: Colors.textSecondary, marginBottom: 6 },
    inventoryBackedNote: { fontSize: 11, color: Colors.textMuted, lineHeight: 15, marginTop: 6 },
    scoreCard: {
        backgroundColor: Colors.surface,
        borderRadius: 12,
        padding: 24,
        alignItems: 'center',
        marginBottom: 24,
        borderWidth: 1,
        borderColor: Colors.border,
        ...Shadow.sm,
    },
    scoreEmoji: { fontSize: 48, marginBottom: 8 },
    scoreLabel: { fontSize: 14, color: Colors.textSecondary, marginBottom: 4 },
    scoreRating: { fontSize: 16, fontWeight: '600', color: Colors.textPrimary, marginBottom: 20, paddingTop: 12, borderTopWidth: 1, borderTopColor: Colors.muted, width: '100%', textAlign: 'center' },
    section: { marginBottom: 24, backgroundColor: Colors.surface, borderRadius: 12, padding: 16, borderLeftWidth: 4, borderLeftColor: Colors.primary, ...Shadow.sm },
    sectionTitle: { fontSize: 16, fontWeight: '600', color: Colors.textPrimary, marginBottom: 12 },
    sectionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 12 },
    linkRow: { paddingVertical: Spacing.sm, marginBottom: Spacing.sm },
    linkText: { fontSize: 12.5, color: Colors.primary, fontWeight: '700' },

    readinessHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
    readinessScore: { fontSize: 28, fontWeight: '800' },
    readinessBandBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
    readinessBandText: { fontSize: 11.5, fontWeight: '700' },
    readinessDirection: { fontSize: 13, fontWeight: '700', marginLeft: 'auto' },
    readinessSummary: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18, marginBottom: 10 },
    readinessBlock: { marginTop: 8 },
    readinessBlockLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 4 },
    readinessBullet: { fontSize: 12.5, lineHeight: 18, marginBottom: 2 },
    readinessMilestoneBox: { marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    readinessMilestoneText: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, lineHeight: 18 },
    readinessWhyBtn: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    readinessWhyBtnText: { fontSize: 11.5, fontWeight: '600', color: Colors.textMuted },
    readinessWhyBox: { backgroundColor: Colors.bg, borderRadius: Radius.md, padding: Spacing.md, marginTop: 8, gap: 2 },
    readinessWhyText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },
    readinessWhyBullet: { fontSize: 11, color: Colors.textMuted, lineHeight: 16, marginTop: 2 },

    trendEmpty: { fontSize: 12.5, color: Colors.textMuted, lineHeight: 18, fontStyle: 'italic' },
    trendChartArea: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 84, marginBottom: 10 },
    trendBarCol: { flex: 1, alignItems: 'center' },
    trendBarTrack: { height: 64, width: '100%', justifyContent: 'flex-end', alignItems: 'center' },
    trendBar: { width: '55%', borderRadius: 2, minHeight: 4 },
    trendBarValue: { fontSize: 11, fontWeight: '700', color: Colors.primary, marginTop: 4 },
    trendSummary: { fontSize: 13, fontWeight: '600', lineHeight: 19, marginBottom: 8 },
    trendFactorsBox: { backgroundColor: Colors.bg, borderRadius: 8, padding: 10, marginBottom: 8 },
    trendFactorGood: { fontSize: 12, color: Colors.income, lineHeight: 18 },
    trendFactorBad: { fontSize: 12, color: Colors.expense, lineHeight: 18 },
    trendFootnote: { fontSize: 10.5, color: Colors.textMuted, fontStyle: 'italic' },
    improvementCard: { backgroundColor: Colors.bg, borderRadius: 8, padding: 12, marginBottom: 12 },
    improvementHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
    improvementName: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    improvementScore: { fontSize: 14, fontWeight: '700' },
    improvementDescription: { fontSize: 12, color: Colors.textSecondary, marginBottom: 8 },
    progressBar: { height: 6, backgroundColor: Colors.muted, borderRadius: 3, overflow: 'hidden', marginBottom: 8 },
    progressFill: { height: 6, borderRadius: 3 },
    tipsList: { gap: 4 },
    tipItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    factorCard: { backgroundColor: Colors.bg, borderRadius: 8, padding: 12, marginBottom: 12 },
    factorHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 },
    factorName: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    factorDescription: { fontSize: 11, color: Colors.textSecondary, marginTop: 2 },
    factorScore: { fontSize: 14, fontWeight: '700' },
    factorStatus: { fontSize: 10, color: Colors.textSecondary, marginTop: 2 },
    checkpoint: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: Colors.muted, gap: 12 },
    checkpointIcon: { width: 40, height: 40, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    checkpointLabel: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    checkpointDesc: { fontSize: 11, color: Colors.textSecondary, marginTop: 2 },
    tipsBox: { backgroundColor: Colors.primary + '15', borderRadius: 12, padding: 16, borderLeftWidth: 4, borderLeftColor: Colors.primary, ...Shadow.sm },
    tipsTitle: { fontSize: 14, fontWeight: '600', color: Colors.textPrimary, marginBottom: 12 },
    tipIconBox: { width: 22, alignItems: 'center', marginTop: 2 },
    tipText: { fontSize: 12, color: Colors.textPrimary, flex: 1, lineHeight: 18 },
});

// Funding Pack tab — styles carried over from the retired
// FundingQualificationScreen, namespaced to avoid colliding with the
// Credit Profile tab's `s` styles above (e.g. both had a `scoreCard`).
const fp = StyleSheet.create({
    subtitle: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18, marginBottom: 16 },
    card: { backgroundColor: Colors.card, borderRadius: 14, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardTitle: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginBottom: 10 },
    businessName: { fontSize: 12, color: Colors.textMuted, marginBottom: 12 },
    profileGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
    emptyText: { fontSize: 12, color: Colors.textMuted },
    trendChart: { flexDirection: 'row', alignItems: 'flex-end', height: 100, gap: 4 },
    trendCol: { flex: 1, alignItems: 'center' },
    trendBars: { flexDirection: 'row', gap: 2, height: 80, alignItems: 'flex-end' },
    trendBar: { width: 5, borderRadius: 2, minHeight: 2 },
    trendLabel: { fontSize: 8, color: Colors.textMuted, marginTop: 4 },
    trendLegend: { flexDirection: 'row', gap: 16, marginTop: 12, justifyContent: 'center' },
    riskRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.border },
    riskLabel: { flex: 1, fontSize: 12.5, color: Colors.textSecondary, fontWeight: '600' },
    riskStatus: { fontSize: 12.5, fontWeight: '700' },
    scoreCard: { backgroundColor: Colors.card, borderRadius: 14, borderTopWidth: 4, padding: 16, marginBottom: 16, alignItems: 'center', ...Shadow.sm },
    scoreValue: { fontSize: 28, fontWeight: '800', marginVertical: 8 },
    scoreCaveat: { fontSize: 11.5, color: Colors.textMuted, textAlign: 'center', lineHeight: 16, marginBottom: 10 },
    actionRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 8 },
    actionNumber: {
        fontSize: 12, fontWeight: '800', color: Colors.primary,
        backgroundColor: Colors.primary + '22', borderRadius: 10,
        width: 20, height: 20, textAlign: 'center', lineHeight: 20,
    },
    actionText: { flex: 1, fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18 },
    actionImpactText: { fontSize: 11, color: Colors.expense, fontWeight: '600', marginTop: 3 },
    improvementBlock: { marginTop: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: Colors.border },
    improvementLabel: { fontSize: 11.5, fontWeight: '700', color: Colors.textMuted, marginBottom: 6, textTransform: 'uppercase' },
    improvementScoreRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    improvementCurrent: { fontSize: 16, fontWeight: '700', color: Colors.textMuted },
    improvementProjected: { fontSize: 18, fontWeight: '800' },
    improvementProjectedBand: { fontSize: 12, color: Colors.textMuted },
    improvementCaveat: { fontSize: 10.5, color: Colors.textMuted, marginTop: 6, fontStyle: 'italic' },
    docsHint: { fontSize: 11, color: Colors.textMuted, marginBottom: 12, lineHeight: 16, fontStyle: 'italic' },
    docRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.border, gap: 10 },
    docLabel: { fontSize: 12.5, fontWeight: '600', color: Colors.textPrimary },
    docDetail: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    profileBox: { width: '31%', backgroundColor: Colors.bg, borderRadius: 10, padding: 10 },
    profileLabel: { fontSize: 9.5, color: Colors.textMuted, fontWeight: '600', marginBottom: 4 },
    profileValue: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
    profileSub: { fontSize: 9, color: Colors.textMuted, marginTop: 2 },
    legendRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    legendDot: { width: 8, height: 8, borderRadius: 4 },
    legendText: { fontSize: 11, color: Colors.textMuted },
});
