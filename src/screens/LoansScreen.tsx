/**
 * LoansScreen with Merchant Financing Tab
 *
 * Combines:
 * 1. Loan Register (existing loans the SME has)
 * 2. Merchant Financing (new financing available through Quad360)
 */

import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
    SafeAreaView, ScrollView, View, Text, TextInput,
    TouchableOpacity, StyleSheet, Modal, Platform, useWindowDimensions,
    Animated, Easing,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FocusTaskBanner from '../components/FocusTaskBanner';
import FooterNav from '../components/FooterNav';
import { Loan, LoanStatus, Transaction, ReadinessSnapshot, PipelineListing, Invoice, InventoryItem, MacroAssumption } from '../types';
import { loadMyPipelineListings, linkListingToLoan } from '../utils/financingPipeline';
import DateInput from '../components/DateInput';
import MerchantFinancingSection from './MerchantFinancingSection';
import { computeDebtOptimiser, computeDSCR, computeInterestRateShock, DSCRResult, computeUnlinkedLoanRepayments, computeLoanPaymentSplit, latestTransactionDate, computeWorkingCapitalMetrics, computeAssetCurrentValue, formatCurrency } from '../utils/finance';
import LoansAndDebt from '../components/LoansAndDebt';
import { computeInventoryValue } from '../utils/stockVelocity';
import { computeFinancialRatiosDashboard } from '../utils/financialRatiosEngine';
import RatioReadingRow from '../components/RatioReadingRow';
import { computeCashRunway } from '../utils/cashRunway';
import { analyzeOngoingFinancingToLease, LeaseRefinanceCheck } from '../utils/ongoingFinancingLeaseCheck';
import { computeDSCRIntelligence } from '../utils/metricIntelligence';
import { generateId } from '../utils/uuid';
import { computePostFinancingMonitor, PostFinancingStatus } from '../utils/postFinancingMonitor';
import { computeCovenantTracking } from '../utils/covenantTracking';
import { computeMacroAdjustedDscrStressTest } from '../utils/macroAdjustedDscrStressTest';
import { buildPostFinancingShareExport } from '../utils/lenderSummaryExport';
import { generatePDF, sharePDF } from '../utils/pdfExport';
import { loadActiveLenderOrganizations, LenderDirectoryEntry } from '../utils/lenderDirectory';
import { publishLoanMonitoringShare, revokeLoanMonitoringShare } from '../utils/loanMonitoringShare';
import { notifyLoanRiskStatusChange } from '../utils/notifications';
import NextStepLink from '../components/NextStepLink';
import ProfitCashImpactCard from '../components/ProfitCashImpactCard';
import { computeProfitCashImpact } from '../utils/impactChain';
import { monthlyPayment, totalInterest, outstandingLoanBalance, nextLoanPaymentDueDate, isLoanPaymentOverdue, loanPayoffDate, isFullMonthlySchedule, scheduledInstallmentAmount } from '../utils/loanMath';
import { computeLoanOffer } from '../utils/loanOfferComparison';
import { describeDataConfidenceTrend } from '../utils/dataConfidenceHistory';
import { computeUpcomingLoanPaymentRisk } from '../utils/upcomingLoanPaymentRisk';
import { showAlert, confirmAction } from '../utils/webAlert';
import { canDeleteRecords } from '../utils/rolePermissions';
import { auditEvents } from '../utils/auditLog';
import Icon from '../components/ui/Icon';
import RadialGauge from '../components/RadialGauge';
import PressScale from '../components/ui/PressScale';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { t } from '../utils/i18n';
import PinConfirmModal from '../components/PinConfirmModal';
import { computeTenorCycleCheck } from '../utils/tenorCycleMatch';
import { computeRepaymentSeasonalAlignment } from '../utils/repaymentSeasonalAlignment';
import { computeSeasonalityPattern } from '../utils/seasonality';
import { computeRepaymentWeekdayAlignment } from '../utils/repaymentWeekdayAlignment';
import { parseLoanQuickAddText } from '../utils/loanQuickAddParser';
import { localDateStr } from '../utils/localDate';
import Collapsible from '../components/Collapsible';

function totalPaid(loan: Loan): number {
    return (loan.payments ?? []).reduce((s, p) => s + p.amount, 0);
}

const MONTH_ABBREV = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "Mar, Sep" from [3, 9] -- the one place a scheduleMonths array becomes
// the reader-facing month names shown on the form preview and the loan
// card, so the two never phrase it differently.
function scheduleMonthsLabel(scheduleMonths: number[]): string {
    return [...scheduleMonths].sort((a, b) => a - b).map(m => MONTH_ABBREV[m - 1]).join(', ');
}

const outstandingBalance = outstandingLoanBalance;

function statusColorFor(status: 'healthy' | 'warning' | 'danger'): string {
    if (status === 'healthy') return Colors.income;
    if (status === 'warning') return Colors.warning;
    return Colors.expense;
}

function nextDueDate(loan: Loan): string {
    return localDateStr(nextLoanPaymentDueDate(loan));
}

function payoffDate(loan: Loan): string {
    // loanMath.ts's loanPayoffDate is the single canonical version (also
    // accounts for Loan.graceMonths, which termMonths alone doesn't) -- see
    // its own comment for why this used to be computed locally here.
    return localDateStr(loanPayoffDate(loan));
}

const isOverdue = isLoanPaymentOverdue;

function leaseVerdictLabel(language: import('../utils/i18n').Language, verdict: LeaseRefinanceCheck['verdict']): string {
    if (verdict === 'keep_loan') return t(language, 'leaseVerdictKeepLoan');
    if (verdict === 'consider_lease_relief') return t(language, 'leaseVerdictConsiderLease');
    return t(language, 'leaseVerdictNearPayoff');
}
const LEASE_VERDICT_COLOR: Record<LeaseRefinanceCheck['verdict'], string> = {
    keep_loan: Colors.textMuted,
    consider_lease_relief: Colors.warning,
    near_payoff: Colors.income,
};


// ── MAIN COMPONENT ────────────────────────────────────────────────────────

export default function LoansScreen() {
    const { loans, addLoan, updateLoan, deleteLoan, addLoanPayment, settings, navigate, finance, navParams, transactions, updateTransaction, readinessHistory, user, language, isDemoMode, inventory, assets, dataConfidenceHistory, invoices, userRole } = useApp();
    const canDelete = canDeleteRecords(userRole);
    // Same trend/reconciliation wiring DataConfidenceBadge already gets on
    // FinancialAssessmentScreen -- LoansAndDebt's Loan Affordability Check
    // had been showing without either. See DataConfidenceBadge.tsx's own
    // doc comment.
    const dataConfidenceTrend = useMemo(() => describeDataConfidenceTrend(dataConfidenceHistory), [dataConfidenceHistory]);
    const { currency } = settings;

    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom
    // sheets so they don't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    // Feature flag for merchant financing
    const enableFinancing = process.env.EXPO_PUBLIC_ENABLE_FINANCING !== 'false';

    const [activeTab, setActiveTab] = useState<'existing' | 'financing'>(
        navParams?.tab === 'financing' ? 'financing' : 'existing'
    );
    const [showForm, setShowForm] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [showPayment, setShowPayment] = useState<string | null>(null);
    const [expandedId, setExpandedId] = useState<string | null>(null);

    // Phase 2b: linking a loan to a real lender_organizations row so its
    // ongoing status can be shared. Directory loads lazily on first open
    // rather than on screen mount -- most sessions never touch this.
    const [linkingLoanId, setLinkingLoanId] = useState<string | null>(null);
    const [lenderDirectory, setLenderDirectory] = useState<LenderDirectoryEntry[] | null>(null);
    const [directoryQuery, setDirectoryQuery] = useState('');

    const openLinkLender = useCallback((loanId: string) => {
        setLinkingLoanId(loanId);
        setDirectoryQuery('');
        if (lenderDirectory === null) {
            loadActiveLenderOrganizations().then(setLenderDirectory);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [lenderDirectory]);

    const handlePickLender = useCallback((entry: LenderDirectoryEntry) => {
        if (linkingLoanId) updateLoan(linkingLoanId, { lenderOrgId: entry.id });
        setLinkingLoanId(null);
    }, [linkingLoanId, updateLoan]);

    // Quick-add: one sentence ("Borrowed 500000 from GTBank at 20% for 12
    // months") parsed live into the fields below, same progressive-
    // disclosure pattern as Dashboard's Quick Add and Assets' quick add --
    // only shown for a brand new loan, not editing.
    const [qaText, setQaText] = useState('');

    // Loan form
    const [lender, setLender] = useState('');
    const [purpose, setPurpose] = useState('');
    const [principal, setPrincipal] = useState('');
    const [rate, setRate] = useState('');
    const [arrangementFeePct, setArrangementFeePct] = useState('');
    const [term, setTerm] = useState('');
    const [startDate, setStart] = useState(localDateStr());
    // Flexible repayment structure (Loan.graceMonths/scheduleMonths,
    // types/index.ts). frequency is form-only -- never saved directly, just
    // decides whether scheduleMonths goes into the payload at all; 'monthly'
    // (the default) saves scheduleMonths as undefined, reproducing exactly
    // what every loan has always been.
    const [frequency, setFrequency] = useState<'monthly' | 'seasonal'>('monthly');
    const [grace, setGrace] = useState('');
    const [scheduleMonths, setScheduleMonths] = useState<number[]>([]);
    const toggleScheduleMonth = (monthNum: number) => {
        setScheduleMonths(prev => prev.includes(monthNum) ? prev.filter(m => m !== monthNum) : [...prev, monthNum].sort((a, b) => a - b));
    };
    const [status, setStatus] = useState<LoanStatus>('active');
    const [fromMarketplace, setFromMarketplace] = useState(false);
    const [collateralPledged, setCollateralPledged] = useState('');
    const [covenants, setCovenants] = useState('');
    const [covenantMinDSCR, setCovenantMinDSCR] = useState('');
    // Which of the business's own pipeline listings (financingPipeline.ts)
    // this loan resulted from, if any -- only ever shown/settable while
    // fromMarketplace is checked, and only for an unmatched listing
    // (myListings below already excludes 'inactive', but a listing that's
    // already 'matched' to a different loan is filtered out separately so
    // the same listing can't be linked twice).
    const [selectedListingId, setSelectedListingId] = useState<string | null>(null);
    const [myListings, setMyListings] = useState<PipelineListing[]>([]);
    useEffect(() => { loadMyPipelineListings().then(setMyListings); }, []);
    const linkableListings = useMemo(() => myListings.filter(l => l.status !== 'matched'), [myListings]);

    // Payment form
    const [payAmount, setPayAmount] = useState('');
    const [payDate, setPayDate] = useState(localDateStr());
    const [payNote, setPayNote] = useState('');

    // Guard handleSave/handleAddPayment against a double-tap firing the
    // same submit twice before the form/modal closes and re-renders --
    // both create a new record (addLoan/addLoanPayment) with no loading
    // state on their buttons otherwise. Reset whenever a fresh form/modal
    // session opens, not inside the handler itself (the second tap's event
    // handler still closes over the same pre-render state, so resetting
    // there would just let it straight through).
    const savingLoanRef = useRef(false);
    const addingPaymentRef = useRef(false);

    const resetForm = () => {
        savingLoanRef.current = false;
        setLender(''); setPurpose(''); setPrincipal(''); setRate(''); setArrangementFeePct('');
        setTerm(''); setStart(localDateStr());
        setFrequency('monthly'); setGrace(''); setScheduleMonths([]);
        setStatus('active'); setFromMarketplace(false); setEditingId(null);
        setCollateralPledged(''); setCovenants(''); setCovenantMinDSCR(''); setSelectedListingId(null);
        setQaText('');
    };

    const openAdd = () => { resetForm(); setShowForm(true); };
    // Same entry point as openAdd, but for the "Add the loan first" prompt
    // on an unlinked repayment -- principal/rate/term can't be guessed from
    // a single repayment transaction, so only the purpose is prefilled, from
    // the transaction's own description, as an honest hint of what the loan
    // this repayment belongs to is for. The repayment still has to be
    // applied to the new loan afterward via "Apply to loan" below.
    const openAddForRepayment = (description: string) => { resetForm(); setPurpose(description); setShowForm(true); };

    // Restructure: a narrower, separate flow from Edit above -- changes
    // only the remaining repayment terms (rate, term, frequency, grace,
    // schedule), never principal, lender name, or payment history, and logs
    // an audit entry documenting exactly what changed. Edit (openEdit)
    // mechanically CAN change the same fields, but bundles them with
    // principal/lender/startDate edits that have nothing to do with "this
    // loan's terms changed" -- a real, nameable event worth its own entry
    // point and its own record, not just an unmarked side effect of a
    // general edit.
    const [restructuringLoan, setRestructuringLoan] = useState<Loan | null>(null);
    const [rsRate, setRsRate] = useState('');
    const [rsTerm, setRsTerm] = useState('');
    const [rsFrequency, setRsFrequency] = useState<'monthly' | 'seasonal'>('monthly');
    const [rsGrace, setRsGrace] = useState('');
    const [rsScheduleMonths, setRsScheduleMonths] = useState<number[]>([]);
    const toggleRsScheduleMonth = (monthNum: number) => {
        setRsScheduleMonths(prev => prev.includes(monthNum) ? prev.filter(m => m !== monthNum) : [...prev, monthNum].sort((a, b) => a - b));
    };
    // useCallback (empty deps) for the same reason as openEdit above: passed
    // directly to every memoized LoanCard as a stable prop.
    const openRestructure = useCallback((l: Loan) => {
        setRsRate(String(l.interestRate));
        setRsTerm(String(l.termMonths));
        setRsFrequency(isFullMonthlySchedule(l.scheduleMonths) ? 'monthly' : 'seasonal');
        setRsGrace(l.graceMonths != null ? String(l.graceMonths) : '');
        setRsScheduleMonths(l.scheduleMonths ?? []);
        setRestructuringLoan(l);
    }, []);
    const handleRestructureSave = () => {
        if (!restructuringLoan) return;
        const r = parseFloat(rsRate);
        const t = parseInt(rsTerm, 10);
        if (isNaN(r) || r < 0) { showAlert('Error', 'Please enter a valid interest rate (0 for interest-free).'); return; }
        if (isNaN(t) || t <= 0) { showAlert('Error', 'Please enter a valid term in months.'); return; }
        if (rsFrequency === 'seasonal' && rsScheduleMonths.length === 0) { showAlert('Error', 'Please select at least one month for a seasonal repayment schedule.'); return; }
        const parsedGrace = parseInt(rsGrace, 10);
        if (rsGrace.trim() && (isNaN(parsedGrace) || parsedGrace < 0)) { showAlert('Error', 'Please enter a valid grace period in months (0 or more).'); return; }

        const changes = {
            interestRate: { from: restructuringLoan.interestRate, to: r },
            termMonths: { from: restructuringLoan.termMonths, to: t },
            schedule: { from: restructuringLoan.scheduleMonths ?? null, to: rsFrequency === 'seasonal' ? rsScheduleMonths : null },
            graceMonths: { from: restructuringLoan.graceMonths ?? null, to: parsedGrace > 0 ? parsedGrace : null },
        };
        updateLoan(restructuringLoan.id, {
            interestRate: r,
            termMonths: t,
            graceMonths: rsGrace.trim() && !isNaN(parsedGrace) && parsedGrace > 0 ? parsedGrace : undefined,
            scheduleMonths: rsFrequency === 'seasonal' ? rsScheduleMonths : undefined,
        });
        if (!isDemoMode) auditEvents.loanRestructured(restructuringLoan.id, restructuringLoan.lenderName, changes);
        setRestructuringLoan(null);
    };

    const handleQaTextChange = (text: string) => {
        setQaText(text);
        const parsed = parseLoanQuickAddText(text);
        if (parsed.lenderName) setLender(parsed.lenderName);
        if (parsed.principal !== null) setPrincipal(String(parsed.principal));
        if (parsed.interestRate !== null) setRate(String(parsed.interestRate));
        if (parsed.termMonths !== null) setTerm(String(parsed.termMonths));
    };

    // useCallback with an empty dep array is safe here: every call inside
    // is a setState setter, and React guarantees those are referentially
    // stable across renders. A stable `openEdit` lets it be passed directly
    // to every LoanCard as the `onEdit` prop without each one wrapping it
    // in a fresh per-render closure (see the LoanCard React.memo note below).
    const openEdit = useCallback((l: Loan) => {
        savingLoanRef.current = false;
        setLender(l.lenderName ?? ''); setPurpose(l.purpose);
        setPrincipal(String(l.principal)); setRate(l.interestRate != null ? String(l.interestRate) : '');
        setArrangementFeePct(l.arrangementFeePct !== undefined ? String(l.arrangementFeePct) : '');
        setTerm(String(l.termMonths)); setStart(l.startDate);
        setFrequency(isFullMonthlySchedule(l.scheduleMonths) ? 'monthly' : 'seasonal');
        setGrace(l.graceMonths != null ? String(l.graceMonths) : '');
        setScheduleMonths(l.scheduleMonths ?? []);
        setStatus(l.status); setFromMarketplace(!!l.fromMarketplace); setEditingId(l.id); setShowForm(true);
        setCollateralPledged(l.collateralPledged ?? ''); setCovenants(l.covenants ?? '');
        setCovenantMinDSCR(l.covenantMinDSCR != null ? String(l.covenantMinDSCR) : '');
        setSelectedListingId(l.listingId ?? null);
    }, []);

    const handleSave = () => {
        if (savingLoanRef.current) return;
        if (!lender.trim()) { showAlert('Error', 'Please enter the lender name.'); return; }
        const p = parseFloat(principal);
        const r = parseFloat(rate);
        const t = parseInt(term, 10);
        if (isNaN(p) || p <= 0) { showAlert('Error', 'Please enter a valid loan amount.'); return; }
        if (isNaN(r) || r < 0) { showAlert('Error', 'Please enter a valid interest rate (0 for interest-free).'); return; }
        if (isNaN(t) || t <= 0) { showAlert('Error', 'Please enter a valid loan term in months.'); return; }
        if (frequency === 'seasonal' && scheduleMonths.length === 0) { showAlert('Error', 'Please select at least one month for a seasonal repayment schedule.'); return; }
        const parsedGrace = parseInt(grace, 10);
        if (grace.trim() && (isNaN(parsedGrace) || parsedGrace < 0)) { showAlert('Error', 'Please enter a valid grace period in months (0 or more).'); return; }
        savingLoanRef.current = true;

        const prevLoan = editingId ? loans.find(l => l.id === editingId) : undefined;
        const closingNow = (status === 'paid_off' || status === 'defaulted') && prevLoan?.status !== status;
        const parsedFeePct = parseFloat(arrangementFeePct);
        const payload = {
            lenderName: lender.trim(), purpose: purpose.trim(),
            principal: p, interestRate: r, termMonths: t,
            arrangementFeePct: arrangementFeePct.trim() && !isNaN(parsedFeePct) ? parsedFeePct : undefined,
            startDate, status, fromMarketplace,
            // graceMonths/scheduleMonths both undefined for 'monthly' (the
            // default) -- a loan saved from this form with no change to
            // either field reads exactly as every loan did before this
            // feature existed.
            graceMonths: grace.trim() && !isNaN(parsedGrace) && parsedGrace > 0 ? parsedGrace : undefined,
            scheduleMonths: frequency === 'seasonal' ? scheduleMonths : undefined,
            collateralPledged: collateralPledged.trim() || undefined,
            covenants: covenants.trim() || undefined,
            covenantMinDSCR: covenantMinDSCR.trim() && !isNaN(parseFloat(covenantMinDSCR)) ? parseFloat(covenantMinDSCR) : undefined,
            listingId: selectedListingId ?? undefined,
            ...(closingNow ? { closedAt: new Date().toISOString() } : {}),
        };
        const loanId = editingId || generateId();
        if (editingId) {
            updateLoan(editingId, payload);
        } else {
            addLoan({ ...payload, id: loanId });
        }
        // Completes the other half of the link -- marks the listing
        // 'matched' and records which loan, so the two are connected both
        // ways. Only fires when the selection actually changed (or is new),
        // never re-sent on every unrelated edit to an already-linked loan.
        if (selectedListingId && selectedListingId !== prevLoan?.listingId) {
            linkListingToLoan(selectedListingId, loanId);
        }
        setShowForm(false);
        resetForm();
    };

    const handleAddPayment = (loanId: string) => {
        if (addingPaymentRef.current) return;
        const amt = parseFloat(payAmount);
        if (isNaN(amt) || amt <= 0) { showAlert('Error', 'Please enter a valid payment amount.'); return; }
        addingPaymentRef.current = true;
        addLoanPayment(loanId, { amount: amt, date: payDate, note: payNote.trim() || undefined });
        setShowPayment(null);
        setPayAmount(''); setPayNote('');
        setPayDate(localDateStr());
    };

    const confirmDelete = useCallback((id: string) => {
        if (!canDelete) return;
        const loan = loans.find(l => l.id === id);
        confirmAction(t(language, 'deleteLoanConfirmTitle'), 'Remove this loan and all its payment history?', t(language, 'delete'), () => {
            deleteLoan(id);
            if (!isDemoMode) auditEvents.loanDelete(id, loan?.lenderName ?? '');
        });
    }, [deleteLoan, loans, canDelete, isDemoMode]);

    const handleToggleLoan = useCallback((id: string) => {
        setExpandedId(prev => (prev === id ? null : id));
    }, []);

    const handleOpenPayment = useCallback((id: string) => {
        addingPaymentRef.current = false;
        setShowPayment(id);
        setPayDate(localDateStr());
    }, []);

    // Bank-statement import can tag a row "Loan Repayment" but can't know
    // which loan it belongs to (see computeUnlinkedLoanRepayments) -- this
    // surfaces those so completing the link is one tap when there's only
    // one active loan to apply it to, or one tap-to-pick when there's more.
    const unlinkedRepayments = useMemo(() => computeUnlinkedLoanRepayments(transactions), [transactions]);
    const [pickingLoanForRepayment, setPickingLoanForRepayment] = useState<string | null>(null);
    const applyRepaymentToLoan = useCallback((transactionId: string, loanId: string) => {
        const tx = transactions.find(t => t.id === transactionId);
        const loan = loans.find(l => l.id === loanId);
        if (!tx || !loan) return;
        const { principalPortion, interestPortion } = computeLoanPaymentSplit(loan, tx.amount ?? 0);
        updateTransaction(transactionId, { principalPortion });
        const payments = [...(loan.payments ?? []), { id: generateId(), date: tx.date, amount: principalPortion, interestPortion, note: tx.description }];
        const totalPrincipalPaid = payments.reduce((s, p) => s + p.amount, 0);
        const newStatus: LoanStatus = totalPrincipalPaid >= loan.principal ? 'paid_off' : loan.status;
        updateLoan(loanId, {
            payments, status: newStatus,
            ...(newStatus === 'paid_off' && loan.status !== 'paid_off' ? { closedAt: new Date().toISOString() } : {}),
        });
        setPickingLoanForRepayment(null);
    }, [transactions, loans, updateTransaction, updateLoan]);

    // Summary stats
    const activeLoans = loans.filter(l => l.status === 'active');
    const totalDebt = activeLoans.reduce((s, l) => s + outstandingBalance(l), 0);
    const totalMonthly = activeLoans.reduce((s, l) => s + monthlyPayment(l.principal, l.interestRate, l.termMonths), 0);
    const overdueLoans = activeLoans.filter(l => isOverdue(l));

    // Multi-loan payoff strategy (avalanche vs snowball) — only meaningful
    // with 2+ active loans; a single loan has no ordering decision to make.
    const debtOpt = useMemo(() => computeDebtOptimiser(loans, currency), [loans, currency]);

    // Ongoing Financing: Lease Check -- distinct from Debt Payoff Strategy
    // above (which only reorders payments across existing loans at today's
    // rates). This answers a different question per active loan: would
    // refinancing what's left of it into a lease actually help. Runs for
    // every active loan, not just 2+ -- unlike avalanche/snowball there's no
    // "ordering" decision needed, so even a single loan gets a check.
    //
    // finance.profit is (income - expense) summed over EVERY transaction
    // ever recorded, not a monthly figure -- passing it straight in as
    // "monthly profit" would understate burdenPct for any business with
    // more than a month of history, the same all-time-cumulative bug this
    // codebase has already fixed for cash runway, burn rate, and the
    // forecast baseline (see computeDSCR's own doc comment). Recomputed the
    // same way Before You Decide's own calculators do: trailing 30 days of
    // paid income minus trailing 30-day burn.
    const monthlyBurn = computeCashRunway(transactions, finance?.cashBalance ?? 0, latestTransactionDate(transactions) ?? new Date()).dailyBurn * 30;
    const last30Str = localDateStr(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
    const income30 = transactions
        .filter(t => t.type === 'income' && (t.status ?? 'paid') === 'paid' && t.date >= last30Str)
        .reduce((s, t) => s + (t.amount ?? 0), 0);
    const leaseCheckMonthlyProfit = income30 - monthlyBurn;

    const leaseChecks = useMemo<LeaseRefinanceCheck[]>(() => activeLoans.map(l =>
        analyzeOngoingFinancingToLease(l, leaseCheckMonthlyProfit, finance?.cashBalance ?? 0, parseFloat(settings?.minReserve || '0') || 0, currency)
    ), [activeLoans, leaseCheckMonthlyProfit, finance?.cashBalance, settings?.minReserve, currency]);

    // AR/AP and inventory value feed the Debt Structure & Leverage section
    // below (LoansAndDebt) -- same computation Reports > Planning used to
    // run for its now-removed "Loans & Debt" tab.
    const inventoryValueForLeverage = useMemo(() => computeInventoryValue(inventory), [inventory]);
    const wcMetrics = useMemo(() => computeWorkingCapitalMetrics(transactions, invoices, [], inventoryValueForLeverage), [transactions, invoices, inventoryValueForLeverage]);
    // Current value of registered fixed assets -- same derivation
    // ReportsScreen/DashboardScreen use -- needed so computeFinancialRatiosDashboard's
    // Current Ratio (not currently rendered on this screen, only debtToCashFlow
    // below is) excludes fixed assets from its numerator rather than silently
    // falling back to the old, inflated behaviour.
    const activeAssetsForLeverage = useMemo(() => assets.filter(a => a.status === 'active'), [assets]);
    const registeredAssetsValueForLeverage = useMemo(
        () => activeAssetsForLeverage.reduce((sum, a) => sum + computeAssetCurrentValue(a), 0),
        [activeAssetsForLeverage],
    );
    // Total outstanding debt against annualized operating cash flow (2x/4x
    // mirror the conventional debt-to-EBITDA caution lines lenders use) --
    // a different read than the DSCR gauge below (which is about covering
    // THIS month's payments, not total balance against annual cash flow).
    const debtToCashFlowReading = useMemo(() => {
        const dashboard = computeFinancialRatiosDashboard(finance, loans, transactions, inventory, registeredAssetsValueForLeverage);
        return dashboard.categories.find(c => c.key === 'debt')?.readings.find(r => r.key === 'debtToCashFlow');
    }, [finance, loans, transactions, inventory, registeredAssetsValueForLeverage]);

    const dscr = useMemo(() => computeDSCR(transactions, loans), [transactions, loans]);
    // Metric Intelligence pilot -- same Definition/Owner-confidence/Trigger
    // treatment as the Dashboard's Business Health Score. See
    // metricIntelligence.ts for exactly what's reused vs new.
    const dscrIntelligence = useMemo(() => computeDSCRIntelligence(dscr, transactions), [dscr, transactions]);
    const [dscrWhyOpen, setDscrWhyOpen] = useState(false);
    const showDebtStrategy = activeLoans.length >= 2;
    const dscrStatusColor = dscr.status === 'healthy' ? Colors.income : dscr.status === 'warning' ? Colors.warning : Colors.expense;

    // Count-up animation for the DSCR gauge -- same non-resetting pattern
    // Dashboard/Scoreboard's own health-score gauges use (animate from
    // whatever it currently is to the new value, never reset to 0), since
    // DSCR can shift after every transaction, not just on a discrete user
    // action. The "no debt" (> 100, effectively infinite) case skips
    // animation entirely -- there's nothing meaningful to count up to.
    const dscrAnim = useRef(new Animated.Value(0)).current;
    const [animatedDscr, setAnimatedDscr] = useState(0);
    useEffect(() => {
        if (dscr.dscr > 100) { setAnimatedDscr(dscr.dscr); return; }
        const id = dscrAnim.addListener(({ value }) => setAnimatedDscr(value));
        Animated.timing(dscrAnim, { toValue: dscr.dscr, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => dscrAnim.removeListener(id);
    }, [dscr.dscr]);

    // Interest Rate Shock -- a forward-looking "what if my loans repriced
    // higher" stress test, distinct from the payoff strategy above (which
    // only reorders payments against today's rates). A user-set
    // hypothetical, not a prediction. Applies uniformly across active
    // loans since Quad360 doesn't track fixed vs. variable rate per loan.
    const [shockPoints, setShockPoints] = useState('0');
    const rateShock = useMemo(
        () => computeInterestRateShock(loans, transactions, parseFloat(shockPoints) || 0),
        [loans, transactions, shockPoints]
    );

    // Revenue Stress on Debt Coverage -- the sales-side counterpart to
    // Interest Rate Shock above (that one stresses the loan's own rate;
    // this one stresses the income side of the same DSCR ratio). Reuses
    // computeDSCR's own optional revenueDropPct param rather than a
    // second, forked DSCR calculation -- "what if a slow month cut revenue
    // by X%" is the Debt Health dimension's own "what to do next" step.
    const [revenueStressPct, setRevenueStressPct] = useState('0');
    const revenueStress = useMemo(
        () => computeDSCR(transactions, loans, parseFloat(revenueStressPct) || 0),
        [transactions, loans, revenueStressPct]
    );

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 }}>
                <TouchableOpacity onPress={() => navigate('dashboard')}>
                    <Text style={{ color: Colors.primary, fontSize: 14 }}>← {t(language, 'dashboard')}</Text>
                </TouchableOpacity>
            </View>
            {navParams?.focusTask && (
                <View style={{ paddingHorizontal: 16 }}>
                    <FocusTaskBanner focusTask={navParams.focusTask} />
                </View>
            )}

            {/* TAB BAR */}
            <View style={s.tabBar}>
                <TabButton
                    label={t(language, 'loanRegisterTitle')}
                    active={activeTab === 'existing'}
                    onPress={() => setActiveTab('existing')}
                />
                {enableFinancing && (
                    <TabButton
                        label={t(language, 'merchantFinancingTab')}
                        active={activeTab === 'financing'}
                        onPress={() => setActiveTab('financing')}
                    />
                )}
            </View>

            {/* TAB CONTENT */}
            {(activeTab === 'existing' || !enableFinancing) ? (
                <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                    <Text style={s.title}>{t(language, 'loanRegisterTitle')}</Text>

                    {/* Summary */}
                    <View style={s.summaryRow}>
                        <SummaryCard label={t(language, 'totalOutstandingLabel')} value={formatCurrency(totalDebt, currency)} color={Colors.expense} />
                        <SummaryCard label={t(language, 'monthlyRepaymentLabel')} value={formatCurrency(totalMonthly, currency)} color={Colors.warning} />
                        <SummaryCard label={t(language, 'activeLoansLabel')} value={String(activeLoans.length)} color={Colors.textPrimary} />
                    </View>

                    {/* Can You Afford Your Loans? -- Debt Service Coverage
                        Ratio, the canonical "is income covering debt
                        payments" answer used everywhere else in the app
                        (Credit-Worthiness, Financing Marketplace, Risk
                        Radar's Debt Coverage category). This is its one
                        prominent, standalone home. */}
                    {activeLoans.length > 0 && (
                        <View style={[s.strategyCard, { borderLeftWidth: 3, borderLeftColor: dscrStatusColor }]}>
                            <View style={s.strategyTitleRow}>
                                <Icon name="shield" size={14} color={Colors.textPrimary} />
                                <Text style={s.strategyTitle}>{t(language, 'canAffordLoansTitle')}</Text>
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 8 }}>
                                <RadialGauge
                                    displayValue={dscr.dscr > 100 ? '∞' : `${animatedDscr.toFixed(2)}x`}
                                    label="DSCR"
                                    progress={dscr.dscr > 100 ? 1 : Math.min(animatedDscr / 3, 1)}
                                    color={dscrStatusColor}
                                    size={76}
                                    strokeWidth={7}
                                />
                                <View style={{ flex: 1 }}>
                                    <Text style={[s.dscrStatusBadge, { backgroundColor: dscrStatusColor + '20', color: dscrStatusColor, alignSelf: 'flex-start' }]}>
                                        {dscr.status === 'healthy' ? t(language, 'dscrStatusHealthy') : dscr.status === 'warning' ? t(language, 'dscrStatusBorderline') : t(language, 'dscrStatusAtRisk')}
                                    </Text>
                                    <Text style={[s.strategyRecommendation, { marginTop: 6 }]}>
                                        {dscr.status === 'healthy'
                                            ? '✓ Your income comfortably covers loan repayments.'
                                            : dscr.status === 'warning'
                                            ? '⚠ Your income barely covers loan repayments. Reduce debt or increase revenue.'
                                            : '✗ Income may not cover loan repayments. Act now.'}
                                        {' '}Above 1.0x = you cover repayments. Above 2.0x = excellent buffer.
                                    </Text>
                                </View>
                            </View>
                            <View style={s.dscrDetailRow}>
                                <Text style={s.dscrDetailLabel}>{t(language, 'netOperatingIncomeLabel')}</Text>
                                <Text style={[s.dscrDetailVal, { color: Colors.income }]}>{currency}{Math.round(dscr.netOperatingIncome).toLocaleString()}</Text>
                            </View>
                            <View style={s.dscrDetailRow}>
                                <Text style={s.dscrDetailLabel}>{t(language, 'annualDebtPaymentsLabel')}</Text>
                                <Text style={[s.dscrDetailVal, { color: Colors.expense }]}>{currency}{Math.round(dscr.totalDebtService).toLocaleString()}</Text>
                            </View>

                            <TouchableOpacity style={s.dscrWhyBtn} onPress={() => setDscrWhyOpen(o => !o)}>
                                <Text style={s.dscrWhyBtnText}>{t(language, 'whyBuiltOnBtn')}</Text>
                                <Text style={s.dscrWhyBtnText}>{dscrWhyOpen ? '▲' : '▼'}</Text>
                            </TouchableOpacity>
                            {dscrWhyOpen && (
                                <View style={s.dscrWhyBox}>
                                    <Text style={s.dscrWhyLabel}>{t(language, 'definitionLabel')}</Text>
                                    <Text style={s.dscrWhyText}>{dscrIntelligence.definition}</Text>

                                    <Text style={s.dscrWhyLabel}>{t(language, 'dataConfidenceLabel')}</Text>
                                    <Text style={s.dscrWhyText}>{dscrIntelligence.dataQuality.summary}</Text>
                                    {dscrIntelligence.builtOn.map((line, i) => (
                                        <Text key={i} style={s.dscrWhyBullet}>• {line}</Text>
                                    ))}

                                    <Text style={s.dscrWhyLabel}>{t(language, 'triggerLabel')}</Text>
                                    <Text style={[s.dscrWhyText, { color: Colors.warning, fontWeight: '700' }]}>⚠️ {dscrIntelligence.trigger}</Text>
                                </View>
                            )}
                        </View>
                    )}

                    {/* Interest Rate Shock -- what if rates rose? A manual
                        what-if tool, not automatic headline status (that's
                        the DSCR card above), so it's tucked behind a tap
                        like Refinance to Lease? / Debt Structure & Leverage
                        below -- three of these calculators stacked open by
                        default was the dense screen this collapses. */}
                    {activeLoans.length > 0 && (
                        <Collapsible title={t(language, 'interestRateShockTitle')}>
                            <Text style={s.strategyRecommendation}>What if your loans repriced higher? Model a rate rise and see the effect on repayments and coverage.</Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8, marginBottom: 10 }}>
                                {[1, 2, 3, 5].map(p => (
                                    <TouchableOpacity
                                        key={p}
                                        style={[s.shockChip, shockPoints === String(p) && s.shockChipActive]}
                                        onPress={() => setShockPoints(String(p))}
                                    >
                                        <Text style={[s.shockChipText, shockPoints === String(p) && s.shockChipTextActive]}>+{p}pt</Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                            <TextInput
                                style={s.shockInput}
                                placeholder="or type a custom rate rise (percentage points)"
                                placeholderTextColor={Colors.textMuted}
                                keyboardType="decimal-pad"
                                value={shockPoints === '0' ? '' : shockPoints}
                                onChangeText={v => setShockPoints(v || '0')}
                            />
                            {(parseFloat(shockPoints) || 0) > 0 && (
                                <>
                                    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                                        <Text style={[s.dscrBigNum, { color: statusColorFor(rateShock.newStatus) }]}>{rateShock.newDSCR > 100 ? '∞' : rateShock.newDSCR.toFixed(2)}x</Text>
                                        <Text style={[s.dscrStatusBadge, { backgroundColor: statusColorFor(rateShock.newStatus) + '20', color: statusColorFor(rateShock.newStatus) }]}>
                                            {rateShock.newStatus === 'healthy' ? t(language, 'dscrStatusHealthy') : rateShock.newStatus === 'warning' ? t(language, 'dscrStatusBorderline') : t(language, 'dscrStatusAtRisk')}
                                        </Text>
                                    </View>
                                    <View style={s.dscrDetailRow}>
                                        <Text style={s.dscrDetailLabel}>{t(language, 'newMonthlyDebtPaymentsLabel')}</Text>
                                        <Text style={[s.dscrDetailVal, { color: Colors.expense }]}>{currency}{Math.round(rateShock.newMonthlyDebtService).toLocaleString()}</Text>
                                    </View>
                                    <View style={s.dscrDetailRow}>
                                        <Text style={s.dscrDetailLabel}>{t(language, 'extraCostPerYearLabel')}</Text>
                                        <Text style={[s.dscrDetailVal, { color: Colors.expense }]}>+{currency}{Math.round(rateShock.extraAnnualCost).toLocaleString()}</Text>
                                    </View>
                                </>
                            )}
                        </Collapsible>
                    )}

                    {/* Revenue Stress on Debt Coverage -- what if sales slow
                        down, not the loan's rate? Same manual what-if
                        reasoning as Interest Rate Shock above -- collapsed
                        by default. */}
                    {activeLoans.length > 0 && (
                        <Collapsible title={t(language, 'revenueStressTitle')}>
                            <Text style={s.strategyRecommendation}>What if a slower month cut your revenue? See the effect on your coverage ratio -- same income, same debt payments, just less coming in.</Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8, marginBottom: 10 }}>
                                {[10, 20, 30].map(p => (
                                    <TouchableOpacity
                                        key={p}
                                        style={[s.shockChip, revenueStressPct === String(p) && s.shockChipActive]}
                                        onPress={() => setRevenueStressPct(String(p))}
                                    >
                                        <Text style={[s.shockChipText, revenueStressPct === String(p) && s.shockChipTextActive]}>-{p}%</Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                            <TextInput
                                style={s.shockInput}
                                placeholder="or type a custom revenue drop (%)"
                                placeholderTextColor={Colors.textMuted}
                                keyboardType="decimal-pad"
                                value={revenueStressPct === '0' ? '' : revenueStressPct}
                                onChangeText={v => setRevenueStressPct(v || '0')}
                            />
                            {(parseFloat(revenueStressPct) || 0) > 0 && (
                                <>
                                    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                                        <Text style={[s.dscrBigNum, { color: statusColorFor(revenueStress.status) }]}>{revenueStress.dscr > 100 ? '∞' : revenueStress.dscr.toFixed(2)}x</Text>
                                        <Text style={[s.dscrStatusBadge, { backgroundColor: statusColorFor(revenueStress.status) + '20', color: statusColorFor(revenueStress.status) }]}>
                                            {revenueStress.status === 'healthy' ? t(language, 'dscrStatusHealthy') : revenueStress.status === 'warning' ? t(language, 'dscrStatusBorderline') : t(language, 'dscrStatusAtRisk')}
                                        </Text>
                                        <Text style={{ fontSize: 11, color: Colors.textMuted }}>vs. {dscr.dscr > 100 ? '∞' : dscr.dscr.toFixed(2)}x today</Text>
                                    </View>
                                    <View style={s.dscrDetailRow}>
                                        <Text style={s.dscrDetailLabel}>{t(language, 'netOperatingIncomeAtLabel')} -{revenueStressPct}%</Text>
                                        <Text style={[s.dscrDetailVal, { color: Colors.expense }]}>{currency}{Math.round(revenueStress.netOperatingIncome).toLocaleString()}</Text>
                                    </View>
                                </>
                            )}
                        </Collapsible>
                    )}

                    {/* Debt Payoff Strategy — which loan to attack first and why,
                        with real interest saved, not just a flat list of loans.
                        Collapsed by default along with the other secondary
                        analysis tools above -- the DSCR card already answers
                        the headline "can you afford this" question. */}
                    {showDebtStrategy && (
                        <Collapsible title={t(language, 'debtPayoffStrategyTitle')}>
                            <Text style={s.strategyRecommendation}>{debtOpt.recommendation}</Text>

                            <View style={s.strategyMethodRow}>
                                <View style={s.strategyMethod}>
                                    <View style={s.strategyMethodLabelRow}>
                                        <Icon name="percent" size={11} color={Colors.textPrimary} />
                                        <Text style={s.strategyMethodLabel}>{t(language, 'avalancheLabel')}</Text>
                                    </View>
                                    {debtOpt.avalanche.order.map((name, i) => (
                                        <Text key={i} style={s.strategyOrderItem}>{i + 1}. {name}</Text>
                                    ))}
                                    <Text style={[s.strategySaved, { color: Colors.income }]}>
                                        {t(language, 'savesPrefix')} {currency}{Math.abs(debtOpt.avalanche.totalInterestSaved).toLocaleString(undefined, { maximumFractionDigits: 0 })} {t(language, 'inInterestSuffix')}
                                    </Text>
                                </View>
                                <View style={s.strategyMethod}>
                                    <View style={s.strategyMethodLabelRow}>
                                        <Icon name="zap" size={11} color={Colors.textPrimary} />
                                        <Text style={s.strategyMethodLabel}>{t(language, 'snowballLabel')}</Text>
                                    </View>
                                    {debtOpt.snowball.order.map((name, i) => (
                                        <Text key={i} style={s.strategyOrderItem}>{i + 1}. {name}</Text>
                                    ))}
                                    <Text style={s.strategyOrderItem}>{t(language, 'clearsSmallestFirst')}</Text>
                                </View>
                            </View>
                        </Collapsible>
                    )}

                    {/* Ongoing Financing: Lease Check -- unlike Debt Payoff
                        Strategy above (which only reorders payments across
                        existing loans) or the Buy/Finance/Lease calculator on
                        Before You Decide (which only runs before a NEW
                        purchase), this checks whether refinancing what's
                        left of a loan you're ALREADY paying into a lease
                        would help. Tucked behind a tap: for most loans the
                        honest answer is "keep it," which isn't worth
                        surfacing by default on an already-dense screen. */}
                    {leaseChecks.length > 0 && (
                        <Collapsible title={t(language, 'refinanceToLeaseTitle')}>
                            <Text style={s.leaseCheckIntro}>
                                For loans you're already paying — not a new purchase — checks whether switching what's left of one into a lease would actually help.
                            </Text>
                            {leaseChecks.map(check => (
                                <View key={check.loanId} style={s.leaseCheckRow}>
                                    <View style={s.leaseCheckHeader}>
                                        <Text style={s.leaseCheckLender} numberOfLines={1}>{check.lenderName || t(language, 'unnamedLenderLabel')}</Text>
                                        <View style={[s.leaseCheckBadge, { backgroundColor: LEASE_VERDICT_COLOR[check.verdict] + '20' }]}>
                                            <Text style={[s.leaseCheckBadgeText, { color: LEASE_VERDICT_COLOR[check.verdict] }]}>{leaseVerdictLabel(language, check.verdict)}</Text>
                                        </View>
                                    </View>
                                    <Text style={s.leaseCheckRationale}>{check.rationale}</Text>
                                </View>
                            ))}
                        </Collapsible>
                    )}

                    {/* Financing Marketplace — replaces the old Loan
                        Eligibility Tracker modal, which hardcoded its own
                        eligibility thresholds independent of computeRiskScore/
                        computeDSCR and offered 3 "Apply Now" options that were
                        never real (always alerted "Coming Soon"). Its one real
                        option, Quad360's own Merchant Financing, is already
                        its own tab on this screen (above) — nothing lost. */}
                    <TouchableOpacity onPress={() => navigate('financing-marketplace')} style={s.featureCard}>
                        <Icon name="search" size={28} color={Colors.primary} />
                        <View style={s.featureContent}>
                            <Text style={s.featureTitle}>{t(language, 'financingMarketplaceTitle')}</Text>
                            <Text style={s.featureDesc}>{t(language, 'financingMarketplaceDesc')}</Text>
                        </View>
                        <Text style={s.featureArrow}>→</Text>
                    </TouchableOpacity>

                    {/* Financing Readiness Check — the Funding Pack tab on
                        Credit-Worthiness (folded in from the now-removed
                        standalone screen). Renamed from "Bank Loan
                        Qualification": Quad360 doesn't decide (or predict)
                        whether a lender approves anyone, so the label
                        shouldn't imply it does — this is about the business's
                        own readiness, not a lending decision. */}
                    <TouchableOpacity onPress={() => navigate('credit-worthiness', { tab: 'funding-pack' })} style={s.featureCard}>
                        <Icon name="home" size={28} color={Colors.primary} />
                        <View style={s.featureContent}>
                            <Text style={s.featureTitle}>{t(language, 'financingReadinessCheckTitle')}</Text>
                            <Text style={s.featureDesc}>{t(language, 'financingReadinessCheckDesc')}</Text>
                        </View>
                        <Text style={s.featureArrow}>→</Text>
                    </TouchableOpacity>

                    {/* Overdue alert */}
                    {overdueLoans.length > 0 && (
                        <View style={s.alertBanner}>
                            <View style={s.alertTextRow}>
                                <Icon name="alert-triangle" size={14} color={Colors.expense} />
                                <Text style={s.alertText}>
                                    {overdueLoans.length} loan payment{overdueLoans.length > 1 ? 's are' : ' is'} overdue
                                </Text>
                            </View>
                            <NextStepLink text={t(language, 'seeCreditScoreEffect')} onPress={() => navigate('credit-worthiness')} />
                        </View>
                    )}

                    {/* Loan repayments imported from a bank statement (see
                        computeUnlinkedLoanRepayments) -- until linked to a
                        loan, the full amount silently overstates expense
                        (only interest should hit the P&L) and the loan's
                        outstanding balance never reflects that it was paid. */}
                    {unlinkedRepayments.length > 0 && (
                        <View style={s.detectedAlert}>
                            <View style={s.alertTextRow}>
                                <Icon name="upload" size={14} color={Colors.primary} />
                                <Text style={[s.alertText, { color: Colors.primary }]}>
                                    {unlinkedRepayments.length} loan repayment{unlinkedRepayments.length > 1 ? 's' : ''} found in your transactions {unlinkedRepayments.length > 1 ? "aren't" : "isn't"} linked to a loan yet.
                                </Text>
                            </View>
                            {unlinkedRepayments.slice(0, 3).map(r => (
                                <View key={r.transactionId} style={s.unlinkedRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.unlinkedName} numberOfLines={1}>{r.description}</Text>
                                        <Text style={s.unlinkedMeta}>{r.date} · {currency}{r.amount.toLocaleString()}</Text>
                                        {pickingLoanForRepayment === r.transactionId && activeLoans.length > 1 && (
                                            <View style={s.loanPickRow}>
                                                {activeLoans.map(l => (
                                                    <TouchableOpacity key={l.id} style={s.loanPickChip} onPress={() => applyRepaymentToLoan(r.transactionId, l.id)}>
                                                        <Text style={s.loanPickChipText}>{l.lenderName || t(language, 'loanFallbackWord')}</Text>
                                                    </TouchableOpacity>
                                                ))}
                                            </View>
                                        )}
                                    </View>
                                    {activeLoans.length === 0 ? (
                                        <TouchableOpacity onPress={() => openAddForRepayment(r.description)}>
                                            <Text style={s.unlinkedAdd}>{t(language, 'addLoanFirstLabel')} →</Text>
                                        </TouchableOpacity>
                                    ) : activeLoans.length === 1 ? (
                                        <TouchableOpacity onPress={() => applyRepaymentToLoan(r.transactionId, activeLoans[0].id)}>
                                            <Text style={s.unlinkedAdd}>{t(language, 'applyToLabel')} {activeLoans[0].lenderName || t(language, 'loanFallbackWord')} →</Text>
                                        </TouchableOpacity>
                                    ) : pickingLoanForRepayment !== r.transactionId ? (
                                        <TouchableOpacity onPress={() => setPickingLoanForRepayment(r.transactionId)}>
                                            <Text style={s.unlinkedAdd}>{t(language, 'applyToLabel')} {t(language, 'loanFallbackWord')} →</Text>
                                        </TouchableOpacity>
                                    ) : null}
                                </View>
                            ))}
                        </View>
                    )}

                    {loans.length === 0 ? (
                        <View style={s.emptyState}>
                            <View style={s.emptyIcon}>
                                <Icon name="home" size={48} color={Colors.textMuted} />
                            </View>
                            <Text style={s.emptyTitle}>{t(language, 'noLoansYetTitle')}</Text>
                            <Text style={s.emptySub}>
                                {t(language, 'noLoansYetSub')}
                            </Text>
                            <TouchableOpacity style={s.emptyAddBtn} onPress={openAdd}>
                                <Text style={s.emptyAddBtnText}>{t(language, 'addLoanBtn')}</Text>
                            </TouchableOpacity>
                        </View>
                    ) : (
                        loans.map(loan => (
                            <LoanCard
                                key={loan.id}
                                loan={loan}
                                currency={currency}
                                expanded={expandedId === loan.id}
                                transactions={transactions}
                                allLoans={loans}
                                invoices={invoices}
                                inventory={inventory}
                                cashBalance={finance.cashBalance}
                                macroAssumptions={settings.macroAssumptions ?? []}
                                readinessHistory={readinessHistory}
                                dscr={dscr}
                                user={user}
                                updateLoan={updateLoan}
                                onToggle={handleToggleLoan}
                                onEdit={openEdit}
                                onRestructure={openRestructure}
                                onDelete={canDelete ? confirmDelete : undefined}
                                onAddPayment={handleOpenPayment}
                                onLinkLender={openLinkLender}
                                language={language}
                                isDemoMode={isDemoMode}
                            />
                        ))
                    )}

                    {debtToCashFlowReading && (
                        <View style={s.strategyCard}>
                            <Text style={s.strategyTitle}>{t(language, 'debtToCashFlowPlainTitle')}</Text>
                            <RatioReadingRow reading={debtToCashFlowReading} />
                        </View>
                    )}

                    {/* Debt Structure & Leverage -- a different question from
                        the DSCR gauge above (can cash flow cover THIS
                        month's payments): debt vs. equity capital structure,
                        solvency ratios, return on capital, and manual what
                        -if calculators. Moved here from Reports > Planning &
                        Forecasts, which duplicated "Loans & Debt" as a
                        second destination; this is now the one home for it. */}
                    <Collapsible title={t(language, 'debtStructureLeverageTitle')}>
                        <LoansAndDebt
                            finance={finance}
                            currency={currency}
                            loans={loans}
                            transactions={transactions}
                            accountsReceivable={wcMetrics.accountsReceivable}
                            accountsPayable={wcMetrics.accountsPayable}
                            inventoryValue={inventoryValueForLeverage}
                            inventory={inventory}
                            dataConfidenceTrend={dataConfidenceTrend}
                            reconciliation={{ lastReconciledAt: settings.lastReconciledAt, lastReconciliationMatchedPct: settings.lastReconciliationMatchedPct }}
                            assetsList={assets}
                            defaultTaxRate={settings.defaultTaxRate}
                        />
                    </Collapsible>
                </ScrollView>
            ) : enableFinancing && activeTab === 'financing' ? (
                <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                    <MerchantFinancingSection />
                </ScrollView>
            ) : null}

            <TouchableOpacity style={s.fab} onPress={openAdd}>
                <Text style={s.fabText}>+</Text>
            </TouchableOpacity>

            {/* Add / Edit Loan Modal */}
            <Modal visible={showForm} animationType="slide" transparent>
                <View style={s.overlay}>
                    <View style={[s.sheet, constrainSheetWidth && s.sheetWide]}>
                        <ScrollView keyboardShouldPersistTaps="handled">
                            <Text style={s.modalTitle}>{editingId ? t(language, 'editLoanTitle') : t(language, 'addLoanTitle')}</Text>

                            {!editingId && (
                                <>
                                    <FieldLabel text={t(language, 'quickAddLabel')} />
                                    <TextInput
                                        style={[s.input, { minHeight: 60, textAlignVertical: 'top' }]}
                                        value={qaText}
                                        onChangeText={handleQaTextChange}
                                        placeholderTextColor={Colors.muted}
                                        placeholder="e.g. Borrowed 500000 from GTBank at 20% for 12 months"
                                        multiline
                                        autoFocus
                                    />
                                </>
                            )}

                            {(!!editingId || qaText.trim().length > 0) && (
                            <>
                            <FieldLabel text={t(language, 'lenderNameLabel')} />
                            <TextInput style={s.input} value={lender} onChangeText={setLender}
                                placeholder="e.g. GTBank, Family Friend" placeholderTextColor={Colors.muted} />

                            <FieldLabel text={t(language, 'purposeOptionalLabel')} />
                            <TextInput style={s.input} value={purpose} onChangeText={setPurpose}
                                placeholder="e.g. Equipment purchase" placeholderTextColor={Colors.muted} />

                            <FieldLabel text={`${t(language, 'loanAmountLabel')} (${currency})`} />
                            <TextInput style={s.input} value={principal} onChangeText={setPrincipal}
                                placeholder="0" placeholderTextColor={Colors.muted} keyboardType="decimal-pad" />

                            <FieldLabel text={t(language, 'annualInterestRateLabel')} />
                            <TextInput style={s.input} value={rate} onChangeText={setRate}
                                placeholder="e.g. 15 for 15% (enter 0 if interest-free)" placeholderTextColor={Colors.muted} keyboardType="decimal-pad" />

                            <FieldLabel text={t(language, 'arrangementFeeOptionalLabel')} />
                            <TextInput style={s.input} value={arrangementFeePct} onChangeText={setArrangementFeePct}
                                placeholder="e.g. 2 — leave blank if none/unknown" placeholderTextColor={Colors.muted} keyboardType="decimal-pad" />

                            <FieldLabel text={t(language, 'loanTermLabel')} />
                            <TextInput style={s.input} value={term} onChangeText={setTerm}
                                placeholder="e.g. 12 for 1 year, 24 for 2 years" placeholderTextColor={Colors.muted} keyboardType="number-pad" />

                            <FieldLabel text={t(language, 'repaymentFrequencyLabel')} />
                            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                                {(['monthly', 'seasonal'] as const).map(f => {
                                    const active = frequency === f;
                                    return (
                                        <TouchableOpacity key={f} onPress={() => setFrequency(f)} activeOpacity={0.75}
                                            style={{
                                                paddingVertical: 8, paddingHorizontal: 14, borderRadius: 16,
                                                borderWidth: 1.5, borderColor: active ? Colors.primary : Colors.border,
                                                backgroundColor: active ? Colors.primary + '18' : Colors.surface,
                                            }}>
                                            <Text style={{ fontSize: 12.5, fontWeight: '600', color: active ? Colors.primary : Colors.textPrimary }}>
                                                {f === 'monthly' ? t(language, 'monthlyDefaultOption') : t(language, 'seasonalCustomOption')}
                                            </Text>
                                        </TouchableOpacity>
                                    );
                                })}
                            </View>

                            <FieldLabel text={t(language, 'gracePeriodOptionalLabel')} />
                            <TextInput style={s.input} value={grace} onChangeText={setGrace}
                                placeholder="e.g. 3 — leave blank for none" placeholderTextColor={Colors.muted} keyboardType="number-pad" />

                            {frequency === 'seasonal' && (
                                <View style={{ marginTop: 4, marginBottom: 10 }}>
                                    <FieldLabel text={t(language, 'whichMonthsPaymentsDueLabel')} />
                                    <Text style={[s.marketplaceToggleHint, { marginBottom: 8 }]}>
                                        Pick the months this business can actually pay — e.g. just after harvest or peak season — instead of every month.
                                    </Text>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                        {MONTH_ABBREV.map((name, idx) => {
                                            const monthNum = idx + 1;
                                            const active = scheduleMonths.includes(monthNum);
                                            return (
                                                <TouchableOpacity key={monthNum} onPress={() => toggleScheduleMonth(monthNum)} activeOpacity={0.75}
                                                    style={{
                                                        paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16,
                                                        borderWidth: 1.5, borderColor: active ? Colors.primary : Colors.border,
                                                        backgroundColor: active ? Colors.primary + '18' : Colors.surface,
                                                    }}>
                                                    <Text style={{ fontSize: 12.5, fontWeight: '600', color: active ? Colors.primary : Colors.textPrimary }}>{name}</Text>
                                                </TouchableOpacity>
                                            );
                                        })}
                                    </View>
                                </View>
                            )}

                            <FieldLabel text={t(language, 'startDateLabel')} />
                            <DateInput value={startDate} onChange={setStart} />

                            <FieldLabel text={t(language, 'collateralOptionalLabel')} />
                            <TextInput style={s.input} value={collateralPledged} onChangeText={setCollateralPledged}
                                placeholder="e.g. Delivery van, shop inventory -- leave blank if unsecured" placeholderTextColor={Colors.muted} />

                            <FieldLabel text={t(language, 'covenantsOptionalLabel')} />
                            <TextInput style={s.input} value={covenants} onChangeText={setCovenants}
                                placeholder="e.g. No further borrowing without lender consent" placeholderTextColor={Colors.muted} />

                            <FieldLabel text={t(language, 'minDscrCovenantOptionalLabel')} />
                            <TextInput style={s.input} value={covenantMinDSCR} onChangeText={setCovenantMinDSCR}
                                placeholder="e.g. 1.25 — leave blank if the facility sets no DSCR requirement" placeholderTextColor={Colors.muted} keyboardType="decimal-pad" />
                            <Text style={{ fontSize: 11, color: Colors.textMuted, marginTop: -8, marginBottom: 10 }}>Set this to track your DSCR trend against this facility's own requirement, with an early warning before it's breached.</Text>

                            <TouchableOpacity style={s.marketplaceToggleRow} onPress={() => setFromMarketplace(v => !v)} activeOpacity={0.7}>
                                <View style={[s.checkbox, fromMarketplace && s.checkboxChecked]}>
                                    {fromMarketplace && <Icon name="check-circle" size={13} color="#fff" />}
                                </View>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.marketplaceToggleLabel}>{t(language, 'cameFromMarketplaceLabel')}</Text>
                                    <Text style={s.marketplaceToggleHint}>{t(language, 'unlocksImpactHint')}</Text>
                                </View>
                            </TouchableOpacity>

                            {fromMarketplace && linkableListings.length > 0 && (
                                <View style={{ marginTop: 10, marginBottom: 4 }}>
                                    <FieldLabel text={t(language, 'whichListingLabel')} />
                                    <Text style={[s.marketplaceToggleHint, { marginBottom: 8 }]}>
                                        Links this loan back to the listing's own grade/score snapshot, so Quad360 can eventually tell which readiness signals actually preceded a funded loan.
                                    </Text>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                        {linkableListings.map(l => {
                                            const active = selectedListingId === l.id;
                                            return (
                                                <TouchableOpacity
                                                    key={l.id}
                                                    onPress={() => setSelectedListingId(active ? null : l.id)}
                                                    activeOpacity={0.75}
                                                    style={{
                                                        paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16,
                                                        borderWidth: 1.5, borderColor: active ? Colors.primary : Colors.border,
                                                        backgroundColor: active ? Colors.primary + '18' : Colors.surface,
                                                    }}
                                                >
                                                    <Text style={{ fontSize: 12.5, fontWeight: '600', color: active ? Colors.primary : Colors.textPrimary }}>
                                                        {(l.purpose || l.financingType.replace(/_/g, ' '))} · Grade {l.grade}
                                                    </Text>
                                                </TouchableOpacity>
                                            );
                                        })}
                                    </View>
                                </View>
                            )}

                            {/* Live preview */}
                            {principal && rate && term && !isNaN(parseFloat(principal)) && !isNaN(parseFloat(rate)) && !isNaN(parseInt(term)) && (() => {
                                const mPay = monthlyPayment(parseFloat(principal), parseFloat(rate), parseInt(term));
                                const feePct = parseFloat(arrangementFeePct) || 0;
                                const offer = feePct > 0 ? computeLoanOffer({
                                    label: 'this loan', principal: parseFloat(principal), termMonths: parseInt(term),
                                    benchmarkRatePct: 0, marginPct: parseFloat(rate), arrangementFeePct: feePct,
                                }) : null;
                                const totalRepayable = parseFloat(principal) + totalInterest(parseFloat(principal), parseFloat(rate), parseInt(term)) + (offer?.arrangementFee ?? 0);
                                const monthlyProfit = finance?.profit ?? 0;
                                const profitAfter = monthlyProfit - mPay;
                                // Share of current monthly profit consumed by the repayment
                                const profitShare = monthlyProfit > 0 ? (mPay / monthlyProfit) * 100 : (mPay > 0 ? Infinity : 0);
                                const affordable = profitAfter >= 0;
                                const tight = affordable && profitShare > 40; // heavy but survivable
                                const isSeasonal = frequency === 'seasonal' && scheduleMonths.length > 0;
                                // The lump sum actually due on each scheduled date -- bundles
                                // the same total cost (mPay above) into fewer, larger
                                // installments; see scheduledInstallmentAmount's own comment.
                                const installmentAmount = isSeasonal
                                    ? scheduledInstallmentAmount({ principal: parseFloat(principal), interestRate: parseFloat(rate), termMonths: parseInt(term), scheduleMonths })
                                    : mPay;
                                return (
                                    <View style={s.previewBox}>
                                        <Text style={s.previewTitle}>{t(language, 'repaymentPreviewTitle')}</Text>
                                        <Text style={s.previewLine}>
                                            {isSeasonal ? t(language, 'averageMonthlyCostLabel') : t(language, 'monthlyPaymentLabel')}: <Text style={s.previewVal}>{currency}{mPay.toFixed(2)}</Text>
                                        </Text>
                                        {isSeasonal && (
                                            <Text style={s.previewLine}>
                                                {t(language, 'actualPaymentDueLabel')} ({scheduleMonthsLabel(scheduleMonths)}): <Text style={s.previewVal}>{currency}{installmentAmount.toFixed(2)}</Text>
                                            </Text>
                                        )}
                                        {grace.trim() && !isNaN(parseInt(grace, 10)) && parseInt(grace, 10) > 0 && (
                                            <Text style={s.previewLine}>{t(language, 'gracePeriodColonLabel')}: <Text style={s.previewVal}>{grace} month{parseInt(grace, 10) === 1 ? '' : 's'} {t(language, 'beforeFirstPaymentSuffix')}</Text></Text>
                                        )}
                                        <Text style={s.previewLine}>{t(language, 'totalInterestMetricLabel')}: <Text style={[s.previewVal, { color: Colors.expense }]}>{currency}{totalInterest(parseFloat(principal), parseFloat(rate), parseInt(term)).toFixed(2)}</Text></Text>
                                        {offer && (
                                            <Text style={s.previewLine}>{t(language, 'arrangementFeeColonLabel')} ({feePct}%): <Text style={[s.previewVal, { color: Colors.expense }]}>{currency}{offer.arrangementFee.toFixed(2)}</Text></Text>
                                        )}
                                        <Text style={s.previewLine}>{t(language, 'totalRepayableLabel')}: <Text style={s.previewVal}>{currency}{totalRepayable.toFixed(2)}</Text></Text>

                                        {/* Effect on profit */}
                                        <View style={s.impactDivider} />
                                        <Text style={s.previewTitle}>{t(language, 'effectOnMonthlyProfitTitle')}</Text>
                                        <Text style={s.previewLine}>{t(language, 'currentMonthlyProfitLabel')}: <Text style={s.previewVal}>{currency}{monthlyProfit.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text></Text>
                                        <Text style={s.previewLine}>
                                            {t(language, 'profitAfterRepaymentLabel')}:{' '}
                                            <Text style={[s.previewVal, { color: affordable ? Colors.income : Colors.expense }]}>
                                                {currency}{profitAfter.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                            </Text>
                                        </Text>
                                        <Text style={s.previewLine}>
                                            {t(language, 'repaymentUsesPrefix')}{' '}
                                            <Text style={[s.previewVal, { color: tight || !affordable ? Colors.expense : Colors.textPrimary }]}>
                                                {isFinite(profitShare) ? `${profitShare.toFixed(0)}%` : t(language, 'moreThan100PercentLabel')}
                                            </Text>{' '}{t(language, 'ofCurrentProfitSuffix')}
                                        </Text>

                                        {/* Verdict */}
                                        {(() => {
                                            const verdictColor = !affordable ? Colors.expense : tight ? Colors.warning : Colors.income;
                                            return (
                                                <View style={[s.verdictBox, { backgroundColor: verdictColor + '18', borderColor: verdictColor }]}>
                                                    <Icon name={!affordable || tight ? 'alert-triangle' : 'check-circle'} size={14} color={verdictColor} />
                                                    <Text style={[s.verdictText, { color: verdictColor }]}>
                                                        {!affordable
                                                            ? `This repayment (${formatCurrency(mPay, currency)}/mo) exceeds your current monthly profit — it would push you into a monthly loss. Consider a longer term or smaller amount.`
                                                            : tight
                                                                ? `Manageable but heavy: it consumes ${profitShare.toFixed(0)}% of monthly profit, leaving little buffer. A longer term lowers the monthly payment.`
                                                                : `Affordable: leaves ${formatCurrency(profitAfter, currency)}/mo in profit after repayment.`}
                                                    </Text>
                                                </View>
                                            );
                                        })()}
                                        {(!affordable || tight) && (
                                            <NextStepLink text={t(language, 'seeCashForecastEffect')} onPress={() => navigate('cashflow')} />
                                        )}

                                        {/* Before You Take This On -- two questions worth
                                            asking before signing: does the term give this
                                            facility enough runway to complete a full cash
                                            cycle, and does a flat monthly payment sit
                                            comfortably against how this business's revenue
                                            actually moves through the year. Silent when
                                            there isn't enough history to answer honestly. */}
                                        {(() => {
                                            const tenorCheck = computeTenorCycleCheck(parseInt(term, 10), transactions, inventory);
                                            const seasonalCheck = computeRepaymentSeasonalAlignment(transactions, mPay);
                                            const weekdayCheck = computeRepaymentWeekdayAlignment(transactions);
                                            const seasonalCheckShown = seasonalCheck.available && frequency === 'monthly';
                                            if (!tenorCheck && !seasonalCheckShown && !weekdayCheck.available) return null;
                                            return (
                                                <>
                                                    <View style={s.impactDivider} />
                                                    <Text style={s.previewTitle}>{t(language, 'beforeYouTakeThisOnTitle')}</Text>
                                                    {tenorCheck && (
                                                        <View style={[s.tenorNote, tenorCheck.status === 'shorter_than_cycle' && s.tenorNoteWarn]}>
                                                            <View style={s.tenorNoteLabelRow}>
                                                                <Icon name={tenorCheck.status === 'shorter_than_cycle' ? 'alert-triangle' : 'check-circle'} size={13} color={tenorCheck.status === 'shorter_than_cycle' ? Colors.warning : Colors.income} />
                                                                <Text style={s.tenorNoteLabel}>{t(language, 'tenorVsCashCycleLabel')}</Text>
                                                            </View>
                                                            <Text style={s.tenorNoteText}>{tenorCheck.message}</Text>
                                                            {tenorCheck.status === 'shorter_than_cycle' && (
                                                                <TouchableOpacity style={s.fixBtn} onPress={() => setTerm(String(Math.ceil(tenorCheck.cccMonths)))} activeOpacity={0.75}>
                                                                    <Text style={s.fixBtnText}>{t(language, 'lengthenTermToPrefix')} {Math.ceil(tenorCheck.cccMonths)} {t(language, 'monthsWord')} →</Text>
                                                                </TouchableOpacity>
                                                            )}
                                                        </View>
                                                    )}
                                                    {/* Only meaningful for a flat monthly schedule -- once the
                                                        owner has already picked a seasonal schedule, this would
                                                        just describe the misalignment they've already addressed. */}
                                                    {seasonalCheckShown && (
                                                        <View style={[s.tenorNote, !seasonalCheck.aligned && s.tenorNoteWarn]}>
                                                            <View style={s.tenorNoteLabelRow}>
                                                                <Icon name={seasonalCheck.aligned ? 'check-circle' : 'alert-triangle'} size={13} color={seasonalCheck.aligned ? Colors.income : Colors.warning} />
                                                                <Text style={s.tenorNoteLabel}>{t(language, 'repaymentVsSalesPatternLabel')}</Text>
                                                            </View>
                                                            <Text style={s.tenorNoteText}>{seasonalCheck.message}</Text>
                                                            {!seasonalCheck.aligned && (() => {
                                                                // Suggest the business's own strongest revenue months
                                                                // as the schedule -- falling back to the two highest
                                                                // if none clear the "clear peak" (>=1.15x) bar, so
                                                                // this always has something concrete to suggest once
                                                                // seasonality itself is available at all.
                                                                const seasonality = computeSeasonalityPattern(transactions);
                                                                const suggested = (seasonality.peakMonths.length > 0 ? seasonality.peakMonths : [...seasonality.indices].sort((a, b) => b.index - a.index).slice(0, 2))
                                                                    .map(m => m.month + 1).sort((a, b) => a - b);
                                                                if (suggested.length === 0) return null;
                                                                return (
                                                                    <TouchableOpacity style={s.fixBtn} onPress={() => { setFrequency('seasonal'); setScheduleMonths(suggested); }} activeOpacity={0.75}>
                                                                        <Text style={s.fixBtnText}>{t(language, 'switchToSeasonalSchedulePrefix')} ({scheduleMonthsLabel(suggested)}) →</Text>
                                                                    </TouchableOpacity>
                                                                );
                                                            })()}
                                                        </View>
                                                    )}
                                                    {weekdayCheck.available && (
                                                        <View style={[s.tenorNote, weekdayCheck.concentrated && s.tenorNoteWarn]}>
                                                            <View style={s.tenorNoteLabelRow}>
                                                                <Icon name={weekdayCheck.concentrated ? 'alert-triangle' : 'check-circle'} size={13} color={weekdayCheck.concentrated ? Colors.warning : Colors.income} />
                                                                <Text style={s.tenorNoteLabel}>{t(language, 'repaymentVsWeekdayLabel')}</Text>
                                                            </View>
                                                            <Text style={s.tenorNoteText}>{weekdayCheck.message}</Text>
                                                        </View>
                                                    )}
                                                </>
                                            );
                                        })()}

                                        <ProfitCashImpactCard
                                            impact={computeProfitCashImpact(monthlyProfit, finance?.cashBalance ?? 0, -mPay)}
                                            source="loan"
                                            currency={currency}
                                            onSeeFullPicture={() => navigate('scoreboard')}
                                        />
                                    </View>
                                );
                            })()}
                            </>
                            )}

                            <View style={s.btnRow}>
                                <TouchableOpacity style={[s.btn, s.btnSec]} onPress={() => { setShowForm(false); resetForm(); }}>
                                    <Text style={s.btnSecText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={s.btn} onPress={handleSave}>
                                    <Text style={s.btnText}>{t(language, 'save')}</Text>
                                </TouchableOpacity>
                            </View>
                        </ScrollView>
                    </View>
                </View>
            </Modal>

            {/* Record Payment Modal */}
            {showPayment && (
                <Modal visible animationType="slide" transparent>
                    <View style={s.overlay}>
                        <View style={[s.sheet, { maxHeight: 380 }, constrainSheetWidth && s.sheetWide]}>
                            <Text style={s.modalTitle}>{t(language, 'recordPaymentTitle')}</Text>

                            <FieldLabel text={`${t(language, 'amountPaidLabel')} (${currency})`} />
                            <TextInput style={s.input} value={payAmount} onChangeText={setPayAmount}
                                placeholder="0" placeholderTextColor={Colors.muted} keyboardType="decimal-pad" autoFocus />

                            <FieldLabel text={t(language, 'paymentDateLabel')} />
                            <DateInput value={payDate} onChange={setPayDate} />

                            <FieldLabel text={t(language, 'noteOptionalLabel')} />
                            <TextInput style={s.input} value={payNote} onChangeText={setPayNote}
                                placeholder="e.g. Monthly installment" placeholderTextColor={Colors.muted} />

                            <View style={s.btnRow}>
                                <TouchableOpacity style={[s.btn, s.btnSec]} onPress={() => setShowPayment(null)}>
                                    <Text style={s.btnSecText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={s.btn} onPress={() => handleAddPayment(showPayment)}>
                                    <Text style={s.btnText}>{t(language, 'recordBtn')}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    </View>
                </Modal>
            )}

            {/* Restructure Loan Modal */}
            {restructuringLoan && (
                <Modal visible animationType="slide" transparent>
                    <View style={s.overlay}>
                        <View style={[s.sheet, { maxHeight: 620 }, constrainSheetWidth && s.sheetWide]}>
                            <ScrollView showsVerticalScrollIndicator={false}>
                                <Text style={s.modalTitle}>{t(language, 'restructureLoanTitle')}</Text>
                                <Text style={[s.marketplaceToggleHint, { marginBottom: 14 }]}>
                                    Changes only the remaining repayment terms for {restructuringLoan.lenderName} — principal ({currency}{restructuringLoan.principal.toLocaleString()}) and the {(restructuringLoan.payments ?? []).length} payment{(restructuringLoan.payments ?? []).length === 1 ? '' : 's'} already made stay exactly as they are.
                                </Text>

                                <FieldLabel text={t(language, 'annualInterestRateLabel')} />
                                <TextInput style={s.input} value={rsRate} onChangeText={setRsRate}
                                    placeholder="e.g. 15 for 15%" placeholderTextColor={Colors.muted} keyboardType="decimal-pad" />

                                <FieldLabel text={t(language, 'loanTermLabel')} />
                                <TextInput style={s.input} value={rsTerm} onChangeText={setRsTerm}
                                    placeholder="e.g. 12 for 1 year" placeholderTextColor={Colors.muted} keyboardType="number-pad" />

                                <FieldLabel text={t(language, 'repaymentFrequencyLabel')} />
                                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                                    {(['monthly', 'seasonal'] as const).map(f => {
                                        const active = rsFrequency === f;
                                        return (
                                            <TouchableOpacity key={f} onPress={() => setRsFrequency(f)} activeOpacity={0.75}
                                                style={{
                                                    paddingVertical: 8, paddingHorizontal: 14, borderRadius: 16,
                                                    borderWidth: 1.5, borderColor: active ? Colors.primary : Colors.border,
                                                    backgroundColor: active ? Colors.primary + '18' : Colors.surface,
                                                }}>
                                                <Text style={{ fontSize: 12.5, fontWeight: '600', color: active ? Colors.primary : Colors.textPrimary }}>
                                                    {f === 'monthly' ? t(language, 'monthlyDefaultOption') : t(language, 'seasonalCustomOption')}
                                                </Text>
                                            </TouchableOpacity>
                                        );
                                    })}
                                </View>

                                <FieldLabel text={t(language, 'gracePeriodOptionalRestructureLabel')} />
                                <TextInput style={s.input} value={rsGrace} onChangeText={setRsGrace}
                                    placeholder="e.g. 3 — leave blank for none" placeholderTextColor={Colors.muted} keyboardType="number-pad" />

                                {rsFrequency === 'seasonal' && (
                                    <View style={{ marginTop: 4, marginBottom: 10 }}>
                                        <FieldLabel text={t(language, 'whichMonthsPaymentsDueLabel')} />
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                            {MONTH_ABBREV.map((name, idx) => {
                                                const monthNum = idx + 1;
                                                const active = rsScheduleMonths.includes(monthNum);
                                                return (
                                                    <TouchableOpacity key={monthNum} onPress={() => toggleRsScheduleMonth(monthNum)} activeOpacity={0.75}
                                                        style={{
                                                            paddingVertical: 8, paddingHorizontal: 12, borderRadius: 16,
                                                            borderWidth: 1.5, borderColor: active ? Colors.primary : Colors.border,
                                                            backgroundColor: active ? Colors.primary + '18' : Colors.surface,
                                                        }}>
                                                        <Text style={{ fontSize: 12.5, fontWeight: '600', color: active ? Colors.primary : Colors.textPrimary }}>{name}</Text>
                                                    </TouchableOpacity>
                                                );
                                            })}
                                        </View>
                                    </View>
                                )}

                                <View style={s.btnRow}>
                                    <TouchableOpacity style={[s.btn, s.btnSec]} onPress={() => setRestructuringLoan(null)}>
                                        <Text style={s.btnSecText}>{t(language, 'cancel')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={s.btn} onPress={handleRestructureSave}>
                                        <Text style={s.btnText}>{t(language, 'saveRestructureBtn')}</Text>
                                    </TouchableOpacity>
                                </View>
                            </ScrollView>
                        </View>
                    </View>
                </Modal>
            )}

            {/* Link Loan to Lender Modal (Phase 2b) */}
            {linkingLoanId && (
                <Modal visible animationType="slide" transparent>
                    <View style={s.overlay}>
                        <View style={[s.sheet, { maxHeight: 480 }, constrainSheetWidth && s.sheetWide]}>
                            <Text style={s.modalTitle}>{t(language, 'linkToYourLenderTitle')}</Text>
                            <Text style={s.linkModalHint}>
                                {t(language, 'linkModalHintText')}
                            </Text>
                            <TextInput
                                style={s.input}
                                value={directoryQuery}
                                onChangeText={setDirectoryQuery}
                                placeholder={t(language, 'searchLendersPlaceholder')}
                                placeholderTextColor={Colors.muted}
                                autoFocus
                            />
                            <ScrollView style={{ maxHeight: 280, marginTop: 8 }} keyboardShouldPersistTaps="handled">
                                {lenderDirectory === null ? (
                                    <Text style={s.linkModalEmpty}>{t(language, 'loadingEllipsis')}</Text>
                                ) : lenderDirectory.filter(e => e.name.toLowerCase().includes(directoryQuery.trim().toLowerCase())).length === 0 ? (
                                    <Text style={s.linkModalEmpty}>{t(language, 'noRegisteredLendersMatch')} "{directoryQuery}".</Text>
                                ) : (
                                    lenderDirectory
                                        .filter(e => e.name.toLowerCase().includes(directoryQuery.trim().toLowerCase()))
                                        .map(entry => (
                                            <TouchableOpacity key={entry.id} style={s.directoryRow} onPress={() => handlePickLender(entry)}>
                                                <View>
                                                    <Text style={s.directoryName}>{entry.name}</Text>
                                                    <Text style={s.directoryType}>{entry.orgType}</Text>
                                                </View>
                                                <Icon name="chevron-right" size={16} color={Colors.textMuted} />
                                            </TouchableOpacity>
                                        ))
                                )}
                            </ScrollView>
                            <View style={s.btnRow}>
                                <TouchableOpacity style={[s.btn, s.btnSec]} onPress={() => setLinkingLoanId(null)}>
                                    <Text style={s.btnSecText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    </View>
                </Modal>
            )}

            <FooterNav />
        </SafeAreaView>
    );
}

// ── SUB-COMPONENTS ────────────────────────────────────────────────────────

function TabButton({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
    return (
        <TouchableOpacity
            style={[s.tabButton, active && s.tabButtonActive]}
            onPress={onPress}
        >
            <Text style={[s.tabButtonText, active && s.tabButtonTextActive]}>
                {label}
            </Text>
            {active && <View style={s.tabUnderline} />}
        </TouchableOpacity>
    );
}

// React.memo only pays off if props are referentially stable across
// re-renders -- the parent now passes the same onToggle/onEdit/onDelete/
// onAddPayment function on every render (wrapped in useCallback) instead of
// a fresh per-item closure, so a card whose own loan/expanded state hasn't
// changed can actually skip re-rendering when a sibling card is toggled or
// an unrelated part of LoansScreen re-renders.
const LoanCard = React.memo(function LoanCard({ loan, currency, expanded, transactions, allLoans, invoices, inventory, cashBalance, macroAssumptions, readinessHistory, dscr, user, updateLoan, onToggle, onEdit, onRestructure, onDelete, onAddPayment, onLinkLender, language, isDemoMode }: {
    loan: Loan; currency: string; expanded: boolean;
    transactions: Transaction[]; allLoans: Loan[]; invoices: Invoice[]; inventory: InventoryItem[]; cashBalance: number;
    macroAssumptions: MacroAssumption[];
    readinessHistory: ReadinessSnapshot[]; dscr: DSCRResult;
    user: ReturnType<typeof useApp>['user']; updateLoan: ReturnType<typeof useApp>['updateLoan'];
    onToggle: (id: string) => void; onEdit: (loan: Loan) => void; onRestructure: (loan: Loan) => void; onDelete?: (id: string) => void; onAddPayment: (id: string) => void;
    onLinkLender: (loanId: string) => void;
    language: import('../utils/i18n').Language;
    isDemoMode: boolean;
}) {
    const paid = totalPaid(loan);
    const balance = outstandingBalance(loan);
    const monthly = monthlyPayment(loan.principal, loan.interestRate, loan.termMonths);
    const interest = totalInterest(loan.principal, loan.interestRate, loan.termMonths);
    // isFullMonthlySchedule/scheduledInstallmentAmount: a loan with no
    // schedule fields set (the default) reads monthly === installmentAmount,
    // so nothing shown below changes for a loan that predates this feature.
    const hasFlexibleSchedule = !isFullMonthlySchedule(loan.scheduleMonths) || (loan.graceMonths ?? 0) > 0;
    const installmentAmount = scheduledInstallmentAmount(loan);
    // Only computed once a fee was actually entered -- a loan with none
    // shows no fee/total-cost line at all rather than implying a 0% fee.
    const feeOffer = loan.arrangementFeePct !== undefined ? computeLoanOffer({
        label: loan.lenderName, principal: loan.principal, termMonths: loan.termMonths,
        benchmarkRatePct: 0, marginPct: loan.interestRate, arrangementFeePct: loan.arrangementFeePct,
    }) : null;
    // "An acceptable annual DSCR can still miss a specific payment during
    // a temporary cash shortfall" -- projects cash forward to THIS loan's
    // own next due date (net of every other active loan's payment landing
    // first) and, when it falls short, hands the gap to
    // computeFundingGapDiagnosis for the same receivables/inventory/
    // margin/expense root-cause read the Marketplace's funding-gap check
    // already gives. See upcomingLoanPaymentRisk.ts's own header comment.
    const paymentRisk = useMemo(
        () => computeUpcomingLoanPaymentRisk(loan, allLoans, transactions, invoices, inventory, cashBalance, currency),
        [loan, allLoans, transactions, invoices, inventory, cashBalance, currency],
    );
    // Only meaningful once the loan has a DSCR covenant set (covenantMinDSCR)
    // -- see covenantTracking.ts's own header comment for why this needs its
    // own quarter-by-quarter reconstruction rather than reusing the `dscr`
    // prop above, which only ever reports the current moment.
    const covenantTracking = useMemo(
        () => computeCovenantTracking(loan, transactions, allLoans),
        [loan, transactions, allLoans],
    );
    // Forward-looking companion to covenantTracking above: that one projects
    // from this loan's own historical DSCR trend continuing; this one asks
    // "given the cost-inflation the owner has already logged in Macro
    // Assumptions, where does DSCR land in 6 months, before the trend-based
    // projection would even notice." See macroAdjustedDscrStressTest.ts's
    // own header comment for why the two don't duplicate each other.
    const macroDscrStress = useMemo(
        () => computeMacroAdjustedDscrStressTest(transactions, allLoans, loan.covenantMinDSCR ?? 0, macroAssumptions),
        [transactions, allLoans, loan.covenantMinDSCR, macroAssumptions],
    );
    // The DSCR shown is always total debt service across every active loan
    // (matching computeDSCR's own convention), not just this one -- only
    // worth saying out loud when there's more than one active loan to be
    // confused with.
    const otherActiveLoanCount = useMemo(
        () => allLoans.filter(l => l.status === 'active' && l.id !== loan.id).length,
        [allLoans, loan.id],
    );
    const progress = Math.min(100, (paid / loan.principal) * 100);
    const overdue = isOverdue(loan);
    const statusColor = loan.status === 'paid_off' ? Colors.income : loan.status === 'defaulted' ? Colors.expense : overdue ? Colors.warning : Colors.textMuted;

    // Previously gated on loan.fromMarketplace -- but computePostFinancingMonitor
    // only needs startDate/principal/payments/termMonths, fields every loan has
    // regardless of where it came from. A loan taken out at a bank, with a
    // family member, or anywhere outside Quad360's own marketplace deserves the
    // exact same "is this loan on pace" self-monitoring (Phase 1) a
    // marketplace-originated one gets -- gating it to fromMarketplace meant
    // most businesses' real loans got none of this. Gated on 'active' instead:
    // a paid-off or defaulted loan has nothing ongoing left to monitor.
    const monitor = useMemo(
        () => loan.status === 'active' ? computePostFinancingMonitor(loan, transactions, readinessHistory, dscr) : null,
        [loan, transactions, readinessHistory, dscr],
    );
    const MONITOR_STATUS_STYLE: Record<PostFinancingStatus, { label: string; color: string }> = {
        healthy: { label: t(language, 'healthyLabel'), color: Colors.income },
        watch: { label: t(language, 'watchLabel'), color: Colors.warning },
        'at-risk': { label: t(language, 'atRiskLabel'), color: Colors.expense },
    };

    // Phase 2a: consent lives on the loan itself (updateLoan), and the
    // business name comes from `user` -- both now passed down as props
    // instead of each LoanCard calling useApp() itself. useApp() rebuilds
    // its whole return value (and, until recently, ran a full financial-
    // diagnosis scan) on every call; with one loan that's cheap, but with
    // N loans rendered in a list, N independent useApp() calls per render
    // multiplied that cost by N. The parent already calls useApp() once.
    const [sharing, setSharing] = useState(false);
    const [pinConfirmVisible, setPinConfirmVisible] = useState(false);
    const applyShareConsent = async (next: boolean) => {
        // Revocation must take effect immediately, not on the next monitor
        // recompute -- the useEffect below only handles publishing while
        // consent is active, so turning it off has to be handled here.
        // Awaited (and checked) before marking it revoked locally -- this
        // never throws (see its own try/catch), but a real failure (e.g.
        // offline) must not leave the local record claiming the lender's
        // share was turned off when the server-side row is still active.
        if (!next) {
            const { ok } = await revokeLoanMonitoringShare(loan.id);
            if (!ok) {
                showAlert(t(language, 'couldNotRevokeSharingTitle'), "That didn't go through -- please check your connection and try again.");
                return;
            }
        }
        updateLoan(loan.id, { shareWithLenderConsent: next, shareConsentUpdatedAt: new Date().toISOString() });
    };
    // Granting consent (turning sharing on) is the step-up-worthy direction --
    // it's the moment loan status starts leaving the business and going to a
    // lender. Revoking needs no PIN: reducing what's shared is never the risky
    // action.
    const toggleShareConsent = () => {
        const next = !loan.shareWithLenderConsent;
        if (next && !isDemoMode) { setPinConfirmVisible(true); return; }
        applyShareConsent(next);
    };

    // Phase 2b: keeps the lender's portfolio view current as the monitor's
    // own signals change over time (not just at the moment consent was
    // granted) -- re-publishes whenever status/trend/flags actually differ,
    // guarded so an unlinked loan or withheld consent never writes anything.
    // loan.status and revenueSinceFunding (migration 035, Phase 2d) are
    // included in the dependency array too -- a payoff/default or a new
    // month's revenue growth figure is exactly the kind of change that
    // should re-publish, same as a monitor status flip.
    useEffect(() => {
        if (!monitor || !loan.lenderOrgId || !loan.shareWithLenderConsent) return;
        publishLoanMonitoringShare(loan, monitor, user?.businessName || 'Your Business', currency, transactions);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [monitor?.status, monitor?.readinessSinceFunding?.trend, monitor?.signals.map(s => s.tripped).join(','), monitor?.revenueSinceFunding?.pctChange, loan.status, loan.lenderOrgId, loan.shareWithLenderConsent]);

    // Business-facing (Phase 1), regardless of lender consent -- the owner
    // should hear about a worsening loan even if they've never linked a
    // lender or opted into sharing at all. See notifyLoanRiskStatusChange's
    // own comment for why this persists last-seen status itself rather than
    // relying on this effect's dependency array (which only tells "changed
    // since the last render," not "changed since the last time the owner
    // had the app open").
    useEffect(() => {
        if (!monitor || isDemoMode) return;
        notifyLoanRiskStatusChange(loan.id, loan.lenderName || loan.purpose || loan.id, monitor.status).catch(() => {});
    }, [monitor?.status, loan.id, loan.lenderName, loan.purpose, isDemoMode]);

    const handleShareStatus = async () => {
        if (!monitor) return;
        setSharing(true);
        try {
            const exportData = buildPostFinancingShareExport(loan, monitor, user?.businessName || 'Your Business');
            const filePath = await generatePDF(exportData);
            await sharePDF(filePath, exportData.title);
        } catch {
            showAlert(t(language, 'shareFailedTitle'), 'Could not generate the status summary. Please try again.');
        } finally {
            setSharing(false);
        }
    };

    return (
        <View style={[s.card, overdue && { borderColor: Colors.warning, borderWidth: 1.5 }]}>
            <TouchableOpacity onPress={() => onToggle(loan.id)} activeOpacity={0.8}>
                <View style={s.cardHeader}>
                    <View style={{ flex: 1 }}>
                        <Text style={s.lenderName}>{loan.lenderName}</Text>
                        {loan.purpose ? <Text style={s.loanPurpose}>{loan.purpose}</Text> : null}
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                        <View style={[s.badgeRow, { marginBottom: 2 }]}>
                            <Icon
                                name={loan.status === 'paid_off' ? 'check-circle' : loan.status === 'defaulted' ? 'x-circle' : overdue ? 'alert-triangle' : 'refresh-cw'}
                                size={11}
                                color={statusColor}
                            />
                            <Text style={[s.statusBadge, { color: statusColor, marginBottom: 0 }]}>
                                {loan.status === 'paid_off' ? t(language, 'statusPaidOff') : loan.status === 'defaulted' ? t(language, 'statusDefaulted') : overdue ? t(language, 'overdue') : t(language, 'statusActive')}
                            </Text>
                        </View>
                        <Text style={s.balanceText}>{currency}{balance.toLocaleString(undefined, { maximumFractionDigits: 0 })} {t(language, 'balanceLeftSuffix')}</Text>
                    </View>
                </View>

                {/* Progress bar */}
                <View style={s.progressBg}>
                    <View style={[s.progressFill, { width: `${progress}%` as any, backgroundColor: loan.status === 'paid_off' ? Colors.income : Colors.primary }]} />
                </View>
                <Text style={s.progressLabel}>{progress.toFixed(0)}% repaid · {currency}{paid.toLocaleString(undefined, { maximumFractionDigits: 0 })} of {currency}{loan.principal.toLocaleString()}</Text>

                {/* Key metrics row */}
                <View style={s.metricsRow}>
                    <Metric
                        label={hasFlexibleSchedule && installmentAmount !== monthly ? t(language, 'perInstallmentLabel') : t(language, 'monthlyMetricLabel')}
                        value={formatCurrency(hasFlexibleSchedule ? installmentAmount : monthly, currency)}
                    />
                    <Metric label={t(language, 'rateMetricLabel')} value={`${loan.interestRate ?? 0}% p.a.`} />
                    <Metric label={t(language, 'totalInterestMetricLabel')} value={formatCurrency(interest, currency)} color={Colors.expense} />
                    <Metric label={t(language, 'payoffDateMetricLabel')} value={payoffDate(loan)} />
                </View>
                {hasFlexibleSchedule && (
                    <Text style={s.feeLine}>
                        {!isFullMonthlySchedule(loan.scheduleMonths) && loan.scheduleMonths
                            ? `${t(language, 'scheduledInMonthsPrefix')} ${scheduleMonthsLabel(loan.scheduleMonths)}`
                            : t(language, 'monthlyScheduleLabel')}
                        {(loan.graceMonths ?? 0) > 0 ? ` · ${loan.graceMonths}-month grace period` : ''}
                        {' · '}avg. {formatCurrency(monthly, currency)}/mo over the full term
                    </Text>
                )}
                {feeOffer && (
                    <Text style={s.feeLine}>
                        {loan.arrangementFeePct}% arrangement fee ({currency}{feeOffer.arrangementFee.toLocaleString(undefined, { maximumFractionDigits: 0 })}) · total cost {currency}{feeOffer.totalCost.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    </Text>
                )}
                {paymentRisk?.atRisk && (
                    <View style={[s.tenorNote, s.tenorNoteWarn, { marginTop: 8 }]}>
                        <View style={s.tenorNoteLabelRow}>
                            <Icon name="alert-triangle" size={13} color={Colors.expense} />
                            <Text style={[s.tenorNoteLabel, { color: Colors.expense }]}>{t(language, 'cashMayNotCoverLabel')}</Text>
                        </View>
                        <Text style={s.tenorNoteText}>
                            Due in {paymentRisk.daysUntilDue} day{paymentRisk.daysUntilDue === 1 ? '' : 's'} — projected cash on hand by then is about {currency}{Math.max(0, paymentRisk.projectedCashAtDueDate).toLocaleString(undefined, { maximumFractionDigits: 0 })}, a projected shortfall of {currency}{paymentRisk.shortfall.toLocaleString(undefined, { maximumFractionDigits: 0 })}.
                            {paymentRisk.diagnosis?.primaryCause ? ` Likely driver: ${paymentRisk.diagnosis.primaryCause.detail}` : ''}
                        </Text>
                    </View>
                )}
            </TouchableOpacity>

            {/* Expanded: payment history + actions */}
            {expanded && (
                <View style={s.expanded}>
                    {(loan.collateralPledged || loan.covenants) && (
                        <View style={s.securityBox}>
                            <Text style={s.securityBoxTitle}>🔒 {t(language, 'securityCovenantsTitle')}</Text>
                            {loan.collateralPledged && (
                                <Text style={s.securityBoxLine}><Text style={s.securityBoxLabel}>{t(language, 'pledgedLabel')}: </Text>{loan.collateralPledged}</Text>
                            )}
                            {loan.covenants && (
                                <Text style={s.securityBoxLine}><Text style={s.securityBoxLabel}>{t(language, 'covenantsLabel')}: </Text>{loan.covenants}</Text>
                            )}
                        </View>
                    )}
                    {covenantTracking.available && (
                        <View style={[s.securityBox, { borderColor: covenantTracking.severity === 'critical' ? Colors.expense : covenantTracking.severity === 'warning' ? Colors.warning : Colors.border }]}>
                            <Text style={s.securityBoxTitle}>
                                {covenantTracking.inBreach ? '🚨' : covenantTracking.severity === 'warning' ? '⚠️' : '📐'} {t(language, 'dscrCovenantLabel')} ({covenantTracking.covenantMinDSCR.toFixed(2)}x minimum)
                            </Text>
                            <Text style={[s.securityBoxLine, { fontWeight: '700', color: covenantTracking.inBreach ? Colors.expense : Colors.textPrimary }]}>
                                {t(language, 'currentColonLabel')}: {covenantTracking.currentDSCR >= 900 ? '∞' : covenantTracking.currentDSCR.toFixed(2)}x
                                {' '}({covenantTracking.inBreach ? t(language, 'inBreachLabel') : `${covenantTracking.headroomMultiple.toFixed(2)}x ${t(language, 'headroomLabel')}`})
                            </Text>
                            {otherActiveLoanCount > 0 && (
                                <Text style={[s.securityBoxLine, { fontStyle: 'italic', color: Colors.textMuted }]}>
                                    This DSCR covers your total debt service across all {otherActiveLoanCount + 1} active loans, not just this one — only the {covenantTracking.covenantMinDSCR.toFixed(2)}x minimum above is specific to this facility.
                                </Text>
                            )}
                            {covenantTracking.headroomAsRevenuePct !== null && !covenantTracking.inBreach && (
                                <Text style={s.securityBoxLine}>
                                    Revenue could fall about {Math.max(0, covenantTracking.headroomAsRevenuePct).toFixed(1)}% (holding costs flat) before this covenant is tested.
                                </Text>
                            )}
                            {covenantTracking.points.length > 0 && (
                                <View style={{ flexDirection: 'row', gap: 10, marginTop: 6, marginBottom: 4, flexWrap: 'wrap' }}>
                                    {covenantTracking.points.map(p => (
                                        <Text key={p.quarter} style={{ fontSize: 11, color: Colors.textMuted }}>
                                            {p.label}: <Text style={{ fontWeight: '700', color: Colors.textSecondary }}>{p.dscr === null ? '—' : `${p.dscr.toFixed(2)}x`}</Text>
                                        </Text>
                                    ))}
                                </View>
                            )}
                            <Text style={s.securityBoxLine}>{covenantTracking.narrative}</Text>
                            {covenantTracking.quartersUntilBreach !== null && (
                                <Text style={[s.securityBoxLine, { fontWeight: '700', color: Colors.warning }]}>
                                    At this pace, projected to breach around {covenantTracking.projectedBreachLabel} (~{covenantTracking.quartersUntilBreach} quarter{covenantTracking.quartersUntilBreach === 1 ? '' : 's'} from now) — a simple projection from the trend, not a guarantee.
                                </Text>
                            )}
                        </View>
                    )}
                    {macroDscrStress.available && macroDscrStress.severity !== 'safe' && (
                        <View style={[s.securityBox, { borderColor: macroDscrStress.severity === 'breach' ? Colors.expense : Colors.warning }]}>
                            <Text style={s.securityBoxTitle}>
                                {macroDscrStress.severity === 'breach' ? '🚨' : '⚠️'} Macro-Adjusted DSCR Outlook ({macroDscrStress.horizonMonths}-month)
                            </Text>
                            <Text style={[s.securityBoxLine, { fontWeight: '700', color: macroDscrStress.severity === 'breach' ? Colors.expense : Colors.warning }]}>
                                Projected: {macroDscrStress.projectedDSCR >= 900 ? '∞' : macroDscrStress.projectedDSCR.toFixed(2)}x (from {macroDscrStress.currentDSCR >= 900 ? '∞' : macroDscrStress.currentDSCR.toFixed(2)}x today)
                            </Text>
                            <Text style={s.securityBoxLine}>{macroDscrStress.narrative}</Text>
                            <Text style={[s.securityBoxLine, { fontStyle: 'italic', color: Colors.textMuted }]}>
                                Driven by {macroDscrStress.exposedCostPct.toFixed(0)}% of costs logged under Macro Assumptions at roughly {macroDscrStress.monthlyMomentumPct.toFixed(1)}%/month — holding revenue flat, the conservative read for a lender.
                            </Text>
                        </View>
                    )}
                    {loan.status === 'active' && (
                        <View style={s.nextDueRow}>
                            <Text style={s.nextDueLabel}>{t(language, 'nextPaymentDueLabel')}</Text>
                            <Text style={[s.nextDueDate, overdue && { color: Colors.warning }]}>{nextDueDate(loan)}</Text>
                        </View>
                    )}

                    {(loan.payments ?? []).length > 0 && (
                        <View style={s.paymentHistory}>
                            <Text style={s.paymentHistoryTitle}>{t(language, 'paymentHistoryTitle')}</Text>
                            {[...(loan.payments ?? [])].reverse().slice(0, 5).map(p => {
                                const totalPaid = p.amount + (p.interestPortion || 0);
                                return (
                                    <View key={p.id} style={s.paymentRow}>
                                        <Text style={s.paymentDate}>{p.date}</Text>
                                        <Text style={s.paymentNote}>{p.note || t(language, 'paymentWord')}</Text>
                                        <View style={{ alignItems: 'flex-end' }}>
                                            <Text style={[s.paymentAmt, { color: Colors.income }]}>+{currency}{totalPaid.toLocaleString()}</Text>
                                            {!!p.interestPortion && (
                                                <Text style={s.paymentBreakdown}>{currency}{p.amount.toLocaleString()} principal + {currency}{p.interestPortion.toLocaleString()} interest</Text>
                                            )}
                                        </View>
                                    </View>
                                );
                            })}
                            {(loan.payments ?? []).length > 5 && (
                                <Text style={s.morePayments}>+{(loan.payments ?? []).length - 5} more payments</Text>
                            )}
                        </View>
                    )}

                    {monitor && (
                        <View style={s.monitorBox}>
                            <View style={s.monitorHeaderRow}>
                                <Text style={s.monitorTitle}>📡 {t(language, 'thisLoansImpactTitle')}</Text>
                                <View style={[s.monitorBadge, { backgroundColor: MONITOR_STATUS_STYLE[monitor.status].color + '22' }]}>
                                    <Text style={[s.monitorBadgeText, { color: MONITOR_STATUS_STYLE[monitor.status].color }]}>{MONITOR_STATUS_STYLE[monitor.status].label}</Text>
                                </View>
                            </View>
                            <Text style={s.monitorSub}>{t(language, 'trackedSinceFunded')}</Text>

                            {monitor.signals.map(sig => (
                                <View key={sig.label} style={s.monitorSignalRow}>
                                    <View style={s.monitorSignalIconWrap}>
                                        <Icon name={sig.tripped ? 'alert-triangle' : 'check-circle'} size={14} color={sig.tripped ? Colors.expense : Colors.income} />
                                    </View>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.monitorSignalLabel}>{sig.label}</Text>
                                        <Text style={s.monitorSignalDetail}>{sig.detail}</Text>
                                    </View>
                                </View>
                            ))}

                            {monitor.readinessSinceFunding && (
                                <Text style={[s.monitorReadiness, { color: monitor.readinessSinceFunding.trend === 'improving' ? Colors.income : monitor.readinessSinceFunding.trend === 'declining' ? Colors.expense : Colors.textSecondary }]}>
                                    Readiness since funding: {monitor.readinessSinceFunding.fromScore} → {monitor.readinessSinceFunding.toScore} over {monitor.readinessSinceFunding.periodLabel}
                                </Text>
                            )}

                            {monitor.tactics.length > 0 && (
                                <View style={s.monitorTacticsBox}>
                                    {monitor.tactics.map((t, i) => <Text key={i} style={s.monitorTactic}>• {t}</Text>)}
                                </View>
                            )}

                            <View style={s.shareDivider} />

                            {!loan.lenderOrgId ? (
                                <TouchableOpacity style={s.linkLenderRow} onPress={() => onLinkLender(loan.id)} activeOpacity={0.7}>
                                    <Icon name="link" size={14} color={Colors.primary} />
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.linkLenderLabel}>Link to {loan.lenderName || 'this lender'} on Quad360</Text>
                                        <Text style={s.marketplaceToggleHint}>
                                            If {loan.lenderName || 'this lender'} is registered on Quad360, linking lets you share this status with them on an ongoing basis — not just a one-time export.
                                        </Text>
                                    </View>
                                </TouchableOpacity>
                            ) : (
                                <TouchableOpacity style={s.shareToggleRow} onPress={toggleShareConsent} activeOpacity={0.7}>
                                    <View style={[s.checkbox, loan.shareWithLenderConsent && s.checkboxChecked]}>
                                        {loan.shareWithLenderConsent && <Icon name="check-circle" size={13} color="#fff" />}
                                    </View>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.marketplaceToggleLabel}>Keep {loan.lenderName || 'this lender'} updated on this loan's status</Text>
                                        <Text style={s.marketplaceToggleHint}>
                                            Only the status above (Healthy/Watch/At Risk), the trend, and which signals are flagged — never transaction data, exact figures, or account details. Updates automatically as your numbers change, renewing the share for another 90 days each time. Revocable any time.
                                        </Text>
                                    </View>
                                </TouchableOpacity>
                            )}

                            {loan.lenderOrgId && loan.shareWithLenderConsent && (
                                <TouchableOpacity style={s.shareBtn} onPress={handleShareStatus} disabled={sharing}>
                                    <Icon name="share-2" size={13} color={Colors.primary} />
                                    <Text style={s.shareBtnText}>{sharing ? t(language, 'preparingEllipsis') : t(language, 'exportStatusSummaryBtn')}</Text>
                                </TouchableOpacity>
                            )}
                        </View>
                    )}

                    <View style={s.actionRow}>
                        {loan.status === 'active' && (
                            <TouchableOpacity style={s.actionBtn} onPress={() => onAddPayment(loan.id)}>
                                <Text style={[s.actionBtnText, { color: Colors.income }]}>{t(language, 'recordPaymentBtn')}</Text>
                            </TouchableOpacity>
                        )}
                        <TouchableOpacity style={s.actionBtn} onPress={() => onEdit(loan)}>
                            <Text style={s.actionBtnText}>{t(language, 'edit')}</Text>
                        </TouchableOpacity>
                        {loan.status === 'active' && (
                            <TouchableOpacity style={s.actionBtn} onPress={() => onRestructure(loan)}>
                                <Text style={s.actionBtnText}>{t(language, 'restructureBtnLabel')}</Text>
                            </TouchableOpacity>
                        )}
                        {onDelete && (
                            <TouchableOpacity style={[s.actionBtn, { borderColor: Colors.expense }]} onPress={() => onDelete(loan.id)}>
                                <Text style={[s.actionBtnText, { color: Colors.expense }]}>{t(language, 'delete')}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                </View>
            )}

            <PinConfirmModal
                visible={pinConfirmVisible}
                title={t(language, 'confirmSharingLenderTitle')}
                message={`Enter your PIN to start sharing this loan's status with ${loan.lenderName || 'this lender'}.`}
                confirmLabel={t(language, 'shareStatusBtn')}
                onCancel={() => setPinConfirmVisible(false)}
                onConfirm={() => { setPinConfirmVisible(false); applyShareConsent(true); }}
            />
        </View>
    );
});

function SummaryCard({ label, value, color }: { label: string; value: string; color: string }) {
    return (
        <View style={s.summaryCard}>
            <Text style={s.summaryLabel}>{label}</Text>
            <Text style={[s.summaryValue, { color }]}>{value}</Text>
        </View>
    );
}

function Metric({ label, value, color }: { label: string; value: string; color?: string }) {
    return (
        <View style={{ flex: 1, alignItems: 'center' }}>
            <Text style={s.metricLabel}>{label}</Text>
            <Text style={[s.metricValue, color ? { color } : {}]}>{value}</Text>
        </View>
    );
}

function FieldLabel({ text }: { text: string }) {
    return <Text style={s.fieldLabel}>{text}</Text>;
}

// ── STYLES ────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg, paddingBottom: 100 },
    title: { fontSize: 22, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 14 },

    // Small icon + label row shared by status badges and section titles.
    badgeRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.xs,
    },

    // Tab Bar
    tabBar: {
        flexDirection: 'row',
        borderBottomWidth: 1,
        borderBottomColor: Colors.border,
        backgroundColor: Colors.surface,
    },
    tabButton: {
        flex: 1,
        paddingVertical: Spacing.md,
        paddingHorizontal: Spacing.lg,
        alignItems: 'center',
        justifyContent: 'center',
    },
    tabButtonActive: {
        borderBottomWidth: 3,
        borderBottomColor: Colors.primary,
    },
    tabButtonText: {
        fontSize: 12,
        fontWeight: '600',
        color: Colors.textMuted,
    },
    tabButtonTextActive: {
        color: Colors.primary,
        fontWeight: '700',
    },
    tabUnderline: {
        position: 'absolute',
        bottom: 0,
        height: 3,
        backgroundColor: Colors.primary,
    },

    summaryRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: 14 },
    strategyCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: 14, borderLeftWidth: 3, borderLeftColor: Colors.primary, ...Shadow.sm },
    strategyTitleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginBottom: 6 },
    strategyTitle: { fontSize: 13, fontWeight: '800', color: Colors.textPrimary },
    strategyRecommendation: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginBottom: 12 },
    strategyMethodRow: { flexDirection: 'row', gap: 10 },
    strategyMethod: { flex: 1, backgroundColor: Colors.bg, borderRadius: 10, padding: 10 },
    strategyMethodLabelRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginBottom: 6 },
    strategyMethodLabel: { fontSize: 11, fontWeight: '700', color: Colors.textPrimary },
    strategyOrderItem: { fontSize: 11, color: Colors.textSecondary, marginBottom: 3 },
    strategySaved: { fontSize: 11, fontWeight: '800', marginTop: 6 },

    leaseCheckIntro: { fontSize: 11.5, color: Colors.textSecondary, lineHeight: 16, marginBottom: 10 },
    leaseCheckRow: { backgroundColor: Colors.bg, borderRadius: 10, padding: 10, marginBottom: 8 },
    leaseCheckHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 },
    leaseCheckLender: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, flex: 1 },
    leaseCheckBadge: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 },
    leaseCheckBadgeText: { fontSize: 10.5, fontWeight: '800' },
    leaseCheckRationale: { fontSize: 11.5, color: Colors.textSecondary, lineHeight: 16 },

    dscrBigNum: { fontSize: 28, fontWeight: 'bold' },
    dscrStatusBadge: { fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
    dscrDetailRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6, borderTopWidth: 1, borderTopColor: Colors.border },
    dscrDetailLabel: { fontSize: 12.5, color: Colors.textSecondary },
    dscrDetailVal: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    dscrWhyBtn: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    dscrWhyBtnText: { fontSize: 11.5, fontWeight: '600', color: Colors.textMuted },
    dscrWhyBox: { backgroundColor: Colors.bg, borderRadius: Radius.md, padding: Spacing.md, marginTop: 8, gap: 2 },
    dscrWhyLabel: { fontSize: 10, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.3, marginTop: 8 },
    dscrWhyText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },
    dscrWhyBullet: { fontSize: 11, color: Colors.textMuted, lineHeight: 16, marginTop: 2 },

    shockChip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 16, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bg },
    shockChipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    shockChipText: { fontSize: 12.5, color: Colors.textSecondary, fontWeight: '600' },
    shockChipTextActive: { color: '#fff' },
    shockInput: { backgroundColor: Colors.bg, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, padding: 12, color: Colors.textPrimary, marginBottom: 10, fontSize: 13 },

    summaryCard: { flex: 1, backgroundColor: Colors.surface, borderRadius: 10, padding: Spacing.md, alignItems: 'center', borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    summaryLabel: { fontSize: 10, color: Colors.textMuted, marginBottom: 3, textAlign: 'center' },
    summaryValue: { fontSize: 14, fontWeight: '700' },

    alertBanner: { backgroundColor: 'rgba(239,68,68,0.12)', borderWidth: 1, borderColor: Colors.expense, borderRadius: 10, padding: Spacing.md, marginBottom: Spacing.md, ...Shadow.sm },
    alertTextRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm },
    alertText: { color: Colors.expense, fontWeight: '600', fontSize: 13, textAlign: 'center' },

    detectedAlert: { backgroundColor: Colors.primary + '12', borderWidth: 1, borderColor: Colors.primary, borderRadius: 10, padding: Spacing.md, marginBottom: Spacing.md, ...Shadow.sm },
    unlinkedRow: { flexDirection: 'row', alignItems: 'center', paddingTop: Spacing.sm, marginTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.primary + '30', gap: Spacing.sm },
    unlinkedName: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary },
    unlinkedMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    unlinkedAdd: { fontSize: 11.5, color: Colors.primary, fontWeight: '700' },
    loanPickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginTop: Spacing.xs },
    loanPickChip: { backgroundColor: Colors.primary + '18', borderWidth: 1, borderColor: Colors.primary, borderRadius: 8, paddingVertical: 4, paddingHorizontal: 8 },
    loanPickChipText: { fontSize: 11, fontWeight: '700', color: Colors.primary },

    emptyState: { alignItems: 'center', paddingTop: 60 },
    emptyIcon: { marginBottom: Spacing.md },
    emptyTitle: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary, marginBottom: 6 },
    emptySub: { fontSize: 13, color: Colors.textMuted, textAlign: 'center', lineHeight: 20, paddingHorizontal: 20, marginBottom: 20 },
    emptyAddBtn: { backgroundColor: Colors.primary, borderRadius: 10, paddingHorizontal: 28, paddingVertical: Spacing.md },
    emptyAddBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },

    card: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 10 },
    lenderName: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary },
    loanPurpose: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    statusBadge: { fontSize: 11, fontWeight: '600', marginBottom: 2 },
    balanceText: { fontSize: 16, fontWeight: '800', color: Colors.expense },

    progressBg: { height: 6, backgroundColor: Colors.border, borderRadius: 3, marginBottom: Spacing.xs },
    progressFill: { height: 6, borderRadius: 3 },
    progressLabel: { fontSize: 10, color: Colors.textMuted, marginBottom: 10 },

    metricsRow: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: 10 },
    feeLine: { fontSize: 10.5, color: Colors.textMuted, marginTop: 8, fontStyle: 'italic' },
    metricLabel: { fontSize: 9, color: Colors.textMuted, textAlign: 'center', marginBottom: 2 },
    metricValue: { fontSize: 11, fontWeight: '700', color: Colors.textPrimary, textAlign: 'center' },

    expanded: { borderTopWidth: 1, borderTopColor: Colors.border, marginTop: 10, paddingTop: 10 },
    nextDueRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10 },
    nextDueLabel: { fontSize: 12, color: Colors.textMuted },

    securityBox: { backgroundColor: Colors.surface, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, padding: 10, marginBottom: 10 },
    securityBoxTitle: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4 },
    securityBoxLine: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginTop: 2 },
    securityBoxLabel: { fontWeight: '700', color: Colors.textPrimary },
    nextDueDate: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary },

    paymentHistory: { backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: 10, marginBottom: 10 },
    paymentHistoryTitle: { fontSize: 11, fontWeight: '700', color: Colors.textSecondary, marginBottom: Spacing.sm, textTransform: 'uppercase', letterSpacing: 0.5 },
    paymentRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
    paymentDate: { fontSize: 11, color: Colors.textMuted, width: 85 },
    paymentNote: { flex: 1, fontSize: 11, color: Colors.textSecondary },
    paymentAmt: { fontSize: 12, fontWeight: '700' },
    paymentBreakdown: { fontSize: 9.5, color: Colors.textMuted, marginTop: 1 },
    morePayments: { fontSize: 10, color: Colors.textMuted, textAlign: 'center', marginTop: 2 },

    actionRow: { flexDirection: 'row', gap: Spacing.sm },
    actionBtn: { flex: 1, paddingVertical: 7, borderRadius: 6, borderWidth: 1, borderColor: Colors.border, alignItems: 'center' },
    actionBtnText: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary },

    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
    sheet: { backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.xl, maxHeight: '92%', ...Shadow.md },
    sheetWide: { maxWidth: 640, width: '100%', alignSelf: 'center' },
    modalTitle: { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: Spacing.lg },

    fieldLabel: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginBottom: 5, marginTop: 10 },
    marketplaceToggleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 14, backgroundColor: Colors.bg, borderRadius: 10, padding: 12 },
    checkbox: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: Colors.border, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
    checkboxChecked: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    marketplaceToggleLabel: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    marketplaceToggleHint: { fontSize: 11, color: Colors.textMuted, marginTop: 3, lineHeight: 15 },

    monitorBox: { backgroundColor: Colors.bg, borderRadius: 10, padding: 12, marginTop: 12, marginBottom: 4 },
    monitorHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
    monitorTitle: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    monitorBadge: { borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
    monitorBadgeText: { fontSize: 10.5, fontWeight: '700' },
    monitorSub: { fontSize: 10.5, color: Colors.textMuted, fontStyle: 'italic', marginBottom: 8, lineHeight: 14 },
    monitorSignalRow: { flexDirection: 'row', marginBottom: 7 },
    monitorSignalIconWrap: { width: 18, alignItems: 'center', marginTop: 1 },
    monitorSignalLabel: { fontSize: 12, fontWeight: '600', color: Colors.textPrimary },
    monitorSignalDetail: { fontSize: 11, color: Colors.textSecondary, marginTop: 1, lineHeight: 15 },
    monitorReadiness: { fontSize: 11.5, fontWeight: '600', marginTop: 2, marginBottom: 6 },
    monitorTacticsBox: { backgroundColor: Colors.surface, borderRadius: 8, padding: 9, marginTop: 4 },
    monitorTactic: { fontSize: 11, color: Colors.textSecondary, lineHeight: 16, marginBottom: 3 },
    shareDivider: { height: 1, backgroundColor: Colors.border, marginTop: 12, marginBottom: 10 },
    shareToggleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
    linkLenderRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
    linkLenderLabel: { fontSize: 13, fontWeight: '600', color: Colors.primary },
    linkModalHint: { fontSize: 12, color: Colors.textMuted, lineHeight: 17, marginBottom: 12 },
    linkModalEmpty: { fontSize: 12.5, color: Colors.textMuted, textAlign: 'center', paddingVertical: 20 },
    directoryRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: Colors.border },
    directoryName: { fontSize: 13.5, fontWeight: '600', color: Colors.textPrimary },
    directoryType: { fontSize: 11, color: Colors.textMuted, marginTop: 2, textTransform: 'capitalize' },
    shareBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 10, borderWidth: 1, borderColor: Colors.primary, borderRadius: 8, paddingVertical: 9 },
    shareBtnText: { fontSize: 12, fontWeight: '700', color: Colors.primary },
    input: {
        backgroundColor: Colors.bg, borderColor: Colors.border, borderWidth: 1,
        borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 10,
        color: Colors.textPrimary, fontSize: 14,
    },

    previewBox: { backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: Spacing.md, marginTop: Spacing.md, borderWidth: 1, borderColor: Colors.primary + '44' },
    previewTitle: { fontSize: 12, fontWeight: '700', color: Colors.primary, marginBottom: 6 },
    previewLine: { fontSize: 12, color: Colors.textSecondary, marginBottom: 3 },
    previewVal: { fontWeight: '700', color: Colors.textPrimary },
    impactDivider: { height: 1, backgroundColor: Colors.border, marginVertical: 10 },
    verdictBox: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, borderRadius: Radius.sm, borderWidth: 1, padding: 10, marginTop: 10 },
    verdictText: { flex: 1, fontSize: 11, fontWeight: '600', lineHeight: 16 },

    tenorNote: { borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.surface, padding: 10, marginBottom: 8 },
    tenorNoteWarn: { borderColor: Colors.warning + '88', backgroundColor: Colors.warning + '14' },
    tenorNoteLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 3 },
    tenorNoteLabel: { fontSize: 11.5, fontWeight: '700', color: Colors.textPrimary },
    tenorNoteText: { fontSize: 11.5, color: Colors.textSecondary, lineHeight: 16 },
    fixBtn: { alignSelf: 'flex-start', marginTop: 8, paddingVertical: 6, paddingHorizontal: 12, borderRadius: Radius.pill, backgroundColor: Colors.primary + '18', borderWidth: 1, borderColor: Colors.primary },
    fixBtnText: { fontSize: 11.5, fontWeight: '700', color: Colors.primary },

    btnRow: { flexDirection: 'row', gap: 10, marginTop: Spacing.xxl, marginBottom: 10 },
    btn: { flex: 1, backgroundColor: Colors.primary, paddingVertical: 13, borderRadius: Radius.sm, alignItems: 'center' },
    btnSec: { backgroundColor: 'transparent', borderWidth: 1, borderColor: Colors.border },
    btnText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
    btnSecText: { color: Colors.textSecondary, fontWeight: '600', fontSize: 14 },

    fab: {
        position: 'absolute', right: 20, bottom: 80,
        width: 54, height: 54, borderRadius: Radius.pill,
        backgroundColor: Colors.primary, alignItems: 'center', justifyContent: 'center',
        ...Shadow.md,
    },
    fabText: { fontSize: 28, color: '#fff', lineHeight: 32 },

    featureCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg, marginBottom: 14, flexDirection: 'row', alignItems: 'center', gap: Spacing.md, borderWidth: 1, borderColor: Colors.primary + '40', ...Shadow.sm },
    featureIcon: { fontSize: 28 },
    featureContent: { flex: 1 },
    featureTitle: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginBottom: 2 },
    featureDesc: { fontSize: 12, color: Colors.textMuted },
    featureArrow: { fontSize: 16, color: Colors.primary, fontWeight: 'bold' },
});
