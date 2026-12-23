import React, { useEffect, useMemo, useRef } from 'react';
import { View, Text, ActivityIndicator, Platform, BackHandler, Alert, useWindowDimensions, StyleSheet } from 'react-native';
import { useFonts, PlusJakartaSans_400Regular, PlusJakartaSans_500Medium, PlusJakartaSans_600SemiBold, PlusJakartaSans_700Bold, PlusJakartaSans_800ExtraBold } from '@expo-google-fonts/plus-jakarta-sans';
import { Colors } from './src/theme/colors';
import * as Updates from 'expo-updates';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, SettingsProvider, FinanceProvider, GoalProvider, InvoiceProvider, BillProvider, useAuth, useAppReady, useFinance, useInvoices, useSettings, DiagnosisContext } from './src/contexts/OptimizedContexts';
import { performFinancialDiagnosis } from './src/utils/financialDiagnosisEngine';
import { getMonthlyExpenseAverage } from './src/utils/finance';
import { trackScreenViewed, trackAppOpened } from './src/utils/analytics';
import { initSentry, setSentryUser } from './src/utils/sentry';
import ErrorBoundary from './src/components/ErrorBoundary';
import AlertHost from './src/components/AlertHost';
import SyncStatusBanner from './src/components/SyncStatusBanner';
import { startOfflineSyncWatcher } from './src/utils/offlineSync';
import { registerNotificationTapHandler } from './src/utils/notifications';
import LandingScreen from './src/screens/LandingScreen';
import ContactScreen from './src/screens/ContactScreen';
import BlogScreen from './src/screens/BlogScreen';
import BlogPostScreen from './src/screens/BlogPostScreen';
import PrivacyPolicyScreen from './src/screens/PrivacyPolicyScreen';
import LoginScreen from './src/screens/LoginScreen';
import DashboardScreen from './src/screens/DashboardScreen';
import ReportsScreen from './src/screens/ReportsScreen';
import TransactionsScreen from './src/screens/TransactionsScreen';
import InsightsScreen from './src/screens/InsightsScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import GoalsScreen from './src/screens/GoalsScreen';
import InvoicesScreen from './src/screens/InvoicesScreen';
import BillsScreen from './src/screens/BillsScreen';
import MarginWatchScreen from './src/screens/MarginWatchScreen';
import BusinessResilienceScreen from './src/screens/BusinessResilienceScreen';
import FinancialSustainabilityScreen from './src/screens/FinancialSustainabilityScreen';
import InternalFundingScreen from './src/screens/InternalFundingScreen';
import GeneralLedgerScreen from './src/screens/GeneralLedgerScreen';
import ProductionCycleScreen from './src/screens/ProductionCycleScreen';
import PortfolioScreen from './src/screens/PortfolioScreen';
import AccountantWorkspaceScreen from './src/screens/AccountantWorkspaceScreen';
import AssetsScreen from './src/screens/AssetsScreen';
import LoansScreen from './src/screens/LoansScreen';
import InventoryScreen from './src/screens/InventoryScreen';
import GrowthIntelligenceScreen from './src/screens/GrowthIntelligenceScreen';
import CFOScreen from './src/screens/CFOScreen';
import ProductivityAssessmentScreen from './src/screens/ProductivityAssessmentScreen';
import BudgetScreen from './src/screens/BudgetScreen';
import AnalysisScreen from './src/screens/AnalysisScreen';
import FutureFinancialStatementsScreen from './src/screens/FutureFinancialStatementsScreen';
import TwoFactorSetupScreen from './src/screens/TwoFactorSetupScreen';
import TwoFactorVerifyScreen from './src/screens/TwoFactorVerifyScreen';
import PaymentLinkScreen from './src/screens/PaymentLinkScreen';
import PaymentCompleteScreen from './src/screens/PaymentCompleteScreen';
import ImportTransactionsScreen from './src/screens/ImportTransactionsScreen';
import CashFlowScreen from './src/screens/CashFlowScreen';
import PayrollScreen from './src/screens/PayrollScreen';
import ReconciliationScreen from './src/screens/ReconciliationScreen';
import CreditWorthinessScreen from './src/screens/CreditWorthinessScreen';
import CustomerLedgerScreen from './src/screens/CustomerLedgerScreen';
import LocationsScreen from './src/screens/LocationsScreen';
import ServicesScreen from './src/screens/ServicesScreen';
import CheckoutScreen from './src/screens/CheckoutScreen';
import StorefrontScreen from './src/screens/StorefrontScreen';
import StorefrontSettingsScreen from './src/screens/StorefrontSettingsScreen';
import OnlineOrdersScreen from './src/screens/OnlineOrdersScreen';
import FinancialHealthScreen from './src/screens/FinancialHealthScreen';
import BusinessPassportScreen from './src/screens/BusinessPassportScreen';
import ScoreboardScreen from './src/screens/ScoreboardScreen';
import RiskManagementScreen from './src/screens/RiskManagementScreen';
import MacroAssumptionsScreen from './src/screens/MacroAssumptionsScreen';
import MacroShieldDetailScreen from './src/screens/MacroShieldDetailScreen';
import FinancialAssessmentScreen from './src/screens/FinancialAssessmentScreen';
import ActionTrackerScreen from './src/screens/ActionTrackerScreen';
import FinancingMarketplaceScreen from './src/screens/FinancingMarketplaceScreen';
import FinancingAdminScreen from './src/screens/FinancingAdminScreen';
import UpgradeScreen from './src/screens/UpgradeScreen';
import ProGate from './src/components/ProGate';
import OnboardingChoiceScreen from './src/screens/OnboardingChoiceScreen';
import GettingStartedScreen from './src/screens/GettingStartedScreen';
import DataIntegrityScreen from './src/screens/DataIntegrityScreen';
import AuditLogScreen from './src/screens/AuditLogScreen';
import SecurityCenterScreen from './src/screens/SecurityCenterScreen';
import BusinessTimelineScreen from './src/screens/BusinessTimelineScreen';
import DataPermissionCentreScreen from './src/screens/DataPermissionCentreScreen';
import LenderPipelineScreen from './src/screens/LenderPipelineScreen';
import RestrictedAccessScreen from './src/screens/RestrictedAccessScreen';
import { isScreenAllowedForRole } from './src/utils/rolePermissions';
import { UserRole, Screen } from './src/types';

function NavigatorContent() {
    const { user, currentScreen, navParams, setCurrentScreen, navigate, goBack, isLenderSession } = useAuth();
    // Covers the whole boot, not just the auth/session check -- see
    // useAppReady's own comment for why a screen rendering before
    // Finance/Goal/Invoice/Settings finish their own async load matters
    // (most visible right after login, when each provider reloads for the
    // newly-signed-in identity).
    const isLoading = !useAppReady();
    // user.role is always one of the seven canonical lowercase UserRole
    // values by the time it's set (see resolveWorkspaceRole in storage.ts)
    // -- this allowlist is defense in depth, not the primary check: an
    // unrecognized value fails CLOSED to the most restrictive role
    // ('staff'), never to 'owner'. This used to compare against
    // capitalized display strings ('Accountant'/'Staff') that never
    // matched the real lowercase values, silently defaulting every
    // non-owner role -- including 'admin', 'manager', 'external_accountant'
    // and 'viewer' -- to 'owner', which made the isScreenAllowedForRole
    // check below a no-op for every signed-in user.
    const KNOWN_ROLES: UserRole[] = ['owner', 'admin', 'accountant', 'manager', 'staff', 'external_accountant', 'viewer'];
    const userRole = (KNOWN_ROLES.includes(user?.role as UserRole) ? (user!.role as UserRole) : 'staff') as UserRole;
    const { width: windowWidth } = useWindowDimensions();

    // Once per cold start, not tied to any account/demo state -- this fires
    // before either is known.
    useEffect(() => {
        trackAppOpened();
    }, []);

    useEffect(() => {
        if (!isLoading && currentScreen !== 'login') {
            trackScreenViewed(currentScreen);
        }
    }, [currentScreen, isLoading]);

    // Blog is the only part of this SPA with a real, bookmarkable URL (see
    // getInitialScreenFromUrl in OptimizedContexts.tsx) — keep the address
    // bar in sync as the user moves in and out of it. Every other screen is
    // unaffected: pure in-memory state, no URL change, exactly as before.
    useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        if (currentScreen === 'blog') {
            if (window.location.pathname !== '/blog') window.history.replaceState(window.history.state, '', '/blog');
        } else if (currentScreen === 'blog-post') {
            const slug = navParams?.slug;
            const path = slug ? `/blog/${slug}` : '/blog';
            if (window.location.pathname !== path) window.history.replaceState(window.history.state, '', path);
        } else if (window.location.pathname.startsWith('/blog')) {
            window.history.replaceState(window.history.state, '', '/');
        }
    }, [currentScreen, navParams]);

    useEffect(() => {
        setSentryUser(user?.email ?? null);
    }, [user?.email]);

    // Tapping a notification should land exactly where its own "Tap to..."
    // copy promises (e.g. Invoices' reminder run), not just open the app
    // to whatever screen it would otherwise land on -- see
    // registerNotificationTapHandler's own comment for the full mechanism.
    // `navigate`/`user` are fresh closures/objects on most renders (see
    // OptimizedContexts' navigate), so both are read through refs kept
    // current every render rather than as the registration effect's own
    // dependencies -- deps there would re-run the registration (and tear
    // down/rebuild the underlying native listener) on nearly every render.
    const navigateRef = useRef(navigate);
    const userRef = useRef(user);
    const pendingDeepLinkRef = useRef<{ screen: string; params?: Record<string, any> } | null>(null);
    // One effect, no deps, runs every render: keeps both refs current AND
    // flushes a still-queued deep link the moment a user becomes truthy.
    // Safe to run on every render -- the flush is idempotent (it clears
    // pendingDeepLinkRef itself once applied), so there's no "only on this
    // exact transition" semantics to preserve by splitting it into its own
    // [user]-keyed effect.
    useEffect(() => {
        navigateRef.current = navigate;
        userRef.current = user;
        if (user && pendingDeepLinkRef.current) {
            const link = pendingDeepLinkRef.current;
            pendingDeepLinkRef.current = null;
            navigateRef.current(link.screen as Screen, link.params);
        }
    });
    // A notification that COLD-STARTS the app (see
    // registerNotificationTapHandler) arrives before the owner has even
    // entered their PIN -- queued into the ref above instead of acting
    // immediately, and flushed by the effect above once `user` is truthy.
    useEffect(() => {
        return registerNotificationTapHandler(link => {
            if (userRef.current) {
                navigateRef.current(link.screen as Screen, link.params);
            } else {
                pendingDeepLinkRef.current = link;
            }
        });
    }, []);

    useEffect(() => {
        if (Platform.OS !== 'android') return;
        const handler = BackHandler.addEventListener('hardwareBackPress', () => {
            if (currentScreen === 'dashboard' || currentScreen === 'login' || currentScreen === 'landing') {
                Alert.alert('Exit App', 'Are you sure you want to exit?', [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Exit', style: 'destructive', onPress: () => BackHandler.exitApp() },
                ]);
                return true;
            }
            // Step back to wherever the user actually came from, not
            // straight to the dashboard, mirroring real back-button
            // behavior instead of collapsing the whole navigation stack.
            if (!goBack()) setCurrentScreen('dashboard');
            return true;
        });
        return () => handler.remove();
    }, [currentScreen, setCurrentScreen, goBack]);

    if (isLoading) {
        return (
            <View style={{ flex: 1, backgroundColor: '#0f172a', justifyContent: 'center', alignItems: 'center' }}>
                <ActivityIndicator size="large" color="#3b82f6" />
            </View>
        );
    }

    // A lender session never shares a screen (or the role-gating logic
    // below, which is entirely about SME roles) with the SME app shell —
    // checked before anything else so there's no code path where SME
    // screens or the SME role check ever apply to a lender's session.
    if (isLenderSession) {
        return (
            <View style={{ flex: 1 }}>
                <LenderPipelineScreen />
            </View>
        );
    }

    // A staff account can be invited to run day-to-day operations while the
    // owner isn't around, but shouldn't see the full financial picture
    // (P&L, cash balance, bank details, loan terms). Checked here, once,
    // rather than in each screen, so a new screen defaults to restricted
    // instead of accidentally exposed — see rolePermissions.ts.
    if (!isScreenAllowedForRole(currentScreen, userRole)) {
        return (
            <View style={{ flex: 1 }}>
                <RestrictedAccessScreen />
            </View>
        );
    }

    // Every screen here is built mobile-first (single-column lists and
    // cards sized for a ~390-430px phone). Left unconstrained on a laptop
    // or desktop browser, a single invoice card or transaction row was
    // stretching edge-to-edge across a 1440px window -- technically fine,
    // but individual rows floated in huge empty space and read as broken
    // rather than "not yet designed for desktop." Landing/Contact/Blog/
    // Login already have their own wide-screen treatments (see each
    // screen's own isWide/isWideWebSetup checks) and manage their own
    // width, so they're excluded here rather than double-constrained.
    const UNCONSTRAINED_SCREENS = new Set<Screen>(['landing', 'contact', 'blog', 'blog-post', 'privacy-policy', 'login']);
    const constrainWidth = Platform.OS === 'web' && windowWidth >= 720 && !UNCONSTRAINED_SCREENS.has(currentScreen);

    return (
        <View style={[{ flex: 1 }, constrainWidth && styles.centeredAppColumn]}>
            {currentScreen === 'landing'      && <LandingScreen />}
            {currentScreen === 'contact'      && <ContactScreen />}
            {currentScreen === 'blog'         && <BlogScreen />}
            {currentScreen === 'blog-post'    && <BlogPostScreen />}
            {currentScreen === 'privacy-policy' && <PrivacyPolicyScreen />}
            {currentScreen === 'login'        && <LoginScreen />}
            {currentScreen === 'dashboard'    && <DashboardScreen />}
            {currentScreen === 'reports'      && <ReportsScreen />}
            {currentScreen === 'transactions' && <TransactionsScreen />}
            {currentScreen === 'insights'     && <InsightsScreen />}
            {currentScreen === 'settings'     && <SettingsScreen />}
            {currentScreen === 'goals'        && <GoalsScreen />}
            {currentScreen === 'invoices'     && <InvoicesScreen />}
            {currentScreen === 'bills'           && <BillsScreen />}
            {currentScreen === 'margin-watch'    && <MarginWatchScreen />}
            {currentScreen === 'business-resilience' && <BusinessResilienceScreen />}
            {currentScreen === 'financial-sustainability' && <FinancialSustainabilityScreen />}
            {currentScreen === 'internal-funding' && <InternalFundingScreen />}
            {currentScreen === 'general-ledger'  && <GeneralLedgerScreen />}
            {currentScreen === 'production-cycles' && <ProductionCycleScreen />}
            {currentScreen === 'portfolio'       && <PortfolioScreen />}
            {currentScreen === 'accountant-workspace' && <AccountantWorkspaceScreen />}
            {currentScreen === 'assets'       && <AssetsScreen />}
            {currentScreen === 'loans'        && <LoansScreen />}
            {currentScreen === 'inventory'    && <InventoryScreen />}
            {currentScreen === 'growth'       && <GrowthIntelligenceScreen />}
            {currentScreen === 'cfo'          && <CFOScreen />}
            {currentScreen === 'productivity' && <ProductivityAssessmentScreen />}
            {currentScreen === 'budget'       && <BudgetScreen />}
            {currentScreen === 'analysis'     && <AnalysisScreen />}
            {currentScreen === 'future-statements' && (
                <ProGate feature="Future Financial Statements" description="Multi-year projected P&L, balance sheet, and cash flow statements built from your real trends and assumptions.">
                    <FutureFinancialStatementsScreen />
                </ProGate>
            )}
            {currentScreen === '2fa'          && <TwoFactorSetupScreen />}
            {currentScreen === 'two-factor-verify' && <TwoFactorVerifyScreen />}
            {currentScreen === 'payment-link' && <PaymentLinkScreen />}
            {currentScreen === 'payment-complete' && <PaymentCompleteScreen />}
            {currentScreen === 'import-transactions'  && <ImportTransactionsScreen />}
            {currentScreen === 'cashflow'       && <CashFlowScreen />}
            {currentScreen === 'payroll'        && <PayrollScreen />}
            {currentScreen === 'reconciliation' && <ReconciliationScreen />}
            {currentScreen === 'credit-worthiness' && (
                <ProGate feature="Credit-Worthiness" description="DSCR, the Five C's of Credit, and an estimated lending capacity range built from your own numbers.">
                    <CreditWorthinessScreen />
                </ProGate>
            )}
            {currentScreen === 'financial-health' && <FinancialHealthScreen />}
            {currentScreen === 'customer-ledger' && <CustomerLedgerScreen />}
            {currentScreen === 'locations' && <LocationsScreen />}
            {currentScreen === 'services' && <ServicesScreen />}
            {currentScreen === 'checkout' && <CheckoutScreen />}
            {currentScreen === 'storefront' && <StorefrontScreen />}
            {currentScreen === 'storefront-settings' && <StorefrontSettingsScreen />}
            {currentScreen === 'online-orders' && <OnlineOrdersScreen />}
            {currentScreen === 'business-passport' && (
                <ProGate feature="Business Passport" description="A continuously-updating, lender-ready summary of your identity, health, risk, and credit readiness — exportable in one tap.">
                    <BusinessPassportScreen />
                </ProGate>
            )}
            {currentScreen === 'scoreboard'    && <ScoreboardScreen />}
            {currentScreen === 'risk-management' && (
                <ProGate feature="Risk Management" description="Stress-test your cash position against an inflation or FX shock and see the exact month you'd run out, before it happens.">
                    <RiskManagementScreen />
                </ProGate>
            )}
            {currentScreen === 'macro-assumptions' && <MacroAssumptionsScreen />}
            {currentScreen === 'macroshield-detail' && (
                <ProGate feature="MacroShield" description="Stress-test your cash position against an inflation or FX shock and see the exact month you'd run out, before it happens.">
                    <MacroShieldDetailScreen />
                </ProGate>
            )}
            {currentScreen === 'financial-assessment' && (
                <ProGate feature="Financial Assessment" description="Root-cause diagnosis of what's actually driving your numbers, SWOT analysis, and an early-warning signal feed.">
                    <FinancialAssessmentScreen />
                </ProGate>
            )}
            {currentScreen === 'action-tracker' && <ActionTrackerScreen />}
            {currentScreen === 'financing-marketplace' && <FinancingMarketplaceScreen />}
            {/* No entry point anywhere in the UI -- reached only by typing
                /admin/financing directly (see getInitialScreenFromUrl in
                OptimizedContexts.tsx). FinancingAdminScreen does its own
                isFinancingAdmin(user?.email) check internally and renders a
                proper "Access Restricted" page (with Header/FooterNav/back
                button) for anyone who fails it -- gating admin access is
                its job, not this switch's. An identical check used to sit
                here too, which meant a non-admin hitting the URL directly
                saw a completely blank screen (nothing else in this list
                matched, so the whole app rendered empty) instead of that
                restricted page, since the component never got to mount and
                run its own check. Both gates called the exact same
                function on the exact same value, so removing the outer one
                changes nothing about who can reach the real admin content
                -- only what a blocked visitor sees. */}
            {currentScreen === 'financing-admin' && <FinancingAdminScreen />}
            {currentScreen === 'onboarding-choice' && <OnboardingChoiceScreen />}
            {currentScreen === 'getting-started' && <GettingStartedScreen />}
            {currentScreen === 'data-integrity' && <DataIntegrityScreen />}
            {currentScreen === 'audit-log' && <AuditLogScreen />}
            {currentScreen === 'security-center' && <SecurityCenterScreen />}
            {currentScreen === 'business-timeline' && <BusinessTimelineScreen />}
            {currentScreen === 'data-permission-centre' && <DataPermissionCentreScreen />}
            {currentScreen === 'upgrade' && <UpgradeScreen />}
        </View>
    );
}

const styles = StyleSheet.create({
    // Centers the mobile-first app screens into a readable column on wide
    // desktop viewports instead of letting single-column rows/cards stretch
    // edge-to-edge. backgroundColor matches Colors.bg so the flanking space
    // reads as intentional letterboxing, not an unstyled void, and stays
    // correct across both the dark and warm-paper themes.
    //
    // 1040, not the original 720 -- 720 read as wasted space on a real
    // 1440px+ laptop/desktop window (reported directly: "the app width for
    // desktop and laptop is not full"). This is the quick, low-risk half of
    // that fix -- shrinks the empty margins noticeably without touching any
    // individual screen's layout. A genuine desktop-optimized (e.g.
    // multi-column) layout for the densest screens is a separate, bigger
    // follow-up, not this change.
    centeredAppColumn: {
        width: '100%',
        maxWidth: 1040,
        alignSelf: 'center',
        backgroundColor: Colors.bg,
        // Screens have their own position:'absolute' FABs/pills anchored
        // with `right`/`bottom` offsets (e.g. Dashboard's quick-add button).
        // Without this, absolute descendants skip past this narrower column
        // and anchor to the full browser viewport instead, poking out past
        // the column's actual right edge on any viewport wider than 1040px.
        position: 'relative',
    },
});

// Starts the offline-sync connectivity watcher once a session exists --
// flushing the queue with no signed-in user would just fail every row on
// RLS. useAuth().user already reflects sign-in/sign-out; each transition
// to a real user re-attempts a flush, which also covers "signed in while
// offline writes from a previous session are still queued."
function OfflineSyncWatcher() {
    const { user } = useAuth();
    useEffect(() => {
        if (!user) return;
        startOfflineSyncWatcher();
    }, [user]);
    return null;
}

// The one shared live diagnosis (performFinancialDiagnosis), computed
// here ONCE and handed down via DiagnosisContext so every one of the
// ~80+ useApp() call sites (Header, FooterNav, every screen) reads the
// same value instead of each independently re-running the full engine on
// every transaction/invoice/loan/inventory/asset change -- see
// DiagnosisContext's own comment in OptimizedContexts.tsx. Also records a
// Health Score History snapshot (healthScoreHistory.ts) from the same
// computation, so the one number Quad360's own stated measure of success
// points at -- "SMEs improving their financial resilience" -- has a real
// trend to show, the same way Financing Readiness already does via
// readinessHistory.
//
// Lives here, below InvoiceProvider, rather than inside FinanceProvider
// itself, because performFinancialDiagnosis needs `invoices`, which
// belongs to a sibling provider FinanceProvider can't reach (see
// recordHealthScoreSnapshot's own comment in OptimizedContexts.tsx) --
// and wraps `children` (unlike a plain watcher) so the context it
// provides actually reaches NavigatorContent and everything under it.
function DiagnosisProvider({ children }: { children: React.ReactNode }) {
    const { transactions, loans, inventory, assets, finance, recordHealthScoreSnapshot } = useFinance();
    const { invoices } = useInvoices();
    const { settings } = useSettings();

    const diagnosis = useMemo(() => {
        if (transactions.length < 5) return null;
        const expenseAvg = getMonthlyExpenseAverage(finance?.expense ?? 0, transactions);
        return performFinancialDiagnosis(
            transactions, invoices, finance?.cashBalance ?? 0, expenseAvg,
            settings?.currency ?? '₦', loans, inventory, assets, settings?.industry,
        );
    }, [transactions, invoices, finance, settings?.currency, settings?.industry, loans, inventory, assets]);

    useEffect(() => {
        if (diagnosis) recordHealthScoreSnapshot(diagnosis);
    }, [diagnosis, recordHealthScoreSnapshot]);

    return <DiagnosisContext.Provider value={diagnosis}>{children}</DiagnosisContext.Provider>;
}

function OtaUpdater() {
    useEffect(() => {
        // OTA updates only apply to native builds, not web or Expo Go dev mode
        if (Platform.OS === 'web') return;
        (async () => {
            try {
                if (__DEV__) return; // skip in development
                const update = await Updates.checkForUpdateAsync();
                if (update.isAvailable) {
                    await Updates.fetchUpdateAsync();
                    await Updates.reloadAsync();
                }
            } catch {
                // silently ignore — dev mode or network unavailable
            }
        })();
    }, []);
    return null;
}

initSentry();

export default function App() {
    // App-wide type system: Plus Jakarta Sans is already the real brand
    // body face (see LandingScreen's own useFonts call) -- loading it once
    // here and defaulting every Text to it retires the system font across
    // the whole product instead of only the marketing page, with no
    // per-screen StyleSheet changes needed. No loading gate, same as
    // LandingScreen -- falls back to the system font instantly and
    // upgrades once loaded, rather than blocking first paint.
    //
    // expo-google-fonts registers each weight as its own distinct font
    // name, not a weight variant of one family, so a single default here
    // can't make every existing fontWeight: 'bold'/'700'/'800' style
    // across the app resolve to a matching bold file on native -- web
    // (this app's primary target) still reads correctly via the browser's
    // own synthetic-bold fallback when no matching weight is registered.
    const [fontsLoaded] = useFonts({
        PlusJakartaSans_400Regular, PlusJakartaSans_500Medium, PlusJakartaSans_600SemiBold,
        PlusJakartaSans_700Bold, PlusJakartaSans_800ExtraBold,
    });
    useEffect(() => {
        if (!fontsLoaded) return;
        (Text as any).defaultProps = (Text as any).defaultProps || {};
        (Text as any).defaultProps.style = [{ fontFamily: 'PlusJakartaSans_400Regular' }, (Text as any).defaultProps.style];
    }, [fontsLoaded]);

    return (
        <SafeAreaProvider>
            <ErrorBoundary>
                <AuthProvider>
                    <SettingsProvider>
                        <FinanceProvider>
                            <GoalProvider>
                                <InvoiceProvider>
                                    <BillProvider>
                                        <OtaUpdater />
                                        <OfflineSyncWatcher />
                                        <DiagnosisProvider>
                                            <ErrorBoundary>
                                                <NavigatorContent />
                                            </ErrorBoundary>
                                        </DiagnosisProvider>
                                        <AlertHost />
                                        <SyncStatusBanner />
                                    </BillProvider>
                                </InvoiceProvider>
                            </GoalProvider>
                        </FinanceProvider>
                    </SettingsProvider>
                </AuthProvider>
            </ErrorBoundary>
        </SafeAreaProvider>
    );
}
// Deploy: Wed Jul 15 00:45:47 UTC 2026
