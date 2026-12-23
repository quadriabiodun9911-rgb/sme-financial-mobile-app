import React, { useMemo, useState, useEffect } from 'react';
import {
    SafeAreaView, ScrollView, View, Text,
    TouchableOpacity, StyleSheet, Dimensions, Share, TextInput, Platform,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { t, TranslationKey, Language } from '../utils/i18n';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FocusTaskBanner from '../components/FocusTaskBanner';
import FooterNav from '../components/FooterNav';
import InfoTip from '../components/InfoTip';
import { canWriteBusinessData } from '../utils/rolePermissions';
import AgingReport from '../components/AgingReport';
import PeriodComparisonTable from '../components/PeriodComparisonTable';
import BalanceSheetComparisonTable from '../components/BalanceSheetComparisonTable';
import CashFlowComparisonTable from '../components/CashFlowComparisonTable';
import StockSalesComparisonTable from '../components/StockSalesComparisonTable';
import TaxSummary from '../components/TaxSummary';
import TaxFilingReadinessTab from '../components/TaxFilingReadinessTab';
import TaxPlanningTab from '../components/TaxPlanningTab';
import { computeFinancialRatiosDashboard } from '../utils/financialRatiosEngine';
import RatioReadingRow from '../components/RatioReadingRow';
import CustomerProfitability from '../components/CustomerProfitability';
import ProjectProfitability from '../components/ProjectProfitability';
import ProductPerformance from '../components/ProductPerformance';
import GrowthOutlook from '../components/GrowthOutlook';
import MultiYearTrends from '../components/MultiYearTrends';
import QualityOfGrowthTab from '../components/QualityOfGrowthTab';
import CashFlowHealthTab from '../components/CashFlowHealthTab';
import WorkingCapitalHealthTab from '../components/WorkingCapitalHealthTab';
import ReceivablesPayrollCashImpact from '../components/ReceivablesPayrollCashImpact';
import NextStepLink from '../components/NextStepLink';
import CashFlowStatement from '../components/CashFlowStatement';
import DataQualityBadge from '../components/DataQualityBadge';
import AccrualCashFlow from '../components/AccrualCashFlow';
import ProfitAndLossStatement from '../components/ProfitAndLossStatement';
import { computeRevenueByPaymentMethod } from '../utils/revenueByPaymentMethod';
import { computeSalesMix } from '../utils/salesMix';
import { computeSalesByStaff } from '../utils/salesByStaff';
import { computeExpensesByStaff } from '../utils/expensesByStaff';
import BalanceSheetStatement from '../components/BalanceSheetStatement';
import LiabilitiesWorklistCard from '../components/LiabilitiesWorklistCard';
import ChangesInEquityStatement from '../components/ChangesInEquityStatement';
import { computeChangesInEquity } from '../utils/changesInEquity';
import CashFlowFormalStatement from '../components/CashFlowFormalStatement';
import GroupedBarChart from '../components/GroupedBarChart';
import { computeBalanceSheetTrend } from '../utils/balanceSheetTrend';
import { computeAllTimeMonthlyBuckets } from '../utils/trendAnalysis';
import { filterByPeriod, filterByDateRange, getPreviousPeriodRange, computeFinance, computeAssetCurrentValue, computeMonthlyTrend, computeEnhancedPnL, computeProperCashFlow, computeWorkingCapitalMetrics, classifyBusinessSize, sizeLabel, transactionsToCSV, formatCurrency, ReportPeriod, MonthlyPoint, DateRange } from '../utils/finance';
import { trackReportViewed, trackDataExported } from '../utils/analytics';
import { auditEvents } from '../utils/auditLog';
import { FinanceData, Transaction } from '../types';
import DateInput from '../components/DateInput';
import { InventoryItem } from '../types';
import { generatePDF, sharePDF } from '../utils/pdfExport';
import { computeInventoryValue, computeInventoryWriteDownTotal } from '../utils/stockVelocity';
import { computeMarginPct } from '../utils/priceHistory';
import { computeLocationComparison } from '../utils/locationComparison';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { localDateStr, localMonthStr, addMonthsClamped } from '../utils/localDate';

// ─── Section groups ────────────────────────────────────────────────────────────
type SectionKey = 'statements' | 'customers' | 'tax' | 'growth';

const SECTIONS: { key: SectionKey; labelKey: TranslationKey; icon: IconName; desc: string }[] = [
    { key: 'statements', labelKey: 'reportsSectionStatements', icon: 'bar-chart-2', desc: 'Balance Sheet, Profit & Loss, Inventory, Cash Flow' },
    { key: 'customers',  labelKey: 'reportsSectionCustomers',  icon: 'dollar-sign', desc: 'Who Owes Me - Unpaid Invoices' },
    { key: 'tax',        labelKey: 'reportsSectionTax',        icon: 'clipboard',   desc: 'Tax Summary and Obligations' },
    { key: 'growth',     labelKey: 'reportsSectionGrowth',     icon: 'zap',         desc: 'Growth Trends & Scenarios, Best Customers & Products' },
];

type SubTab =
    | 'balancesheet' | 'pnl' | 'inventory' | 'accrual' | 'changesInEquity'
    | 'aging'
    | 'tax' | 'tax-filing' | 'tax-planning'
    | 'cashflow' | 'cashhealth' | 'workingcapitalhealth' | 'receivables-payroll'
    | 'growth' | 'history' | 'quality' | 'customers' | 'products' | 'projects'
    | 'locations';

const SECTION_TABS: Record<SectionKey, { key: SubTab; labelKey: TranslationKey }[]> = {
    statements: [
        { key: 'balancesheet', labelKey: 'reportsTabBalanceSheet' },
        { key: 'pnl',          labelKey: 'reportsTabPnl' },
        { key: 'changesInEquity', labelKey: 'reportsTabChangesInEquity' },
        { key: 'cashflow',     labelKey: 'reportsTabCashFlowStatement' },
        { key: 'cashhealth',   labelKey: 'reportsTabCashFlowHealth' },
        { key: 'workingcapitalhealth', labelKey: 'reportsTabWorkingCapitalHealth' },
        { key: 'receivables-payroll', labelKey: 'reportsTabFeePayrollCashFlow' },
        { key: 'inventory',    labelKey: 'reportsTabStock' },
        { key: 'accrual',      labelKey: 'reportsTabAccrualVsCash' },
        { key: 'locations',    labelKey: 'reportsTabLocationComparison' },
    ],
    customers: [
        { key: 'aging', labelKey: 'reportsTabWhoOwesMe' },
    ],
    tax: [
        { key: 'tax',          labelKey: 'reportsTabTaxSummary' },
        { key: 'tax-filing',   labelKey: 'reportsTabFilingReadiness' },
        { key: 'tax-planning', labelKey: 'reportsTabTaxPlanning' },
    ],
    growth: [
        { key: 'growth',    labelKey: 'reportsTabGrowthTrendsScenarios' },
        { key: 'history',   labelKey: 'reportsTabMultiYearHistory' },
        { key: 'quality',   labelKey: 'reportsTabQualityOfGrowth' },
        { key: 'customers', labelKey: 'reportsTabBestCustomers' },
        { key: 'products',  labelKey: 'reportsTabBestProducts' },
        { key: 'projects',  labelKey: 'reportsTabProjects' },
    ],
};

const PERIOD_AWARE: SubTab[] = ['balancesheet', 'pnl', 'aging', 'tax', 'inventory'];

const PERIODS: { key: ReportPeriod; labelKey: TranslationKey }[] = [
    { key: 'month',   labelKey: 'reportsPeriodMonthly' },
    { key: 'quarter', labelKey: 'reportsPeriodQuarterly' },
    { key: 'year',    labelKey: 'reportsPeriodYearly' },
    { key: 'all',     labelKey: 'reportsPeriodAllTime' },
    { key: 'custom',  labelKey: 'reportsPeriodCustom' },
];

export default function ReportsScreen() {
    const { finance: allFinance, settings, updateSettings, transactions, assets, loans: loansList, navParams, inventory, invoices, setCurrentScreen, navigate, user, isDemoMode, badDebtProvisions, receivableWriteOffs, inventoryWriteDowns, staff, locations, selectedLocationId, language } = useApp() as ReturnType<typeof useApp>;
    const { currency, targetMargin } = settings;
    const businessName = user?.businessName || 'Your Business';

    // Filters only the period-based figures (P&L, the Balance Sheet tab's
    // "Simple View" quick-glance cards, Working Capital). The formal,
    // point-in-time statements (Balance Sheet, Cash Flow, Changes in Equity)
    // intentionally keep reading raw `transactions` below -- cash, assets and
    // loans aren't split per location in this app's model, so a cumulative
    // snapshot can only ever be business-wide. allFinance/the Business Health
    // Score are untouched by this for the same reason.
    const viewingLocation = useMemo(
        () => selectedLocationId ? locations.find(l => l.id === selectedLocationId) ?? null : null,
        [locations, selectedLocationId],
    );
    const locationTransactions = useMemo(
        () => viewingLocation ? transactions.filter(tx => tx.locationId === viewingLocation.id) : transactions,
        [transactions, viewingLocation],
    );
    const locationInvoices = useMemo(
        () => viewingLocation ? invoices.filter(i => i.locationId === viewingLocation.id) : invoices,
        [invoices, viewingLocation],
    );

    const [showLanding, setShowLanding] = useState(false);
    const [section, setSection]       = useState<SectionKey>('statements');
    const [activeTab, setActiveTab]   = useState<SubTab>('balancesheet');

    // A business registered as pure "Service" (not "Product"/"Both") has no
    // physical stock, by definition -- Stock and Best Products are a
    // permanent dead end for it, not tabs that just happen to be empty
    // today. Filters the STATIC SECTION_TABS definition at render time
    // rather than forking it, so every other lookup against SECTION_TABS
    // (deep-link validation, section switching) stays a single source of
    // truth.
    const isServiceOnly = settings?.businessType === 'service';
    // Location Comparison is a dead end the same way Stock is for a
    // service-only business -- nothing to compare with only one location.
    const hasMultipleLocations = locations.filter(l => l.isActive).length > 1;
    const visibleTabsFor = (s: SectionKey) => SECTION_TABS[s].filter(tb =>
        !(isServiceOnly && (tb.key === 'inventory' || tb.key === 'products')) &&
        !(tb.key === 'locations' && !hasMultipleLocations)
    );

    // Fires on every tab switch, including the initial default tab, so it's
    // one effect rather than adding a track call to each of the ~20 tab
    // buttons individually.
    useEffect(() => {
        if (!isDemoMode) trackReportViewed(activeTab);
    }, [activeTab, isDemoMode]);
    const [period, setPeriod]         = useState<ReportPeriod>('all');
    const [showComparison, setShowComparison] = useState(false);
    // Formal statement is the default view for everyone, not just when
    // preparing something for a lender — "Show Simple View" switches to the
    // plain-English cards for whoever prefers those instead. P&L has no such
    // toggle anymore: the formal statement is its only view.
    const [showFormalBS, setShowFormalBS]   = useState(true);
    const [showFormalCF, setShowFormalCF]   = useState(true);
    const today = localDateStr();
    // Net of any active NRV write-downs (IFRS for SMEs 13.19-13.21) -- the
    // Balance Sheet's own "Inventory" line wants carrying value, not raw
    // cost. computeInventoryValue's own gross figure (the Inventory report
    // tab below, stock-at-cost views) is left alone -- "what did I pay for
    // this stock" is a different question from "what's it worth now."
    const inventoryValue = useMemo(
        () => computeInventoryValue(inventory) - computeInventoryWriteDownTotal(inventoryWriteDowns),
        [inventory, inventoryWriteDowns],
    );
    const [customRange, setCustomRange] = useState<DateRange>({ from: today, to: today });

    const filteredTx = useMemo(() => {
        if (period === 'custom') return filterByDateRange(locationTransactions, customRange);
        return filterByPeriod(locationTransactions, period);
    }, [locationTransactions, period, customRange]);
    // computeEnhancedPnL sums these directly as period expense, with no
    // location awareness of its own -- passing the full business-wide
    // arrays here while `filteredTx` is location-filtered would put every
    // other location's bad debt, write-offs, and stock write-downs onto
    // THIS location's P&L. Filtered by the underlying transaction/
    // inventory item's own locationId, since none of these three carry one
    // directly.
    const locationBadDebtProvisions = useMemo(() => {
        if (!viewingLocation) return badDebtProvisions;
        const ids = new Set(locationTransactions.map(tx => tx.id));
        return badDebtProvisions.filter(p => ids.has(p.transactionId));
    }, [badDebtProvisions, locationTransactions, viewingLocation]);
    const locationReceivableWriteOffs = useMemo(() => {
        if (!viewingLocation) return receivableWriteOffs;
        const ids = new Set(locationTransactions.map(tx => tx.id));
        return receivableWriteOffs.filter(w => ids.has(w.transactionId));
    }, [receivableWriteOffs, locationTransactions, viewingLocation]);
    const locationInventoryWriteDowns = useMemo(() => {
        if (!viewingLocation) return inventoryWriteDowns;
        const ids = new Set(inventory.filter(i => i.locationId === viewingLocation.id).map(i => i.id));
        return inventoryWriteDowns.filter(w => ids.has(w.inventoryItemId));
    }, [inventoryWriteDowns, inventory, viewingLocation]);
    // Same period window as filteredTx, but deliberately over EVERY
    // location's transactions -- the Location Comparison tab's whole job is
    // comparing them side by side, so it can't start from whichever one the
    // Header happens to have selected.
    const periodTxAllLocations = useMemo(() => {
        if (period === 'custom') return filterByDateRange(transactions, customRange);
        return filterByPeriod(transactions, period);
    }, [transactions, period, customRange]);
    const locationComparison = useMemo(
        () => computeLocationComparison(locations, periodTxAllLocations, invoices, inventory, receivableWriteOffs),
        [locations, periodTxAllLocations, invoices, inventory, receivableWriteOffs],
    );
    const activeAssets = useMemo(() => assets.filter((a: any) => a.status === 'active'), [assets]);
    const registeredAssetsValue = useMemo(
        () => activeAssets.reduce((sum: number, a: any) => sum + computeAssetCurrentValue(a), 0),
        [activeAssets],
    );
    const finance = useMemo(
        () => computeFinance(filteredTx, settings, registeredAssetsValue, activeAssets),
        [filteredTx, settings, registeredAssetsValue, activeAssets]
    );
    const trend      = useMemo(() => computeMonthlyTrend(locationTransactions, 6), [locationTransactions]);
    // Operating Margin / Cash Ratio / Debt-to-Cash-Flow -- the three
    // genuinely new readings financialRatiosEngine.ts adds beyond what
    // already existed elsewhere (see that file's own doc comment). Used to
    // live bundled together on Fractional CFO's Finance tab; split across
    // the three Reports tabs each one is actually about, instead of a
    // dedicated "ratios" tab of its own. All-time figures (allFinance/
    // transactions/loansList), not the period-filtered ones above, matching
    // how this engine was always called from CFOScreen.
    const ratiosDashboard = useMemo(
        () => computeFinancialRatiosDashboard(allFinance, loansList, transactions, inventory, registeredAssetsValue),
        [allFinance, loansList, transactions, inventory, registeredAssetsValue]
    );
    const operatingMarginReading = ratiosDashboard.categories.find(c => c.key === 'profitability')?.readings.find(r => r.key === 'operatingMargin');
    const cashRatioReading = ratiosDashboard.categories.find(c => c.key === 'liquidity')?.readings.find(r => r.key === 'cashRatio');
    // 'month'/'quarter'/'year'/'all' all run a trailing window through to
    // NOW (filterByPeriod only applies a start cutoff) -- only 'custom' has
    // its own fixed end date, which must be respected as-is rather than
    // extended to today. See computeEnhancedPnL's periodEndOverride comment
    // for why this matters specifically for badDebtExpense.
    const pnlPeriodEnd = period === 'custom' ? customRange.to : today;
    const enhPnL     = useMemo(
        () => computeEnhancedPnL(filteredTx, assets, locationBadDebtProvisions, locationReceivableWriteOffs, locationInventoryWriteDowns, pnlPeriodEnd),
        [filteredTx, assets, locationBadDebtProvisions, locationReceivableWriteOffs, locationInventoryWriteDowns, pnlPeriodEnd]
    );
    // Exactly the transactions enhPnL.revenue was summed from -- see
    // computeEnhancedPnL's own revenue line -- so the P&L's drill-down
    // panel can never disagree with the total it's explaining.
    const revenueTransactions = useMemo(() => filteredTx.filter(tx => tx.type === 'income'), [filteredTx]);
    const wcMetrics  = useMemo(() => computeWorkingCapitalMetrics(filteredTx, locationInvoices, receivableWriteOffs, inventoryValue), [filteredTx, locationInvoices, receivableWriteOffs, inventoryValue]);
    const revenueByPaymentMethod = useMemo(() => computeRevenueByPaymentMethod(filteredTx), [filteredTx]);
    const salesMix = useMemo(() => computeSalesMix(filteredTx), [filteredTx]);
    const salesByStaff = useMemo(() => computeSalesByStaff(filteredTx), [filteredTx]);
    const expensesByStaff = useMemo(() => computeExpensesByStaff(filteredTx), [filteredTx]);
    const bizSize    = classifyBusinessSize(enhPnL.revenue);

    const prevFinance = useMemo(() => {
        if (period === 'all' || period === 'custom') return null;
        const { previous } = getPreviousPeriodRange(period);
        const prevTx = filterByDateRange(locationTransactions, previous);
        return computeFinance(prevTx, settings);
    }, [period, locationTransactions, settings]);

    // Shared with BalanceSheetComparisonTable below (same manual-entry
    // fields feeding both) so the formal Balance Sheet statement's figures
    // never drift from what that trend table already shows.
    const manualBalances = useMemo(() => ({
        stockValue: inventoryValue,
        manualEquipment: parseFloat(settings.openingAssets) || 0,
        otherAssets: parseFloat(settings.openingOtherAssets) || 0,
        otherLiabilities: parseFloat(settings.openingLiabilities) || 0,
    }), [inventoryValue, settings.openingAssets, settings.openingOtherAssets, settings.openingLiabilities]);

    // computeAllTimeMonthlyBuckets only returns months that actually have a
    // transaction dated in them -- fine for trend/MoM math, but these two
    // memos are explicitly "as of TODAY" snapshots, and a business whose
    // most recent transaction isn't dated this month would otherwise get
    // "as of today" figures frozen at that older month: cash/AR/equity
    // wouldn't move, and a bad-debt provision or write-off raised today
    // (dated today, via the Aging Report) would silently fail to appear in
    // either statement until some transaction eventually lands in the
    // current month. Backfilling today's month key (when there's at least
    // some history to extend) gives computeBalanceSheetTrend/
    // computeChangesInEquity a same-figures-carried-forward point ending
    // today to actually attach today-dated provisions/write-offs to -- a
    // business with zero transactions ever still correctly gets no point
    // at all (nothing to show).
    const monthKeysThroughToday = (txs: Transaction[]): string[] => {
        const keys = computeAllTimeMonthlyBuckets(txs).map(m => m.month);
        const currentMonth = localMonthStr();
        if (keys.length > 0 && keys[keys.length - 1] !== currentMonth) keys.push(currentMonth);
        return keys;
    };

    // "As of today" snapshot for the formal Balance Sheet -- the most recent
    // monthly point computeBalanceSheetTrend produces, capped at today.
    const balanceSheetPoint = useMemo(() => {
        const monthKeys = monthKeysThroughToday(transactions);
        const points = computeBalanceSheetTrend('monthly', monthKeys, transactions, assets, loansList, manualBalances, badDebtProvisions, receivableWriteOffs);
        return points.length > 0 ? points[points.length - 1] : null;
    }, [transactions, assets, loansList, manualBalances, badDebtProvisions, receivableWriteOffs]);

    // Exactly the transactions balanceSheetPoint's cashOnHand/
    // accountsReceivable were built from (same predicates
    // cashOnHandAsOf/accountsReceivableAsOf use internally, see
    // balanceSheetTrend.ts) -- mirrors revenueTransactions above, so the
    // Balance Sheet's drill-down panels can never disagree with the totals
    // they're explaining.
    const balanceSheetCashTransactions = useMemo(
        () => transactions.filter(tx => tx.date && tx.date <= today && (tx.status ?? 'paid') === 'paid'),
        [transactions, today]
    );
    const balanceSheetReceivableTransactions = useMemo(() => {
        const writtenOffByToday = new Set(receivableWriteOffs.filter(w => w.date && w.date <= today).map(w => w.transactionId));
        return transactions.filter(tx => tx.type === 'income' && tx.date && tx.date <= today && (tx.status === 'pending' || tx.status === 'overdue') && !writtenOffByToday.has(tx.id));
    }, [transactions, receivableWriteOffs, today]);

    // Most recent month with data -- same "latest point" convention as
    // balanceSheetPoint above, just for the Statement of Changes in Equity.
    const changesInEquityPoint = useMemo(() => {
        const monthKeys = monthKeysThroughToday(transactions);
        const points = computeChangesInEquity(monthKeys, transactions, assets, loansList, settings, manualBalances, badDebtProvisions, receivableWriteOffs, inventoryWriteDowns);
        return points.length > 0 ? points[points.length - 1] : null;
    }, [transactions, assets, loansList, settings, manualBalances, badDebtProvisions, receivableWriteOffs, inventoryWriteDowns]);

    // Real calendar dates for the selected period, matching filterByPeriod's
    // own rolling-window logic -- a lender reading "For the period" wants an
    // actual date range, not a relative label like "Last 30 days".
    const periodDateLabel = useMemo(() => {
        const fmtDate = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
        const todayLabel = fmtDate(today);
        if (period === 'custom') return `For the period ${fmtDate(customRange.from)} – ${fmtDate(customRange.to)}`;
        if (period === 'all') {
            const dates = filteredTx.map(tx => tx.date).filter(Boolean).sort();
            if (dates.length === 0) return `As of ${todayLabel}`;
            return `For the period ${fmtDate(dates[0])} – ${todayLabel}`;
        }
        const now = new Date();
        // addMonthsClamped -- see finance.ts's filterByPeriod, whose exact
        // date range this label describes. Plain setMonth/setFullYear
        // rolled a day that doesn't exist in the target month forward,
        // silently shrinking the labeled range near a month-end (and it
        // must agree with the actual filter, not just look right).
        const cutoff = period === 'month' ? addMonthsClamped(now, -1)
            : period === 'quarter' ? addMonthsClamped(now, -3)
            : addMonthsClamped(now, -12);
        return `For the period ${fmtDate(localDateStr(cutoff))} – ${todayLabel}`;
    }, [period, customRange, filteredTx, today]);

    const asOfLabel = useMemo(
        () => `As of ${new Date(today + 'T00:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}`,
        [today]
    );

    // computeProperCashFlow always runs over full history (not the period
    // filter) -- CashFlowStatement.tsx already calls it this way, and the
    // formal version reuses that same figure rather than a second one.
    const properCashFlow = useMemo(() => computeProperCashFlow(transactions, assets), [transactions, assets]);
    const cashFlowSinceLabel = useMemo(() => {
        const fmtDate = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
        const dates = transactions.map(tx => tx.date).filter(Boolean).sort();
        const todayLabel = fmtDate(today);
        if (dates.length === 0) return `As of ${todayLabel}`;
        return `Since records began (${fmtDate(dates[0])}) through ${todayLabel}`;
    }, [transactions, today]);

    // Deep-link from navParams (e.g. from Dashboard or Insights)
    useEffect(() => {
        if (navParams?.reportSection) {
            const s = navParams.reportSection as SectionKey;
            const validSection = SECTIONS.find(sec => sec.key === s);
            if (!validSection) return;
            setSection(s);
            if (navParams.reportTab && visibleTabsFor(s).some((tb: { key: SubTab; labelKey: TranslationKey }) => tb.key === navParams.reportTab)) {
                setActiveTab(navParams.reportTab as SubTab);
            } else {
                setActiveTab(visibleTabsFor(s)[0].key);
            }
            setShowLanding(false);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const periodActive = PERIOD_AWARE.includes(activeTab);
    const visibleSections = isServiceOnly
        ? SECTIONS.map(s => s.key === 'statements' ? { ...s, desc: 'Balance Sheet, P&L, Cash Flow' } : s)
        : SECTIONS;

    const handleSectionChange = (s: SectionKey) => {
        const tabs = visibleTabsFor(SECTION_TABS[s] ? s : 'statements');
        setSection(SECTION_TABS[s] ? s : 'statements');
        setActiveTab(tabs[0].key);
    };

    const exportPnL = async () => {
        const csv = transactionsToCSV(filteredTx);
        if (!isDemoMode) { trackDataExported(); auditEvents.dataExport(); }
        if (Platform.OS === 'web') {
            const blob = new Blob([csv], { type: 'text/csv' });
            const url  = URL.createObjectURL(blob);
            const a    = document.createElement('a');
            a.href = url; a.download = 'quad360-pnl.csv'; a.click();
            URL.revokeObjectURL(url);
        } else {
            await Share.share({ message: csv, title: 'P&L Export' });
        }
    };

    return (
        <SafeAreaView style={styles.safe}>
            <Header />

            {/* ── Landing page ─────────────────────────────────────── */}
            {showLanding ? (
                <ScrollView style={styles.landingScroll} contentContainerStyle={styles.landingPad}>
                    <Text style={styles.landingTitle}>{t(language, 'reportsLandingTitle')}</Text>
                    <Text style={styles.landingSub}>{t(language, 'reportsLandingSubtitle')}</Text>

                    {/* ── MONEY Section ───────────────────────────────────── */}
                    <View style={styles.sectionTitleRow}>
                        <Icon name="dollar-sign" size={13} color={Colors.textMuted} />
                        <Text style={styles.reportGroupHeader}>{t(language, 'reportsGroupMoney')}</Text>
                    </View>
                    {[
                        { icon: 'bar-chart-2' as IconName, label: t(language, 'reportsTabPnl'), sub: t(language, 'reportsLandingPnlSub'), section: 'statements' as SectionKey, tab: 'pnl' as SubTab },
                        { icon: 'droplet' as IconName, label: t(language, 'reportsLandingCashFlowLabel'), sub: t(language, 'reportsLandingCashFlowSub'), section: 'statements' as SectionKey, tab: 'cashflow' as SubTab },
                    ].map(item => (
                        <TouchableOpacity
                            key={item.tab}
                            style={styles.landingCard}
                            onPress={() => {
                                setSection(item.section);
                                setActiveTab(item.tab);
                                setShowLanding(false);
                            }}
                        >
                            <View style={styles.landingCardIconBadge}>
                                <Icon name={item.icon} size={18} color={Colors.primary} />
                            </View>
                            <View style={styles.landingCardText}>
                                <Text style={styles.landingCardLabel}>{item.label}</Text>
                                <Text style={styles.landingCardSub}>{item.sub}</Text>
                            </View>
                            <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                        </TouchableOpacity>
                    ))}

                    {/* ── CUSTOMERS Section ───────────────────────────────── */}
                    <View style={styles.sectionTitleRow}>
                        <Icon name="users" size={13} color={Colors.textMuted} />
                        <Text style={styles.reportGroupHeader}>{t(language, 'reportsGroupCustomers')}</Text>
                    </View>
                    {[
                        { icon: 'dollar-sign' as IconName, label: t(language, 'reportsTabWhoOwesMe'), sub: t(language, 'reportsLandingWhoOwesMeSub'), section: 'customers' as SectionKey, tab: 'aging' as SubTab },
                        { icon: 'file-text' as IconName, label: t(language, 'invoices'), sub: t(language, 'reportsLandingInvoicesSub'), section: 'customers' as SectionKey, tab: 'aging' as SubTab },
                    ].map(item => (
                        <TouchableOpacity
                            key={item.tab + item.label}
                            style={styles.landingCard}
                            onPress={() => {
                                setSection(item.section);
                                setActiveTab(item.tab);
                                setShowLanding(false);
                            }}
                        >
                            <View style={styles.landingCardIconBadge}>
                                <Icon name={item.icon} size={18} color={Colors.primary} />
                            </View>
                            <View style={styles.landingCardText}>
                                <Text style={styles.landingCardLabel}>{item.label}</Text>
                                <Text style={styles.landingCardSub}>{item.sub}</Text>
                            </View>
                            <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                        </TouchableOpacity>
                    ))}

                    {/* ── BUSINESS Section ────────────────────────────────── */}
                    <View style={styles.sectionTitleRow}>
                        <Icon name="briefcase" size={13} color={Colors.textMuted} />
                        <Text style={styles.reportGroupHeader}>{t(language, 'reportsGroupBusiness')}</Text>
                    </View>
                    {[
                        { icon: 'trending-up' as IconName, label: t(language, 'growth'), sub: t(language, 'reportsLandingGrowthSub'), section: 'growth' as SectionKey, tab: 'growth' as SubTab },
                        { icon: 'award' as IconName, label: t(language, 'reportsLandingBusinessWorthLabel'), sub: t(language, 'reportsLandingBusinessWorthSub'), section: 'statements' as SectionKey, tab: 'balancesheet' as SubTab },
                    ].map(item => (
                        <TouchableOpacity
                            key={item.tab + item.label}
                            style={styles.landingCard}
                            onPress={() => {
                                setSection(item.section);
                                setActiveTab(item.tab);
                                setShowLanding(false);
                            }}
                        >
                            <View style={styles.landingCardIconBadge}>
                                <Icon name={item.icon} size={18} color={Colors.primary} />
                            </View>
                            <View style={styles.landingCardText}>
                                <Text style={styles.landingCardLabel}>{item.label}</Text>
                                <Text style={styles.landingCardSub}>{item.sub}</Text>
                            </View>
                            <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                        </TouchableOpacity>
                    ))}
                    {/* Business Health & SWOT lives on its own page now (not a
                        Reports section) — this links straight there instead of
                        redirecting through a dead-end tab. */}
                    <TouchableOpacity
                        style={styles.landingCard}
                        onPress={() => setCurrentScreen('financial-assessment')}
                    >
                        <View style={styles.landingCardIconBadge}>
                            <Icon name="activity" size={18} color={Colors.primary} />
                        </View>
                        <View style={styles.landingCardText}>
                            <Text style={styles.landingCardLabel}>{t(language, 'reportsLandingBusinessHealthLabel')}</Text>
                            <Text style={styles.landingCardSub}>{t(language, 'reportsLandingBusinessHealthSub')}</Text>
                        </View>
                        <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                    </TouchableOpacity>

                    {/* ── PLANNING Section ────────────────────────────────── —
                        used to be its own "Planning & Forecasts" Reports
                        section duplicating three More-menu screens (Cash
                        Flow Safety & Reserve, Loans & Debt structure, Asset
                        productivity/replacement). These link straight to
                        the one real home each now has, instead of a second,
                        duplicate copy living here. */}
                    <View style={styles.sectionTitleRow}>
                        <Icon name="trending-up" size={13} color={Colors.textMuted} />
                        <Text style={styles.reportGroupHeader}>{t(language, 'reportsGroupPlanning')}</Text>
                    </View>
                    {[
                        { icon: 'shield' as IconName, label: t(language, 'reportsLandingCashFlowSafetyLabel'), sub: t(language, 'reportsLandingCashFlowSafetySub'), onPress: () => navigate('cashflow', { tab: 'safety' }) },
                        { icon: 'percent' as IconName, label: t(language, 'reportsLandingLoansDebtLabel'), sub: t(language, 'reportsLandingLoansDebtSub'), onPress: () => setCurrentScreen('loans') },
                        { icon: 'briefcase' as IconName, label: t(language, 'assets'), sub: t(language, 'reportsLandingAssetsSub'), onPress: () => setCurrentScreen('assets') },
                    ].map(item => (
                        <TouchableOpacity key={item.label} style={styles.landingCard} onPress={item.onPress}>
                            <View style={styles.landingCardIconBadge}>
                                <Icon name={item.icon} size={18} color={Colors.primary} />
                            </View>
                            <View style={styles.landingCardText}>
                                <Text style={styles.landingCardLabel}>{item.label}</Text>
                                <Text style={styles.landingCardSub}>{item.sub}</Text>
                            </View>
                            <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                        </TouchableOpacity>
                    ))}

                    {/* ── TAX Section ────────────────────────────────────── */}
                    <View style={styles.sectionTitleRow}>
                        <Icon name="clipboard" size={13} color={Colors.textMuted} />
                        <Text style={styles.reportGroupHeader}>{t(language, 'reportsGroupTax')}</Text>
                    </View>
                    {[
                        { icon: 'clipboard' as IconName, label: t(language, 'reportsTabTaxSummary'), sub: t(language, 'reportsLandingTaxSummarySub'), section: 'tax' as SectionKey, tab: 'tax' as SubTab },
                    ].map(item => (
                        <TouchableOpacity
                            key={item.tab}
                            style={styles.landingCard}
                            onPress={() => {
                                setSection(item.section);
                                setActiveTab(item.tab);
                                setShowLanding(false);
                            }}
                        >
                            <View style={styles.landingCardIconBadge}>
                                <Icon name={item.icon} size={18} color={Colors.primary} />
                            </View>
                            <View style={styles.landingCardText}>
                                <Text style={styles.landingCardLabel}>{item.label}</Text>
                                <Text style={styles.landingCardSub}>{item.sub}</Text>
                            </View>
                            <Icon name="chevron-right" size={18} color={Colors.textMuted} />
                        </TouchableOpacity>
                    ))}
                </ScrollView>
            ) : (
            <>
            {/* ── Back to landing ───────────────────────────────────── */}
            <TouchableOpacity style={styles.backToLanding} onPress={() => setShowLanding(true)}>
                <Icon name="chevron-left" size={14} color={Colors.primary} />
                <Text style={styles.backToLandingText}>{t(language, 'reportsBackToAllReports')}</Text>
            </TouchableOpacity>

            {navParams?.focusTask && (
                <View style={{ paddingHorizontal: 16 }}>
                    <FocusTaskBanner focusTask={navParams.focusTask} />
                </View>
            )}

            {/* ── Section picker ────────────────────────────────────── */}
            <View style={styles.sectionRow}>
                {visibleSections.map(s => (
                    <TouchableOpacity
                        key={s.key}
                        style={[styles.sectionBtn, section === s.key && styles.sectionBtnActive]}
                        onPress={() => handleSectionChange(s.key)}
                    >
                        <Icon name={s.icon} size={15} color={section === s.key ? Colors.primary : Colors.textMuted} />
                        <Text style={[styles.sectionText, section === s.key && styles.sectionTextActive]}>
                            {t(language, s.labelKey)}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>

            {/* ── Sub-tab row ───────────────────────────────────────── */}
            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.subTabBar}
                contentContainerStyle={styles.subTabContent}
            >
                {visibleTabsFor(section).map(tab => (
                    <TouchableOpacity
                        key={tab.key}
                        style={[styles.subTab, activeTab === tab.key && styles.subTabActive]}
                        onPress={() => setActiveTab(tab.key)}
                    >
                        <Text style={[styles.subTabText, activeTab === tab.key && styles.subTabTextActive]}>
                            {t(language, tab.labelKey)}
                        </Text>
                    </TouchableOpacity>
                ))}
            </ScrollView>

            <DataQualityBadge transactions={transactions} reconciliation={{ lastReconciledAt: settings.lastReconciledAt, lastReconciliationMatchedPct: settings.lastReconciliationMatchedPct }} />

            {/* ── Period filter ─────────────────────────────────────── */}
            {periodActive && (
                <>
                    <View style={styles.periodRow}>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                            {PERIODS.map(p => (
                                <TouchableOpacity
                                    key={p.key}
                                    style={[styles.periodBtn, period === p.key && styles.periodBtnActive]}
                                    onPress={() => { setPeriod(p.key); setShowComparison(false); }}
                                >
                                    <Text style={[styles.periodText, period === p.key && styles.periodTextActive]}>
                                        {t(language, p.labelKey)}
                                    </Text>
                                </TouchableOpacity>
                            ))}
                        </ScrollView>
                        {period !== 'all' && period !== 'custom' && (
                            <TouchableOpacity
                                style={[styles.periodBtn, showComparison && styles.periodBtnActive, { marginLeft: 6 }]}
                                onPress={() => setShowComparison(v => !v)}
                            >
                                <Text style={[styles.periodText, showComparison && styles.periodTextActive]}>{t(language, 'reportsCompareBtn')}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                    {period === 'custom' && (
                        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: Colors.bg, borderBottomWidth: 1, borderBottomColor: Colors.border }}>
                            <View style={{ flex: 1 }}>
                                <Text style={{ fontSize: 10, color: Colors.textMuted, marginBottom: 4 }}>{t(language, 'reportsFromLabel')}</Text>
                                <DateInput value={customRange.from} onChange={v => setCustomRange(r => ({ ...r, from: v }))} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={{ fontSize: 10, color: Colors.textMuted, marginBottom: 4 }}>{t(language, 'reportsToLabel')}</Text>
                                <DateInput value={customRange.to} onChange={v => setCustomRange(r => ({ ...r, to: v }))} />
                            </View>
                        </View>
                    )}
                    {showComparison && prevFinance && period !== 'all' && period !== 'custom' && (
                        <ComparisonBanner current={finance} previous={prevFinance} currency={currency} language={language} />
                    )}
                </>
            )}

            <ScrollView style={styles.scroll}>
                <View style={styles.pad}>

                    {viewingLocation && (activeTab === 'balancesheet' || activeTab === 'pnl' || activeTab === 'tax') && (
                        <View style={styles.locationBanner}>
                            <Icon name="map-pin" size={12} color={Colors.primary} />
                            <Text style={styles.locationBannerText}>
                                Showing {viewingLocation.name} only -- period figures below are just this location's; any formal, point-in-time statement still covers the whole business.
                            </Text>
                        </View>
                    )}

                    {/* ── BALANCE SHEET ────────────────────────────────── */}
                    {activeTab === 'balancesheet' && (
                        <View>
                            <TouchableOpacity style={styles.formalToggleBtn} onPress={() => setShowFormalBS(v => !v)}>
                                <Icon name={showFormalBS ? 'list' : 'file-text'} size={14} color={Colors.primary} />
                                <Text style={styles.formalToggleText}>
                                    {showFormalBS ? t(language, 'reportsShowSimpleView') : t(language, 'reportsShowFormalStatement')}
                                </Text>
                            </TouchableOpacity>

                            {showFormalBS && balanceSheetPoint && (
                                <BalanceSheetStatement
                                    businessName={businessName}
                                    asOfLabel={asOfLabel}
                                    point={balanceSheetPoint}
                                    currency={currency}
                                    cashTransactions={balanceSheetCashTransactions}
                                    receivableTransactions={balanceSheetReceivableTransactions}
                                />
                            )}

                            {/* Clicking Monthly/Quarterly/Yearly above should show the Jan-Dec
                                breakdown right away, not after scrolling past the whole balance
                                sheet card — so this comes first, not last. Balance sheet figures
                                (assets/debts) are shown here, not the Revenue/Expenses/Profit
                                table that belongs on P&L — see BalanceSheetComparisonTable for
                                what's a real per-period trend vs. a flat current-only figure. */}
                            <BalanceSheetComparisonTable
                                businessName={businessName}
                                transactions={transactions}
                                assets={assets}
                                loans={loansList}
                                currency={currency}
                                manualBalances={manualBalances}
                            />
                            <BalanceSheetTab
                                finance={finance}
                                wcMetrics={wcMetrics}
                                assets={assets}
                                settings={settings}
                                updateSettings={updateSettings}
                                currency={currency}
                                bizSize={bizSize}
                                language={language}
                            />

                            {/* The itemized who/what/when-due detail underneath
                                the Liabilities total shown above -- see
                                liabilitiesWorklist.ts for why bills still
                                awaiting review and unremitted tax are called
                                out as not yet reflected in that total. */}
                            <LiabilitiesWorklistCard />
                        </View>
                    )}

                    {/* ── P & L ────────────────────────────────────────── */}
                    {activeTab === 'pnl' && (
                        <View>
                            {/* One P&L view only — the formal statement below is the
                                sole rendering of Revenue/COGS/Profit; the old plain-
                                English StatRow card that duplicated it has been
                                removed rather than just hidden behind a toggle. */}
                            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 10 }}>
                                <TouchableOpacity style={styles.exportCsvBtn} onPress={exportPnL}>
                                    <Text style={styles.exportText}>{t(language, 'reportsExportCsvBtn')}</Text>
                                </TouchableOpacity>
                            </View>

                            <ProfitAndLossStatement
                                businessName={businessName}
                                periodLabel={periodDateLabel}
                                pnl={enhPnL}
                                currency={currency}
                                revenueTransactions={revenueTransactions}
                            />

                            {/* Operating Margin, in plain language -- the one
                                genuinely new reading Fractional CFO's old
                                Finance tab added on top of the Operating
                                Margin % the statement above already shows
                                (Gross/Net margin get the same plain-language
                                tier treatment from the statement's own notes;
                                Operating Margin didn't, until now). All-time,
                                not scoped to the period filter above. */}
                            {operatingMarginReading && (
                                <View style={styles.card}>
                                    <Text style={styles.cardTitle}>{t(language, 'reportsOperatingMarginPlainTitle')}</Text>
                                    <RatioReadingRow reading={operatingMarginReading} />
                                </View>
                            )}

                            {revenueByPaymentMethod.anyTagged && (
                                <View style={styles.card}>
                                    <Text style={styles.cardTitle}>{t(language, 'reportsRevenueByPaymentMethodTitle')}</Text>
                                    <StatRow label={t(language, 'reportsCashSalesLabel')} value={formatCurrency(revenueByPaymentMethod.cash, currency)} color={Colors.income} />
                                    <StatRow label={t(language, 'reportsBankSalesLabel')} value={formatCurrency(revenueByPaymentMethod.bank, currency)} color={Colors.income} />
                                    {revenueByPaymentMethod.other > 0 && (
                                        <StatRow label={t(language, 'reportsPosTransferOtherLabel')} value={formatCurrency(revenueByPaymentMethod.other, currency)} color={Colors.income} />
                                    )}
                                    {revenueByPaymentMethod.unspecified > 0 && (
                                        <StatRow label={t(language, 'reportsNotTaggedLabel')} value={formatCurrency(revenueByPaymentMethod.unspecified, currency)} color={Colors.textMuted} />
                                    )}
                                    <StatRow label={t(language, 'reportsTotalRevenueLabel')} value={formatCurrency(revenueByPaymentMethod.total, currency)} color={Colors.textPrimary} bold />
                                </View>
                            )}

                            {salesMix.anyPosSales && (
                                <View style={styles.card}>
                                    <Text style={styles.cardTitle}>{t(language, 'reportsSalesMixTitle')}</Text>
                                    <StatRow label={t(language, 'reportsRetailProductsSoldLabel')} value={formatCurrency(salesMix.retailRevenue, currency)} color={Colors.income} />
                                    <StatRow label={t(language, 'reportsServicesRevenueLabel')} value={formatCurrency(salesMix.serviceRevenue, currency)} color={Colors.income} />
                                    {salesMix.otherRevenue > 0 && (
                                        <StatRow label={t(language, 'reportsOtherInvoicesManualLabel')} value={formatCurrency(salesMix.otherRevenue, currency)} color={Colors.textMuted} />
                                    )}
                                    <StatRow label={t(language, 'reportsTotalRevenueLabel')} value={formatCurrency(salesMix.total, currency)} color={Colors.textPrimary} bold />
                                </View>
                            )}

                            {salesByStaff.anyTagged && (
                                <View style={styles.card}>
                                    <Text style={styles.cardTitle}>{t(language, 'reportsSalesByStaffTitle')}</Text>
                                    {salesByStaff.entries.map(entry => (
                                        <StatRow
                                            key={entry.staffId}
                                            label={`${entry.name} (${entry.saleCount} sale${entry.saleCount !== 1 ? 's' : ''})`}
                                            value={formatCurrency(entry.revenue, currency)}
                                            color={Colors.income}
                                        />
                                    ))}
                                    <StatRow label={t(language, 'reportsTotalTaggedLabel')} value={formatCurrency(salesByStaff.totalTagged, currency)} color={Colors.textPrimary} bold />
                                </View>
                            )}

                            {expensesByStaff.anyTagged && (
                                <View style={styles.card}>
                                    <Text style={styles.cardTitle}>{t(language, 'reportsExpensesByStaffTitle')}</Text>
                                    {expensesByStaff.entries.map(entry => (
                                        <StatRow
                                            key={entry.staffId}
                                            label={`${entry.name} (${entry.expenseCount} expense${entry.expenseCount !== 1 ? 's' : ''})`}
                                            value={formatCurrency(entry.amount, currency)}
                                            color={Colors.expense}
                                        />
                                    ))}
                                    <StatRow label={t(language, 'reportsTotalTaggedLabel')} value={formatCurrency(expensesByStaff.totalTagged, currency)} color={Colors.textPrimary} bold />
                                </View>
                            )}

                            {/* Same reasoning as Balance Sheet: clicking Monthly/
                                Quarterly/Yearly above should show the Jan-Dec
                                breakdown right away, not after scrolling past the
                                whole P&L card and chart. */}
                            <PeriodComparisonTable businessName={businessName} transactions={locationTransactions} currency={currency} />

                            <View style={styles.card}>
                                <Text style={styles.cardTitle}>{t(language, 'reportsMoneyOwedToByYouTitle')}</Text>
                                <StatRow label={t(language, 'reportsCustomersWhoOweYouLabel')}               value={formatCurrency(wcMetrics.accountsReceivable, currency)}  color={Colors.income} />
                                <StatRow label={t(language, 'reportsSuppliersYouStillOweLabel')}             value={formatCurrency(wcMetrics.accountsPayable, currency)}     color={Colors.liability} />
                                <StatRow label={t(language, 'reportsNetPositionLabel')} value={formatCurrency(wcMetrics.netWorkingCapital, currency)} color={wcMetrics.netWorkingCapital >= 0 ? Colors.income : Colors.expense} bold />
                                <StatRow label={t(language, 'reportsAvgDaysToGetPaidLabel')}               value={`${wcMetrics.dso.toFixed(0)} days`}                            color={Colors.textSecondary} />
                                <StatRow label={t(language, 'reportsAvgDaysBeforePaySuppliersLabel')}  value={`${wcMetrics.dpo.toFixed(0)} days`}                            color={Colors.textSecondary} />
                                <StatRow label={t(language, 'reportsDaysCashTiedUpCycleLabel')}   value={`${wcMetrics.ccc.toFixed(0)} days`}                            color={wcMetrics.ccc <= 30 ? Colors.income : wcMetrics.ccc <= 60 ? Colors.warning : Colors.expense} />
                            </View>

                            <MonthlyChart trend={trend} currency={currency} language={language} />
                        </View>
                    )}

                    {/* ── CHANGES IN EQUITY ───────────────────────────────── */}
                    {activeTab === 'changesInEquity' && (
                        <View>
                            {changesInEquityPoint ? (
                                <ChangesInEquityStatement
                                    businessName={businessName}
                                    periodLabel={`For the month of ${changesInEquityPoint.label}`}
                                    point={changesInEquityPoint}
                                    currency={currency}
                                />
                            ) : (
                                <View style={styles.card}>
                                    <Text style={styles.cardTitle}>{t(language, 'reportsNotEnoughDataYetTitle')}</Text>
                                    <Text style={styles.cardSub}>{t(language, 'reportsEquityEmptySub')}</Text>
                                </View>
                            )}
                            <Text style={styles.note}>
                                Opening and closing equity are the same figures shown on your Balance Sheet. Net Profit matches your P&L for the same month. If the two don't fully add up, the gap is shown as its own line rather than hidden — it usually comes from an opening balance set in Settings or an estimate the Balance Sheet makes about older unpaid amounts.
                            </Text>
                        </View>
                    )}

                    {/* ── INVENTORY ────────────────────────────────────── */}
                    {activeTab === 'inventory' && (
                        <View>
                            <StockSalesComparisonTable businessName={businessName} transactions={transactions} currency={currency} />
                            <InventoryReportTab inventory={inventory} finance={allFinance} transactions={transactions} currency={currency} language={language} />
                        </View>
                    )}

                    {/* ── ACCRUAL ──────────────────────────────────────── */}
                    {activeTab === 'accrual' && (
                        <View>
                            <CashFlowComparisonTable businessName={businessName} transactions={transactions} currency={currency} />
                            <AccrualCashFlow
                                transactions={transactions}
                                invoices={invoices}
                                finance={allFinance}
                                currency={currency}
                                receivableWriteOffs={receivableWriteOffs}
                            />
                        </View>
                    )}

                    {/* ── LOCATION COMPARISON ──────────────────────────── */}
                    {activeTab === 'locations' && (
                        <LocationComparisonTab comparison={locationComparison} currency={currency} periodLabel={periodDateLabel} language={language} />
                    )}

                    {/* ── AGING ────────────────────────────────────────── */}
                    {activeTab === 'aging' && <AgingReport />}

                    {/* ── TAX ──────────────────────────────────────────── */}
                    {activeTab === 'tax' && (
                        <>
                            <TaxSummary
                                periodTransactions={filteredTx}
                                allTransactions={locationTransactions}
                                currency={currency}
                                periodLabel={periodDateLabel}
                                onOpenTaxPlanning={() => setActiveTab('tax-planning')}
                            />
                            <NextStepLink
                                text={t(language, 'reportsNextStepTaxFilingText')}
                                onPress={() => setActiveTab('tax-filing')}
                            />
                        </>
                    )}

                    {/* ── TAX FILING READINESS ─────────────────────────── */}
                    {activeTab === 'tax-filing' && <TaxFilingReadinessTab />}

                    {/* ── TAX PLANNING ──────────────────────────────────── */}
                    {activeTab === 'tax-planning' && <TaxPlanningTab />}

                    {/* ── CASH FLOW ────────────────────────────────────── */}
                    {activeTab === 'cashflow' && (
                        <View>
                            <TouchableOpacity style={styles.formalToggleBtn} onPress={() => setShowFormalCF(v => !v)}>
                                <Icon name={showFormalCF ? 'list' : 'file-text'} size={14} color={Colors.primary} />
                                <Text style={styles.formalToggleText}>
                                    {showFormalCF ? t(language, 'reportsShowSimpleView') : t(language, 'reportsShowFormalStatement')}
                                </Text>
                            </TouchableOpacity>

                            {showFormalCF && (
                                <CashFlowFormalStatement
                                    businessName={businessName}
                                    sinceLabel={cashFlowSinceLabel}
                                    cf={properCashFlow}
                                    endingCashBalance={allFinance.cashBalance}
                                    currency={currency}
                                />
                            )}

                            <CashFlowStatement
                                transactions={transactions}
                                assets={assets}
                                currency={currency}
                            />
                        </View>
                    )}

                    {/* ── CASH FLOW HEALTH ─────────────────────────────── */}
                    {activeTab === 'cashhealth' && (
                        <CashFlowHealthTab
                            transactions={transactions}
                            assets={assets}
                            inventory={inventory}
                            currency={currency}
                            loans={loansList}
                        />
                    )}

                    {/* ── WORKING CAPITAL HEALTH ───────────────────────── */}
                    {activeTab === 'workingcapitalhealth' && (
                        <View>
                            {/* Cash Ratio, in plain language -- the strictest
                                liquidity test (cash alone against total
                                liabilities, no credit for receivables or
                                stock). Formerly on Fractional CFO's Finance
                                tab; moved here since this tab is already
                                "how much cash is tied up / how liquid is the
                                business." All-time, not period-filtered. */}
                            {cashRatioReading && (
                                <View style={styles.card}>
                                    <Text style={styles.cardTitle}>{t(language, 'reportsCashRatioPlainTitle')}</Text>
                                    <RatioReadingRow reading={cashRatioReading} />
                                </View>
                            )}
                            <WorkingCapitalHealthTab
                                transactions={transactions}
                                inventory={inventory}
                                currency={currency}
                                cashBalance={allFinance.cashBalance}
                                invoices={invoices}
                                receivableWriteOffs={receivableWriteOffs}
                            />
                            {/* This tab's own "Tied up in stock" line is one
                                total, not a real inventory breakdown -- the
                                full valuation/category/item detail lives on
                                the Stock tab. */}
                            <NextStepLink
                                text={t(language, 'reportsNextStepInventoryDetailText')}
                                onPress={() => setActiveTab('inventory')}
                            />
                        </View>
                    )}

                    {/* ── FEE & PAYROLL CASH FLOW ───────────────────────
                        "If I collected everything owed to me today, would it
                        cover a month of payroll?" -- useful for any business
                        with real receivables AND real staff (fee-based
                        businesses, schools, service providers on invoice
                        terms), not gated behind an industry type since none
                        in this app's Industry union names that vertical.
                        Reuses computeAgingBuckets (same AR population "Who
                        Owes Me" reads from) and monthlySalaryCost (same
                        per-staff cost PayrollScreen's own total uses). */}
                    {activeTab === 'receivables-payroll' && (
                        <ReceivablesPayrollCashImpact
                            transactions={transactions}
                            invoices={invoices}
                            staff={staff}
                            receivableWriteOffs={receivableWriteOffs}
                            currency={currency}
                        />
                    )}

                    {/* ── GROWTH OUTLOOK (trends + scenarios) ──────────── */}
                    {activeTab === 'growth' && (
                        <GrowthOutlook
                            finance={allFinance}
                            transactions={transactions}
                            currency={currency}
                            targetMargin={targetMargin}
                            onSeeBudget={() => setCurrentScreen('budget')}
                        />
                    )}

                    {/* ── MULTI-YEAR HISTORY ───────────────────────────── */}
                    {activeTab === 'history' && <MultiYearTrends />}

                    {/* ── QUALITY OF GROWTH ────────────────────────────── */}
                    {activeTab === 'quality' && (
                        <QualityOfGrowthTab
                            transactions={transactions}
                            assets={assets}
                            loans={loansList}
                            currency={currency}
                        />
                    )}

                    {/* ── CUSTOMER PROFITABILITY ───────────────────────── */}
                    {activeTab === 'customers' && (
                        <CustomerProfitability
                            invoices={invoices}
                            transactions={transactions}
                            currency={currency}
                        />
                    )}

                    {/* ── PRODUCT PERFORMANCE ──────────────────────────── */}
                    {activeTab === 'products' && (
                        <ProductPerformance
                            transactions={transactions}
                            inventory={inventory}
                            currency={currency}
                        />
                    )}

                    {/* ── PROJECT PROFITABILITY ────────────────────────── */}
                    {activeTab === 'projects' && (
                        <ProjectProfitability
                            transactions={transactions}
                            currency={currency}
                        />
                    )}

                </View>
            </ScrollView>

            <FooterNav />
            </>
            )}
        </SafeAreaView>
    );
}

// ─── Inventory Report Tab ─────────────────────────────────────────────────────

function InventoryReportTab({ inventory, finance, transactions, currency, language }: {
    inventory: InventoryItem[];
    finance: any;
    transactions: any[];
    currency: string;
    language: Language;
}) {
    // These were plain consts recomputed by scanning the full inventory/
    // transactions arrays on every render of this tab, unlike the parent
    // ReportsScreen (which already memoizes its own derived values) --
    // memoized here too so they only recompute when the underlying data
    // actually changes.
    const { totalStockCost, potentialRevenue, potentialProfit, grossMargin } = useMemo(() => {
        const stockCost = computeInventoryValue(inventory);
        const revenue = inventory.reduce((s, i) => s + i.quantity * (i.sellingPrice ?? 0), 0);
        const profit = revenue - stockCost;
        const margin = computeMarginPct(revenue, stockCost);
        return { totalStockCost: stockCost, potentialRevenue: revenue, potentialProfit: profit, grossMargin: margin };
    }, [inventory]);

    const totalRevenue = useMemo(
        () => transactions.filter(tx => tx.type === 'income').reduce((s: number, tx: any) => s + (tx.amount ?? 0), 0),
        [transactions],
    );
    const stockToRevRatio = totalRevenue > 0 ? (totalStockCost / totalRevenue) * 100 : 0;
    const ratioColor = stockToRevRatio < 30 ? Colors.income : stockToRevRatio < 60 ? Colors.warning : Colors.expense;

    // Category table
    const catRows = useMemo(() => {
        const catMap = new Map<string, { items: InventoryItem[] }>();
        for (const item of inventory) {
            const cat = item.category || 'General';
            if (!catMap.has(cat)) catMap.set(cat, { items: [] });
            catMap.get(cat)!.items.push(item);
        }
        return Array.from(catMap.entries()).map(([cat, { items }]) => {
            const units     = items.reduce((s, i) => s + i.quantity, 0);
            const stockCost = computeInventoryValue(items);
            const sellVal   = items.reduce((s, i) => s + i.quantity * (i.sellingPrice ?? 0), 0);
            const margin    = computeMarginPct(sellVal, stockCost);
            return { cat, count: items.length, units, stockCost, sellVal, margin };
        });
    }, [inventory]);

    return (
        <View>
            <Text style={styles.cardTitle}>{t(language, 'reportsInventoryCogsReportTitle')}</Text>
            <Text style={[styles.note, { marginBottom: 12 }]}>{t(language, 'reportsCurrentStockSnapshotLabel')}</Text>

            {/* COGS Analysis */}
            <View style={styles.card}>
                <Text style={styles.cardTitle}>{t(language, 'reportsInventoryValuationProfitTitle')}</Text>
                <StatRow label={t(language, 'reportsInventoryAtCostLabel')}                  value={formatCurrency(totalStockCost, currency)}   color={Colors.expense} />
                <StatRow label={t(language, 'reportsInventoryAtRetailLabel')} value={formatCurrency(potentialRevenue, currency)}  color={Colors.income} />
                <StatRow label={t(language, 'reportsPotentialGrossProfitStockLabel')}    value={formatCurrency(potentialProfit, currency)}   color={potentialProfit >= 0 ? Colors.income : Colors.expense} bold />
                <StatRow label={t(language, 'reportsGrossMarginPctLabel')}                     value={`${grossMargin.toFixed(1)}%`}                                                              color={Colors.textMuted} />
                <Text style={styles.note}>{t(language, 'reportsAddStockExpensesHint')}</Text>
            </View>

            {/* Category Table */}
            <View style={styles.card}>
                <Text style={styles.cardTitle}>{t(language, 'reportsCategoryBreakdownTitle')}</Text>
                <View style={invStyles.tableHeader}>
                    <Text style={[invStyles.colCat, invStyles.headerText]}>{t(language, 'categoryLabel')}</Text>
                    <Text style={[invStyles.colNum, invStyles.headerText]}>{t(language, 'reportsItemsHeader')}</Text>
                    <Text style={[invStyles.colNum, invStyles.headerText]}>{t(language, 'reportsUnitsHeader')}</Text>
                    <Text style={[invStyles.colVal, invStyles.headerText]}>{t(language, 'reportsCostHeader')}</Text>
                    <Text style={[invStyles.colVal, invStyles.headerText]}>{t(language, 'reportsSellHeader')}</Text>
                    <Text style={[invStyles.colNum, invStyles.headerText]}>{t(language, 'marginLabel')}</Text>
                </View>
                {catRows.map(r => (
                    <View key={r.cat} style={invStyles.tableRow}>
                        <Text style={[invStyles.colCat, invStyles.cellText]}>{r.cat}</Text>
                        <Text style={[invStyles.colNum, invStyles.cellText]}>{r.count}</Text>
                        <Text style={[invStyles.colNum, invStyles.cellText]}>{r.units}</Text>
                        <Text style={[invStyles.colVal, invStyles.cellText]}>{currency}{r.stockCost.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                        <Text style={[invStyles.colVal, invStyles.cellText]}>{currency}{r.sellVal.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                        <Text style={[invStyles.colNum, { color: r.margin >= 20 ? Colors.income : r.margin >= 10 ? Colors.warning : Colors.expense, fontSize: 11 }]}>{r.margin.toFixed(1)}%</Text>
                    </View>
                ))}
                {catRows.length === 0 && <Text style={styles.note}>{t(language, 'reportsNoInventoryItemsYetText')}</Text>}
            </View>

            {/* Full Item Table */}
            <View style={styles.card}>
                <Text style={styles.cardTitle}>{t(language, 'reportsFullItemListTitle')}</Text>
                <View style={invStyles.tableHeader}>
                    <Text style={[invStyles.colItem, invStyles.headerText]}>{t(language, 'itemLabel')}</Text>
                    <Text style={[invStyles.colNum, invStyles.headerText]}>{t(language, 'qtyLabel')}</Text>
                    <Text style={[invStyles.colVal, invStyles.headerText]}>{t(language, 'reportsCostHeader')}</Text>
                    <Text style={[invStyles.colVal, invStyles.headerText]}>{t(language, 'reportsSellHeader')}</Text>
                    <Text style={[invStyles.colNum, invStyles.headerText]}>{t(language, 'marginLabel')}</Text>
                    <Text style={[invStyles.colVal, invStyles.headerText]}>{t(language, 'reportsValueHeader')}</Text>
                </View>
                {inventory.map(item => {
                    const margin = (item.sellingPrice ?? 0) > 0 ? (((item.sellingPrice ?? 0) - (item.costPrice ?? 0)) / (item.sellingPrice ?? 0)) * 100 : 0;
                    const stockVal = item.quantity * (item.costPrice ?? 0);
                    return (
                        <View key={item.id} style={invStyles.tableRow}>
                            <Text style={[invStyles.colItem, invStyles.cellText]} numberOfLines={1}>{item.name}</Text>
                            <Text style={[invStyles.colNum, invStyles.cellText]}>{item.quantity}</Text>
                            <Text style={[invStyles.colVal, invStyles.cellText]}>{currency}{(item.costPrice ?? 0).toLocaleString()}</Text>
                            <Text style={[invStyles.colVal, invStyles.cellText]}>{currency}{(item.sellingPrice ?? 0).toLocaleString()}</Text>
                            <Text style={[invStyles.colNum, { color: margin >= 20 ? Colors.income : margin >= 10 ? Colors.warning : Colors.expense, fontSize: 11 }]}>{margin.toFixed(1)}%</Text>
                            <Text style={[invStyles.colVal, invStyles.cellText]}>{currency}{stockVal.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                        </View>
                    );
                })}
                {inventory.length === 0 && <Text style={styles.note}>{t(language, 'reportsNoInventoryItemsYetText')}</Text>}
            </View>

            {/* Inventory-to-Revenue Ratio */}
            <View style={styles.card}>
                <Text style={styles.cardTitle}>{t(language, 'reportsInventoryToRevenueRatioTitle')}</Text>
                <StatRow label={t(language, 'reportsInventoryAtCostLabel')}  value={formatCurrency(totalStockCost, currency)}  color={Colors.asset} />
                <StatRow label={t(language, 'reportsTotalRevenueLabel')}      value={formatCurrency(totalRevenue, currency)}    color={Colors.income} />
                <StatRow label={t(language, 'reportsRatioLabel')}              value={`${stockToRevRatio.toFixed(1)}%`}                                                        color={ratioColor} bold />
                <Text style={styles.note}>
                    {`For every ${currency}1 of revenue you have ${currency}${(totalRevenue > 0 ? totalStockCost / totalRevenue : 0).toFixed(2)} of stock tied up`}
                </Text>
            </View>

            <View style={[styles.card, { borderWidth: 1, borderColor: Colors.primary }]}>
                <Text style={styles.note}>
                    {t(language, 'reportsInventoryTipCogsText')}
                </Text>
            </View>
        </View>
    );
}

const invStyles = StyleSheet.create({
    tableHeader: { flexDirection: 'row', paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: Colors.border, marginBottom: 4 },
    tableRow:    { flexDirection: 'row', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: Colors.border, alignItems: 'center' },
    headerText:  { fontSize: 10, color: Colors.textMuted, fontWeight: '700' },
    cellText:    { fontSize: 11, color: Colors.textSecondary },
    colCat:      { flex: 2 },
    colItem:     { flex: 2 },
    colNum:      { flex: 1, textAlign: 'right' },
    colVal:      { flex: 1.5, textAlign: 'right' },
});

// ─── Balance Sheet Tab ─────────────────────────────────────────────────────────

function BalanceSheetTab({ finance, wcMetrics, assets, settings, updateSettings, currency, bizSize, language }: {
    finance: any; wcMetrics: any; assets: any[]; settings: any;
    updateSettings: (s: any) => void; currency: string; bizSize: any; language: Language;
}) {
    const [openingAssets,     setOpeningAssets]     = useState(settings.openingAssets);
    const [openingLiabilities,setOpeningLiabilities]= useState(settings.openingLiabilities);
    const [openingLoans,      setOpeningLoans]       = useState(settings.openingLoans || '0');
    const [openingOtherAssets,setOpeningOtherAssets]= useState(settings.openingOtherAssets || '0');
    const [editing, setEditing] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    // These four fields are also editable on Settings (Business Profile),
    // which validates them (non-numeric / negative rejected) before saving
    // -- this editor saved whatever was typed straight through with no
    // check at all, so a stray non-numeric string silently became 0
    // everywhere downstream that reads it via parseFloat(x) || 0.
    const save = () => {
        const fields: [string, string][] = [
            [t(language, 'reportsEquipmentPropertyLabel'), openingAssets],
            [t(language, 'reportsOtherAssetsLabel'), openingOtherAssets],
            [t(language, 'reportsOtherAmountsOwedLabel'), openingLiabilities],
        ];
        // openingLoans is excluded once a Loan Register exists -- its field
        // is read-only in that case (see the input row below) and always
        // holds the live register total, never a typed value to validate.
        if (loanRegister.length === 0) fields.push([t(language, 'reportsBankLoansDebtLabel'), openingLoans]);

        for (const [label, value] of fields) {
            if (value && (isNaN(parseFloat(value)) || parseFloat(value) < 0)) {
                setSaveError(`${label} ${t(language, 'reportsMustBeNonNegativeOrBlankSuffix')}`);
                return;
            }
        }
        setSaveError(null);
        updateSettings({ ...settings, openingAssets, openingLiabilities, openingLoans, openingOtherAssets });
        setEditing(false);
    };

    // Pull live outstanding loan balances from context — still needed for the
    // "auto-filled from your Loan Register" hint text below.
    const { loans: loanRegister, userRole } = useApp();
    // 'viewer'/'external_accountant' can open Reports (rolePermissions.ts)
    // but are documented as never writing anywhere -- editing these opening
    // balances had no role check at all before this.
    const canWrite = canWriteBusinessData(userRole);
    const liveLoansBalance = loanRegister
        .filter(l => l.status === 'active')
        .reduce((sum, l) => {
            const paid = (l.payments ?? []).reduce((s: number, p: any) => s + (p.amount || 0), 0);
            return sum + Math.max(0, (l.principal || 0) - paid);
        }, 0);

    const InputRow = ({ label, hint, value, onChange }: { label: string; hint: string; value: string; onChange: (v: string) => void }) => (
        <View style={bsStyles.inputRow}>
            <View style={bsStyles.inputLabelCol}>
                <Text style={bsStyles.inputLabel}>{label}</Text>
                <Text style={bsStyles.inputHint}>{hint}</Text>
            </View>
            <View style={bsStyles.inputWrap}>
                <Text style={bsStyles.currencyPrefix}>{currency}</Text>
                <TextInput
                    style={bsStyles.input}
                    value={value}
                    onChangeText={onChange}
                    keyboardType="decimal-pad"
                    placeholder="0"
                    placeholderTextColor={Colors.textMuted}
                />
            </View>
        </View>
    );

    return (
        <View>
            <View style={styles.card}>
                <View style={styles.cardHeaderRow}>
                    <Text style={styles.cardTitle}>{t(language, 'reportsBalanceSheetTitle')}</Text>
                    <Text style={styles.sizeBadge}>{sizeLabel(bizSize)}</Text>
                </View>
                {/* The full Cash/AR/Equipment/Debts/Net Worth breakdown now lives
                    in the Balance Sheet Over Time table above (its last column
                    is today's figures) — this card just holds the manual-entry
                    controls that feed that table, so the numbers aren't shown
                    twice on the same screen. */}
                <Text style={bsStyles.editNote}>
                    See your full breakdown — Cash, Money Owed to You, Equipment, Debts, Net Worth — in the table above.
                    Use this to enter values that aren't tracked as transactions or in the Asset/Loan Register.
                </Text>

                {canWrite && (
                    <TouchableOpacity style={bsStyles.editBtn} onPress={() => { setSaveError(null); setEditing(e => !e); }}>
                        <Text style={bsStyles.editBtnText}>{editing ? t(language, 'cancel') : t(language, 'reportsEditManualValuesBtn')}</Text>
                    </TouchableOpacity>
                )}

                {editing && canWrite && (
                    <View style={bsStyles.editPanel}>
                        <Text style={bsStyles.editTitle}>{t(language, 'reportsEnterKnownValuesTitle')}</Text>
                        <InputRow
                            label={t(language, 'reportsEquipmentPropertyLabel')}
                            hint="Value of buildings, machinery, vehicles you own (not in Asset Register)"
                            value={openingAssets}
                            onChange={setOpeningAssets}
                        />
                        <InputRow
                            label={t(language, 'reportsOtherAssetsLabel')}
                            hint="Investments, stock/inventory, deposits, prepaid expenses"
                            value={openingOtherAssets}
                            onChange={setOpeningOtherAssets}
                        />
                        <InputRow
                            label={t(language, 'reportsBankLoansDebtManualLabel')}
                            hint={loanRegister.length > 0 ? `Auto-filled from your ${loanRegister.filter(l=>l.status==='active').length} active loan(s) in the Loan Register` : 'Or add loans in the Loan Register (More → Loans) to auto-populate this'}
                            value={loanRegister.length > 0 ? String(Math.round(liveLoansBalance)) : openingLoans}
                            onChange={loanRegister.length > 0 ? () => {} : setOpeningLoans}
                        />
                        <InputRow
                            label={t(language, 'reportsOtherAmountsOwedLabel')}
                            hint="Tax owed, accrued expenses, any other debts not listed above"
                            value={openingLiabilities}
                            onChange={setOpeningLiabilities}
                        />
                        {saveError && <Text style={bsStyles.saveErrorText}>{saveError}</Text>}
                        <TouchableOpacity style={bsStyles.saveBtn} onPress={save}>
                            <Text style={bsStyles.saveBtnText}>{t(language, 'saveChanges')}</Text>
                        </TouchableOpacity>
                        <Text style={bsStyles.editNote}>
                            Tip: Figures from your transactions (cash, customer invoices, supplier bills) are filled in automatically. Only enter values that are not tracked as transactions.
                        </Text>
                    </View>
                )}
            </View>

            <KpiRow items={[
                { label: t(language, 'reportsSalesLabel'),    value: formatCurrency(finance.income, currency),  color: Colors.income },
                { label: t(language, 'reportsCostsLabel'),    value: formatCurrency(finance.expense, currency), color: Colors.expense },
                { label: t(language, 'reportsProfitLabel'),   value: formatCurrency(finance.profit, currency),  color: finance.profit >= 0 ? Colors.income : Colors.expense },
            ]} />
        </View>
    );
}

const bsStyles = StyleSheet.create({
    editBtn:      { marginTop: 14, paddingVertical: 8, alignItems: 'center', borderRadius: 8, borderWidth: 1, borderColor: Colors.primary },
    editBtnText:  { fontSize: 13, color: Colors.primary, fontWeight: '600' },
    editPanel:    { marginTop: 12, backgroundColor: Colors.bg, borderRadius: 10, padding: 12 },
    editTitle:    { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginBottom: 10 },
    inputRow:     { marginBottom: 12 },
    inputLabelCol:{ marginBottom: 4 },
    inputLabel:   { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    inputHint:    { fontSize: 11, color: Colors.textMuted, marginTop: 1 },
    inputWrap:    { flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.surface, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, paddingHorizontal: 10 },
    currencyPrefix: { fontSize: 14, color: Colors.textMuted, marginRight: 4 },
    input:        { flex: 1, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary },
    saveBtn:      { backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingVertical: 12, alignItems: 'center', marginTop: 4, marginBottom: 8 },
    saveBtnText:  { fontSize: 14, color: '#fff', fontWeight: 'bold' },
    saveErrorText:{ fontSize: 12, color: Colors.expense, fontWeight: '600', marginTop: 4, marginBottom: 6 },
    editNote:     { fontSize: 11, color: Colors.textMuted, fontStyle: 'italic', lineHeight: 16 },
});

// ─── Helper components ─────────────────────────────────────────────────────────

function PeriodLabel({ period }: { period: ReportPeriod }) {
    const labels: Record<ReportPeriod, string> = {
        month: 'Last 30 days', quarter: 'Last 3 months',
        year: 'Last 12 months', all: 'All time', custom: 'Custom range',
    };
    return <Text style={styles.periodLabel}>{labels[period]}</Text>;
}

function ComparisonBanner({ current, previous, currency, language }: { current: FinanceData; previous: FinanceData; currency: string; language: Language }) {
    const incomeChg  = previous.income  > 0 ? ((current.income  - previous.income)  / previous.income)  * 100 : null;
    const expenseChg = previous.expense > 0 ? ((current.expense - previous.expense) / previous.expense) * 100 : null;
    const profitChg  = previous.profit  !== 0 ? ((current.profit - previous.profit) / Math.abs(previous.profit)) * 100 : null;

    return (
        <View style={{ flexDirection: 'row', backgroundColor: Colors.surface, padding: 10, gap: 4, borderBottomWidth: 1, borderBottomColor: Colors.border }}>
            <CompItem label={t(language, 'totalIncome')} curr={current.income} prev={previous.income} chg={incomeChg} currency={currency} positiveIsGood language={language} />
            <CompItem label={t(language, 'totalExpenses')} curr={current.expense} prev={previous.expense} chg={expenseChg} currency={currency} positiveIsGood={false} language={language} />
            <CompItem label={t(language, 'reportsProfitLabel')} curr={current.profit} prev={previous.profit} chg={profitChg} currency={currency} positiveIsGood language={language} />
        </View>
    );
}

function CompItem({ label, curr, prev, chg, currency, positiveIsGood, language }: {
    label: string; curr: number; prev: number; chg: number | null; currency: string; positiveIsGood: boolean; language: Language;
}) {
    const color = chg === null ? Colors.textMuted : (positiveIsGood ? chg >= 0 : chg <= 0) ? Colors.income : Colors.expense;
    return (
        <View style={{ flex: 1, alignItems: 'center' }}>
            <Text style={{ fontSize: 9, color: Colors.textMuted, marginBottom: 2 }}>{label}</Text>
            <Text style={{ fontSize: 12, fontWeight: '700', color: Colors.textPrimary }}>{currency}{Math.abs(curr).toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
            <Text style={{ fontSize: 10, color: Colors.textMuted }}>{t(language, 'reportsPrevLabel')} {currency}{Math.abs(prev).toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
            {chg !== null && (
                <Text style={{ fontSize: 10, fontWeight: '700', color }}>{chg >= 0 ? '▲' : '▼'}{Math.abs(chg).toFixed(1)}%</Text>
            )}
        </View>
    );
}

function StatRow({ label, value, color, bold, indent, info }: { label: string; value: string; color: string; bold?: boolean; indent?: boolean; info?: string }) {
    return (
        <View style={rowStyles.row}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
                <Text style={[rowStyles.label, bold && rowStyles.labelBold, indent && rowStyles.labelIndent]}>{label}</Text>
                {info && <InfoTip term={info} />}
            </View>
            <Text style={[rowStyles.value, { color }, bold && rowStyles.valueBold]}>{value}</Text>
        </View>
    );
}

function SectionHeader({ label }: { label: string }) {
    return <Text style={rowStyles.sectionHeader}>{label}</Text>;
}

function KpiRow({ items }: { items: { label: string; value: string; color: string }[] }) {
    return (
        <View style={kpiStyles.row}>
            {items.map(item => (
                <View key={item.label} style={kpiStyles.card}>
                    <Text style={kpiStyles.label}>{item.label}</Text>
                    <Text style={[kpiStyles.value, { color: item.color }]}>{item.value}</Text>
                </View>
            ))}
        </View>
    );
}

// Revenue/profit side-by-side plus a per-location detail card -- the
// payoff of Location being a real field on Transaction/Invoice/
// InventoryItem rather than just a view filter (see locationComparison.ts).
// Deliberately ignores the Header's own selected Location: comparing
// locations against each other only makes sense starting from every one
// of them, not whichever single one happens to be selected right now.
function LocationComparisonTab({ comparison, currency, periodLabel, language }: {
    comparison: ReturnType<typeof computeLocationComparison>; currency: string; periodLabel: string; language: Language;
}) {
    const { rows } = comparison;
    const fmt = (n: number) => formatCurrency(n, currency);

    if (rows.length === 0) {
        return (
            <View style={chartStyles.card}>
                <Text style={chartStyles.title}>{t(language, 'reportsLocationComparisonTitle')}</Text>
                <Text style={chartStyles.empty}>{t(language, 'reportsLocationComparisonEmptyText')}</Text>
            </View>
        );
    }

    return (
        <View>
            <View style={chartStyles.card}>
                <Text style={chartStyles.title}>{t(language, 'reportsRevenueProfitByLocationTitle')}</Text>
                <Text style={{ fontSize: 11, color: Colors.textMuted, marginBottom: 8 }}>{periodLabel}</Text>
                <GroupedBarChart
                    labels={rows.map(r => r.name)}
                    series={[
                        { label: t(language, 'revenueLabel'), color: Colors.income, values: rows.map(r => r.revenue) },
                        { label: t(language, 'reportsProfitLabel'),  color: Colors.primary, values: rows.map(r => r.profit) },
                    ]}
                />
            </View>

            {rows.map(row => (
                <View key={row.id ?? 'unassigned'} style={styles.card}>
                    <Text style={styles.cardTitle}>{row.name}</Text>
                    <StatRow label={t(language, 'revenueLabel')}               value={fmt(row.revenue)} color={Colors.income} />
                    <StatRow label={t(language, 'totalExpenses')}               value={fmt(row.expense)} color={Colors.expense} />
                    <StatRow label={t(language, 'reportsProfitLabel')}                 value={fmt(row.profit)}  color={row.profit >= 0 ? Colors.income : Colors.expense} bold />
                    <StatRow label={t(language, 'marginLabel')}                 value={`${row.marginPct.toFixed(1)}%`} color={Colors.textSecondary} />
                    <StatRow label={t(language, 'reportsTransactionsCountLabel')}           value={String(row.transactionCount)} color={Colors.textSecondary} />
                    <StatRow label={t(language, 'reportsCustomersOweLabel')}          value={fmt(row.accountsReceivable)} color={Colors.income} />
                    <StatRow label={t(language, 'reportsStockValueLabel')}            value={fmt(row.inventoryValue)} color={Colors.asset} />
                    <StatRow label={t(language, 'reportsStockItemsLabel')}            value={String(row.inventoryItemCount)} color={Colors.textSecondary} />
                </View>
            ))}

            {comparison.hasUnassigned && (
                <Text style={styles.note}>
                    "Unassigned" is everything recorded before locations were set up, or never given one -- tag it with a Location on the Transactions, Invoices, or Stock screen to split it out.
                </Text>
            )}
        </View>
    );
}

function MonthlyChart({ trend, currency, language }: { trend: MonthlyPoint[]; currency: string; language: Language }) {
    return (
        <View style={chartStyles.card}>
            <Text style={chartStyles.title}>{t(language, 'reportsMonthlyRevenueExpensesChartTitle')}</Text>
            <GroupedBarChart
                labels={trend.map(p => p.label)}
                series={[
                    { label: t(language, 'revenueLabel'), color: Colors.income, values: trend.map(p => p.income) },
                    { label: t(language, 'totalExpenses'), color: Colors.expense, values: trend.map(p => p.expense) },
                ]}
            />
            {trend.every(p => p.income === 0 && p.expense === 0) && (
                <Text style={chartStyles.empty}>{t(language, 'reportsNoTransactionsLast6MonthsText')}</Text>
            )}
        </View>
    );
}

// ─── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
    safe:   { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad:    { padding: 16 },

    locationBanner: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: Colors.primary + '12', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 12 },
    locationBannerText: { fontSize: 11.5, color: Colors.primary, fontWeight: '600', flex: 1 },

    redirectCard:  { backgroundColor: Colors.surface, borderRadius: 14, padding: 20 },
    redirectTitle: { fontSize: 16, fontWeight: '800', color: Colors.textPrimary, marginBottom: 8 },
    redirectText:  { fontSize: 13, color: Colors.textSecondary, lineHeight: 19, marginBottom: 4 },

    formalToggleBtn: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
        paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: Colors.primary,
        backgroundColor: Colors.primary + '15', marginBottom: 12,
    },
    formalToggleText: { fontSize: 13, fontWeight: '700', color: Colors.primary },

    landingScroll: { flex: 1 },
    landingPad:    { padding: Spacing.xl, paddingBottom: 40 },
    landingTitle:  { fontSize: 22, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    landingSub:    { fontSize: 13, color: Colors.textMuted, marginBottom: 18 },
    sectionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 18, marginBottom: 10 },
    reportGroupHeader: { fontSize: 12, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.8 },
    landingCard:   { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 14, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    landingCardIconBadge: { width: 40, height: 40, borderRadius: Radius.md, backgroundColor: Colors.primary + '18', alignItems: 'center', justifyContent: 'center' },
    landingCardText:  { flex: 1 },
    landingCardLabel: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary, marginBottom: 2 },
    landingCardSub:   { fontSize: 12, color: Colors.textMuted },
    exportSection: { marginTop: 20, borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: 16 },
    exportTitle:   { fontSize: 13, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 10 },
    exportCsvBtn:  { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 14, borderWidth: 1, borderColor: Colors.border },
    exportBtnIcon: { fontSize: 24 },
    exportBtnLabel:{ fontSize: 14, fontWeight: '700', color: Colors.primary },
    exportBtnSub:  { fontSize: 11, color: Colors.textMuted, marginTop: 2 },

    backToLanding:     { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: Colors.border, backgroundColor: Colors.surface },
    backToLandingText: { fontSize: 13, color: Colors.primary, fontWeight: '600' },

    sectionRow: {
        flexDirection: 'row', backgroundColor: Colors.surface,
        borderBottomWidth: 1, borderBottomColor: Colors.border,
    },
    sectionBtn:       { flex: 1, paddingVertical: 11, alignItems: 'center', gap: 3 },
    sectionBtnActive: { borderBottomWidth: 2, borderBottomColor: Colors.primary },
    sectionText:      { fontSize: 11, color: Colors.textMuted, fontWeight: '500', textAlign: 'center' },
    sectionTextActive:{ color: Colors.primary, fontWeight: '700' },

    subTabBar:     { maxHeight: 46, backgroundColor: Colors.bg, borderBottomWidth: 1, borderBottomColor: Colors.border },
    subTabContent: { paddingHorizontal: 12, paddingVertical: 8, alignItems: 'center', gap: 6 },
    subTab:        { paddingHorizontal: 14, paddingVertical: 5, backgroundColor: Colors.surface, borderRadius: Radius.pill },
    subTabActive:  { backgroundColor: Colors.primary, ...Shadow.sm },
    subTabText:    { color: Colors.textMuted, fontSize: 12, fontWeight: '500' },
    subTabTextActive: { color: '#fff', fontWeight: 'bold' },

    periodRow:        { flexDirection: 'row', paddingHorizontal: 12, paddingVertical: 8, backgroundColor: Colors.bg, gap: 6, borderBottomWidth: 1, borderBottomColor: Colors.border },
    periodBtn:        { paddingHorizontal: 12, paddingVertical: 4, borderRadius: Radius.pill, backgroundColor: Colors.surface },
    periodBtnActive:  { backgroundColor: Colors.primary },
    periodText:       { fontSize: 11, color: Colors.textMuted },
    periodTextActive: { color: '#fff', fontWeight: '600' },
    periodLabel:      { fontSize: 11, color: Colors.textMuted, marginBottom: 8, textAlign: 'right', fontStyle: 'italic' },

    exportBar:     { flexDirection: 'row', paddingHorizontal: 12, paddingVertical: 8, backgroundColor: Colors.bg, borderBottomWidth: 1, borderBottomColor: Colors.border },
    exportBtn:     { flex: 1, backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingVertical: 10, alignItems: 'center' },
    exportBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },

    card:          { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: 16, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardTitle:     { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 12 },
    cardHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
    cardSub:       { fontSize: 12, color: Colors.textMuted, lineHeight: 17, marginBottom: 12, marginTop: -6 },
    note:          { fontSize: 11, color: Colors.textMuted, fontStyle: 'italic', marginTop: 10, lineHeight: 16 },

    sizeBadge:     { fontSize: 11, color: Colors.primary, fontWeight: '600', backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.primary, borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
    exportText:    { fontSize: 11, color: Colors.textPrimary, fontWeight: '600' },

    viewToggleRow:        { flexDirection: 'row', backgroundColor: Colors.surface, padding: 8, gap: 6, borderBottomWidth: 1, borderBottomColor: Colors.border },
    viewToggleBtn:        { flex: 1, paddingVertical: 7, borderRadius: Radius.sm, alignItems: 'center', backgroundColor: Colors.bg },
    viewToggleBtnActive:  { backgroundColor: Colors.primary },
    viewToggleText:       { fontSize: 13, fontWeight: '600', color: Colors.textMuted },
    viewToggleTextActive: { color: '#fff' },
    viewToggleHint:       { fontSize: 11, color: Colors.textMuted, textAlign: 'center', paddingHorizontal: 12, paddingBottom: 6, backgroundColor: Colors.surface },
});

const rowStyles = StyleSheet.create({
    row:           { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.border },
    label:         { fontSize: 13, color: Colors.textSecondary, fontWeight: '500', flex: 1, marginRight: 8 },
    labelBold:     { fontWeight: '700', color: Colors.textPrimary },
    labelIndent:   { paddingLeft: 12, color: Colors.textMuted, fontSize: 12 },
    value:         { fontSize: 13, fontWeight: '600' },
    valueBold:     { fontSize: 14, fontWeight: 'bold' },
    sectionHeader: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, letterSpacing: 1, marginTop: 10, marginBottom: 2 },
});

const kpiStyles = StyleSheet.create({
    row:   { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.lg },
    card:  { flex: 1, backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.md, alignItems: 'center', borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    label: { fontSize: 11, color: Colors.textMuted, marginBottom: 4 },
    value: { fontSize: 14, fontWeight: 'bold' },
});

const chartStyles = StyleSheet.create({
    card:        { backgroundColor: Colors.surface, borderRadius: 12, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    title:       { fontSize: 14, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 12 },
    empty:       { fontSize: 12, color: Colors.textMuted, textAlign: 'center', marginTop: 8 },
});
