import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
    ScrollView, View, Text, TouchableOpacity,
    StyleSheet, TextInput, Modal, Platform, useWindowDimensions,
    Animated, Easing,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Icon from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import { StaffMember, PayrollItem } from '../types';
import NextStepLink from '../components/NextStepLink';
import ProfitCashImpactCard from '../components/ProfitCashImpactCard';
import { computeProfitCashImpact } from '../utils/impactChain';
import PayrollProviderCard from '../components/PayrollProviderCard';
import { showAlert, confirmAction } from '../utils/webAlert';
import { getPayrollReminderStatus } from '../utils/payrollReminders';
import { computePayrollActivitySummary, describePayrollActivity, computeUnlinkedPayrollTransactions } from '../utils/payrollActivity';
import { localDateStr } from '../utils/localDate';
import { monthlySalaryCost } from '../utils/structuralSnapshot';
import { canDeleteRecords } from '../utils/rolePermissions';
import { t, TranslationKey } from '../utils/i18n';

type Tab = 'staff' | 'run' | 'history';

const SALARY_TYPE_META: Record<'monthly' | 'weekly' | 'daily', TranslationKey> = {
    monthly: 'monthlyFreqLabel', weekly: 'weeklyFreqLabel', daily: 'dailyFreqLabel',
};
const STAFF_STATUS_META: Record<'active' | 'inactive', TranslationKey> = {
    active: 'activeStatusLabel', inactive: 'inactiveStatusLabel',
};

// Accepts only a real "YYYY-MM" period -- commitPayrollRun
// (OptimizedContexts.tsx) splits this on '-' and feeds both halves
// straight into `new Date(py, pm, 0)` with no validation of its own, so
// anything that doesn't parse as two numbers (an empty field, stray text,
// a half-deleted value) silently produces an Invalid Date, which
// localDateStr then renders as the literal string "NaN-NaN-NaN" -- a
// payroll expense transaction permanently dated "NaN-NaN-NaN" poisons
// every downstream date-based calculation that reads it (cash runway,
// cashflow charts, reconciliation).
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// A deduction rate above 100% (a typo -- 150 meant as 15.0, say) makes
// netSalary negative; that negative figure becomes the amount of a stored
// expense Transaction in runPayroll (OptimizedContexts.tsx), which every
// downstream cash-balance/profit/runway calculation then silently reads as
// a NEGATIVE expense -- inflating reported profit and cash balance instead
// of erroring. Only a floor was ever enforced; this adds the missing
// ceiling everywhere a typed rate becomes a fraction.
const clampDeductionRate = (pct: number): number => Math.min(100, Math.max(0, pct));

const EMPTY_STAFF: Omit<StaffMember, 'id' | 'createdAt'> = {
    name: '', role: '', salary: 0, salaryType: 'monthly',
    startDate: localDateStr(),
    status: 'active', email: '', phone: '', bankName: '', accountNumber: '',
};

export default function PayrollScreen() {
    const { staff, addStaff, updateStaff, deleteStaff, payrollRuns, runPayroll, deletePayrollRun, settings, updateSettings, setCurrentScreen, finance, transactions, locations, userRole, language } = useApp() as ReturnType<typeof useApp>;
    // Deleting a staff member or a payroll run is a record-destroying
    // action, same tier as deleting a transaction/inventory item/bill --
    // not currently reachable by staff/external_accountant/viewer since
    // 'payroll' isn't in any of their screen allowlists, but gated here too
    // for defense in depth and parity with those screens.
    const canDelete = canDeleteRecords(userRole);
    const applyingPayrollRef = useRef(false);

    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. presentationStyle="pageSheet"
    // has no effect on web, so this still needs the constraint applied.
    const { width: windowWidth } = useWindowDimensions();
    const constrainModalWidth = Platform.OS === 'web' && windowWidth >= 720;

    const [tab, setTab] = useState<Tab>('staff');
    const [staffModal, setStaffModal] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [form, setForm] = useState(EMPTY_STAFF);
    const [deductRate, setDeductRate] = useState('5');
    const [runPeriod, setRunPeriod] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    });

    const sym = settings.currency || '₦';
    const fmt = (n: number) => `${sym}${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

    const activeStaff = useMemo(() => staff.filter(s => s.status === 'active'), [staff]);
    const payrollStatus = useMemo(() => getPayrollReminderStatus(staff, payrollRuns), [staff, payrollRuns]);

    // Behavioral signal read straight from recorded/imported bank
    // transactions tagged "Payroll" -- when and roughly how much the
    // business actually pays staff, independent of whether a formal Run
    // Payroll was ever done in-app. Deliberately not a fabricated
    // per-staff PayrollRun (a lump bank line has no real per-staff split).
    const payrollActivity = useMemo(() => computePayrollActivitySummary(transactions), [transactions]);
    const payrollActivityDescription = useMemo(() => describePayrollActivity(payrollActivity, sym), [payrollActivity, sym]);

    // A "Payroll"-tagged transaction (import or manual entry) that no run
    // has claimed yet -- see computeUnlinkedPayrollTransactions. Applying
    // one uses the *current* active staff list to build the run's real
    // items (never invented from the bank line), then links the run to
    // this existing transaction instead of creating a duplicate expense.
    const unlinkedPayroll = useMemo(() => computeUnlinkedPayrollTransactions(transactions, payrollRuns), [transactions, payrollRuns]);
    const applyPayrollTransaction = (transactionId: string, period: string) => {
        if (applyingPayrollRef.current) return;
        if (activeStaff.length === 0) { showAlert(t(language, 'noActiveStaffAlertTitle'), 'Add staff before linking this payment to a payroll run.'); return; }
        if (!PERIOD_RE.test(period)) { showAlert(t(language, 'invalidPeriodAlertTitle'), 'Enter the payroll period as YYYY-MM.'); return; }
        if (payrollRuns.some(r => r.period === period)) { showAlert(t(language, 'alreadyRunAlertTitle'), `Payroll for ${period} already exists.`); return; }
        applyingPayrollRef.current = true;
        try {
            const clampedRate = clampDeductionRate(parseFloat(deductRate) || 0);
            const rate = clampedRate / 100;
            const items: PayrollItem[] = activeStaff.map(m => {
                const gross = monthlySalaryCost(m);
                const deductions = gross * rate;
                return { staffId: m.id, staffName: m.name, grossSalary: gross, deductions, netSalary: gross - deductions };
            });
            runPayroll(period, items, clampedRate, transactionId);
        } finally {
            applyingPayrollRef.current = false;
        }
    };
    const totalMonthlyPayroll = useMemo(() =>
        activeStaff.reduce((s, m) => s + monthlySalaryCost(m), 0),
        [activeStaff]
    );

    const monthlyPayrollAnim = useRef(new Animated.Value(0)).current;
    const [animatedMonthlyPayroll, setAnimatedMonthlyPayroll] = useState(0);
    useEffect(() => {
        const id = monthlyPayrollAnim.addListener(({ value }) => setAnimatedMonthlyPayroll(value));
        Animated.timing(monthlyPayrollAnim, { toValue: totalMonthlyPayroll, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => monthlyPayrollAnim.removeListener(id);
    }, [totalMonthlyPayroll]);

    // Net payroll for the Run tab's live preview -- hoisted out of the JSX so
    // its own count-up animation (below) can react to it via useEffect;
    // recalculates whenever staff, salaries, or the typed deduction rate change.
    const totalNetPreview = useMemo(() => activeStaff.reduce((s, m) => {
        const g = monthlySalaryCost(m);
        return s + g * (1 - (clampDeductionRate(parseFloat(deductRate) || 0) / 100));
    }, 0), [activeStaff, deductRate]);

    const netPreviewAnim = useRef(new Animated.Value(0)).current;
    const [animatedNetPreview, setAnimatedNetPreview] = useState(0);
    useEffect(() => {
        const id = netPreviewAnim.addListener(({ value }) => setAnimatedNetPreview(value));
        Animated.timing(netPreviewAnim, { toValue: totalNetPreview, duration: 500, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => netPreviewAnim.removeListener(id);
    }, [totalNetPreview]);

    const openAdd = () => { setForm(EMPTY_STAFF); setEditingId(null); setStaffModal(true); };
    const openEdit = (s: StaffMember) => {
        setForm({ name: s.name, role: s.role, salary: s.salary, salaryType: s.salaryType, startDate: s.startDate, status: s.status, email: s.email || '', phone: s.phone || '', bankName: s.bankName || '', accountNumber: s.accountNumber || '', assignedLocationId: s.assignedLocationId });
        setEditingId(s.id); setStaffModal(true);
    };
    const saveStaff = () => {
        if (!form.name.trim()) { showAlert(t(language, 'nameRequiredAlertTitle')); return; }
        if (!form.salary || form.salary <= 0) { showAlert(t(language, 'validSalaryRequiredAlertTitle')); return; }
        if (editingId) updateStaff(editingId, form);
        else addStaff(form);
        setStaffModal(false);
    };
    const confirmDelete = (id: string, name: string) => {
        if (!canDelete) { showAlert(t(language, 'notAllowedAlertTitle'), 'Removing a staff member is not available for this role.'); return; }
        confirmAction(t(language, 'removeStaffConfirmTitle'), `Remove ${name}?`, t(language, 'removeLabel'), () => deleteStaff(id));
    };

    const doRunPayroll = () => {
        if (activeStaff.length === 0) { showAlert(t(language, 'noActiveStaffAlertTitle')); return; }
        if (!PERIOD_RE.test(runPeriod)) { showAlert(t(language, 'invalidPeriodAlertTitle'), 'Enter the payroll period as YYYY-MM.'); return; }
        const existing = payrollRuns.find(r => r.period === runPeriod);
        if (existing) { showAlert(t(language, 'alreadyRunAlertTitle'), `Payroll for ${runPeriod} already exists.`); return; }
        const clampedRate = clampDeductionRate(parseFloat(deductRate) || 0);
        const rate = clampedRate / 100;
        const items: PayrollItem[] = activeStaff.map(m => {
            const gross = monthlySalaryCost(m);
            const deductions = gross * rate;
            return { staffId: m.id, staffName: m.name, grossSalary: gross, deductions, netSalary: gross - deductions };
        });
        confirmAction(
            t(language, 'payrollRunTabLabel'),
            `Pay ${activeStaff.length} staff for ${runPeriod}?\nTotal Net: ${fmt(items.reduce((s, i) => s + i.netSalary, 0))}`,
            t(language, 'runAndRecordLabel'),
            () => { runPayroll(runPeriod, items, clampedRate); setTab('history'); },
        );
    };

    return (
        <SafeAreaView style={styles.safe}>
            <Header />

            {/* Tab bar */}
            <View style={styles.tabs}>
                {(['staff', 'run', 'history'] as Tab[]).map(tb => (
                    <TouchableOpacity key={tb} style={[styles.tab, tab === tb && styles.tabActive]} onPress={() => setTab(tb)} activeOpacity={0.75}>
                        <Text style={[styles.tabText, tab === tb && styles.tabTextActive]}>
                            {tb === 'staff' ? t(language, 'staffRole') : tb === 'run' ? t(language, 'payrollRunTabLabel') : t(language, 'historyTabLabel')}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>

            <PayrollProviderCard
                providerId={settings.payrollProviderId || 'manual'}
                onChangeProvider={id => updateSettings({ payrollProviderId: id })}
                autoRunEnabled={!!settings.payrollAutoRunEnabled}
                autoRunRate={settings.payrollAutoRunDeductionRate != null ? String(settings.payrollAutoRunDeductionRate) : ''}
                onChangeAutoRunEnabled={v => updateSettings({ payrollAutoRunEnabled: v })}
                onChangeAutoRunRate={v => updateSettings({ payrollAutoRunDeductionRate: clampDeductionRate(parseFloat(v) || 0) })}
            />

            {payrollStatus.kind !== 'none' && (
                <TouchableOpacity
                    style={[styles.reminderBanner, payrollStatus.kind === 'overdue' && styles.reminderBannerOverdue]}
                    onPress={() => setTab('run')}
                    activeOpacity={0.8}
                >
                    <Icon name={payrollStatus.kind === 'overdue' ? 'alert-triangle' : 'alert-circle'} size={16} color={payrollStatus.kind === 'overdue' ? Colors.expense : Colors.warning} />
                    <Text style={styles.reminderBannerText}>
                        {payrollStatus.kind === 'overdue'
                            ? `No payroll run was recorded for ${payrollStatus.missedPeriod} — roughly ${fmt(totalMonthlyPayroll)} across ${activeStaff.length} active staff, based on today's payroll`
                            : `Payroll for ${payrollStatus.period} hasn't been run — ${payrollStatus.daysLeftInMonth} day${payrollStatus.daysLeftInMonth === 1 ? '' : 's'} left in the month (~${fmt(totalMonthlyPayroll)} due)`}
                    </Text>
                    <Text style={styles.reminderBannerCta}>{t(language, 'payrollRunArrowLabel')}</Text>
                </TouchableOpacity>
            )}

            <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>

                {/* ── Staff Tab ─────────────────────────────────────────── */}
                {tab === 'staff' && (
                    <>
                        <View style={styles.summaryRow}>
                            <View style={styles.summaryBox}>
                                <Text style={styles.summaryValue}>{staff.length}</Text>
                                <Text style={styles.summaryLabel}>{t(language, 'totalStaffLabel')}</Text>
                            </View>
                            <View style={styles.summaryBox}>
                                <Text style={styles.summaryValue}>{activeStaff.length}</Text>
                                <Text style={styles.summaryLabel}>{t(language, 'activeStatusLabel')}</Text>
                            </View>
                            <View style={styles.summaryBox}>
                                <Text style={[styles.summaryValue, { color: Colors.expense }]}>{fmt(Math.round(animatedMonthlyPayroll))}</Text>
                                <Text style={styles.summaryLabel}>{t(language, 'monthlyTotalLabel')}</Text>
                            </View>
                        </View>

                        <TouchableOpacity style={styles.addBtn} onPress={openAdd} activeOpacity={0.8}>
                            <Text style={styles.addBtnText}>+ {t(language, 'addStaffMemberLabel')}</Text>
                        </TouchableOpacity>

                        {staff.length === 0 && (
                            <View style={styles.empty}>
                                <View style={styles.emptyIconWrap}>
                                    <Icon name="users" size={34} color={Colors.textMuted} />
                                </View>
                                <Text style={styles.emptyText}>{t(language, 'noStaffAddedYetLabel')}</Text>
                                <Text style={styles.emptySubtext}>{t(language, 'addFirstTeamMemberHint')}</Text>
                            </View>
                        )}

                        {staff.map(s => {
                            const monthly = monthlySalaryCost(s);
                            return (
                                <View key={s.id} style={styles.staffCard}>
                                    <View style={styles.staffAvatar}>
                                        <Text style={styles.staffAvatarText}>{s.name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase()}</Text>
                                    </View>
                                    <View style={styles.staffInfo}>
                                        <Text style={styles.staffName}>{s.name}</Text>
                                        <Text style={styles.staffRole}>{s.role}</Text>
                                        <Text style={styles.staffSalary}>{fmt(monthly)}/mo · <Text style={{ color: s.status === 'active' ? Colors.income : Colors.textMuted }}>{s.status}</Text></Text>
                                    </View>
                                    <View style={styles.staffActions}>
                                        <TouchableOpacity onPress={() => openEdit(s)} style={styles.iconBtn} activeOpacity={0.7}>
                                            <Icon name="edit-2" size={15} color={Colors.textSecondary} />
                                        </TouchableOpacity>
                                        {canDelete && (
                                            <TouchableOpacity onPress={() => confirmDelete(s.id, s.name)} style={styles.iconBtn} activeOpacity={0.7}>
                                                <Icon name="trash-2" size={15} color={Colors.expense} />
                                            </TouchableOpacity>
                                        )}
                                    </View>
                                </View>
                            );
                        })}
                    </>
                )}

                {/* ── Run Payroll Tab ───────────────────────────────────── */}
                {tab === 'run' && (
                    <>
                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>{t(language, 'payrollPeriodCardTitle')}</Text>
                            <TextInput
                                style={styles.input}
                                value={runPeriod}
                                onChangeText={setRunPeriod}
                                placeholder="YYYY-MM"
                                placeholderTextColor={Colors.textMuted}
                            />
                        </View>
                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>{t(language, 'deductionRateCardTitle')}</Text>
                            <Text style={styles.cardSubtitle}>{t(language, 'deductionRateHintText')}</Text>
                            <TextInput
                                style={styles.input}
                                value={deductRate}
                                onChangeText={setDeductRate}
                                keyboardType="decimal-pad"
                                placeholder="e.g. 7.5"
                                placeholderTextColor={Colors.textMuted}
                            />
                        </View>

                        {/* Only the net amount is ever recorded as a
                            transaction when payroll actually runs (see
                            runPayroll in OptimizedContexts.tsx — deductions
                            are withheld, not paid out through this expense).
                            The impact preview below has to use the same net
                            figure as "Total Net Payroll" above it, or the two
                            cards state two different dollar amounts for the
                            same run — it used to use gross (totalMonthlyPayroll),
                            so at any deduction rate above 0% the preview
                            promised a bigger profit/cash hit than would
                            actually happen once the run was recorded. */}
                        {activeStaff.length > 0 && (
                            <View style={styles.card}>
                                <Text style={styles.cardTitle}>{t(language, 'previewCardTitle')}</Text>
                                {activeStaff.map(s => {
                                    const gross = monthlySalaryCost(s);
                                    const deductions = gross * (clampDeductionRate(parseFloat(deductRate) || 0) / 100);
                                    const net = gross - deductions;
                                    return (
                                        <View key={s.id} style={styles.previewRow}>
                                            <Text style={styles.previewName}>{s.name}</Text>
                                            <View style={styles.previewAmounts}>
                                                <Text style={styles.previewGross}>{fmt(gross)}</Text>
                                                <Text style={styles.previewDeduct}>-{fmt(deductions)}</Text>
                                                <Text style={styles.previewNet}>{fmt(net)}</Text>
                                            </View>
                                        </View>
                                    );
                                })}
                                <View style={styles.previewTotal}>
                                    <Text style={styles.previewTotalLabel}>{t(language, 'totalNetPayrollLabel')}</Text>
                                    <Text style={styles.previewTotalValue}>{fmt(Math.round(animatedNetPreview))}</Text>
                                </View>

                                <ProfitCashImpactCard
                                    impact={computeProfitCashImpact(finance?.profit ?? 0, finance?.cashBalance ?? 0, -totalNetPreview)}
                                    source="payroll"
                                    currency={sym}
                                    onSeeFullPicture={() => setCurrentScreen('scoreboard')}
                                />
                            </View>
                        )}

                        <TouchableOpacity style={[styles.runBtn, activeStaff.length === 0 && styles.runBtnDisabled]} onPress={doRunPayroll} activeOpacity={0.8} disabled={activeStaff.length === 0}>
                            <Text style={styles.runBtnText}>{t(language, 'runPayrollForLabel')} {runPeriod}</Text>
                        </TouchableOpacity>
                        {activeStaff.length === 0 && <Text style={styles.noStaffNote}>{t(language, 'addStaffFirstNote')}</Text>}
                    </>
                )}

                {/* ── History Tab ───────────────────────────────────────── */}
                {tab === 'history' && (
                    <>
                        {/* What the bank statement itself already shows about
                            payroll -- when and how much the business pays
                            staff -- independent of whether a formal Run
                            Payroll was ever done in-app. Not a per-staff
                            breakdown (a lump bank line can't tell us that),
                            just the real pattern. */}
                        <View style={styles.activityCard}>
                            <Text style={styles.activityTitle}>{t(language, 'payrollActivityTitle')}</Text>
                            {payrollActivity.available ? (
                                <>
                                    <Text style={styles.activityDescription}>{payrollActivityDescription}</Text>
                                    {payrollActivity.entries.slice(0, 5).map((entry, i) => (
                                        <View key={i} style={styles.activityRow}>
                                            <Text style={styles.activityDate}>{entry.date}</Text>
                                            <Text style={styles.activityDesc} numberOfLines={1}>{entry.description}</Text>
                                            <Text style={styles.activityAmount}>{fmt(entry.amount)}</Text>
                                        </View>
                                    ))}
                                    {payrollActivity.entries.length > 5 && (
                                        <Text style={styles.activityMore}>+{payrollActivity.entries.length - 5} {t(language, 'moreRecordedSuffixLabel')}</Text>
                                    )}
                                </>
                            ) : (
                                <Text style={styles.activityDescription}>{payrollActivity.reason}</Text>
                            )}
                        </View>

                        {/* A payroll payment already sitting in your
                            transactions with no run to show for it --
                            linking it uses your current staff list for the
                            real per-person breakdown, and attaches this
                            existing payment instead of recording a second,
                            duplicate expense. */}
                        {unlinkedPayroll.length > 0 && (
                            <View style={styles.activityCard}>
                                <Text style={styles.activityTitle}>
                                    {unlinkedPayroll.length} payroll payment{unlinkedPayroll.length > 1 ? 's' : ''} {unlinkedPayroll.length > 1 ? "aren't" : "isn't"} linked to a run yet
                                </Text>
                                {unlinkedPayroll.slice(0, 3).map(p => (
                                    <View key={p.transactionId} style={styles.activityRow}>
                                        <View style={{ flex: 1 }}>
                                            <Text style={styles.activityDesc} numberOfLines={1}>{p.description}</Text>
                                            <Text style={[styles.activityDate, { width: undefined }]}>{p.date} · {fmt(p.amount)}</Text>
                                        </View>
                                        <TouchableOpacity onPress={() => applyPayrollTransaction(p.transactionId, p.period)}>
                                            <Text style={styles.linkAction}>{t(language, 'runPayrollForLabel')} {p.period} →</Text>
                                        </TouchableOpacity>
                                    </View>
                                ))}
                            </View>
                        )}

                        {payrollRuns.length > 0 && (
                            <NextStepLink text={t(language, 'payrollCashForecastLinkText')} onPress={() => setCurrentScreen('cashflow')} />
                        )}
                        {payrollRuns.length === 0 && (
                            <View style={styles.empty}>
                                <View style={styles.emptyIconWrap}>
                                    <Icon name="clipboard" size={34} color={Colors.textMuted} />
                                </View>
                                <Text style={styles.emptyText}>{t(language, 'noPayrollRunsYetLabel')}</Text>
                                <Text style={styles.emptySubtext}>{t(language, 'runFirstPayrollHint')}</Text>
                            </View>
                        )}
                        {[...payrollRuns].sort((a, b) => b.period.localeCompare(a.period)).map(run => (
                            <View key={run.id} style={styles.runCard}>
                                <View style={styles.runCardHeader}>
                                    <View>
                                        <View style={styles.runPeriodRow}>
                                            <Text style={styles.runPeriod}>{run.period}</Text>
                                            {run.autoGenerated && (
                                                <View style={styles.autoBadge}>
                                                    <Icon name="zap" size={9} color={Colors.primary} />
                                                    <Text style={styles.autoBadgeText}>{t(language, 'autoBadgeLabel')}</Text>
                                                </View>
                                            )}
                                        </View>
                                        <Text style={styles.runDate}>{t(language, 'processedLabel')} {run.runDate.split('T')[0]}</Text>
                                    </View>
                                    <View style={styles.runRight}>
                                        <View style={[styles.runStatus, { backgroundColor: run.status === 'paid' ? Colors.income + '22' : Colors.warning + '22' }]}>
                                            <Text style={[styles.runStatusText, { color: run.status === 'paid' ? Colors.income : Colors.warning }]}>{run.status.toUpperCase()}</Text>
                                        </View>
                                        {canDelete && (
                                            <TouchableOpacity onPress={() => confirmAction(t(language, 'deleteRunConfirmTitle'), `Delete payroll run for ${run.period}?`, t(language, 'delete'), () => deletePayrollRun(run.id))} activeOpacity={0.7}>
                                                <Icon name="trash-2" size={15} color={Colors.expense} />
                                            </TouchableOpacity>
                                        )}
                                    </View>
                                </View>
                                <View style={styles.runStats}>
                                    <View style={styles.runStat}>
                                        <Text style={styles.runStatValue}>{run.items.length}</Text>
                                        <Text style={styles.runStatLabel}>{t(language, 'staffRole')}</Text>
                                    </View>
                                    <View style={styles.runStat}>
                                        <Text style={styles.runStatValue}>{fmt(run.totalGross)}</Text>
                                        <Text style={styles.runStatLabel}>{t(language, 'grossStatLabel')}</Text>
                                    </View>
                                    <View style={styles.runStat}>
                                        <Text style={[styles.runStatValue, { color: Colors.expense }]}>{fmt(run.totalNet)}</Text>
                                        <Text style={styles.runStatLabel}>{t(language, 'netPaidStatLabel')}</Text>
                                    </View>
                                </View>
                            </View>
                        ))}
                    </>
                )}

            </ScrollView>

            {/* ── Add / Edit Staff Modal ─────────────────────────────────── */}
            <Modal visible={staffModal} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setStaffModal(false)}>
                <SafeAreaView style={styles.modalSafe}>
                  <View style={[{ flex: 1, width: '100%' }, constrainModalWidth && styles.modalConstrainedColumn]}>
                    <View style={styles.modalHeader}>
                        <Text style={styles.modalTitle}>{editingId ? t(language, 'editStaffModalTitle') : t(language, 'addStaffModalTitle')}</Text>
                        <TouchableOpacity onPress={() => setStaffModal(false)} activeOpacity={0.7}>
                            <Text style={styles.modalClose}>✕</Text>
                        </TouchableOpacity>
                    </View>
                    <ScrollView style={styles.modalScroll} contentContainerStyle={{ padding: 20, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
                        {([
                            { label: t(language, 'fullNameFieldLabel'), key: 'name', placeholder: 'e.g. Ada Johnson' },
                            { label: t(language, 'jobTitleFieldLabel'), key: 'role', placeholder: 'e.g. Sales Manager' },
                            { label: t(language, 'email'), key: 'email', placeholder: 'ada@company.com' },
                            { label: t(language, 'phoneFieldLabel'), key: 'phone', placeholder: '+234 800 000 0000' },
                            { label: t(language, 'bankNameFieldLabel'), key: 'bankName', placeholder: 'e.g. GTBank' },
                            { label: t(language, 'accountNumberFieldLabel'), key: 'accountNumber', placeholder: '0123456789' },
                            { label: t(language, 'startDateLabel'), key: 'startDate', placeholder: 'YYYY-MM-DD' },
                        ] as { label: string; key: keyof typeof EMPTY_STAFF; placeholder: string }[]).map(f => (
                            <View key={f.key} style={{ marginBottom: 14 }}>
                                <Text style={styles.fieldLabel}>{f.label}</Text>
                                <TextInput
                                    style={styles.input}
                                    value={String(form[f.key] || '')}
                                    onChangeText={v => setForm(p => ({ ...p, [f.key]: v }))}
                                    placeholder={f.placeholder}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType={f.key === 'accountNumber' ? 'numeric' : 'default'}
                                />
                            </View>
                        ))}

                        <Text style={styles.fieldLabel}>{t(language, 'salaryAmountLabel')} ({sym}) *</Text>
                        <TextInput
                            style={styles.input}
                            value={form.salary ? String(form.salary) : ''}
                            onChangeText={v => setForm(p => ({ ...p, salary: parseFloat(v) || 0 }))}
                            placeholder="e.g. 150000"
                            placeholderTextColor={Colors.textMuted}
                            keyboardType="decimal-pad"
                        />

                        <Text style={[styles.fieldLabel, { marginTop: 14 }]}>{t(language, 'salaryTypeFieldLabel')}</Text>
                        <View style={styles.segmentRow}>
                            {(['monthly', 'weekly', 'daily'] as const).map(freq => (
                                <TouchableOpacity key={freq} style={[styles.segment, form.salaryType === freq && styles.segmentActive]} onPress={() => setForm(p => ({ ...p, salaryType: freq }))} activeOpacity={0.75}>
                                    <Text style={[styles.segmentText, form.salaryType === freq && styles.segmentTextActive]}>{t(language, SALARY_TYPE_META[freq])}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>

                        {/* A soft default only -- which Location the Header's
                            switcher opens to for this person, not a hard
                            restriction on what they can see or do. Shown once a
                            second location actually exists. */}
                        {locations.filter(l => l.isActive).length > 1 && (
                            <>
                                <Text style={[styles.fieldLabel, { marginTop: 14 }]}>{t(language, 'defaultLocationFieldLabel')}</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                                    <View style={styles.segmentRow}>
                                        {locations.filter(l => l.isActive).map(loc => (
                                            <TouchableOpacity
                                                key={loc.id}
                                                style={[styles.segment, form.assignedLocationId === loc.id && styles.segmentActive]}
                                                onPress={() => setForm(p => ({ ...p, assignedLocationId: p.assignedLocationId === loc.id ? undefined : loc.id }))}
                                                activeOpacity={0.75}
                                            >
                                                <Text style={[styles.segmentText, form.assignedLocationId === loc.id && styles.segmentTextActive]}>{loc.name}</Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                </ScrollView>
                            </>
                        )}

                        <Text style={[styles.fieldLabel, { marginTop: 14 }]}>{t(language, 'statusFieldLabel')}</Text>
                        <View style={styles.segmentRow}>
                            {(['active', 'inactive'] as const).map(s => (
                                <TouchableOpacity key={s} style={[styles.segment, form.status === s && styles.segmentActive]} onPress={() => setForm(p => ({ ...p, status: s }))} activeOpacity={0.75}>
                                    <Text style={[styles.segmentText, form.status === s && styles.segmentTextActive]}>{t(language, STAFF_STATUS_META[s])}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>

                        <TouchableOpacity style={[styles.runBtn, { marginTop: 24 }]} onPress={saveStaff} activeOpacity={0.8}>
                            <Text style={styles.runBtnText}>{editingId ? t(language, 'saveChanges') : t(language, 'addStaffMemberLabel')}</Text>
                        </TouchableOpacity>
                    </ScrollView>
                  </View>
                </SafeAreaView>
            </Modal>

            <FooterNav />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safe:    { flex: 1, backgroundColor: Colors.bg },
    scroll:  { flex: 1 },
    content: { padding: 16, paddingBottom: 24 },

    tabs: { flexDirection: 'row', backgroundColor: Colors.surface, borderBottomWidth: 1, borderBottomColor: Colors.border },
    tab:  { flex: 1, paddingVertical: 12, alignItems: 'center' },
    tabActive: { borderBottomWidth: 2, borderBottomColor: Colors.primary },
    tabText:   { fontSize: 13, color: Colors.textMuted, fontWeight: '600' },
    tabTextActive: { color: Colors.primary, fontWeight: '800' },

    summaryRow: { flexDirection: 'row', backgroundColor: Colors.surface, borderRadius: 16, borderWidth: 1, borderColor: Colors.border, marginBottom: 16, overflow: 'hidden', ...Shadow.sm },
    summaryBox: { flex: 1, alignItems: 'center', paddingVertical: 16 },
    summaryValue: { fontSize: 18, fontWeight: '800', color: Colors.textPrimary },
    summaryLabel: { fontSize: 11, color: Colors.textMuted, marginTop: 3 },

    addBtn: { backgroundColor: Colors.primary, borderRadius: 12, paddingVertical: 12, alignItems: 'center', marginBottom: 16 },
    addBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },

    empty: { alignItems: 'center', paddingVertical: 48 },
    emptyIconWrap: { width: 64, height: 64, borderRadius: Radius.pill, backgroundColor: Colors.surfaceVariant, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
    emptyText: { fontSize: 16, fontWeight: '700', color: Colors.textSecondary },
    emptySubtext: { fontSize: 13, color: Colors.textMuted, marginTop: 4 },

    staffCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: Colors.border, padding: 14, marginBottom: 10, gap: 12, ...Shadow.sm },
    staffAvatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: Colors.primary + '22', justifyContent: 'center', alignItems: 'center' },
    staffAvatarText: { fontSize: 14, fontWeight: '800', color: Colors.primary },
    staffInfo: { flex: 1 },
    staffName: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary },
    staffRole: { fontSize: 12, color: Colors.textMuted, marginTop: 2 },
    staffSalary: { fontSize: 12, color: Colors.textSecondary, marginTop: 3 },
    staffActions: { flexDirection: 'row', gap: 4 },
    iconBtn: { padding: 6 },
    iconBtnText: { fontSize: 16 },

    card: { backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: Colors.border, padding: 16, marginBottom: 14, ...Shadow.sm },
    cardTitle: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginBottom: 4 },
    cardSubtitle: { fontSize: 12, color: Colors.textMuted, marginBottom: 10 },
    input: { backgroundColor: Colors.bg, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary },

    previewRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderTopWidth: 1, borderTopColor: Colors.border },
    previewName: { flex: 1, fontSize: 13, color: Colors.textSecondary, fontWeight: '600' },
    previewAmounts: { flexDirection: 'row', gap: 10 },
    previewGross: { fontSize: 12, color: Colors.textMuted },
    previewDeduct: { fontSize: 12, color: Colors.expense },
    previewNet: { fontSize: 13, fontWeight: '700', color: Colors.income },
    previewTotal: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border, marginTop: 4 },
    previewTotalLabel: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    previewTotalValue: { fontSize: 15, fontWeight: '800', color: Colors.income },

    runBtn: { backgroundColor: Colors.primary, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
    runBtnDisabled: { backgroundColor: Colors.textMuted },
    runBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },
    noStaffNote: { textAlign: 'center', fontSize: 12, color: Colors.textMuted, marginTop: 8 },

    activityCard: { backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: Colors.border, padding: 16, marginBottom: 16, ...Shadow.sm },
    activityTitle: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary, marginBottom: 8 },
    activityDescription: { fontSize: 12.5, color: Colors.textSecondary, lineHeight: 18, marginBottom: 10 },
    activityRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, borderTopWidth: 1, borderTopColor: Colors.border, gap: 8 },
    activityDate: { fontSize: 11, color: Colors.textMuted, width: 78 },
    activityDesc: { fontSize: 12, color: Colors.textSecondary, flex: 1 },
    activityAmount: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary },
    activityMore: { fontSize: 11, color: Colors.textMuted, fontStyle: 'italic', marginTop: 6 },
    linkAction: { fontSize: 11.5, color: Colors.primary, fontWeight: '700' },

    runCard: { backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: Colors.border, padding: 16, marginBottom: 12, ...Shadow.sm },
    runCardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 },
    runPeriodRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    runPeriod: { fontSize: 16, fontWeight: '800', color: Colors.textPrimary },
    autoBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: Colors.primary + '15', borderRadius: Radius.pill, paddingHorizontal: 6, paddingVertical: 2 },
    autoBadgeText: { fontSize: 9, fontWeight: '800', color: Colors.primary },
    runDate: { fontSize: 12, color: Colors.textMuted, marginTop: 2 },
    runRight: { flexDirection: 'row', gap: 10, alignItems: 'center' },
    runStatus: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: Radius.pill },
    runStatusText: { fontSize: 11, fontWeight: '800' },
    runStats: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: 12 },
    runStat: { flex: 1, alignItems: 'center' },
    runStatValue: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary },
    runStatLabel: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },

    // Modal
    modalSafe: { flex: 1, backgroundColor: Colors.bg },
    // Matches App.tsx's centeredAppColumn width.
    modalConstrainedColumn: { maxWidth: 1040, alignSelf: 'center' },
    modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderBottomColor: Colors.border },
    modalTitle: { fontSize: 18, fontWeight: '800', color: Colors.textPrimary },
    modalClose: { fontSize: 18, color: Colors.textMuted, fontWeight: '700' },
    modalScroll: { flex: 1 },
    fieldLabel: { fontSize: 13, fontWeight: '600', color: Colors.textSecondary, marginBottom: 6 },

    segmentRow: { flexDirection: 'row', gap: 8 },
    segment: { flex: 1, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, alignItems: 'center', backgroundColor: Colors.surface },
    segmentActive: { borderColor: Colors.primary, backgroundColor: Colors.primary + '15' },
    segmentText: { fontSize: 13, color: Colors.textMuted, fontWeight: '600' },
    segmentTextActive: { color: Colors.primary, fontWeight: '800' },

    reminderBanner: {
        flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
        marginHorizontal: Spacing.lg, marginTop: Spacing.sm, padding: Spacing.md,
        borderRadius: Radius.md, borderWidth: 1,
        backgroundColor: 'rgba(245,158,11,0.1)', borderColor: Colors.warning,
        ...Shadow.sm,
    },
    reminderBannerOverdue: { backgroundColor: 'rgba(239,68,68,0.1)', borderColor: Colors.expense },
    reminderBannerText: { flex: 1, fontSize: 12.5, color: Colors.textPrimary, fontWeight: '600' },
    reminderBannerCta: { fontSize: 12.5, color: Colors.primary, fontWeight: '700' },
});
