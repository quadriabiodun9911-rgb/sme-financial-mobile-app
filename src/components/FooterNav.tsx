import React, { useState, useMemo } from 'react';
import {
    View, Text, TouchableOpacity, StyleSheet,
    Modal, ScrollView, Platform, useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Icon, { IconName } from './ui/Icon';
import { Screen, NavParams } from '../types';
import { isScreenAllowedForRole } from '../utils/rolePermissions';
import { accountDisplayName, isUsernameAccountEmail, ADVISORY_ROLES } from '../utils/storage';
import { t, TranslationKey } from '../utils/i18n';

// ─── Icon accent colours per section ────────────────────────────────────────
// A closed loop, not a flat list: Understand where you stand -> Anticipate
// what's coming -> Decide what to do -> Act & see Results -> which feeds
// back into Understand (a completed tactic's before/after health score is
// the next thing you'd check on the Scoreboard). Fund sits outside the
// loop deliberately -- raising capital isn't a stage everyone passes
// through each cycle, it's an on-demand tool you reach for when the loop
// says you need it. Every Screen id below is unchanged, so no route, deep
// link, or existing screen is touched by this reorg -- only grouping,
// order, and the copy that explains the order.
//
// Assets and Loans moved here from Fund. Both are record-keeping screens a
// business owner needs regardless of whether they're currently raising
// capital -- what you own and its condition (Assets), what you owe and
// its repayment status (Loans) -- exactly the same role Inventory already
// plays here, and exactly the same role Invoices plays as a persistent
// bottom tab. All four ALSO feed the lending math on Credit-Worthiness
// behind the scenes (asset book value + inventory value = the Collateral
// pillar of the Five C's; loan history drives the DSCR/Capacity pillar;
// unpaid invoices are counted as a receivable asset in the leverage
// ratios) -- but that's Credit reading their data, not a reason to file
// the data-entry screens themselves under a capital-raising label. Fund
// now holds only the two screens whose entire job IS assessing or
// pursuing capital: Credit-Worthiness (reads Assets/Loans/Inventory to
// show what a lender would see) and the Financing Marketplace.
//
// Within each stage, item ORDER encodes the sequence a business owner
// would actually work through, not alphabetical or arbitrary placement:
//  - Understand: overall score first; then cash (the most liquid, most
//    urgent resource); then the things you hold -- stock (Inventory) and
//    equipment/property (Assets); then what you owe against them (Loans);
//    then your biggest recurring fixed cost (Payroll); and last a hygiene
//    check (Reconciliation) that verifies the numbers behind everything
//    above are actually correct -- worth doing once you know what you're
//    checking, not before.
//  - Anticipate: you can't usefully forecast or plan growth without
//    first knowing what could go wrong (risk), so risk leads; forecast
//    (what's likely) comes next; growth (what's possible) last, since
//    it builds on both.
//  - Decide: Insights surfaces what actually needs a decision; Advisor
//    is the fastest way to ask about it; Analysis & Decisions is where
//    you dig into why, model open-ended what-if scenarios, and (its own
//    Decide tab, formerly a separate "Before You Decide" nav item --
//    folded in after a business owner reported that two adjacent nav
//    entries for "analysis" and "decide" read as the same thing split in
//    two) pressure-test one specific real decision against your numbers;
//    Goals sets the target that decision is aimed at; Budget turns that
//    target into a spending plan.
//  - Act & Results: one screen, two halves in a fixed order -- Action
//    Tracker shows what's worked before (Results) above the tactics you
//    can start or advance (Act), then links back to the Scoreboard so
//    a measured outcome closes the loop into Understand.
// Diagnosis sits before Understand, not inside it -- it's the same
// "always visible, top of screen" prominence this card had on the
// Business Advisor screen before it moved here, not one more item in the
// Understand list. Scoreboard (in Understand) is the at-a-glance score;
// Financial Assessment is the full write-up -- money leaks, performance,
// cash, financing readiness, SWOT, and the top 3 fixes -- one tap deeper.
// label/desc are TranslationKey references (resolved via t(language, ...) at
// render time), not literal display strings -- these arrays are module-level
// constants built before `language` is known, so translation must happen
// where they're rendered, not where they're declared.
//
// Presentational grouping below (render-time only, not a data change):
// Understand's four lowest-frequency record-keeping screens (Vendor Bills,
// Payroll, Reconciliation, General Ledger) collapse into one "Financial
// operations" row, expandable in place rather than always taking four full
// rows. Decide's five items pair into two rows the same way (Insights +
// Advisor; Analysis + Goals + Budget), and Decide/Act & Results/Fund share
// one "Decide · Act · Fund" header with a stage range (04-06) instead of
// three separate ones -- still three distinct stages underneath (this
// file's own loop/ordering reasoning above is unchanged), just one less
// visually competing header block in a sheet that was reading as a long
// settings list rather than a small set of destinations.
// Exported so GettingStartedScreen's feature tour can list the exact same
// items, in the exact same order, instead of hand-copying a second list
// that would silently drift out of sync with this one.
export const DIAGNOSIS_ITEMS: { label: TranslationKey; icon: IconName; screen: Screen; color: string; desc: TranslationKey }[] = [
    { label: 'navFinancialHealthScore', icon: 'clipboard', screen: 'financial-assessment', color: '#f43f5e', desc: 'navFinancialHealthScoreDesc' },
];

export const UNDERSTAND_ITEMS: { label: TranslationKey; icon: IconName; screen: Screen; color: string; desc: TranslationKey }[] = [
    // Scoreboard is already a persistent bottom tab -- listing it again
    // here was the exact "same destination, two places in the nav" problem
    // the rest of this app's nav has been cleaned up to avoid.
    { label: 'navCashFlow',       icon: 'droplet',       screen: 'cashflow',       color: '#3b82f6', desc: 'navCashFlowDesc' },
    { label: 'navInventory',      icon: 'package',       screen: 'inventory',      color: '#f59e0b', desc: 'navInventoryDesc' },
    { label: 'navMarginWatch',    icon: 'shield',        screen: 'margin-watch',   color: '#fb7185', desc: 'navMarginWatchDesc' },
    { label: 'navBusinessResilience', icon: 'activity',  screen: 'business-resilience', color: '#14b8a6', desc: 'navBusinessResilienceDesc' },
    { label: 'assets',            icon: 'briefcase',     screen: 'assets',         color: '#0ea5e9', desc: 'navAssetsDesc' },
    { label: 'navLoans',          icon: 'percent',       screen: 'loans',          color: '#f97316', desc: 'navLoansDesc' },
    { label: 'navVendorBills',    icon: 'inbox',         screen: 'bills',          color: '#c026d3', desc: 'navVendorBillsDesc' },
    { label: 'navPayroll',        icon: 'users',         screen: 'payroll',        color: '#10b981', desc: 'navPayrollDesc' },
    { label: 'navReconciliation', icon: 'link-2',        screen: 'reconciliation', color: '#8b5cf6', desc: 'navReconciliationDesc' },
    { label: 'navGeneralLedger',  icon: 'book-open',     screen: 'general-ledger', color: '#64748b', desc: 'navGeneralLedgerDesc' },
    { label: 'navProductionCycles', icon: 'repeat',      screen: 'production-cycles', color: '#ca8a04', desc: 'navProductionCyclesDesc' },
    { label: 'navPortfolio',      icon: 'layers',        screen: 'portfolio',      color: '#6366f1', desc: 'navPortfolioDesc' },
    { label: 'navAccountantWorkspace', icon: 'briefcase', screen: 'accountant-workspace', color: '#0891b2', desc: 'navAccountantWorkspaceDesc' },
];

export const ANTICIPATE_ITEMS: { label: TranslationKey; icon: IconName; screen: Screen; color: string; desc: TranslationKey }[] = [
    { label: 'navRisk',     icon: 'radio',          screen: 'risk-management', color: '#ef4444', desc: 'navRiskDesc' },
    { label: 'growth',      icon: 'trending-up',     screen: 'growth',   color: '#10b981', desc: 'growthDesc' },
];

export const DECIDE_ITEMS: { label: TranslationKey; icon: IconName; screen: Screen; color: string; desc: TranslationKey; params?: NavParams }[] = [
    { label: 'insights', icon: 'zap',             screen: 'insights', color: '#f59e0b', desc: 'navInsightsDesc' },
    // Was a 5-tab "Fractional CFO" screen (Pulse/Forecast/Finance/Quick
    // Wins/Q&A); all but Q&A turned out to duplicate content already shown
    // elsewhere (see CFOScreen.tsx's own doc comment for the full
    // breakdown) and were dropped or redistributed. No tab param needed
    // any more -- Q&A is the only thing this screen shows now.
    { label: 'navAdvisor',  icon: 'message-circle',  screen: 'cfo',      color: '#8b5cf6', desc: 'navAdvisorDesc' },
    { label: 'navProductivity', icon: 'activity', screen: 'productivity', color: '#0ea5e9', desc: 'navProductivityDesc' },
    { label: 'navAnalysisDecisions', icon: 'pie-chart', screen: 'analysis', color: '#14b8a6', desc: 'navAnalysisDecisionsDesc' },
    { label: 'goals',    icon: 'target',          screen: 'goals',    color: '#ef4444', desc: 'navGoalsDesc' },
    { label: 'navBudget',   icon: 'dollar-sign',     screen: 'budget',   color: '#10b981', desc: 'navBudgetDesc' },
    { label: 'navFinancialSustainability', icon: 'shield', screen: 'financial-sustainability', color: '#0ea5e9', desc: 'navFinancialSustainabilityDesc' },
];

export const IMPROVE_ITEMS: { label: TranslationKey; icon: IconName; screen: Screen; color: string; desc: TranslationKey }[] = [
    { label: 'navActionTracker', icon: 'check-circle', screen: 'action-tracker', color: '#ef4444', desc: 'navActionTrackerDesc' },
];

export const FUND_ITEMS: { label: TranslationKey; icon: IconName; screen: Screen; color: string; desc: TranslationKey }[] = [
    // Listed before Credit (Financing Readiness) deliberately -- internal
    // financing first, external financing second. See
    // internalFundingAssessment.ts's own header comment for why.
    { label: 'navInternalFunding', icon: 'unlock',    screen: 'internal-funding',  color: '#22c55e', desc: 'navInternalFundingDesc' },
    { label: 'navCredit',      icon: 'credit-card',  screen: 'credit-worthiness', color: '#eab308', desc: 'navCreditDesc' },
];

// Deeper tools most businesses reach for occasionally, not every cycle --
// moved out of Anticipate/Fund's primary grid so the daily-use items there
// aren't competing for attention with a multi-year forecast or a sample-
// listing marketplace. Nothing here was removed or had its logic changed;
// this is purely where it sits in the nav.
export const ADVANCED_ITEMS: { label: TranslationKey; icon: IconName; screen: Screen; color: string }[] = [
    { label: 'navForecast',  icon: 'compass', screen: 'future-statements', color: '#a855f7' },
    { label: 'navFinancing', icon: 'search',  screen: 'financing-marketplace', color: '#14b8a6' },
];

const ACCOUNT_ITEMS: { label: TranslationKey; icon: IconName; screen: Screen; color: string; desc: TranslationKey; params?: NavParams }[] = [
    { label: 'settings', icon: 'settings', screen: 'settings', color: '#94a3b8', desc: 'navSettingsDesc' },
    // Used to open the exact same undifferentiated Settings screen as
    // "Settings" above -- now a real shortcut straight to Data & Backup.
    { label: 'navExportData', icon: 'download', screen: 'settings', color: '#10b981', desc: 'navExportDataDesc', params: { openDataBackup: true } },
];

// ─── Footer tabs ─────────────────────────────────────────────────────────────
const TABS: { label: TranslationKey; screen: Screen; icon: IconName }[] = [
    { label: 'tabHome',      screen: 'dashboard',        icon: 'home' },
    { label: 'tabScoreboard', screen: 'scoreboard', icon: 'award' },
    { label: 'tabTransactions', screen: 'transactions',   icon: 'list' },
    { label: 'invoices',  screen: 'invoices',          icon: 'file-text' },
    { label: 'reports',   screen: 'reports',           icon: 'bar-chart-2' },
];

export default function FooterNav() {
    const { currentScreen, setCurrentScreen, navigate, user, pendingSyncCount, transactions, goals, invoices, finance, userRole, canViewFinancials, settings, language, teamMemberships } = useApp();
    const [moreOpen, setMoreOpen] = useState(false);
    // Which grouped rows (Financial Operations, Insights & Advisor,
    // Analysis/Goals/Budget) are expanded in place -- local-only, resets
    // when the sheet closes, same as moreOpen itself.
    const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
    const toggleGroup = (key: string) => setOpenGroups(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
    });
    // Modal renders via a portal on web (react-native-web), completely
    // outside App.tsx's centeredAppColumn wrapper -- so unlike every
    // regular screen, this sheet was stretching full-bleed on desktop
    // instead of matching the rest of the app's width. Same threshold/
    // condition as App.tsx's own constrainWidth, applied locally since the
    // portal can't inherit it.
    const { width: windowWidth } = useWindowDimensions();
    const constrainMoreWidth = Platform.OS === 'web' && windowWidth >= 720;

    // Feature flags
    const enableReports = process.env.EXPO_PUBLIC_ENABLE_REPORTS !== 'false';
    const enableTeam = process.env.EXPO_PUBLIC_ENABLE_TEAM !== 'false';
    const enableFinancing = process.env.EXPO_PUBLIC_ENABLE_FINANCING !== 'false';

    const goTo = (screen: Screen, params?: NavParams) => {
        if (params) navigate(screen, params);
        else setCurrentScreen(screen);
        setMoreOpen(false);
    };

    const initials = useMemo(() =>
        (user?.businessName || 'Q')
            .split(' ')
            .map((w: string) => w[0])
            .join('')
            .toUpperCase()
            .slice(0, 2),
        [user?.businessName]
    );

    // Masking makes sense for a real email (partly hide it, keep the domain
    // recognizable); a username account has nothing worth masking -- show it
    // plainly via accountDisplayName instead of a masked synthetic address.
    const maskedEmail = user?.email
        ? (isUsernameAccountEmail(user.email) ? accountDisplayName(user.email) : user.email.replace(/(.{2}).+(@.+)/, '$1•••$2'))
        : '';

    // Quick stats — memoized to avoid recomputing on every render
    const totalTx     = transactions.length;
    const activeGoals = useMemo(() => goals.filter(g => g.status !== 'achieved').length, [goals]);
    const unpaidInv   = useMemo(() => invoices.filter(i => i.status === 'sent' || i.status === 'overdue').length, [invoices]);
    const profit      = finance?.profit ?? 0;

    // Filter tabs and menu items based on feature flags AND role — a staff
    // account only sees screens rolePermissions.ts allows it to open, so
    // the nav itself doesn't advertise destinations it'll immediately
    // bounce them out of via RestrictedAccessScreen.
    const visibleTabs = useMemo(() =>
        TABS.filter(tab => {
            if (tab.screen === 'reports' && !enableReports) return false;
            return isScreenAllowedForRole(tab.screen, userRole);
        }),
        [enableReports, userRole]
    );

    // A business that registered as pure "Service" (no "Product"/"Both")
    // has, by definition, no physical stock to hold -- Inventory is a
    // permanent dead end for it, not a screen that's merely empty today.
    // Gated on the explicit choice, not on inventory.length, so a service
    // business that hasn't logged any items yet doesn't lose the entry
    // point it would actually need the first time it does.
    const isServiceOnly = settings?.businessType === 'service';
    // Any 'owner' membership means this login owns a second (or third, ...)
    // business beyond its own primary one (see createBusiness() in
    // storage.ts and migration 040) -- Portfolio has nothing to combine
    // with just one business, so it's hidden rather than shown empty.
    const ownsMultipleBusinesses = teamMemberships.some(m => m.role === 'owner');
    // Any active membership in an advisory (not operational-only) role means
    // this login has at least one client business to show in the Accountant
    // Workspace -- hidden rather than shown empty for everyone else, same
    // reasoning as ownsMultipleBusinesses/Portfolio above.
    const hasAdvisoryClients = teamMemberships.some(m => ADVISORY_ROLES.includes(m.role));
    // Checkout/POS has no other entry point anywhere in the app's nav --
    // not a bottom tab, not a feature card, nowhere in this very menu --
    // the ONLY way in was TransactionsScreen's own "New Sale" button, which
    // a user has no reason to expect holds the POS screen at all. Shown
    // with Diagnosis-level prominence (right at the top, before even
    // Diagnosis) because for a retail/service business this is the single
    // highest-frequency action in the whole app, not a once-in-a-while
    // destination like everything below it.
    const showCheckoutQuickAction = isScreenAllowedForRole('checkout', userRole);
    const visibleDiagnosis = useMemo(() => DIAGNOSIS_ITEMS.filter(i => isScreenAllowedForRole(i.screen, userRole)), [userRole]);
    const visibleUnderstand = useMemo(
        () => UNDERSTAND_ITEMS.filter(i =>
            isScreenAllowedForRole(i.screen, userRole)
            && !(isServiceOnly && i.screen === 'inventory')
            && !(i.screen === 'portfolio' && !ownsMultipleBusinesses)
            && !(i.screen === 'accountant-workspace' && !hasAdvisoryClients)
        ),
        [userRole, isServiceOnly, ownsMultipleBusinesses, hasAdvisoryClients],
    );
    const visibleAnticipate = useMemo(() => ANTICIPATE_ITEMS.filter(i => isScreenAllowedForRole(i.screen, userRole)), [userRole]);
    const visibleDecide = useMemo(() => DECIDE_ITEMS.filter(i => isScreenAllowedForRole(i.screen, userRole)), [userRole]);

    // Understand splits into the six primary feature-card items and the
    // four lower-frequency ones folded into the "Financial operations" row.
    const OPERATIONS_SCREENS: Screen[] = ['bills', 'payroll', 'reconciliation', 'general-ledger'];
    const visibleUnderstandGrid = useMemo(() => visibleUnderstand.filter(i => !OPERATIONS_SCREENS.includes(i.screen)), [visibleUnderstand]);
    const visibleUnderstandOps  = useMemo(() => visibleUnderstand.filter(i => OPERATIONS_SCREENS.includes(i.screen)), [visibleUnderstand]);

    // Decide's six items pair into two rows -- Insights+Advisor both answer
    // "what needs attention," Analysis/Goals/Budget/Productivity are the
    // four "decide and plan" tools.
    const visibleDecideAdvisorGroup = useMemo(() => visibleDecide.filter(i => i.screen === 'insights' || i.screen === 'cfo'), [visibleDecide]);
    const visibleDecideAnalysisGroup = useMemo(() => visibleDecide.filter(i => i.screen === 'analysis' || i.screen === 'goals' || i.screen === 'budget' || i.screen === 'productivity' || i.screen === 'financial-sustainability'), [visibleDecide]);
    const visibleImprove = useMemo(() => IMPROVE_ITEMS.filter(i => isScreenAllowedForRole(i.screen, userRole)), [userRole]);
    const visibleFund = useMemo(() => FUND_ITEMS.filter(i => isScreenAllowedForRole(i.screen, userRole)), [userRole]);
    const visibleAdvanced = useMemo(() => ADVANCED_ITEMS.filter(i => isScreenAllowedForRole(i.screen, userRole)), [userRole]);

    const visibleAccount = useMemo(() =>
        ACCOUNT_ITEMS.filter(item => isScreenAllowedForRole(item.screen, userRole)),
        [userRole]
    );

    // A 2-column grid of bordered feature cards (icon badge, bold title,
    // muted one-line description) -- the primary-destination treatment for
    // Understand/Anticipate/Fund, replacing the old small centered-icon
    // chip grid (still used by Advanced, which is deliberately lower-key).
    const renderFeatureGrid = (items: { label: TranslationKey; icon: IconName; screen: Screen; color: string; desc: TranslationKey }[]) => (
        <View style={styles.featureGrid}>
            {items.map(item => (
                <TouchableOpacity
                    key={item.label}
                    style={styles.featureCard}
                    onPress={() => goTo(item.screen)}
                    activeOpacity={0.75}
                    accessibilityRole="button"
                    accessibilityLabel={`${t(language, item.label)}. ${t(language, item.desc)}`}
                >
                    <View style={[styles.featureIconBox, { backgroundColor: item.color + '22' }]}>
                        <Icon name={item.icon} size={18} color={item.color} />
                    </View>
                    <Text style={styles.featureLabel}>{t(language, item.label)}</Text>
                    <Text style={styles.featureDesc}>{t(language, item.desc)}</Text>
                </TouchableOpacity>
            ))}
        </View>
    );

    // A single full-width row standing in for several real destinations at
    // once (Financial Operations; Insights+Advisor; Analysis/Goals/Budget).
    // Tapping expands it in place to reveal the real rows underneath, each
    // still navigating to its own actual screen -- nothing here is a new
    // destination, just a collapsed presentation of existing ones.
    const renderGroupRow = (
        groupKey: string, icon: IconName, color: string, title: string, desc: string,
        subItems: { label: TranslationKey; icon: IconName; screen: Screen; color: string; desc: TranslationKey; params?: NavParams }[],
        isLast: boolean,
    ) => {
        const open = openGroups.has(groupKey);
        return (
            <View key={groupKey}>
                <TouchableOpacity
                    style={[styles.listRow, !isLast && !open && styles.listRowBorder]}
                    onPress={() => toggleGroup(groupKey)}
                    activeOpacity={0.75}
                    accessibilityRole="button"
                    accessibilityLabel={`${title}. ${desc}`}
                    accessibilityState={{ expanded: open }}
                >
                    <View style={[styles.listIconBox, { backgroundColor: color + '22' }]}>
                        <Icon name={icon} size={16} color={color} />
                    </View>
                    <View style={styles.listTextCol}>
                        <Text style={styles.listLabel}>{title}</Text>
                        <Text style={styles.listDesc}>{desc}</Text>
                    </View>
                    <Icon name={open ? 'chevron-up' : 'chevron-down'} size={18} color={Colors.textMuted} />
                </TouchableOpacity>
                {open && (
                    <View style={styles.groupSubList}>
                        {subItems.map((item, i, arr) => (
                            <TouchableOpacity
                                key={item.label}
                                style={[styles.groupSubRow, i < arr.length - 1 && styles.listRowBorder]}
                                onPress={() => goTo(item.screen, item.params)}
                                activeOpacity={0.75}
                                accessibilityRole="button"
                                accessibilityLabel={`${t(language, item.label)}. ${t(language, item.desc)}`}
                            >
                                <View style={[styles.listIconBox, styles.groupSubIconBox, { backgroundColor: item.color + '22' }]}>
                                    <Icon name={item.icon} size={14} color={item.color} />
                                </View>
                                <View style={styles.listTextCol}>
                                    <Text style={styles.groupSubLabel}>{t(language, item.label)}</Text>
                                    <Text style={styles.listDesc}>{t(language, item.desc)}</Text>
                                </View>
                                <Icon name="chevron-right" size={16} color={Colors.textMuted} />
                            </TouchableOpacity>
                        ))}
                    </View>
                )}
            </View>
        );
    };

    return (
        <>
            {/* ── Quick Add FAB ───────────────────────────────────────────
                Dashboard already renders its own copy of this (its FAB
                opens the full Quick Add modal in place, with no
                navigation) -- shown here, instead, on every OTHER screen,
                so logging a sale while looking at Inventory or Invoices
                doesn't first require finding your way back to Dashboard.
                Reuses Dashboard's own modal rather than a second
                implementation: this just deep-links there with
                openQuickAdd, which DashboardScreen's own effect consumes
                and clears (see its own comment for why clearing matters --
                same reasoning as Invoices' startReminderRun flag). */}
            {currentScreen !== 'dashboard' && (
                <TouchableOpacity
                    style={styles.quickAddFab}
                    onPress={() => navigate('dashboard', { openQuickAdd: true })}
                    accessibilityRole="button"
                    accessibilityLabel="Add transaction"
                >
                    <Text style={styles.quickAddFabText}>+</Text>
                </TouchableOpacity>
            )}

            {/* ── Bottom tab bar ─────────────────────────────────────────── */}
            <View style={styles.footer}>
                {visibleTabs.map(tab => {
                    const active = currentScreen === tab.screen;
                    const label = t(language, tab.label);
                    return (
                        <TouchableOpacity
                            key={tab.screen}
                            style={styles.tabItem}
                            onPress={() => setCurrentScreen(tab.screen)}
                            activeOpacity={0.7}
                            accessibilityRole="tab"
                            accessibilityLabel={label}
                            accessibilityState={{ selected: active }}
                        >
                            <Icon name={tab.icon} size={18} color={active ? Colors.primary : Colors.textMuted} />
                            <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{label}</Text>
                            {active && <View style={styles.tabIndicator} />}
                        </TouchableOpacity>
                    );
                })}

                {/* More tab */}
                <TouchableOpacity
                    style={styles.tabItem}
                    onPress={() => setMoreOpen(true)}
                    activeOpacity={0.7}
                    accessibilityRole="tab"
                    accessibilityLabel={t(language, 'moreLabel')}
                    accessibilityState={{ selected: moreOpen }}
                >
                    <Icon name="more-horizontal" size={18} color={moreOpen ? Colors.primary : Colors.textMuted} />
                    <Text style={[styles.tabLabel, moreOpen && styles.tabLabelActive]}>{t(language, 'moreLabel')}</Text>
                    {moreOpen && <View style={styles.tabIndicator} />}
                </TouchableOpacity>
            </View>

            {/* ── Me full-screen modal ────────────────────────────────────── */}
            <Modal
                visible={moreOpen}
                animationType="slide"
                presentationStyle="fullScreen"
                onRequestClose={() => setMoreOpen(false)}
            >
                <SafeAreaView style={styles.page}>
                    <StatusBar style="light" backgroundColor={Colors.bg} />

                    <View style={[{ flex: 1, width: '100%' }, constrainMoreWidth && styles.moreConstrainedColumn]}>

                    {/* Header */}
                    <View style={styles.header}>
                        <Text style={styles.headerTitle}>{t(language, 'moreLabel')}</Text>
                        <TouchableOpacity style={styles.closeBtn} onPress={() => setMoreOpen(false)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Close">
                            <Icon name="x" size={15} color={Colors.textMuted} />
                        </TouchableOpacity>
                    </View>

                    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>

                        {/* ── Profile card ──────────────────────────────── */}
                        <TouchableOpacity
                            style={styles.profileCard}
                            onPress={() => goTo('settings')}
                            activeOpacity={0.85}
                            accessibilityRole="button"
                            accessibilityLabel={`${user?.businessName || t(language, 'myBusinessFallback')}, ${pendingSyncCount > 0 ? `${pendingSyncCount} ${t(language, pendingSyncCount > 1 ? 'pendingSyncSuffixPlural' : 'pendingSyncSuffixSingular')}` : t(language, 'allDataSynced')}. Open settings.`}
                        >
                            <View style={styles.avatar}>
                                <Text style={styles.avatarText}>{initials}</Text>
                            </View>
                            <View style={styles.profileInfo}>
                                <Text style={styles.profileName}>{user?.businessName || t(language, 'myBusinessFallback')}</Text>
                                <Text style={styles.profileEmail}>{maskedEmail}</Text>
                                <View style={styles.syncRow}>
                                    {pendingSyncCount > 0 ? (
                                        <>
                                            <View style={[styles.syncDot, { backgroundColor: Colors.warning }]} />
                                            <Text style={styles.syncTextPending}>{pendingSyncCount} {t(language, pendingSyncCount > 1 ? 'pendingSyncSuffixPlural' : 'pendingSyncSuffixSingular')}</Text>
                                        </>
                                    ) : (
                                        <>
                                            <View style={[styles.syncDot, { backgroundColor: Colors.success }]} />
                                            <Text style={styles.syncTextOk}>{t(language, 'allDataSynced')}</Text>
                                        </>
                                    )}
                                </View>
                            </View>
                            <Icon name="chevron-right" size={20} color={Colors.textMuted} />
                        </TouchableOpacity>

                        {/* ── Quick stats strip ─────────────────────────── */}
                        <View style={styles.statsRow}>
                            <TouchableOpacity style={styles.statBox} onPress={() => goTo('transactions')} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`${totalTx} ${t(language, 'tabTransactions')}`}>
                                <Text style={styles.statValue}>{totalTx}</Text>
                                <Text style={styles.statLabel}>{t(language, 'tabTransactions')}</Text>
                            </TouchableOpacity>
                            <View style={styles.statDivider} />
                            <TouchableOpacity style={styles.statBox} onPress={() => goTo('goals')} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`${activeGoals} ${t(language, 'statActiveGoals')}`}>
                                <Text style={styles.statValue}>{activeGoals}</Text>
                                <Text style={styles.statLabel}>{t(language, 'statActiveGoals')}</Text>
                            </TouchableOpacity>
                            <View style={styles.statDivider} />
                            <TouchableOpacity style={styles.statBox} onPress={() => goTo('invoices')} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`${unpaidInv} ${t(language, 'statUnpaidInv')}`}>
                                <Text style={styles.statValue}>{unpaidInv}</Text>
                                <Text style={styles.statLabel}>{t(language, 'statUnpaidInv')}</Text>
                            </TouchableOpacity>
                            {canViewFinancials && (
                            <>
                            <View style={styles.statDivider} />
                            <TouchableOpacity style={styles.statBox} onPress={() => goTo('dashboard')} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`${profit >= 0 ? '+' : '-'}${Math.abs(profit).toFixed(0)} ${t(language, 'statProfit')}`}>
                                <Text style={[styles.statValue, { color: profit >= 0 ? Colors.income : Colors.expense }]}>
                                    {profit >= 0 ? '+' : ''}{Math.abs(profit) >= 1000 ? `${(profit / 1000).toFixed(0)}k` : profit.toFixed(0)}
                                </Text>
                                <Text style={styles.statLabel}>{t(language, 'statProfit')}</Text>
                            </TouchableOpacity>
                            </>
                            )}
                        </View>

                        {/* ── POS quick action ──────────────────────────── */}
                        {showCheckoutQuickAction && (
                            <TouchableOpacity
                                style={styles.posQuickAction}
                                onPress={() => goTo('checkout')}
                                activeOpacity={0.85}
                                accessibilityRole="button"
                                accessibilityLabel="New Sale. Ring up a sale at the till."
                            >
                                <View style={styles.posQuickActionIconBox}>
                                    <Icon name="shopping-cart" size={20} color="#fff" />
                                </View>
                                <View style={styles.listTextCol}>
                                    <Text style={styles.posQuickActionLabel}>New Sale (POS)</Text>
                                    <Text style={styles.posQuickActionDesc}>Ring up a sale -- products, services, tabs, receipts</Text>
                                </View>
                                <Icon name="chevron-right" size={20} color="#ffffffcc" />
                            </TouchableOpacity>
                        )}

                        {/* ── Diagnosis ─────────────────────────────────── */}
                        {visibleDiagnosis.length > 0 && (
                            <>
                                <View style={styles.sectionHeaderRow}>
                                    <Text style={[styles.sectionHeader, styles.sectionHeaderInRow]}>{t(language, 'sectionDiagnosis')}</Text>
                                    <Text style={styles.stageNum}>01</Text>
                                </View>
                                <Text style={styles.sectionSubtitle}>{t(language, 'subDiagnosis')}</Text>
                                <View style={styles.listCard}>
                                    {visibleDiagnosis.map((item, i, arr) => (
                                        <TouchableOpacity
                                            key={item.label}
                                            style={[styles.listRow, i < arr.length - 1 && styles.listRowBorder]}
                                            onPress={() => goTo(item.screen)}
                                            activeOpacity={0.75}
                                            accessibilityRole="button"
                                            accessibilityLabel={`${t(language, item.label)}. ${t(language, item.desc)}`}
                                        >
                                            <View style={[styles.listIconBox, { backgroundColor: item.color + '22' }]}>
                                                <Icon name={item.icon} size={16} color={item.color} />
                                            </View>
                                            <View style={styles.listTextCol}>
                                                <Text style={styles.listLabel}>{t(language, item.label)}</Text>
                                                <Text style={styles.listDesc}>{t(language, item.desc)}</Text>
                                            </View>
                                            <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                                        </TouchableOpacity>
                                    ))}
                                </View>
                            </>
                        )}

                        {/* ── Understand ────────────────────────────────── */}
                        <View style={styles.sectionHeaderRow}>
                            <Text style={[styles.sectionHeader, styles.sectionHeaderInRow]}>{t(language, 'sectionUnderstand')}</Text>
                            <Text style={styles.stageNum}>02</Text>
                        </View>
                        <Text style={styles.sectionSubtitle}>{t(language, 'subUnderstand')}</Text>
                        <Text style={styles.flowHint}>{t(language, 'hintUnderstand')}</Text>
                        {renderFeatureGrid(visibleUnderstandGrid)}
                        {visibleUnderstandOps.length > 0 && (
                            <View style={styles.listCard}>
                                {renderGroupRow(
                                    'understand-ops', 'inbox', '#c026d3',
                                    t(language, 'navOperationsGroup'), t(language, 'navOperationsGroupDesc'),
                                    visibleUnderstandOps, true,
                                )}
                            </View>
                        )}

                        {/* ── Anticipate ────────────────────────────────── */}
                        <View style={styles.sectionHeaderRow}>
                            <Text style={[styles.sectionHeader, styles.sectionHeaderInRow]}>{t(language, 'sectionAnticipate')}</Text>
                            <Text style={styles.stageNum}>03</Text>
                        </View>
                        <Text style={styles.sectionSubtitle}>{t(language, 'subAnticipate')}</Text>
                        <Text style={styles.flowHint}>{t(language, 'hintAnticipate')}</Text>
                        {renderFeatureGrid(visibleAnticipate)}

                        {/* ── Decide · Act · Fund ───────────────────────── */}
                        {/* One shared header for three stages that each already
                            narrow to very few items (5, 1, 1) -- three separate
                            header blocks read as more sections than the sheet
                            actually has. Still rendered as three visually
                            distinct groups below, in loop order. */}
                        <View style={styles.sectionHeaderRow}>
                            <Text style={[styles.sectionHeader, styles.sectionHeaderInRow]}>{t(language, 'sectionDecideActFund')}</Text>
                            <Text style={styles.stageNum}>04–06</Text>
                        </View>
                        <View style={styles.listCard}>
                            {visibleDecideAdvisorGroup.length > 0 && renderGroupRow(
                                'decide-advisor', 'zap', '#f59e0b',
                                t(language, 'navDecideAdvisorGroup'), t(language, 'navDecideAdvisorGroupDesc'),
                                visibleDecideAdvisorGroup, false,
                            )}
                            {visibleDecideAnalysisGroup.length > 0 && renderGroupRow(
                                'decide-analysis', 'pie-chart', '#14b8a6',
                                t(language, 'navAnalysisGroup'), t(language, 'navAnalysisGroupDesc'),
                                visibleDecideAnalysisGroup, visibleImprove.length === 0 && visibleFund.length === 0,
                            )}
                            {visibleImprove.map((item, i, arr) => (
                                <TouchableOpacity
                                    key={item.label}
                                    style={[styles.listRow, styles.listRowBorder]}
                                    onPress={() => goTo(item.screen)}
                                    activeOpacity={0.75}
                                    accessibilityRole="button"
                                    accessibilityLabel={`${t(language, item.label)}. ${t(language, item.desc)}`}
                                >
                                    <View style={[styles.listIconBox, { backgroundColor: item.color + '22' }]}>
                                        <Icon name={item.icon} size={16} color={item.color} />
                                    </View>
                                    <View style={styles.listTextCol}>
                                        <Text style={styles.listLabel}>{t(language, item.label)}</Text>
                                        <Text style={styles.listDesc}>{t(language, item.desc)}</Text>
                                    </View>
                                    <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                                </TouchableOpacity>
                            ))}
                            {visibleFund.map((item, i, arr) => (
                                <TouchableOpacity
                                    key={item.label}
                                    style={[styles.listRow, styles.listRowBorder]}
                                    onPress={() => goTo(item.screen)}
                                    activeOpacity={0.75}
                                    accessibilityRole="button"
                                    accessibilityLabel={`${t(language, item.label)}. ${t(language, item.desc)}`}
                                >
                                    <View style={[styles.listIconBox, { backgroundColor: item.color + '22' }]}>
                                        <Icon name={item.icon} size={16} color={item.color} />
                                    </View>
                                    <View style={styles.listTextCol}>
                                        <Text style={styles.listLabel}>{t(language, item.label)}</Text>
                                        <Text style={styles.listDesc}>{t(language, item.desc)}</Text>
                                    </View>
                                    <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                                </TouchableOpacity>
                            ))}
                        </View>

                        {/* ── Advanced ──────────────────────────────────── */}
                        {visibleAdvanced.length > 0 && (
                            <>
                                <Text style={styles.sectionHeader}>{t(language, 'sectionAdvanced')}</Text>
                                <Text style={styles.sectionSubtitle}>{t(language, 'subAdvanced')}</Text>
                                <View style={styles.gridCard}>
                                    {visibleAdvanced.map(item => (
                                        <TouchableOpacity
                                            key={item.label}
                                            style={styles.gridItem}
                                            onPress={() => goTo(item.screen)}
                                            activeOpacity={0.75}
                                            accessibilityRole="button"
                                            accessibilityLabel={t(language, item.label)}
                                        >
                                            <View style={[styles.gridIconBox, { backgroundColor: item.color + '22' }]}>
                                                <Icon name={item.icon} size={19} color={item.color} />
                                            </View>
                                            <Text style={styles.gridLabel}>{t(language, item.label)}</Text>
                                        </TouchableOpacity>
                                    ))}
                                </View>
                            </>
                        )}

                        {/* ── Account ───────────────────────────────────── */}
                        <Text style={styles.sectionHeader}>{t(language, 'sectionAccount')}</Text>
                        <View style={styles.listCard}>
                            {visibleAccount.map((item, i, arr) => (
                                <TouchableOpacity
                                    key={item.label}
                                    style={[styles.listRow, i < arr.length - 1 && styles.listRowBorder]}
                                    onPress={() => goTo(item.screen, item.params)}
                                    activeOpacity={0.75}
                                    accessibilityRole="button"
                                    accessibilityLabel={`${t(language, item.label)}. ${t(language, item.desc)}`}
                                >
                                    <View style={[styles.listIconBox, { backgroundColor: item.color + '22' }]}>
                                        <Icon name={item.icon} size={16} color={item.color} />
                                    </View>
                                    <View style={styles.listTextCol}>
                                        <Text style={styles.listLabel}>{t(language, item.label)}</Text>
                                        <Text style={styles.listDesc}>{t(language, item.desc)}</Text>
                                    </View>
                                    <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                                </TouchableOpacity>
                            ))}
                        </View>

                        {/* ── App version ───────────────────────────────── */}
                        <Text style={styles.versionText}>Quad360 · v1.0.0</Text>

                    </ScrollView>
                    </View>
                </SafeAreaView>
            </Modal>
        </>
    );
}

const styles = StyleSheet.create({
    // Same position/size/shadow as Dashboard's own FAB (styles.fab there)
    // so it reads as the same control everywhere, not two different ones
    // depending which screen happens to be open.
    quickAddFab: {
        position: 'absolute', right: 20, bottom: 80, width: 56, height: 56, borderRadius: 28,
        backgroundColor: Colors.income, alignItems: 'center', justifyContent: 'center',
        shadowColor: '#000', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.3, shadowRadius: 6, elevation: 8,
        zIndex: 10,
    },
    quickAddFabText: { fontSize: 30, color: Colors.textPrimary, lineHeight: 34 },

    // ── Footer tab bar ──────────────────────────────────────────────────────
    footer: {
        flexDirection: 'row',
        justifyContent: 'space-around',
        paddingVertical: Spacing.sm,
        paddingBottom: Spacing.md,
        backgroundColor: Colors.surface,
        borderTopWidth: 1,
        borderTopColor: Colors.border,
    },
    tabItem:        { alignItems: 'center', flex: 1, paddingTop: 4, gap: 3 },
    tabLabel:       { color: Colors.textMuted, fontSize: 10, fontWeight: '500' },
    tabLabelActive: { color: Colors.primary, fontWeight: '700' },
    tabIndicator:   { width: 4, height: 4, borderRadius: 2, backgroundColor: Colors.primary, marginTop: 2 },


    // ── Me page ─────────────────────────────────────────────────────────────
    page:   { flex: 1, backgroundColor: Colors.bg },
    // Matches App.tsx's centeredAppColumn (1040, not the original 720) --
    // see the comment where this is applied for why it's needed here too.
    moreConstrainedColumn: { maxWidth: 1040, alignSelf: 'center' },
    scroll: { paddingBottom: 40 },

    // Header
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: Spacing.xl,
        paddingVertical: Spacing.lg,
        borderBottomWidth: 1,
        borderBottomColor: Colors.border,
    },
    headerTitle:  { fontSize: 18, fontWeight: '800', color: Colors.textPrimary, letterSpacing: -0.3 },
    closeBtn:     { width: 32, height: 32, borderRadius: Radius.pill, backgroundColor: Colors.surfaceVariant, alignItems: 'center', justifyContent: 'center' },

    // Profile card
    profileCard: {
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: Colors.surface,
        marginHorizontal: Spacing.lg,
        marginTop: Spacing.xl,
        borderRadius: Radius.lg,
        padding: Spacing.lg,
        gap: Spacing.md,
        borderWidth: 1,
        borderColor: Colors.border,
        ...Shadow.sm,
    },
    avatar:      { width: 54, height: 54, borderRadius: Radius.pill, backgroundColor: Colors.primary, justifyContent: 'center', alignItems: 'center' },
    avatarText:  { color: '#fff', fontSize: 20, fontWeight: '800' },
    profileInfo: { flex: 1 },
    profileName:  { fontSize: 16, fontWeight: '800', color: Colors.textPrimary },
    profileEmail: { fontSize: 12, color: Colors.textMuted, marginTop: 2 },
    syncRow:      { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 5 },
    syncDot:      { width: 7, height: 7, borderRadius: 4 },
    syncTextOk:   { fontSize: 11, color: Colors.success, fontWeight: '600' },
    syncTextPending: { fontSize: 11, color: Colors.warning, fontWeight: '600' },

    // Quick stats
    statsRow: {
        flexDirection: 'row',
        backgroundColor: Colors.surface,
        marginHorizontal: Spacing.lg,
        marginTop: Spacing.md,
        borderRadius: Radius.lg,
        borderWidth: 1,
        borderColor: Colors.border,
        overflow: 'hidden',
        ...Shadow.sm,
    },
    statBox:     { flex: 1, alignItems: 'center', paddingVertical: Spacing.lg },
    statValue:   { fontSize: 17, fontWeight: '800', color: Colors.textPrimary },
    statLabel:   { fontSize: 10, color: Colors.textMuted, marginTop: 3, fontWeight: '500' },
    statDivider: { width: 1, backgroundColor: Colors.border, marginVertical: Spacing.sm },

    // POS quick action -- deliberately its own filled, high-contrast style
    // (not another bordered feature card) so it reads as THE one-tap
    // primary action of this whole menu, not one of many equal destinations.
    posQuickAction: {
        flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
        backgroundColor: Colors.primary, marginHorizontal: Spacing.lg, marginTop: Spacing.lg,
        borderRadius: Radius.lg, padding: Spacing.lg, ...Shadow.sm,
    },
    posQuickActionIconBox: { width: 42, height: 42, borderRadius: Radius.sm, backgroundColor: '#ffffff30', justifyContent: 'center', alignItems: 'center' },
    posQuickActionLabel: { fontSize: 15, fontWeight: '800', color: '#fff' },
    posQuickActionDesc: { fontSize: 11.5, color: '#ffffffd0', marginTop: 2 },

    sectionHeader: {
        fontSize: 11,
        fontWeight: '700',
        color: Colors.textMuted,
        textTransform: 'uppercase',
        letterSpacing: 0.8,
        marginBottom: 2,
        marginTop: Spacing.xl,
        marginLeft: Spacing.xl,
    },
    // Wraps sectionHeader + a stage-number badge (01, 02, 03, 04-06) --
    // owns the spacing itself so the Text inside can be reset to 0 margin
    // without duplicating/colliding with it.
    sectionHeaderRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: Spacing.xl,
        marginBottom: 2,
        marginLeft: Spacing.xl,
        marginRight: Spacing.xl,
    },
    stageNum: {
        fontSize: 11,
        fontWeight: '800',
        color: Colors.textMuted,
        letterSpacing: 0.4,
    },
    sectionHeaderInRow: { marginTop: 0, marginBottom: 0, marginLeft: 0 },
    sectionSubtitle: {
        fontSize: 11.5,
        color: Colors.textSecondary,
        marginBottom: Spacing.sm,
        marginLeft: Spacing.xl,
    },
    flowHint: {
        fontSize: 10.5,
        color: Colors.textMuted,
        fontStyle: 'italic',
        marginTop: -Spacing.xs,
        marginBottom: Spacing.sm,
        marginLeft: Spacing.xl,
        marginRight: Spacing.xl,
        lineHeight: 14,
    },

    // Icon grid
    gridCard: {
        flexDirection: 'row',
        backgroundColor: Colors.surface,
        marginHorizontal: Spacing.lg,
        borderRadius: Radius.lg,
        paddingVertical: Spacing.xl,
        borderWidth: 1,
        borderColor: Colors.border,
        justifyContent: 'space-around',
        ...Shadow.sm,
    },
    gridItem:    { alignItems: 'center', flex: 1 },
    gridIconBox: { width: 48, height: 48, borderRadius: Radius.md, justifyContent: 'center', alignItems: 'center', marginBottom: Spacing.sm },
    gridLabel:   { fontSize: 11, color: Colors.textSecondary, fontWeight: '600', textAlign: 'center' },

    // Feature card grid -- the primary-destination treatment (Understand,
    // Anticipate, Fund): each item is its own bordered card in a 2-column
    // wrap, not a shared card of small centered-icon chips.
    featureGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: Spacing.sm,
        marginHorizontal: Spacing.lg,
    },
    featureCard: {
        flexBasis: '47%',
        flexGrow: 1,
        backgroundColor: Colors.surface,
        borderRadius: Radius.lg,
        borderWidth: 1,
        borderColor: Colors.border,
        padding: Spacing.lg,
        ...Shadow.sm,
    },
    featureIconBox: { width: 38, height: 38, borderRadius: Radius.sm, justifyContent: 'center', alignItems: 'center', marginBottom: Spacing.sm },
    featureLabel:   { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginBottom: 2 },
    featureDesc:    { fontSize: 11.5, color: Colors.textMuted, lineHeight: 15 },

    // List card
    listCard:      { backgroundColor: Colors.surface, marginHorizontal: Spacing.lg, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, overflow: 'hidden', ...Shadow.sm },
    listRow:       { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.lg, paddingHorizontal: Spacing.lg, gap: Spacing.md },
    listRowBorder: { borderTopWidth: 1, borderTopColor: Colors.border },
    listIconBox:   { width: 38, height: 38, borderRadius: Radius.sm, justifyContent: 'center', alignItems: 'center' },
    listTextCol:   { flex: 1 },
    listLabel:     { fontSize: 15, color: Colors.textPrimary, fontWeight: '700' },
    listDesc:      { fontSize: 12, color: Colors.textMuted, marginTop: 2 },

    // Grouped row sub-items (Financial Operations; Insights & Advisor;
    // Analysis/Goals/Budget) -- revealed in place under the collapsed row,
    // same row shape but slightly indented and smaller to read as "inside"
    // the group rather than a sibling of it.
    groupSubList:   { backgroundColor: Colors.bg },
    groupSubRow:    { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.md, paddingLeft: Spacing.xl + 10, paddingRight: Spacing.lg, gap: Spacing.md },
    groupSubIconBox: { width: 30, height: 30 },
    groupSubLabel:  { fontSize: 13, color: Colors.textPrimary, fontWeight: '600' },

    // Footer
    versionText: { textAlign: 'center', fontSize: 12, color: Colors.textMuted, marginTop: Spacing.xxxl },
});
