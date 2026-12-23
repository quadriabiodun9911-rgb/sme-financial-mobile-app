import { Transaction, FinanceData, BusinessSettings, AgingBucket, Asset, Invoice, Loan, FinancialGoal, Budget, InventoryItem, BadDebtProvision, ReceivableWriteOff, InventoryWriteDown } from '../types';
import { getWeekRanges, transactionsInRange, sumByType } from './periodRange';
import { computeLeverageRatios } from './debtRatios';
import { computeCashRunway } from './cashRunway';
import { computeStockVelocity } from './stockVelocity';
import { activeBudgetsForPeriod } from './budgetPeriod';
import { entityKey, entityDisplayName } from './entityName';
import { localDateStr, addMonthsClamped } from './localDate';
import { effectiveInvoiceStatus, isOverdueTransaction } from './overdueTransactions';
import { computeDataQuality } from './dataQuality';

// ─── Currency formatting ───────────────────────────────────────────────────
// The full (non-abbreviated) figure, e.g. "₦12,500" -- matches the
// `${currency}${Math.round(amount).toLocaleString()}` pattern duplicated
// across dozens of screens; this is the one place to fix rounding/locale
// behavior for all of them at once. Null-safe for the same reason
// formatCurrencyAbbreviated below is: several callers pass fields that can
// be undefined for legacy or imported records.
export function formatCurrency(amount: number | undefined | null, currencySymbol: string): string {
    const rounded = Math.round(amount ?? 0);
    // The minus sign belongs before the currency symbol ("-₦500"), not
    // after it -- toLocaleString() puts it on the number itself, which
    // would otherwise land between the symbol and the digits ("₦-500").
    return rounded < 0
        ? `-${currencySymbol}${Math.abs(rounded).toLocaleString()}`
        : `${currencySymbol}${rounded.toLocaleString()}`;
}

// Abbreviates large amounts (₦1.2M / ₦450K) for space-constrained copy like
// alert descriptions and recommendation cards -- not for tables/statements,
// where the exact figure matters. Null-safe: several callers pass fields
// (invoice.total, transaction.amount) that can be undefined for legacy or
// imported records, and amount.toFixed() would otherwise throw.
export function formatCurrencyAbbreviated(amount: number | undefined, currencySymbol: string): string {
    const n = amount ?? 0;
    if (Math.abs(n) >= 1_000_000) return `${currencySymbol}${(n / 1_000_000).toFixed(1)}M`;
    if (Math.abs(n) >= 1_000) return `${currencySymbol}${(n / 1_000).toFixed(0)}K`;
    return `${currencySymbol}${n.toFixed(0)}`;
}

// ─── Tax rate ──────────────────────────────────────────────────────────────
// settings.defaultTaxRate is stored as a percentage NUMBER (e.g. "20" means
// 20%), the same convention Transaction.taxRate and settings.targetMargin
// use elsewhere in the app. Centralized here so every consumer parses,
// defaults, and clamps it identically instead of re-deriving the convention.
export function getTaxRatePercent(defaultTaxRate: string | undefined): number {
    const parsed = parseFloat(defaultTaxRate ?? '');
    if (!Number.isFinite(parsed)) return 0;
    return Math.min(100, Math.max(0, parsed));
}

// ─── Active months ─────────────────────────────────────────────────────────
// Distinct calendar months ('YYYY-MM') with at least one recorded
// transaction — the correct denominator for turning an all-time cumulative
// total (e.g. FinanceData.income/expense, both sums with no date bound)
// into a genuine "average per month" figure. Falls back to 1 so dividing by
// it never produces Infinity/NaN for a business with no transactions yet.
export function countActiveMonths(transactions: Transaction[]): number {
    return new Set(transactions.map(t => (t.date || '').slice(0, 7)).filter(Boolean)).size || 1;
}

// Convenience wrapper for the app's most common use of countActiveMonths:
// turning an all-time cumulative expense total (FinanceData.expense) into
// the genuine monthly average performFinancialDiagnosis's
// monthlyExpenseAverage parameter expects. Centralized so every call site
// stays in sync if the averaging logic ever changes.
export function getMonthlyExpenseAverage(expense: number, transactions: Transaction[]): number {
    return expense / countActiveMonths(transactions);
}

// ─── Business size classification ─────────────────────────────────────────────
export type BusinessSize = 'micro' | 'small' | 'medium' | 'large';

export function classifyBusinessSize(annualRevenue: number): BusinessSize {
    if (annualRevenue < 100_000)   return 'micro';
    if (annualRevenue < 1_000_000) return 'small';
    if (annualRevenue < 10_000_000) return 'medium';
    return 'large';
}

export function sizeLabel(size: BusinessSize): string {
    return { micro: 'Micro Business', small: 'Small Business', medium: 'Medium Business', large: 'Large Business' }[size];
}

// ─── Enhanced P&L with COGS / Gross Profit / EBIT / EBITDA ───────────────────
const COGS_KEYWORDS = ['cost', 'cogs', 'material', 'labour', 'labor', 'production', 'manufacturing', 'inventory', 'purchase', 'supplier', 'raw', 'freight', 'delivery'];

export type ExpenseLine = 'cogs' | 'interest' | 'opex';

// Shared with trendAnalysis.ts so every period breakdown (daily/weekly/
// monthly/quarterly/yearly) agrees with this P&L's COGS/SG&A/interest split
// instead of re-deriving its own classification that could silently drift.
export function classifyExpenseLine(category: string | undefined): ExpenseLine {
    const cat = category || 'Uncategorized';
    if (cat === 'Loan Repayment') return 'interest';
    if (COGS_KEYWORDS.some(k => cat.toLowerCase().includes(k))) return 'cogs';
    return 'opex';
}

export interface EnhancedPnL {
    revenue: number;
    cogs: number;
    grossProfit: number;
    grossMargin: number;
    sgaExpenses: number;
    ebit: number;
    ebitMargin: number;
    depreciation: number;
    ebitda: number;
    interestExpense: number;
    badDebtExpense: number;
    profitBeforeTax: number;
    netProfit: number;
    netMargin: number;
    revenueByCategory: { category: string; amount: number }[];
    cogsCategories: { category: string; amount: number }[];
    sgaCategories: { category: string; amount: number }[];
}

// Fraction of a year actually covered by dated transactions (capped at 1),
// used to prorate a full annual per-year figure (e.g. depreciation) down to
// the portion actually earned/incurred within the data's real span, instead
// of charging a full year's worth against a much shorter history — the same
// bug class (a full-period total applied to a partial period) fixed
// elsewhere in the app. Returns 1 (no reduction) for fewer than 2 dated
// transactions, since a meaningful span can't be measured from a single
// point — matches the pre-existing convention this replaces.
export function transactionSpanYears(transactions: Transaction[]): number {
    const dates = transactions.map(t => t.date).sort();
    if (dates.length === 0) return 0;
    if (dates.length === 1) return 1;
    const spanDays = (new Date(dates[dates.length - 1]).getTime() - new Date(dates[0]).getTime()) / 86400000;
    return Math.min(1, spanDays / 365);
}

export function computeEnhancedPnL(
    transactions: Transaction[], assets: Asset[], badDebtProvisions: BadDebtProvision[] = [], receivableWriteOffs: ReceivableWriteOff[] = [],
    inventoryWriteDowns: InventoryWriteDown[] = [],
    // Overrides the transaction-span upper bound used below for
    // badDebtExpense only, when the caller knows the period being shown
    // genuinely extends through this date (e.g. an "all time" or trailing
    // "last N months" view, which conceptually runs through today even if
    // no transaction happens to be dated today) -- without it, a provision
    // or write-off dated after the LAST transaction's own date would be
    // silently excluded just because nothing else was recorded that
    // recently. Omit it for a closed historical slice (a specific past
    // month/quarter/year, or a custom range with its own fixed end date),
    // where the transaction span IS the correct boundary.
    periodEndOverride?: string,
): EnhancedPnL {
    // Owner capital contributions/drawings are never revenue or an expense
    // (see Transaction.equityMovement) -- excluded here for the same
    // reason journalEntry.ts posts them to Owner's Capital instead of a
    // revenue/expense account, so the P&L and the ledger can never
    // silently disagree about what counts as one.
    const pnlTransactions = transactions.filter(t => !t.equityMovement);
    const revenue = pnlTransactions.filter(t => t.type === 'income').reduce((s, t) => s + (Number(t.amount) || 0), 0);
    const expenses = pnlTransactions.filter(t => t.type === 'expense');

    // badDebtExpense is recognized at the provision's OWN date (see
    // buildBadDebtProvisionDraft), not the underlying receivable's date --
    // this function has no explicit period start/end of its own, only
    // whatever date span `transactions` (already period-filtered by the
    // caller) happens to cover, so that span is reused as the boundary a
    // provision must fall inside to count for THIS call. A provision raised
    // on a date with no transaction of its own sitting exactly on the
    // period's calendar edge is the one case this can misclassify -- the
    // same kind of edge-of-span approximation transactionSpanYears already
    // accepts elsewhere in this file, not a silent fabrication.
    const txDates = transactions.map(t => t.date).filter(Boolean).sort();
    const periodStart = txDates[0];
    const periodEnd = periodEndOverride ?? txDates[txDates.length - 1];
    const provisionExpense = (periodStart && periodEnd)
        ? badDebtProvisions
            .filter(p => !p.reversedAt && p.date >= periodStart && p.date <= periodEnd)
            .reduce((s, p) => s + (Number(p.amount) || 0), 0)
        : 0;
    // A write-off's OWN expense impact is only the SHORTFALL beyond what was
    // already provisioned for that receivable (buildReceivableWriteOffDraft's
    // exact split) -- the already-provisioned portion was already expensed
    // when that provision was raised (possibly in an earlier period, already
    // counted above or in a prior call), so counting the write-off's full
    // amount again here would double it.
    const provisionedByTx = new Map<string, number>();
    for (const p of badDebtProvisions) {
        if (p.reversedAt) continue;
        provisionedByTx.set(p.transactionId, (provisionedByTx.get(p.transactionId) ?? 0) + p.amount);
    }
    const writeOffShortfallExpense = (periodStart && periodEnd)
        ? receivableWriteOffs
            .filter(w => w.date >= periodStart && w.date <= periodEnd)
            .reduce((s, w) => s + Math.max(0, w.amount - (provisionedByTx.get(w.transactionId) ?? 0)), 0)
        : 0;
    const badDebtExpense = provisionExpense + writeOffShortfallExpense;

    // Inventory write-downs (IFRS for SMEs 13.19-13.21, see
    // InventoryWriteDown's own doc comment) are a COST OF the goods held,
    // not an operating expense -- they reduce gross profit the same way an
    // ordinary stock purchase would, so they're folded into COGS below
    // rather than SG&A. Same "recognized at its own date, bounded by the
    // period span (or periodEndOverride)" convention as badDebtExpense
    // above.
    const inventoryWriteDownExpense = (periodStart && periodEnd)
        ? inventoryWriteDowns
            .filter(w => !w.reversedAt && w.date >= periodStart && w.date <= periodEnd)
            .reduce((s, w) => s + (Number(w.amount) || 0), 0)
        : 0;

    const cogsMap = new Map<string, number>();
    const sgaMap  = new Map<string, number>();
    let cogs = inventoryWriteDownExpense, sga = badDebtExpense, interestExpense = 0;
    if (badDebtExpense > 0) sgaMap.set('Bad Debt Expense', badDebtExpense);
    if (inventoryWriteDownExpense > 0) cogsMap.set('Inventory Write-down', inventoryWriteDownExpense);
    for (const t of expenses) {
        // Loan principal repayments aren't a P&L expense under GAAP/IFRS —
        // only the interest portion is. `principalPortion` (set on
        // loan-repayment transactions, see OptimizedContexts.addLoanPayment)
        // excludes that part from every cost figure below.
        const amt = (Number(t.amount) || 0) - (Number(t.principalPortion) || 0);
        // A category that failed to decrypt (see ENCRYPTED_FIELDS in
        // encryption.ts) arrives as `undefined` at runtime -- fall back to
        // a real label rather than a raw `undefined` Map key merging every
        // such transaction's spend into one indistinguishable bucket.
        const cat = t.category || 'Uncategorized';
        const line = classifyExpenseLine(cat);
        if (line === 'interest') {
            // Interest is a distinct below-the-line item in a standard
            // multi-step income statement (Operating Profit → Interest →
            // Profit Before Tax), not part of Operating Expenses — folding
            // it into SG&A would also silently understate EBITDA, which by
            // definition excludes interest entirely.
            interestExpense += amt;
        } else if (line === 'cogs') {
            cogs += amt;
            cogsMap.set(cat, (cogsMap.get(cat) ?? 0) + amt);
        } else {
            sga += amt;
            sgaMap.set(cat, (sgaMap.get(cat) ?? 0) + amt);
        }
    }

    const grossProfit = revenue - cogs;
    const grossMargin = revenue > 0 ? (grossProfit / revenue) * 100 : 0;

    // Prorated to the actual span of these transactions — an un-prorated
    // full year's depreciation deducted against, say, one month of trading
    // (this function is typically called with a trailing-N-month slice,
    // sometimes much shorter) understated netProfit far more than the
    // business's real depreciation drag for that period, and disagreed with
    // computeFinance()'s depreciationAdjustedProfit for the same data, which
    // already prorated correctly.
    const annualDepreciation = assets.filter(a => a.status === 'active').reduce((s, a) => s + computeAssetAnnualDepreciation(a), 0);
    const depreciation = annualDepreciation * transactionSpanYears(transactions);
    // EBITDA excludes depreciation AND interest by definition (sga no
    // longer contains interest, see above); EBIT then deducts depreciation
    // but still excludes interest — interest is deducted separately below
    // to reach Profit Before Tax, matching a standard multi-step income
    // statement instead of silently netting interest into EBIT/"Operating
    // Profit".
    const ebitda = grossProfit - sga;
    const ebit = ebitda - depreciation;
    const ebitMargin = revenue > 0 ? (ebit / revenue) * 100 : 0;
    const profitBeforeTax = ebit - interestExpense;
    // No income tax provision is modeled (this app tracks transaction-level
    // sales/VAT tax separately, not income tax on profit) — profitBeforeTax
    // is the honest bottom line until that's built, not a true after-tax
    // Net Income.
    const netProfit = profitBeforeTax;
    const netMargin = revenue > 0 ? (netProfit / revenue) * 100 : 0;

    const sort = (m: Map<string, number>) => Array.from(m.entries()).sort((a, b) => b[1] - a[1]).map(([category, amount]) => ({ category, amount }));

    return {
        revenue, cogs, grossProfit, grossMargin,
        sgaExpenses: sga, ebit, ebitMargin, depreciation, ebitda,
        interestExpense, badDebtExpense, profitBeforeTax,
        netProfit, netMargin,
        revenueByCategory: getTopCategories(transactions, 'income', 8),
        cogsCategories: sort(cogsMap),
        sgaCategories:  sort(sgaMap),
    };
}

// ─── Working capital metrics ──────────────────────────────────────────────────
export interface WorkingCapitalMetrics {
    accountsReceivable: number;
    accountsPayable: number;
    netWorkingCapital: number;
    dso: number;
    dpo: number;
    dio: number; // Days Inventory Outstanding -- 0 when no inventoryValue was supplied
    ccc: number; // dso + dio - dpo
}

// Same AR population the Aging Report and Cash Flow Safety's own Working
// Capital card use -- invoice-aware (counts real unlinked invoices, not
// just transactions already logged against them) and write-off-aware
// (excludes receivables already written off). Deliberately does NOT reuse
// getOutstandingReceivables/computeAgingBuckets verbatim, though: those
// also require a due date, because they need one to sort each item into an
// aging bucket. A plain total has no such need, and most pending/overdue
// transactions recorded by hand never get a due date filled in -- requiring
// one here silently dropped them from AR/AP entirely (caught by this
// file's own test suite immediately after trying it). The previous version
// had no due-date requirement and no write-off exclusion -- a separate,
// looser figure that could silently disagree with the Aging Report on
// invoice-only receivables and already-written-off ones. invoices/
// writeOffs default to empty for call sites that don't have them in scope;
// AR there undercounts any invoice-only receivable, same caveat as before.
export function computeWorkingCapitalMetrics(
    transactions: Transaction[],
    invoices: Invoice[] = [],
    writeOffs: ReceivableWriteOff[] = [],
    // Current inventory value (computeInventoryValue(inventory)) -- folded
    // into the Cash Conversion Cycle as DIO (Days Inventory Outstanding),
    // the textbook CCC = DSO + DIO - DPO. Defaults to 0 (DIO 0, old
    // dso-minus-dpo behaviour) for callers that haven't threaded inventory
    // through yet. Without this, a business with cash genuinely trapped in
    // slow-moving stock reads as having a SHORTER cash conversion cycle
    // than it really does -- the same gap cfoMetrics.ts's own
    // computeCashConversionCycle (CFO Questions Q2, the Financial Ratios
    // dashboard) already closes with its own DIO term, independently of
    // this function.
    inventoryValue: number = 0,
): WorkingCapitalMetrics {
    const writtenOffIds = new Set(writeOffs.map(w => w.transactionId));
    const ar = transactions.concat(unlinkedInvoiceReceivables(transactions, invoices))
        .filter(t => t.type === 'income' && (t.status === 'pending' || t.status === 'overdue') && !writtenOffIds.has(t.id))
        .reduce((s, t) => s + (t.amount ?? 0), 0);
    // Scans only Transaction[], never Bill[] -- a Bill still 'needs_review'
    // hasn't become a Transaction yet, so it's real money owed that this
    // figure doesn't include (see liabilitiesWorklist.ts, which relies on
    // that split to avoid double-counting once a Bill is reviewed and
    // recorded as the Transaction this filter then picks up). If Bill[]
    // is ever wired in here, liabilitiesWorklist.ts's own bills-needing-
    // review total needs to stay in sync or it will double-count.
    const ap = transactions.filter(t => t.type === 'expense' && (t.status === 'pending' || t.status === 'overdue')).reduce((s, t) => s + (t.amount ?? 0), 0);

    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 90);
    const cutStr = localDateStr(cutoff);

    const rev90  = transactions.filter(t => t.type === 'income'  && t.date >= cutStr && t.status === 'paid').reduce((s, t) => s + (t.amount ?? 0), 0);
    const cost90 = transactions.filter(t => t.type === 'expense' && t.date >= cutStr && t.status === 'paid').reduce((s, t) => s + (t.amount ?? 0), 0);

    const dailyRev  = rev90  / 90;
    const dailyCost = cost90 / 90;

    const dso = dailyRev  > 0 ? Math.round(ar / dailyRev)  : 0;
    const dpo = dailyCost > 0 ? Math.round(ap / dailyCost) : 0;
    const dio = dailyCost > 0 ? Math.round(inventoryValue / dailyCost) : 0;
    const ccc = dso + dio - dpo;

    return { accountsReceivable: ar, accountsPayable: ap, netWorkingCapital: ar - ap, dso, dpo, dio, ccc };
}

// ─── Proper 3-section cash flow statement ─────────────────────────────────────
export interface ProperCashFlow {
    netProfit: number;
    depreciation: number;
    changeInAR: number;
    changeInAP: number;
    operatingCF: number;
    assetPurchases: number;
    assetDisposals: number;
    investingCF: number;
    financingCF: number;
    principalRepayments: number;
    netCashChange: number;
    collectedRevenue: number;
    paidExpenses: number;
    uncollectedAR: number;
    unpaidAP: number;
    // Operating cash flow minus capital expenditure (assetPurchases) -- the
    // classic "what's actually left over after running the business AND
    // buying the equipment/property it needed" figure, not just what's left
    // after running the business. Correct as long as `assets` and
    // `transactions` cover the SAME window (true for every existing caller,
    // which always passes full since-inception history -- see
    // CashFlowFormalStatement.tsx's own doc comment); a caller that instead
    // scopes `transactions` to a shorter period than `assets` would get a
    // freeCashFlow that double-counts capex from outside that period, so
    // period-scoped callers (see cashFlowHealth.ts) compute their own
    // period-scoped capex rather than trusting this field.
    freeCashFlow: number;
}

export function computeProperCashFlow(transactions: Transaction[], assets: Asset[]): ProperCashFlow {
    const expenseTx = transactions.filter(t => t.type === 'expense');
    const paidExpenseTx = expenseTx.filter(t => t.status === 'paid');
    const collectedRevenue = transactions.filter(t => t.type === 'income' && t.status === 'paid').reduce((s, t) => s + (t.amount ?? 0), 0);
    // GAAP/IFRS: loan principal repayments aren't an operating expense, so
    // they're excluded here and surfaced instead as `principalRepayments`,
    // a Financing outflow below — matching the standard Operating /
    // Investing / Financing split, not lumped into Operating like every
    // other paid expense.
    const paidExpenses  = paidExpenseTx.reduce((s, t) => s + (t.amount ?? 0) - (t.principalPortion || 0), 0);
    // Accrual-basis, not collectedRevenue - paidExpenses: this is the base
    // the indirect method's depreciation/AR/AP adjustments below reconcile
    // to cash from operations, so it has to include revenue/expense
    // regardless of paid status — a cash-basis figure here would double-
    // count the AR/AP effect, since uncollected/unpaid amounts would
    // already be excluded from it before changeInAR/changeInAP subtract
    // them again.
    const totalRevenue = transactions.filter(t => t.type === 'income').reduce((s, t) => s + (t.amount ?? 0), 0);
    const totalExpense = expenseTx.reduce((s, t) => s + (t.amount ?? 0) - (t.principalPortion || 0), 0);
    const netProfit = totalRevenue - totalExpense;

    const depreciation  = assets.filter(a => a.status === 'active').reduce((s, a) => s + computeAssetAnnualDepreciation(a), 0);
    const uncollectedAR = transactions.filter(t => t.type === 'income'  && (t.status === 'pending' || t.status === 'overdue')).reduce((s, t) => s + (t.amount ?? 0), 0);
    const unpaidAP      = transactions.filter(t => t.type === 'expense' && (t.status === 'pending' || t.status === 'overdue')).reduce((s, t) => s + (t.amount ?? 0), 0);

    const changeInAR = -uncollectedAR;
    const changeInAP =  unpaidAP;
    const operatingCF = netProfit + depreciation + changeInAR + changeInAP;

    const assetPurchases = assets.reduce((s, a) => s + a.purchaseCost, 0);
    const assetDisposals = assets.filter(a => a.status === 'disposed').reduce((s, a) => s + (a.disposalValue ?? 0), 0);
    const investingCF    = -(assetPurchases) + assetDisposals;

    const principalRepayments = paidExpenseTx.reduce((s, t) => s + (t.principalPortion || 0), 0);
    const financingCF    = -principalRepayments;
    const netCashChange  = operatingCF + investingCF + financingCF;
    const freeCashFlow   = operatingCF - assetPurchases;

    return { netProfit, depreciation, changeInAR, changeInAP, operatingCF, assetPurchases, assetDisposals, investingCF, financingCF, principalRepayments, netCashChange, collectedRevenue, paidExpenses, uncollectedAR, unpaidAP, freeCashFlow };
}

export function computeAssetCurrentValue(asset: Asset): number {
    if (asset.status === 'disposed') return Number(asset.disposalValue) || 0;
    const cost = Number(asset.purchaseCost) || 0;
    const residual = Number(asset.residualValue) || 0;
    const life = Number(asset.usefulLifeYears) || 0;
    const purchaseDate = new Date(asset.purchaseDate);
    const today = new Date();
    const yearsElapsed = Math.max(0, (today.getTime() - purchaseDate.getTime()) / (365.25 * 24 * 3600 * 1000));
    const depreciable = cost - residual;
    const annualDep = life > 0 ? depreciable / life : 0;
    const accumulated = Math.min(depreciable, annualDep * yearsElapsed);
    return Math.max(residual, cost - accumulated);
}

export function computeAssetAnnualDepreciation(asset: Asset): number {
    const cost = Number(asset.purchaseCost) || 0;
    const residual = Number(asset.residualValue) || 0;
    const life = Number(asset.usefulLifeYears) || 0;
    if (life <= 0) return 0;
    return (cost - residual) / life;
}

// An active asset down to 20% or less of its original cost — same threshold
// AssetsScreen's replacement-alert banner uses. Pulled out as a reusable
// util (was inline-only in that screen) so financingRecommendation.ts can
// use the same real signal ("this business has assets nearing end of life")
// without re-deriving or duplicating the threshold.
export function computeAssetsNearingReplacement(assets: Asset[]): Asset[] {
    return assets.filter(a => a.status === 'active' && a.purchaseCost > 0 && computeAssetCurrentValue(a) <= a.purchaseCost * 0.2);
}

export interface UnregisteredAssetPurchase {
    transactionId: string;
    date: string;
    description: string;
    amount: number;
}

// Bank-statement import already classifies a row as an asset purchase (see
// ImportTransactionsScreen's 'Asset Purchase' category, which sets
// transactionCategory: 'purchase') -- this finds ones that never became a
// real Asset record, so the Asset Register can prompt to complete them
// instead of silently losing the signal in the transaction list. Matches
// on date+amount rather than an explicit link (none exists yet) since
// that's the same real data both sides share; deliberately does NOT
// auto-create the Asset itself, because usefulLifeYears/category/residual
// value aren't knowable from a bank line and guessing them would corrupt
// every depreciation-based number (current value, payback, replacement
// forecast) built on top of this record.
export function computeUnregisteredAssetPurchases(transactions: Transaction[], assets: Asset[]): UnregisteredAssetPurchase[] {
    const key = (date: string, amount: number) => `${date}|${Math.round(amount * 100)}`;
    const registered = new Set(assets.map(a => key(a.purchaseDate, a.purchaseCost)));
    return transactions
        // Inventory's own Stock In action (see stockInInventory in
        // OptimizedContexts.tsx) also stamps transactionCategory: 'purchase'
        // on the cash-purchase transaction it optionally creates -- but
        // tags it with inventoryItemId, since it's already fully accounted
        // for as stock, not an unregistered fixed asset. Without this
        // exclusion, every "record cash purchase" Stock In showed up here
        // asking to be re-added to the Asset Register.
        .filter(t => t.type === 'expense' && t.transactionCategory === 'purchase' && !t.inventoryItemId)
        .filter(t => !registered.has(key(t.date, t.amount ?? 0)))
        .map(t => ({ transactionId: t.id, date: t.date, description: t.description || 'Asset purchase', amount: t.amount ?? 0 }));
}

// Same amortization split addLoanPayment (OptimizedContexts.tsx) uses when a
// payment is recorded from the Loans screen -- pulled out here so a payment
// that arrives a different way (an imported bank-statement line, see
// computeUnlinkedLoanRepayments below) can be given the identical
// principal/interest split instead of a screen re-deriving its own copy.
export function computeLoanPaymentSplit(loan: Loan, amount: number): { principalPortion: number; interestPortion: number } {
    const priorPrincipalPaid = (loan.payments ?? []).reduce((s, p) => s + p.amount, 0);
    const balanceBefore = Math.max(0, loan.principal - priorPrincipalPaid);
    const monthlyRate = (loan.interestRate || 0) / 100 / 12;
    const interestPortion = Math.min(amount, balanceBefore * monthlyRate);
    const principalPortion = Math.max(0, Math.min(balanceBefore, amount - interestPortion));
    return { principalPortion, interestPortion };
}

export interface UnlinkedLoanRepayment {
    transactionId: string;
    date: string;
    description: string;
    amount: number;
}

// A bank-statement import can tag a row "Loan Repayment" (see
// ImportTransactionsScreen's CATEGORY_OPTIONS), but it can't know which
// loan that payment belongs to, so it can only set category — never
// principalPortion, and it never touches loan.payments[]. Left as-is, that
// transaction's full amount is treated as a P&L expense (silently
// overstating expense / understating profit, since only the interest
// portion should be) and the loan's outstanding balance never reflects
// money that actually left the business. A payment recorded from the Loans
// screen itself (addLoanPayment) always sets principalPortion in the same
// action that updates loan.payments[], so its presence/absence on a
// 'Loan Repayment' transaction is a reliable signal for "this one was
// never linked to a loan" -- no date/amount matching needed.
export function computeUnlinkedLoanRepayments(transactions: Transaction[]): UnlinkedLoanRepayment[] {
    return transactions
        .filter(t => t.type === 'expense' && t.category === 'Loan Repayment' && t.principalPortion === undefined)
        .map(t => ({ transactionId: t.id, date: t.date, description: t.description || 'Loan repayment', amount: t.amount ?? 0 }));
}

export interface UnlinkedInvoicePayment {
    invoiceId: string;
    invoiceNumber: string;
    clientName: string;
    transactionId: string;
    transactionDate: string;
    amount: number;
}

// The Invoices equivalent of computeUnregisteredAssetPurchases: a customer
// payment that settles an existing unpaid invoice can arrive as an ordinary
// imported income transaction with no link back to the invoice it pays --
// nothing marks the invoice paid, so it sits "overdue" forever even though
// the money already arrived. Matches on exact amount + normalized client
// name (the same name-normalization computeCustomerConcentration uses)
// rather than inventing a new link field; each transaction is only offered
// once even if it happens to match more than one invoice. Deliberately does
// NOT try to guess a brand-new invoice for an unnamed/unmatched payment --
// unlike an asset purchase, an ordinary sale has no reliable signal that it
// was ever meant to be a formal invoice in the first place.
export function computeUnlinkedInvoicePayments(invoices: Invoice[], transactions: Transaction[]): UnlinkedInvoicePayment[] {
    const usedTransactionIds = new Set<string>();
    const results: UnlinkedInvoicePayment[] = [];
    for (const inv of invoices) {
        if (inv.status === 'paid') continue;
        const match = transactions.find(t =>
            t.type === 'income' &&
            !usedTransactionIds.has(t.id) &&
            // A non-draft invoice already carries its own linked revenue
            // transaction (reference === invoiceNumber, set by
            // addInvoice/updateInvoice/markInvoiceStatus in
            // OptimizedContexts.tsx) the moment it's sent -- same amount,
            // same client, same day. Without this exclusion that transaction
            // matches itself here on every single sent invoice, offering
            // "mark paid" for a placeholder that records the invoice being
            // sent, not money actually received.
            t.reference !== inv.invoiceNumber &&
            Math.abs((t.amount ?? 0) - inv.total) < 0.01 &&
            entityKey(t.vendorCustomer) === entityKey(inv.clientName) &&
            t.date >= inv.issueDate
        );
        if (match) {
            usedTransactionIds.add(match.id);
            results.push({
                invoiceId: inv.id,
                invoiceNumber: inv.invoiceNumber,
                clientName: inv.clientName,
                transactionId: match.id,
                transactionDate: match.date,
                amount: match.amount ?? 0,
            });
        }
    }
    return results;
}

export interface UnlinkedInventoryCostPurchase {
    transactionId: string;
    date: string;
    description: string;
    amount: number;
    locationId?: string;
}

// The Inventory equivalent of computeUnregisteredAssetPurchases: a bank
// statement/CSV import already classifies a row as a stock/supplier
// purchase (see transactionCategorization.ts's 'Cost of Goods' keywords,
// which ImportTransactionsScreen/ReconciliationScreen map to
// transactionCategory: 'cost') -- this finds ones that never got reflected
// in actual stock levels, so Inventory can prompt to apply them via Stock
// In instead of silently losing the signal. Excludes anything already
// carrying inventoryItemId (linked here, or created by Stock In's own
// "record cash purchase" option, which uses transactionCategory: 'purchase'
// instead and so wouldn't match anyway -- the check is defensive).
// Deliberately does NOT try to guess which item or how many units: a bank
// line has a lump amount, not a quantity, so unlike an asset purchase this
// needs a person to pick the item and say how much arrived before Stock
// In's weighted-average costing can be applied.
export function computeUnlinkedInventoryCostPurchases(transactions: Transaction[]): UnlinkedInventoryCostPurchase[] {
    return transactions
        .filter(t => t.type === 'expense' && t.transactionCategory === 'cost' && !t.inventoryItemId)
        .map(t => ({ transactionId: t.id, date: t.date, description: t.description || 'Stock purchase', amount: t.amount ?? 0, locationId: t.locationId }));
}

export interface AssetPaybackInfo {
    id: string;
    name: string;
    purchaseCost: number;
    monthsElapsed: number;
    paybackMonths: number | null;   // null when the business isn't currently profitable -- no meaningful payback estimate exists
    monthsRemaining: number | null; // null when already recovered or paybackMonths is null
    recovered: boolean;
}

export interface AssetPaybackSummary {
    available: boolean;
    reason?: string;
    averageMonthlyProfit: number;
    items: AssetPaybackInfo[];
}

// Calendar-based "months elapsed," not a fixed average-day-length divisor
// (that approach -- (to - from) / (30.44 days) -- used to live directly in
// computeAssetPaybackSummary below). The two disagree right at whole-month
// boundaries: "3 calendar months ago, same day" spans a real day count that
// varies with which months it crosses (28-31 days each), so dividing by a
// constant 30.44 can read as slightly under or over 3.0 depending on the
// calendar, not on how much time has actually passed -- the exact mismatch
// that made __tests__/assetPaybackSummary.test.ts flip from passing to
// failing on a plain date rollover, and the same inconsistency a real
// owner could notice between two assets bought the same number of days
// apart in different months. Whole months come from a year/month
// difference (immune to day-count variation by construction); the
// remaining partial month is the day-of-month gap as a fraction of
// whichever month it actually falls in, so a partial month is sized by its
// own real length, not an average.
function calendarMonthsElapsed(from: Date, to: Date): number {
    let months = (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth());
    const dayDiff = to.getDate() - from.getDate();
    if (dayDiff < 0) {
        months -= 1;
        const daysInPartialMonth = new Date(to.getFullYear(), to.getMonth(), 0).getDate();
        months += (daysInPartialMonth + dayDiff) / daysInPartialMonth;
    } else {
        const daysInPartialMonth = new Date(to.getFullYear(), to.getMonth() + 1, 0).getDate();
        months += dayDiff / daysInPartialMonth;
    }
    return Math.max(0, months);
}

// "How long before this purchase pays for itself" -- the app has no way to
// attribute revenue to one specific piece of equipment (a delivery van and
// a laptop both just show up as a purchase transaction), so this
// deliberately does NOT pretend to know that. Instead it uses the
// business's own real average monthly profit as the yardstick: "at what
// the business is actually earning overall, this purchase represents N
// months of that." Honest about being a business-wide estimate, not a
// claim that this specific asset generated that profit.
export function computeAssetPaybackSummary(assets: Asset[], averageMonthlyProfit: number, now: Date = new Date()): AssetPaybackSummary {
    const active = assets.filter(a => a.status === 'active' && a.purchaseCost > 0);
    if (active.length === 0) {
        return { available: false, reason: 'No active assets on record yet.', averageMonthlyProfit, items: [] };
    }

    const items: AssetPaybackInfo[] = active.map(a => {
        const purchaseDate = new Date(a.purchaseDate);
        const monthsElapsed = calendarMonthsElapsed(purchaseDate, now);
        const paybackMonths = averageMonthlyProfit > 0 ? a.purchaseCost / averageMonthlyProfit : null;
        const recovered = paybackMonths !== null && monthsElapsed >= paybackMonths;
        const monthsRemaining = paybackMonths !== null && !recovered ? Math.ceil(paybackMonths - monthsElapsed) : null;
        return {
            id: a.id,
            name: a.name,
            purchaseCost: a.purchaseCost,
            monthsElapsed: Math.round(monthsElapsed),
            paybackMonths: paybackMonths !== null ? Math.round(paybackMonths) : null,
            monthsRemaining,
            recovered,
        };
    });

    return { available: true, averageMonthlyProfit, items };
}

export interface AssetReplacementForecastItem {
    id: string;
    name: string;
    purchaseCost: number;
    currentValue: number;
    pctValueRemaining: number;
    monthsUntilThreshold: number; // 0 if already at/below the 20%-remaining threshold today
    projectedThresholdMonth: string; // YYYY-MM the asset is projected to cross the 20% threshold
}

export interface AssetReplacementForecast {
    available: boolean;
    reason?: string;
    horizonMonths: number;
    items: AssetReplacementForecastItem[]; // sorted soonest first
    totalReplacementCostDue: number; // sum of original purchaseCost for items in the window -- NOT an inflation-adjusted future price, just what these assets originally cost
}

// Forward-looking companion to computeAssetsNearingReplacement: instead of
// only flagging assets ALREADY at the 20%-value-remaining threshold, this
// projects forward from each asset's own depreciation schedule (same
// straight-line math as computeAssetCurrentValue) to say WHEN it will cross
// that threshold, so a business can plan the capital outlay before the
// asset is already failing rather than after. An asset whose residual
// value sits above the 20% line will depreciate down to its floor and stop
// there without ever crossing the threshold -- those are correctly
// excluded rather than reported as "never" in a way that looks like a bug.
export function computeAssetReplacementForecast(assets: Asset[], horizonMonths = 24): AssetReplacementForecast {
    const active = assets.filter(a => a.status === 'active' && a.purchaseCost > 0 && a.usefulLifeYears > 0);
    if (active.length === 0) {
        return { available: false, reason: 'No active depreciable assets on record yet.', horizonMonths, items: [], totalReplacementCostDue: 0 };
    }

    const now = new Date();
    const items: AssetReplacementForecastItem[] = [];

    for (const a of active) {
        const cost = a.purchaseCost;
        const residual = Number(a.residualValue) || 0;
        const annualDep = computeAssetAnnualDepreciation(a);
        const currentValue = computeAssetCurrentValue(a);
        const pctValueRemaining = (currentValue / cost) * 100;
        const thresholdValue = cost * 0.2;

        // Never reaches the threshold if depreciation has already stopped
        // (annualDep is 0) or the asset's own floor (residual) sits above
        // where the threshold line is -- it will coast down to that floor
        // and stay there, not keep falling toward 20%.
        if (annualDep <= 0 || residual > thresholdValue) continue;

        const purchaseDate = new Date(a.purchaseDate);
        const yearsElapsed = Math.max(0, (now.getTime() - purchaseDate.getTime()) / (365.25 * 24 * 3600 * 1000));
        const yearsToThreshold = (cost - thresholdValue) / annualDep;
        const monthsUntilThreshold = Math.max(0, Math.round((yearsToThreshold - yearsElapsed) * 12));

        if (monthsUntilThreshold > horizonMonths) continue;

        const projected = new Date(now.getFullYear(), now.getMonth() + monthsUntilThreshold, 1);
        const projectedThresholdMonth = `${projected.getFullYear()}-${String(projected.getMonth() + 1).padStart(2, '0')}`;

        items.push({ id: a.id, name: a.name, purchaseCost: cost, currentValue, pctValueRemaining, monthsUntilThreshold, projectedThresholdMonth });
    }

    items.sort((x, y) => x.monthsUntilThreshold - y.monthsUntilThreshold);

    return {
        available: true,
        horizonMonths,
        items,
        totalReplacementCostDue: items.reduce((s, i) => s + i.purchaseCost, 0),
    };
}

export interface TaxTotals {
    totalTaxCollected: number;
    totalTaxPaid: number;
    netTaxPosition: number;
    // Sales marked zero-rated or exempt at entry (see Transaction.vatCategory).
    // Kept separate from totalTaxCollected/totalTaxPaid rather than folded
    // into netTaxPosition -- an exempt sale's related input VAT may not be
    // reclaimable, and this codebase doesn't attempt that apportionment, so
    // these are surfaced as a flag for the owner/accountant to look at
    // rather than silently baked into a number that might be wrong.
    exemptSalesTotal: number;
    zeroRatedSalesTotal: number;
}

// Extracted so any screen showing tax collected/paid can scope it to
// whatever period it's actually displaying (e.g. a period-filtered slice
// of transactions), instead of only ever being able to read the all-time
// totals baked into FinanceData.
export function computeTaxTotals(transactions: Transaction[]): TaxTotals {
    const totalTaxCollected = transactions
        .filter(t => t.type === 'income')
        .reduce((sum, t) => sum + (t.taxAmount ?? 0), 0);

    const totalTaxPaid = transactions
        .filter(t => t.type === 'expense')
        .reduce((sum, t) => sum + (t.taxAmount ?? 0), 0);

    const exemptSalesTotal = transactions
        .filter(t => t.type === 'income' && t.vatCategory === 'exempt')
        .reduce((sum, t) => sum + t.amount, 0);

    const zeroRatedSalesTotal = transactions
        .filter(t => t.type === 'income' && t.vatCategory === 'zero-rated')
        .reduce((sum, t) => sum + t.amount, 0);

    return {
        totalTaxCollected, totalTaxPaid, netTaxPosition: totalTaxCollected - totalTaxPaid,
        exemptSalesTotal, zeroRatedSalesTotal,
    };
}

export function computeFinance(
    transactions: Transaction[],
    settings: Pick<BusinessSettings, 'openingAssets' | 'openingLiabilities' | 'openingLoans' | 'openingOtherAssets'>,
    registeredAssetsValue = 0,
    activeAssets: Asset[] = [],
): FinanceData {
    // Owner capital contributions/drawings are never revenue or an expense
    // (see Transaction.equityMovement, and computeEnhancedPnL's identical
    // exclusion) -- stay in full below in paidIncome/paidExpense/
    // cashBalance, which is cash-basis and correctly includes them (the
    // cash really did move), excluded only from the accrual P&L figures
    // here so this app's two "profit" numbers can never silently disagree.
    const pnlTransactions = transactions.filter(t => !t.equityMovement);

    const income = pnlTransactions
        .filter(t => t.type === 'income')
        .reduce((sum, t) => sum + (t.amount ?? 0), 0);

    // Loan principal repayments are excluded here (GAAP/IFRS: only interest
    // is a P&L expense) but stay in full below in paidExpense/cashBalance,
    // which is cash-basis and correctly includes them.
    const expense = pnlTransactions
        .filter(t => t.type === 'expense')
        .reduce((sum, t) => sum + (t.amount ?? 0) - (t.principalPortion || 0), 0);

    // Annual depreciation prorated to the period covered by transactions
    const annualDepreciation = activeAssets.reduce((s, a) => s + (computeAssetAnnualDepreciation(a) || 0), 0);
    const depreciationCharge = annualDepreciation * transactionSpanYears(transactions);

    const profit = income - expense;
    const depreciationAdjustedProfit = profit - depreciationCharge;
    const margin = income > 0 ? (depreciationAdjustedProfit / income) * 100 : 0;

    // Cash balance must be cash-basis: pending/overdue invoices are not cash
    // in hand yet. (profit/income/expense above stay accrual-basis for P&L —
    // only cashBalance, and everything derived from it, uses paid-only.)
    // Transactions with no status set are assumed paid (the default status
    // used across entry points), so this doesn't understate normal usage.
    const paidIncome = transactions
        .filter(t => t.type === 'income' && (t.status ?? 'paid') === 'paid')
        .reduce((sum, t) => sum + (t.amount ?? 0), 0);
    const paidExpense = transactions
        .filter(t => t.type === 'expense' && (t.status ?? 'paid') === 'paid')
        .reduce((sum, t) => sum + (t.amount ?? 0), 0);
    const cashBalance = paidIncome - paidExpense; // not reduced by non-cash depreciation

    const openingAssets = parseFloat(settings.openingAssets) || 0;
    const openingLiabilities = parseFloat(settings.openingLiabilities) || 0;

    const assets = (isNaN(openingAssets) ? 0 : openingAssets) + (isNaN(cashBalance) ? 0 : cashBalance) + (isNaN(registeredAssetsValue) ? 0 : registeredAssetsValue);
    const liabilities = isNaN(openingLiabilities) ? 0 : openingLiabilities;
    // Note: live loan balances are added by callers (AppContext) to keep computeFinance pure
    const equity = assets - liabilities;

    const { totalTaxCollected, totalTaxPaid, netTaxPosition } = computeTaxTotals(transactions);

    // Runway delegates to computeCashRunway — the single canonical "how many
    // days of cash are left" calculation already used by CashFlowScreen,
    // WeeklyDashboardScreen, and elsewhere in this file. This used to compute
    // its own separate figure from net burn (expense - income) over the
    // entire transaction history: any profitable business (income >
    // expense, the common case) made monthlyBurn clamp to 0, which hit the
    // "no burn at all" branch and returned Infinity — capped here to a
    // meaningless "9999 days". That bogus value fed the sticky header shown
    // on every screen, Goal Bridge's runway-goal baseline, and a
    // Credit-Worthiness scoring factor ("3+ months runway") that was
    // therefore silently satisfied for any profitable business regardless
    // of how little actual cash it held. computeCashRunway instead measures
    // against gross 30-day burn — how long cash lasts if revenue stopped —
    // which is what "runway" actually means.
    // Anchored to the latest date actually present in the transaction data,
    // not the real device clock -- see computeFinancialResilience's own
    // fix for why an unanchored trailing-30-day window silently reads as
    // zero burn (and an absurd multi-century runway) for any account whose
    // data isn't current with real-world today.
    const runway = computeCashRunway(transactions, cashBalance, latestTransactionDate(transactions) ?? new Date()).runwayDays;

    return {
        income,
        expense,
        profit,
        margin,
        cashBalance,
        totalRevenue: income,
        totalCosts: expense,
        assets,
        liabilities,
        equity,
        totalTaxCollected,
        totalTaxPaid,
        netTaxPosition,
        annualDepreciation,
        depreciationAdjustedProfit,
        runway,
        revenue: income, // alias for backward compatibility
        expenses: expense, // alias for backward compatibility
    };
}

export function computeOneThingInsight(
    finance: FinanceData,
    settings: Pick<BusinessSettings, 'minReserve' | 'targetMargin' | 'currency'>,
    // Without this, a blank account (0 income, 0 expense, 0 margin) falls
    // through to either a "Margins Are Dropping Below Target... costing you
    // about ₦0/mo" or an "Everything Looks Healthy Today" verdict -- both
    // false claims about a business with nothing recorded yet. Same honest-
    // empty-state discipline the Business Health card already applies via
    // healthIntelligence.dataQuality.totalTransactions === 0 (DashboardScreen).
    hasTransactions: boolean = true
): { severity: 'critical' | 'warning' | 'healthy' | 'no_data'; title: string; action: string; tag: string } {
    const { currency, minReserve, targetMargin } = settings;
    const reserveThreshold = parseFloat(minReserve) || 0;

    if (!hasTransactions) {
        return {
            severity: 'no_data',
            title: 'Not Enough Data Yet',
            action: 'Add your first transaction to start seeing real insights here.',
            tag: 'GETTING STARTED',
        };
    }

    if (finance.cashBalance < reserveThreshold) {
        return {
            severity: 'critical',
            title: 'Capital Reserve Threshold Breached',
            action: `Your cash balance (${currency}${finance.cashBalance.toLocaleString()}) is below your minimum reserve of ${currency}${minReserve}. Immediate cost-reallocation advised.`,
            tag: 'LIQUIDITY WARNING',
        };
    }

    if (finance.margin < parseFloat(targetMargin)) {
        const marginGapProfit = ((parseFloat(targetMargin) - finance.margin) / 100) * finance.income;
        return {
            severity: 'warning',
            title: 'Margins Are Dropping Below Target',
            action: `Current profit margin is ${finance.margin.toFixed(1)}% vs your goal of ${targetMargin}% — that gap is costing you about ${currency}${Math.round(marginGapProfit).toLocaleString()}/mo in profit. Review top cost categories now.`,
            tag: 'MARGIN WARNING',
        };
    }

    return {
        severity: 'healthy',
        title: 'Everything Looks Healthy Today',
        action: 'Your core metrics are stable. Optional: review your top 3 highest-cost categories for optimization opportunities.',
        tag: 'HEALTHY',
    };
}

export function getTopCategories(
    transactions: Transaction[],
    type: 'income' | 'expense',
    limit = 3
): Array<{ category: string; amount: number }> {
    const map = new Map<string, number>();
    transactions
        .filter(t => t.type === type)
        // Loan principal isn't a P&L expense (see computeEnhancedPnL) -- every
        // caller of this for 'expense' uses it to name a business's "biggest
        // cost" for SWOT/goal/insight advice, so a loan repayment must never
        // outrank a real operating cost here.
        //
        // category/amount can both arrive as `undefined` at runtime for a
        // record whose field failed to decrypt (see ENCRYPTED_FIELDS in
        // encryption.ts) even though the types say string/number -- fall
        // back to a real label and 0 rather than a raw `undefined` Map key
        // or NaN poisoning every category total.
        .forEach(t => {
            const cat = t.category || 'Uncategorized';
            map.set(cat, (map.get(cat) ?? 0) + (t.amount ?? 0) - (type === 'expense' ? (t.principalPortion || 0) : 0));
        });

    return Array.from(map.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .map(([category, amount]) => ({ category, amount }));
}

// `invoices` is optional and only ever used for the 'income' side (AR) --
// every non-draft invoice is *supposed* to keep a linked Transaction in sync
// (reference === invoiceNumber, see OptimizedContexts.tsx's addInvoice/
// updateInvoice/markInvoiceStatus), but that link only gets created/repaired
// when the invoice itself is written to (created, edited, or its status
// changed). An invoice that predates that linking feature, or whose linked
// transaction was independently deleted from Transactions, has no such
// write ever happen again -- effectiveInvoiceStatus() can correctly show it
// as "Overdue" on the Invoices screen forever while AR (which only ever
// looked at `transactions`) silently never counts it. Synthesizing a
// read-only pseudo-transaction here for any outstanding invoice with no
// linked transaction closes that gap without touching stored data; "Mark
// Paid" on one of these still works because AgingReport's markPaid already
// looks up `invoices.find(i => i.invoiceNumber === tx.reference)` first.
//
// A linked transaction only suppresses synthesis when IT is itself currently
// pending/overdue (i.e. it's the thing actually representing this invoice's
// debt in the aging buckets below) -- not merely "some transaction with this
// reference exists". The two can drift: editing a linked transaction's
// status directly from Transactions (bypassing markInvoiceStatus) flips the
// transaction to 'paid' without touching the invoice's own stored status, so
// effectiveInvoiceStatus(inv) still reads 'sent'/'overdue'. Checking for any
// reference match regardless of status would then suppress synthesis while
// the now-paid transaction itself fails the pending/overdue filter below --
// the exact "silently vanishes from AR" bug this function exists to close,
// just reached via transaction-side drift instead of a missing transaction.
function unlinkedInvoiceReceivables(transactions: Transaction[], invoices: Invoice[]): Transaction[] {
    if (invoices.length === 0) return [];
    const arEligibleInvoiceNumbers = new Set(
        transactions
            .filter(t => t.type === 'income' && t.reference && (t.status === 'pending' || t.status === 'overdue'))
            .map(t => t.reference)
    );
    const receivables: Transaction[] = [];
    for (const inv of invoices) {
        if (arEligibleInvoiceNumbers.has(inv.invoiceNumber)) continue;
        const status = effectiveInvoiceStatus(inv);
        if (status !== 'sent' && status !== 'overdue') continue;
        receivables.push({
            id: `unlinked-invoice-${inv.id}`,
            date: inv.issueDate,
            description: `Invoice ${inv.invoiceNumber}: ${inv.clientName || 'Customer'}`,
            type: 'income',
            category: 'Sales',
            amount: inv.total,
            status: status === 'overdue' ? 'overdue' : 'pending',
            reference: inv.invoiceNumber,
            vendorCustomer: inv.clientName || undefined,
            dueDate: inv.dueDate,
        });
    }
    return receivables;
}

// Every still-outstanding income item -- ordinary transactions still
// pending/overdue with a due date, plus invoice-only receivables that have
// no transaction yet (unlinkedInvoiceReceivables) -- the one definition of
// "what counts as outstanding AR" every receivables-facing feature (Aging
// Report buckets, the customer ranking, the periodic report) reads from, so
// none of them can silently disagree about which items are outstanding.
// A written-off receivable (ReceivableWriteOff) is excluded entirely, not
// just discounted -- writing off is always the transaction's FULL
// outstanding amount (see that type's own comment), so there's no partial
// remainder that could still belong in an outstanding view.
function getOutstandingReceivables(transactions: Transaction[], invoices: Invoice[] = [], writeOffs: ReceivableWriteOff[] = []): Transaction[] {
    const writtenOffIds = new Set(writeOffs.map(w => w.transactionId));
    return transactions.concat(unlinkedInvoiceReceivables(transactions, invoices))
        .filter(t => t.type === 'income' && (t.status === 'pending' || t.status === 'overdue') && t.dueDate && !writtenOffIds.has(t.id));
}

// Parses a "YYYY-MM-DD" dueDate as local calendar-date components directly,
// not via `new Date(string)` (UTC midnight) -- that would shift the
// calendar date back a day for negative UTC offsets, moving an item into
// the wrong aging bucket near a 30/60/90-day boundary. `today` must already
// be local midnight (`.setHours(0,0,0,0)`). Shared by computeAgingBuckets,
// the customer ranking, the periodic report and liabilitiesWorklist.ts so
// none of them can disagree about how many days overdue the same item is.
export function daysOverdueAsOf(dueDate: string, today: Date): number {
    const [dy, dm, dd] = dueDate.split('-').map(Number);
    const due = new Date(dy, (dm || 1) - 1, dd || 1);
    return Math.floor((today.getTime() - due.getTime()) / 86400000);
}

export function computeAgingBuckets(
    transactions: Transaction[],
    type: 'income' | 'expense',
    invoices: Invoice[] = [],
    writeOffs: ReceivableWriteOff[] = [],
    // Same now/reference-date pattern every sibling trailing-window
    // function in this codebase uses (see latestTransactionDate's own
    // comment) -- defaults to the real device clock so existing callers
    // that haven't been threaded yet keep their current behaviour, but lets
    // a caller that's already anchored to a consistent reference date
    // (e.g. computeDiscretionaryCash, computeFundingGapDiagnosis) judge
    // "how overdue is this" against that SAME date, not a second,
    // independently-ticking real clock that can silently disagree with it.
    now: Date = new Date()
): AgingBucket[] {
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);

    const pending = type === 'income'
        ? getOutstandingReceivables(transactions, invoices, writeOffs)
        : transactions.filter(t => t.type === type && (t.status === 'pending' || t.status === 'overdue') && t.dueDate);

    const buckets: AgingBucket[] = [
        { label: 'Current (0–30 days)', transactions: [], total: 0 },
        { label: '31–60 days', transactions: [], total: 0 },
        { label: '61–90 days', transactions: [], total: 0 },
        { label: '90+ days', transactions: [], total: 0 },
    ];

    for (const tx of pending) {
        const daysOverdue = daysOverdueAsOf(tx.dueDate!, today);

        let bucket: AgingBucket;
        if (daysOverdue <= 30) bucket = buckets[0];
        else if (daysOverdue <= 60) bucket = buckets[1];
        else if (daysOverdue <= 90) bucket = buckets[2];
        else bucket = buckets[3];

        bucket.transactions.push(tx);
        bucket.total += (tx.amount ?? 0);
    }

    return buckets;
}

export interface CustomerOutstandingSummary {
    customer: string;
    key: string;
    totalOutstanding: number;
    itemCount: number;
    // Days overdue of the single oldest outstanding item for this customer
    // (negative = not yet due) -- the same "oldest item drives urgency"
    // read a human doing collections would reach for, not an average that
    // could hide one badly overdue invoice behind several current ones.
    maxDaysOverdue: number;
    percentageOfTotal: number;
}

/**
 * Ranks customers by how much they currently OWE, not by how much revenue
 * they've generated (that's computeCustomerConcentration, a different
 * question -- a customer can be a top revenue source and have nothing
 * outstanding, or a middling one sitting on the largest unpaid balance).
 * Reuses getOutstandingReceivables, the exact same source
 * computeAgingBuckets groups into buckets -- this is the same outstanding
 * total regrouped by customer instead of by age, so it can never disagree
 * with the Aging Report's own total.
 */
export function computeTopOutstandingCustomers(transactions: Transaction[], invoices: Invoice[] = [], writeOffs: ReceivableWriteOff[] = []): CustomerOutstandingSummary[] {
    const pending = getOutstandingReceivables(transactions, invoices, writeOffs);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const map = new Map<string, { display: string; amount: number; count: number; maxDaysOverdue: number }>();
    let total = 0;
    for (const t of pending) {
        const key = entityKey(t.vendorCustomer) || 'unknown';
        const display = entityDisplayName(t.vendorCustomer) || 'Unknown';
        const daysOverdue = daysOverdueAsOf(t.dueDate!, today);
        const e = map.get(key) ?? { display, amount: 0, count: 0, maxDaysOverdue: -Infinity };
        e.amount += (t.amount ?? 0);
        e.count++;
        e.maxDaysOverdue = Math.max(e.maxDaysOverdue, daysOverdue);
        map.set(key, e);
        total += (t.amount ?? 0);
    }

    return Array.from(map.entries())
        .sort((a, b) => b[1].amount - a[1].amount)
        .map(([key, { display, amount, count, maxDaysOverdue }]) => ({
            customer: display,
            key,
            totalOutstanding: amount,
            itemCount: count,
            maxDaysOverdue,
            percentageOfTotal: total > 0 ? (amount / total) * 100 : 0,
        }));
}

export interface ReceivablesReportItem {
    transactionId: string;
    customer: string;
    amount: number;
    dueDate: string;
    days: number; // expectedCollections: days until due (>=0); needsReview: days overdue
    // false for a synthesized unlinked-invoice placeholder (see
    // unlinkedInvoiceReceivables) -- there's no real Transaction yet to
    // raise a provision or write-off against, so a caller must hide those
    // actions rather than offer them against an id nothing can resolve.
    actionable: boolean;
    // needsReview only -- whether this item already has an active (not
    // reversed) BadDebtProvision against it, i.e. whether the IFRS for SMEs
    // 11.21 period-end impairment assessment has already been done for it.
    hasActiveProvision: boolean;
}

export interface ReceivablesReportPeriod {
    periodLabel: string;
    asOfDate: string;
    totalOutstanding: number;
    currentBalance: number;   // not yet overdue, or overdue <=30 days -- the Aging Report's own "Current" bucket
    overdueBalance: number;   // totalOutstanding - currentBalance
    // Invoices only -- the one place a real collection DATE exists
    // (Invoice.paidDate, stamped the moment markInvoiceStatus transitions an
    // invoice to 'paid'; see customerPaymentBehavior.ts's own comment). A
    // plain Transaction's paid status carries no date of when it was marked
    // paid, so it can't honestly be counted here -- this is a floor on
    // "collected this period", not the complete figure, the same kind of
    // caveat balanceSheetTrend.ts already documents for AR/AP as of a past
    // date.
    collectedThisPeriod: number;
    collectedInvoiceCount: number;
    topDefaulters: CustomerOutstandingSummary[];
    expectedCollections: ReceivablesReportItem[]; // not yet overdue, soonest due date first
    // Long-overdue items (90+ days) -- the IFRS for SMEs 11.21 period-end
    // impairment review queue: every receivable old enough to show
    // objective evidence of impairment (11.22), flagged because it's old
    // and high-risk, NOT because anything in this app's data can tell a
    // real dispute or billing error apart from a customer who simply
    // hasn't paid -- labelling this "disputed" would be inventing a fact
    // Quad360 has no way to know. hasActiveProvision on each item marks
    // which ones still need that assessment done versus which are already
    // handled.
    needsReview: ReceivablesReportItem[];
}

export function computeReceivablesReport(
    transactions: Transaction[],
    invoices: Invoice[],
    periodStart: string,
    periodEnd: string,
    periodLabel: string,
    badDebtProvisions: BadDebtProvision[] = [],
    writeOffs: ReceivableWriteOff[] = []
): ReceivablesReportPeriod {
    const buckets = computeAgingBuckets(transactions, 'income', invoices, writeOffs);
    const totalOutstanding = buckets.reduce((s, b) => s + b.total, 0);
    const currentBalance = buckets[0].total;
    const overdueBalance = totalOutstanding - currentBalance;

    const collectedInvoices = invoices.filter(
        inv => inv.status === 'paid' && inv.paidDate && inv.paidDate >= periodStart && inv.paidDate <= periodEnd
    );
    const collectedThisPeriod = collectedInvoices.reduce((s, inv) => s + (inv.total ?? 0), 0);

    const topDefaulters = computeTopOutstandingCustomers(transactions, invoices, writeOffs).slice(0, 8);

    const pending = getOutstandingReceivables(transactions, invoices, writeOffs);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const provisionedIds = new Set(badDebtProvisions.filter(p => !p.reversedAt).map(p => p.transactionId));

    const dated = pending.map(t => ({
        transactionId: t.id,
        customer: entityDisplayName(t.vendorCustomer) || 'Unknown',
        amount: t.amount ?? 0,
        dueDate: t.dueDate!,
        daysOverdue: daysOverdueAsOf(t.dueDate!, today),
        actionable: !t.id.startsWith('unlinked-invoice-'),
    }));

    const expectedCollections: ReceivablesReportItem[] = dated
        .filter(d => d.daysOverdue < 0)
        .sort((a, b) => b.daysOverdue - a.daysOverdue) // soonest due date first -- daysOverdue is negative here, closest to 0 (least negative) due soonest
        .slice(0, 10)
        .map(d => ({ transactionId: d.transactionId, customer: d.customer, amount: d.amount, dueDate: d.dueDate, days: -d.daysOverdue, actionable: d.actionable, hasActiveProvision: provisionedIds.has(d.transactionId) }));

    const needsReview: ReceivablesReportItem[] = dated
        .filter(d => d.daysOverdue > 90)
        .sort((a, b) => b.daysOverdue - a.daysOverdue)
        .slice(0, 10)
        .map(d => ({ transactionId: d.transactionId, customer: d.customer, amount: d.amount, dueDate: d.dueDate, days: d.daysOverdue, actionable: d.actionable, hasActiveProvision: provisionedIds.has(d.transactionId) }));

    return {
        periodLabel,
        asOfDate: localDateStr(today),
        totalOutstanding,
        currentBalance,
        overdueBalance,
        collectedThisPeriod,
        collectedInvoiceCount: collectedInvoices.length,
        topDefaulters,
        expectedCollections,
        needsReview,
    };
}

export function computeRecurringDates(
    lastDate: string,
    frequency: 'weekly' | 'monthly' | 'quarterly' | 'yearly'
): string {
    // Parse as local calendar-date components and format back the same
    // way, instead of `new Date(lastDate)` (UTC midnight) + `.toISOString()`
    // (converts back to UTC) — that round-trip shifted the computed next
    // date by a day for negative UTC offsets, so a monthly bill due the
    // 1st could recur on the last day of the prior month instead.
    const [ly, lm, ld] = lastDate.split('-').map(Number);
    let d = new Date(ly, (lm || 1) - 1, ld || 1);
    // Monthly/quarterly/yearly all go through addMonthsClamped -- plain
    // setMonth/setFullYear roll a day that doesn't exist in the target
    // month (or Feb 29 in a non-leap year) forward into the month after
    // it, e.g. Jan 31 + 1 month silently becoming Mar 3 instead of Feb 28,
    // which skipped an entire billing cycle for any recurring invoice or
    // transaction dated the 29th-31st.
    if (frequency === 'weekly')         d.setDate(d.getDate() + 7);
    else if (frequency === 'monthly')   d = addMonthsClamped(d, 1);
    else if (frequency === 'quarterly') d = addMonthsClamped(d, 3);
    else                                d = addMonthsClamped(d, 12);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export type ReportPeriod = 'month' | 'quarter' | 'year' | 'all' | 'custom';

export function filterByPeriod(transactions: Transaction[], period: ReportPeriod): Transaction[] {
    if (period === 'all' || period === 'custom') return transactions;
    const now = new Date();
    // addMonthsClamped -- see computeRecurringDates' own comment. Plain
    // setMonth(now.getMonth() - 1) on e.g. Mar 31 landed on Mar 3 instead
    // of the end of February, silently dropping several days from "Last
    // month"/"Last quarter"/"Last year" near a month-end.
    const cutoff = period === 'month' ? addMonthsClamped(now, -1)
        : period === 'quarter' ? addMonthsClamped(now, -3)
        : addMonthsClamped(now, -12);
    const cutoffStr = localDateStr(cutoff);
    return transactions.filter(t => t.date >= cutoffStr);
}

export interface DateRange {
    from: string;  // YYYY-MM-DD
    to: string;    // YYYY-MM-DD
}

export function filterByDateRange(transactions: Transaction[], range: DateRange): Transaction[] {
    return transactions.filter(t => t.date >= range.from && t.date <= range.to);
}

// The single shared "what should count as 'now' for this business's data"
// anchor -- the most recent transaction date, not the real-world calendar
// date. Any trailing-months calculation (forecast baselines, trend charts
// feeding a diagnosis) that hardcodes real `now` silently goes blank for
// an account whose most recent activity predates the literal current
// calendar month -- an imported historical statement, a demo business, or
// just no activity logged yet this month -- even though the business has
// real history to work from. Returns null only when there's no data at
// all, so callers can fall back to real `now` in that one genuine case.
export function latestTransactionDate(transactions: { date: string }[]): Date | null {
    return transactions.reduce<Date | null>((latest, t) => {
        const d = new Date(t.date + 'T00:00:00');
        return isNaN(d.getTime()) ? latest : (!latest || d > latest ? d : latest);
    }, null);
}

export function getPreviousPeriodRange(period: ReportPeriod, anchorDate?: Date): { current: DateRange; previous: DateRange } {
    const now = anchorDate ?? new Date();
    const today = localDateStr(now);
    const iso = (d: Date) => localDateStr(d);

    // Compares "so far this period" against the SAME NUMBER OF ELAPSED DAYS
    // in the prior period, not the prior period's full length. Comparing a
    // few days into a new month against a full previous month always shows
    // a "decline" purely because fewer days have elapsed — not because the
    // business is actually doing worse. This was silently misleading e.g.
    // the Analysis screen's "Why is your profit changing?" headline early
    // in any month.
    const buildRange = (currentStart: Date, previousStart: Date, previousEnd: Date) => {
        const daysElapsed = Math.floor((now.getTime() - currentStart.getTime()) / 86400000) + 1;
        const previousTo = new Date(previousStart);
        previousTo.setDate(previousTo.getDate() + daysElapsed - 1);
        if (previousTo > previousEnd) previousTo.setTime(previousEnd.getTime());
        return {
            current:  { from: iso(currentStart), to: today },
            previous: { from: iso(previousStart), to: iso(previousTo) },
        };
    };

    if (period === 'month') {
        const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const lastMonthEnd   = new Date(now.getFullYear(), now.getMonth(), 0);
        return buildRange(thisMonthStart, lastMonthStart, lastMonthEnd);
    }
    if (period === 'quarter') {
        const thisQStart = new Date(now.getFullYear(), now.getMonth() - 2, 1);
        const prevQStart = new Date(now.getFullYear(), now.getMonth() - 5, 1);
        const prevQEnd   = new Date(now.getFullYear(), now.getMonth() - 2, 0);
        return buildRange(thisQStart, prevQStart, prevQEnd);
    }
    // year
    const thisYearStart = new Date(now.getFullYear(), 0, 1);
    const lastYearStart = new Date(now.getFullYear() - 1, 0, 1);
    const lastYearEnd   = new Date(now.getFullYear() - 1, 11, 31);
    return buildRange(thisYearStart, lastYearStart, lastYearEnd);
}

export interface MonthlyPoint {
    label: string;   // e.g. "Jan"
    income: number;
    expense: number;
    profit: number;
}

export function computeMonthlyTrend(transactions: Transaction[], months = 6, anchorDate?: Date): MonthlyPoint[] {
    const now = anchorDate ?? new Date();
    const points: MonthlyPoint[] = [];
    for (let i = months - 1; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const yr = d.getFullYear();
        const mo = d.getMonth(); // 0-based
        const prefix = `${yr}-${String(mo + 1).padStart(2, '0')}`;
        // Owner capital contributions/drawings excluded -- same reason as
        // computeEnhancedPnL/computeFinance, so a one-time capital
        // injection never reads as a revenue spike on a trend chart.
        const monthTx = transactions.filter(t => t.date.startsWith(prefix) && !t.equityMovement);
        const income = monthTx.filter(t => t.type === 'income').reduce((s, t) => s + (t.amount ?? 0), 0);
        const expense = monthTx.filter(t => t.type === 'expense').reduce((s, t) => s + (t.amount ?? 0), 0);
        points.push({
            label: d.toLocaleString('default', { month: 'short' }),
            income,
            expense,
            profit: income - expense,
        });
    }
    return points;
}

// Shared CSV cell escaping -- guards both quoting (commas/quotes/newlines)
// and formula injection (a leading =, +, -, @, tab or CR is how Excel/Sheets
// decide a cell is a formula to evaluate rather than text). Exported so
// every CSV builder in this file uses the same guard on free-text values
// (names entered by the business) rather than reimplementing it per-column.
export function escapeCsvCell(val: string | number | boolean | undefined, isFreeText = true): string {
    if (val === undefined || val === null) return '';
    let s = String(val);
    if (isFreeText && /^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
    }
    return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"` : s;
}

export function transactionsToCSV(transactions: Transaction[]): string {
    const headers = [
        'ID', 'Date', 'Description', 'Type', 'Category', 'Amount',
        'Tax Rate (%)', 'Tax Amount', 'Status', 'Due Date',
        'Reference', 'Vendor/Customer', 'Recurring', 'Recurring Frequency',
    ];

    // Numeric fields (amounts) are computed, not user-typed, so a leading
    // '-' on a negative number is never treated as a formula-injection risk;
    // everything else (description, category, reference, etc.) is genuine
    // free text and gets the full guard.
    const escape = (val: string | number | boolean | undefined) => escapeCsvCell(val, typeof val === 'string');

    const rows = transactions.map(t => [
        escape(t.id),
        escape(t.date),
        escape(t.description),
        escape(t.type),
        escape(t.category),
        escape(t.amount),
        escape(t.taxRate ?? ''),
        escape(t.taxAmount ?? ''),
        escape(t.status ?? 'paid'),
        escape(t.dueDate ?? ''),
        escape(t.reference ?? ''),
        escape(t.vendorCustomer ?? ''),
        escape(t.isRecurring ? 'Yes' : 'No'),
        escape(t.recurringFrequency ?? ''),
    ].join(','));

    return [headers.join(','), ...rows].join('\n');
}

// ─── CFO-Grade Finance Utilities ─────────────────────────────────────────────

// 2. Revenue forecast
export interface ForecastPoint {
    month: string;
    projected: number;
    bestCase: number;
    worstCase: number;
}

export function computeRevenueForecast(transactions: Transaction[], months: 3 | 6 | 12, anchorDate?: Date): ForecastPoint[] {
    const now = anchorDate ?? new Date();
    // Get last 6 months of income data
    const last6: number[] = [];
    for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const prefix = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '00')}`;
        const income = transactions.filter(t => t.type === 'income' && t.date.startsWith(prefix)).reduce((s, t) => s + (t.amount ?? 0), 0);
        last6.push(income);
    }
    const avgIncome = last6.reduce((s, v) => s + v, 0) / 6;
    // Calculate average monthly growth rate
    let growthSum = 0;
    let growthCount = 0;
    for (let i = 1; i < last6.length; i++) {
        if (last6[i - 1] > 0) {
            growthSum += (last6[i] - last6[i - 1]) / last6[i - 1];
            growthCount++;
        }
    }
    const avgGrowthRate = growthCount > 0 ? growthSum / growthCount : 0;

    const result: ForecastPoint[] = [];
    let base = avgIncome;
    for (let i = 1; i <= months; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
        base = base * (1 + avgGrowthRate);
        result.push({
            month: `${d.toLocaleString('default', { month: 'short' })} ${d.getFullYear()}`,
            projected: Math.max(0, base),
            bestCase: Math.max(0, base * 1.2),
            worstCase: Math.max(0, base * 0.8),
        });
    }
    return result;
}

// 3. Break-even calculator
export interface BreakEvenResult {
    breakEvenUnits: number;
    breakEvenRevenue: number;
    marginOfSafety: number;
}

export function computeBreakEven(
    fixedCosts: number,
    variableCostRate: number,
    revenuePerUnit: number,
): BreakEvenResult {
    const contributionMarginPerUnit = revenuePerUnit - variableCostRate;
    if (contributionMarginPerUnit <= 0) {
        return { breakEvenUnits: Infinity, breakEvenRevenue: Infinity, marginOfSafety: 0 };
    }
    const breakEvenUnits = fixedCosts / contributionMarginPerUnit;
    const breakEvenRevenue = breakEvenUnits * revenuePerUnit;
    // Contribution margin ratio: % of each sale that covers fixed costs and profit.
    // (True margin-of-safety requires actual revenue — not available here.)
    const marginOfSafety = (contributionMarginPerUnit / revenuePerUnit) * 100;
    return { breakEvenUnits, breakEvenRevenue, marginOfSafety };
}

// 4. DSCR
export interface DSCRResult {
    dscr: number;
    netOperatingIncome: number;
    totalDebtService: number;
    status: 'healthy' | 'warning' | 'danger';
}

export function loanMonthlyPayment(principal: number, annualRate: number, termMonths: number): number {
    if (!termMonths || termMonths <= 0) return 0;
    // annualRate can arrive as `undefined` at runtime for a loan whose
    // interestRate field failed to decrypt (see ENCRYPTED_FIELDS in
    // encryption.ts) even though the type says it's always a number --
    // treat that the same as a 0% rate rather than propagating NaN.
    const safeRate = annualRate || 0;
    if (safeRate === 0) return principal / termMonths;
    const r = safeRate / 100 / 12;
    const factor = Math.pow(1 + r, termMonths);
    return principal * (r * factor) / (factor - 1);
}

// Splits a given outstanding balance into the portion the loan's own
// amortization schedule would pay off in the next 12 months (a current
// liability under IAS 1.60 / ASC 210-10-45) and the remainder
// (non-current). Projected from the loan's terms, not actual future
// payments (which haven't happened yet) — shared by balanceSheetTrend.ts
// (per historical period) and generateBalanceSheetCSV below (today only)
// so the two never derive the split differently.
export function computeLoanAmortizationSplit(loan: Loan, outstandingBalance: number): { current: number; nonCurrent: number } {
    if (outstandingBalance <= 0) return { current: 0, nonCurrent: 0 };
    const monthly = loanMonthlyPayment(loan.principal, loan.interestRate, loan.termMonths);
    const monthlyRate = (loan.interestRate || 0) / 100 / 12;
    let balance = outstandingBalance;
    let principalNext12 = 0;
    for (let i = 0; i < 12 && balance > 0; i++) {
        const interest = balance * monthlyRate;
        const principal = Math.min(balance, Math.max(0, monthly - interest));
        principalNext12 += principal;
        balance -= principal;
    }
    const current = Math.min(outstandingBalance, principalNext12);
    return { current, nonCurrent: outstandingBalance - current };
}

/**
 * DSCR used to divide *all-time cumulative* income/expense by one year of
 * debt service — for a business with two or three years of history, that
 * numerator keeps growing every year the business stays on the platform
 * while the denominator stays fixed to current loans, so DSCR would read
 * as more and more comfortable purely from account age, regardless of
 * whether the business could actually service debt *today*. Same
 * all-time-cumulative-used-where-a-recent-window-was-needed bug class
 * already fixed for cash runway, burn rate, and the forecast baseline.
 *
 * Now uses trailing 12 months of net operating income, annualized (bounded
 * to a 12x multiplier, i.e. never inferred from less than ~30 days of
 * data) when less than a full year of history exists, so a 2-month-old
 * business isn't judged on a partial year's income as if that were its
 * whole annual capacity.
 */
// Exported so every DSCR-status judgment call in this file (and
// metricIntelligence.ts's DSCR trigger) reads the same two real cutoffs
// rather than each hardcoding its own copy of 1.25/1.0.
export const DSCR_THRESHOLDS = { healthy: 1.25, warning: 1.0 };

// revenueDropPct is optional (default 0, i.e. every existing caller is
// unaffected) -- lets a caller ask "would income still cover debt service
// if a slow month cut revenue by X%," the same stress-test shape
// revenueStressTest.ts/financialDecisionSimulator.ts already apply to
// runway and monthly surplus, now available for DSCR too without a second,
// forked copy of this calculation.
export function computeDSCR(transactions: Transaction[], loans: Loan[], revenueDropPct: number = 0): DSCRResult {
    const cutoff = new Date();
    cutoff.setFullYear(cutoff.getFullYear() - 1);
    const cutoffStr = localDateStr(cutoff);
    const recent = transactions.filter(t => t.date >= cutoffStr);

    // Net Operating Income must be measured BEFORE debt service — that's
    // the entire point of the ratio (can income cover the debt payment).
    // totalDebtService below already represents the full scheduled
    // principal+interest; if actual loan-repayment transactions were left
    // in `expense`, debt service would be subtracted here AND divided out
    // again below, understating DSCR for any business that dutifully
    // records its payments. Excluded entirely (not just principalPortion)
    // so neither the principal nor the interest actually paid double-counts
    // against the theoretical schedule used in the denominator.
    const rawIncome = recent.filter(t => t.type === 'income').reduce((s, t) => s + (t.amount ?? 0), 0);
    const income = rawIncome * (1 - Math.max(0, Math.min(100, revenueDropPct)) / 100);
    const expense = recent.filter(t => t.type === 'expense' && t.category !== 'Loan Repayment').reduce((s, t) => s + (t.amount ?? 0), 0);

    let netOperatingIncome = income - expense;
    const dates = recent.map(t => t.date).sort();
    if (dates.length >= 2) {
        const spanDays = (new Date(dates[dates.length - 1]).getTime() - new Date(dates[0]).getTime()) / 86400000;
        if (spanDays >= 30 && spanDays < 365) {
            netOperatingIncome = netOperatingIncome * (365 / spanDays);
        }
    }

    const activeLoans = loans.filter(l => l.status === 'active');
    const monthlyDebtService = activeLoans.reduce((s, l) => s + loanMonthlyPayment(l.principal, l.interestRate, l.termMonths), 0);
    const totalDebtService = monthlyDebtService * 12;
    const dscr = totalDebtService > 0 ? netOperatingIncome / totalDebtService : 999;
    const status: DSCRResult['status'] = dscr >= DSCR_THRESHOLDS.healthy ? 'healthy' : dscr >= DSCR_THRESHOLDS.warning ? 'warning' : 'danger';
    return { dscr, netOperatingIncome, totalDebtService, status };
}

// 4b. Interest rate shock
export interface InterestRateShockResult {
    shockPoints: number;
    currentMonthlyDebtService: number;
    newMonthlyDebtService: number;
    extraMonthlyCost: number;
    extraAnnualCost: number;
    currentDSCR: number;
    newDSCR: number;
    currentStatus: DSCRResult['status'];
    newStatus: DSCRResult['status'];
    hasActiveLoans: boolean;
}

// A rate reset doesn't change a loan's principal or remaining term, only
// the rate plugged into the same fixed amortization formula computeDSCR's
// own totalDebtService already uses -- so at shockPoints=0 this reproduces
// that exact figure, and the shocked figure is directly comparable to it
// rather than a differently-derived number that happens to look similar.
// A genuine "what if my loans repriced" stress test (distinct from the
// backward-looking Economic Risk category, which only detects a rate rise
// that's already shown up in the books) -- this is forward-looking and
// user-set, same framing as the Cash Flow Stress Tester.
export function computeInterestRateShock(
    loans: Loan[],
    transactions: Transaction[],
    shockPoints: number,
): InterestRateShockResult {
    const activeLoans = loans.filter(l => l.status === 'active');
    const dscr = computeDSCR(transactions, loans);

    const newMonthlyDebtService = activeLoans.reduce(
        (s, l) => s + loanMonthlyPayment(l.principal, Math.max(0, (l.interestRate || 0) + shockPoints), l.termMonths),
        0,
    );
    const currentMonthlyDebtService = dscr.totalDebtService / 12;
    const newAnnualDebtService = newMonthlyDebtService * 12;
    const newDSCR = newAnnualDebtService > 0 ? dscr.netOperatingIncome / newAnnualDebtService : 999;
    const newStatus: DSCRResult['status'] = newDSCR >= 1.25 ? 'healthy' : newDSCR >= 1.0 ? 'warning' : 'danger';

    return {
        shockPoints,
        currentMonthlyDebtService,
        newMonthlyDebtService,
        extraMonthlyCost: newMonthlyDebtService - currentMonthlyDebtService,
        extraAnnualCost: newAnnualDebtService - dscr.totalDebtService,
        currentDSCR: dscr.dscr,
        newDSCR,
        currentStatus: dscr.status,
        newStatus,
        hasActiveLoans: activeLoans.length > 0,
    };
}

// 5. Financial ratios
export interface FinancialRatios {
    currentRatio: number;
    debtToEquity: number;
    returnOnAssets: number;
    burnRate: number;
    profitMargin: number;
    revenueGrowth: number;
    hasLiabilitiesData: boolean;  // false when no liabilities recorded — currentRatio's 999 is a "no data" sentinel, not a real strength
    hasAssetData: boolean;        // false when no assets recorded — returnOnAssets has nothing to divide by
    hasRevenueGrowthData: boolean; // false when there's under 2 months of trend history — revenueGrowth's 0 is "not enough history," not a confirmed flat trend
}

/**
 * debtToEquity and returnOnAssets used to be computed here AND in
 * debtRatios.ts's computeLeverageRatios — two independent formulas that
 * could (and did, for debt-to-assets, fixed earlier this session) silently
 * disagree on the same Loans & Debt tab. Now this delegates those two
 * fields to the one canonical implementation and only computes what's
 * actually unique to this view: currentRatio, burnRate, profitMargin.
 */
export function computeFinancialRatios(
    finance: FinanceData,
    loans: Loan[],
    transactions: Transaction[],
    inventoryValue: number = 0,
    // Current (depreciated) value of registered fixed assets -- equipment,
    // property, anything on the Assets register -- already folded into
    // finance.assets/leverage.assets for debtToEquity/returnOnAssets/
    // equityRatio below, which are legitimately total-asset solvency
    // measures. Current Ratio is different: it's supposed to answer "can
    // short-term assets cover short-term obligations," so fixed assets
    // must come back OUT of its numerator, or a business with valuable
    // equipment and almost no cash/receivables/inventory would show a
    // falsely reassuring ratio. Defaults to 0 (old behaviour, fixed assets
    // included) for callers that haven't threaded this through yet.
    registeredAssetsValue: number = 0,
): FinancialRatios {
    // AR/AP folded in the same way LoansAndDebt (Reports > Loans & Debt) and
    // Reports > "What I Own & Owe" already do, so debtToEquity/returnOnAssets
    // here agree with those screens instead of a narrower figure that
    // ignores money owed to the business and stock on hand.
    const wc = computeWorkingCapitalMetrics(transactions, [], [], inventoryValue);
    const leverage = computeLeverageRatios(finance, loans, wc.accountsReceivable, wc.accountsPayable, inventoryValue);

    // 999 here is a "no liabilities recorded to compare against" sentinel,
    // not an actual extreme ratio — callers must check hasLiabilitiesData
    // before rendering it as "good". Uses the same broadened leverage.assets/
    // leverage.liabilities as debtToEquity/returnOnAssets above (not the
    // narrow finance.assets/finance.liabilities, which only reflect manually
    // entered opening balances) — otherwise a business with real loans and a
    // real debt-to-equity ratio could see Current Ratio report "N/A — No
    // liabilities recorded yet" on the very same screen. currentAssets
    // subtracts registeredAssetsValue back out of leverage.assets -- see
    // this function's own registeredAssetsValue parameter comment above.
    const currentAssets = leverage.assets - registeredAssetsValue;
    const currentRatio = leverage.liabilities > 0 ? currentAssets / leverage.liabilities : currentAssets > 0 ? 999 : 0;
    // Same trailing-30-day-paid-expenses burn used everywhere else — this
    // used to divide finance.expense (an all-time cumulative total) by 12,
    // which doesn't represent a monthly figure and could show a different
    // "Monthly Burn" than the runway shown elsewhere in the app.
    const burnRate = computeCashRunway(transactions, finance.cashBalance, latestTransactionDate(transactions) ?? new Date()).dailyBurn * 30;
    const profitMargin = finance.income > 0 ? (finance.profit / finance.income) * 100 : 0;
    // Same computeMonthlyTrend(transactions, 3) first-vs-last-month pattern
    // already used for the Efficiency factor (computeRiskScore, below) and
    // financialRatiosEngine.ts's own "Revenue Growth" reading -- never a
    // second, independently-tuned growth formula. Gated the same way: fewer
    // than 2 months, or the earliest month having no recorded activity at
    // all (computeMonthlyTrend always backfills exactly `months` entries
    // with zeros, so length alone isn't a signal of missing data), reads as
    // "no history yet" rather than a fabricated 0% ("flat").
    const growthTrend = computeMonthlyTrend(transactions, 3);
    const hasGrowthData = growthTrend.length >= 2 && (growthTrend[0].income > 0 || growthTrend[0].expense > 0);
    const revenueGrowth = hasGrowthData
        ? (() => {
            const first = growthTrend[0];
            const last = growthTrend[growthTrend.length - 1];
            return first.income > 0 ? ((last.income - first.income) / first.income) * 100 : 0;
        })()
        : 0;
    return {
        currentRatio,
        debtToEquity: leverage.debtToEquity,
        returnOnAssets: leverage.returnOnAssets,
        burnRate, profitMargin, revenueGrowth,
        hasLiabilitiesData: leverage.liabilities > 0,
        hasAssetData: leverage.hasAssetData,
        hasRevenueGrowthData: hasGrowthData,
    };
}

// 6. Customer concentration risk
export interface CustomerConcentration {
    customer: string;
    // Case-insensitive grouping key (see entityName.ts) -- lets a caller
    // that needs to re-associate individual transactions with this entity
    // (e.g. supplierIntelligence.ts) match on the same identity this was
    // grouped by, instead of re-parsing (and potentially mis-casing) the
    // display name.
    key: string;
    amount: number;
    txCount: number;
    percentage: number;
    risk: 'low' | 'medium' | 'high';
}

/**
 * The one place customer revenue gets grouped and risk-scored. Previously
 * duplicated in profitability.ts's computeTopPerformers with a different
 * name-normalization rule (that version stripped a " | ..." suffix some
 * vendorCustomer values carry, e.g. "John | INV001" vs "John | INV002" —
 * this version didn't, so the same two invoices counted as one customer on
 * one screen and two on another) and a different risk cutoff (a strict
 * boolean >40% there vs a three-tier low/medium/high >=40%/>=20% here).
 * Both screens now read the same customers with the same risk tiers.
 *
 * Grouped by entityKey (case-insensitive), not the raw string -- a customer
 * typed by hand ("Adaeze Stores") and the same customer's name as it
 * appears in an imported bank statement (often "ADAEZE STORES") used to
 * count as two separate customers here, silently understating concentration
 * risk for exactly the customers most likely to appear both typed and
 * imported.
 */
export function computeCustomerConcentration(transactions: Transaction[]): CustomerConcentration[] {
    const map = new Map<string, { display: string; amount: number; txCount: number }>();
    let total = 0;
    for (const t of transactions) {
        if (t.type !== 'income') continue;
        const key = entityKey(t.vendorCustomer) || 'unknown';
        const display = entityDisplayName(t.vendorCustomer) || 'Unknown';
        const e = map.get(key) ?? { display, amount: 0, txCount: 0 };
        e.amount += (t.amount ?? 0);
        e.txCount++;
        map.set(key, e);
        total += (t.amount ?? 0);
    }
    return Array.from(map.entries())
        .sort((a, b) => b[1].amount - a[1].amount)
        .map(([key, { display, amount, txCount }]) => {
            const percentage = total > 0 ? (amount / total) * 100 : 0;
            const risk: CustomerConcentration['risk'] = percentage >= 40 ? 'high' : percentage >= 20 ? 'medium' : 'low';
            return { customer: display, key, amount, txCount, percentage, risk };
        });
}

export interface SupplierConcentration {
    supplier: string;
    // See CustomerConcentration.key above -- same purpose.
    key: string;
    amount: number;
    percentage: number;
    risk: 'low' | 'medium' | 'high';
}

// Categories computeSupplierConcentration excludes -- counterparties that
// are real expense recipients but not "a supplier" in the sense the card's
// own description means ("relying on one supplier... exposed to their
// price rises or a supply break"): a lender already gets its own dedicated
// concentration view (computeLenderConcentration below, against loan
// balances, not transaction spend -- including loan repayments here too
// would double up the same risk under two different labels); a tax
// authority is not a vendor whose price can "rise" or who can cause a
// "supply break"; an employee is staffing risk, a completely different
// category from vendor/supplier risk, and lumping a payroll run in here
// (as "Staff Salaries" previously was, often the single largest expense
// line and so almost always flagged HIGH) actively misled an owner into
// thinking they had a vendor concentration problem when they didn't.
const SUPPLIER_CONCENTRATION_EXCLUDED_CATEGORIES = new Set(['loan repayment', 'tax', 'salaries', 'salary', 'personnel expenses']);

function isSupplierSpend(t: Transaction): boolean {
    if (t.type !== 'expense') return false;
    // Owner capital movements and internal transfers (e.g. "Transfer to
    // Savings Account") are never a purchase from anyone -- finance.ts's
    // own P&L (computeEnhancedPnL) excludes these from expenses for the
    // identical reason; a figure already excluded from "what did I spend"
    // has no business counting toward "what did I spend with one supplier".
    if (t.equityMovement) return false;
    return !SUPPLIER_CONCENTRATION_EXCLUDED_CATEGORIES.has((t.category || '').trim().toLowerCase());
}

/**
 * Mirrors computeCustomerConcentration's grouping + risk-tier logic
 * (including the case-insensitive entityKey grouping), applied to expense
 * transactions instead of income. Previously duplicated in
 * businessFinancialDNA.ts with an identical formula — promoted here so
 * there's one canonical implementation, same as computeCustomerConcentration.
 */
export function computeSupplierConcentration(transactions: Transaction[]): SupplierConcentration[] {
    const map = new Map<string, { display: string; amount: number }>();
    let total = 0;
    for (const t of transactions) {
        if (!isSupplierSpend(t)) continue;
        const key = entityKey(t.vendorCustomer) || 'unknown';
        const display = entityDisplayName(t.vendorCustomer) || 'Unknown';
        const e = map.get(key) ?? { display, amount: 0 };
        e.amount += (t.amount ?? 0);
        map.set(key, e);
        total += (t.amount ?? 0);
    }
    return Array.from(map.entries())
        .sort((a, b) => b[1].amount - a[1].amount)
        .map(([key, { display, amount }]) => {
            const percentage = total > 0 ? (amount / total) * 100 : 0;
            const risk: SupplierConcentration['risk'] = percentage >= 40 ? 'high' : percentage >= 20 ? 'medium' : 'low';
            return { supplier: display, key, amount, percentage, risk };
        });
}

export interface LenderConcentration {
    lenderName: string;
    outstandingBalance: number;
    percentage: number;
    risk: 'low' | 'medium' | 'high';
}

/**
 * Mirrors computeCustomerConcentration/computeSupplierConcentration's
 * grouping + risk-tier logic, applied to outstanding debt instead of
 * transaction spend -- "is growth riding on one bank line" is the same
 * shape of question as "is revenue riding on one customer," just measured
 * against loan balances rather than transactions. Only active loans count:
 * a paid-off or defaulted loan has no ongoing dependency to concentrate.
 */
export function computeLenderConcentration(loans: Loan[]): LenderConcentration[] {
    const activeLoans = loans.filter(l => l.status === 'active');
    const map = new Map<string, number>();
    let total = 0;
    for (const l of activeLoans) {
        const balance = Math.max(0, l.principal - (l.payments ?? []).reduce((s, p) => s + p.amount, 0));
        if (balance <= 0) continue;
        const key = l.lenderName?.trim() || 'Unknown Lender';
        map.set(key, (map.get(key) ?? 0) + balance);
        total += balance;
    }
    return Array.from(map.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([lenderName, outstandingBalance]) => {
            const percentage = total > 0 ? (outstandingBalance / total) * 100 : 0;
            const risk: LenderConcentration['risk'] = percentage >= 40 ? 'high' : percentage >= 20 ? 'medium' : 'low';
            return { lenderName, outstandingBalance, percentage, risk };
        });
}

// 7. Seasonal risk detection
export interface SeasonalRisk {
    month: string;
    avgRevenue: number;
    riskLevel: 'low' | 'medium' | 'high' | 'unknown';
    warning: string;
    hasData: boolean; // false when no income transaction has ever landed in this calendar month
}

export function computeSeasonalRisk(transactions: Transaction[]): SeasonalRisk[] {
    const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const monthTotals = new Array(12).fill(0);
    const monthCounts = new Array(12).fill(0);
    for (const t of transactions) {
        if (t.type !== 'income') continue;
        // t.date is a "YYYY-MM-DD" string, which `new Date(...)` parses as
        // UTC midnight; reading it back with .getMonth() (local time)
        // shifts the 1st of any month into the previous month for any
        // positive UTC offset (e.g. Nigeria, UTC+1). Read the month
        // directly from the string instead of round-tripping through Date.
        const mo = parseInt(t.date.slice(5, 7), 10) - 1;
        if (mo < 0 || mo > 11) continue;
        monthTotals[mo] += (t.amount ?? 0);
        monthCounts[mo]++;
    }
    const avgRevenues = monthTotals.map((total, i) => monthCounts[i] > 0 ? total / monthCounts[i] : 0);
    // Average only over months that actually have data — a business with a
    // couple months of real history used to have that average diluted by
    // up to 10 phantom zero-revenue months, which then got confidently
    // reported as "historically low-revenue... prepare cash reserves" for
    // every month with no data at all. A new business (the majority of
    // users at any given time) saw 10 of 12 months flagged that way from
    // nothing but the absence of a calendar year of history.
    const monthsWithData = avgRevenues.filter((_, i) => monthCounts[i] > 0);
    const overallAvg = monthsWithData.length > 0 ? monthsWithData.reduce((s, v) => s + v, 0) / monthsWithData.length : 0;
    return MONTHS.map((month, i) => {
        const hasData = monthCounts[i] > 0;
        if (!hasData) {
            return {
                month, avgRevenue: 0, riskLevel: 'unknown' as const, hasData,
                warning: `No revenue recorded for ${month} yet — a real seasonal pattern needs at least a year of history.`,
            };
        }
        const avgRevenue = avgRevenues[i];
        const ratio = overallAvg > 0 ? avgRevenue / overallAvg : 1;
        const riskLevel: SeasonalRisk['riskLevel'] = ratio < 0.6 ? 'high' : ratio < 0.85 ? 'medium' : 'low';
        const warning =
            riskLevel === 'high' ? `${month} is historically a low-revenue month (${Math.round(ratio * 100)}% of average). Prepare cash reserves.` :
            riskLevel === 'medium' ? `${month} revenue tends to be below average (${Math.round(ratio * 100)}%). Monitor closely.` :
            `${month} revenue is at or above average.`;
        return { month, avgRevenue, riskLevel, warning, hasData };
    });
}

// 8. Automated risk score
export interface RiskFactor {
    name: string;
    score: number;
    weight: number;
    status: 'good' | 'warning' | 'danger';
    /** Plain-English reason for the score, built from the same numbers that
     *  produced it -- e.g. "Profit margin is 6.2% -- thin, barely
     *  profitable." Never a second, independently-computed judgment that
     *  could drift from the score itself. */
    explanation: string;
}
export interface RiskScore {
    score: number;
    grade: 'A' | 'B' | 'C' | 'D' | 'F';
    band: 'Excellent' | 'Strong' | 'Moderate' | 'Weak' | 'Critical';
    factors: RiskFactor[];
}

/** Shared label/emoji for each RiskScore band — one definition so
 *  Credit-Worthiness, the Funding Readiness Pack, and the Business Health
 *  Audit's Readiness pillar never disagree on what to call "Moderate".
 *  Colors are theme-dependent (light/dark), so screens map `band` to a
 *  Colors token themselves rather than getting a color from here. */
export const RISK_BAND_STYLE: Record<RiskScore['band'], { label: string; emoji: string }> = {
    Excellent: { label: 'Excellent', emoji: '💎' },
    Strong: { label: 'Strong', emoji: '✅' },
    Moderate: { label: 'Moderate', emoji: '⚠️' },
    Weak: { label: 'Weak', emoji: '⚠️' },
    Critical: { label: 'Critical', emoji: '⛔' },
};

// Shared grade/band tiering -- computeRiskScore, computeFinancingReadinessScore,
// and computeGeneralHealthScore all bucket a 0-100 weighted total into the
// same grade/band scale. One definition so the three can't drift apart.
function riskGradeFromScore(score: number): RiskScore['grade'] {
    return score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : score >= 40 ? 'D' : 'F';
}

// Exported so anything that needs to state the real "what score would move
// this to the next band" threshold (e.g. metricIntelligence.ts's Business
// Health trigger) reads it from here rather than hardcoding a second copy
// of these cutoffs that could drift from what riskBandFromScore actually
// does. Ordered highest band first.
export const RISK_BAND_CUTOFFS: { band: RiskScore['band']; min: number }[] = [
    { band: 'Excellent', min: 90 },
    { band: 'Strong', min: 75 },
    { band: 'Moderate', min: 55 },
    { band: 'Weak', min: 35 },
    { band: 'Critical', min: 0 },
];
function riskBandFromScore(score: number): RiskScore['band'] {
    return RISK_BAND_CUTOFFS.find(b => score >= b.min)!.band;
}

/**
 * The single canonical business health score — eight weighted factors, one
 * per pillar a lender or the business owner actually cares about:
 * Profitability, Liquidity, Working Capital, Debt, Efficiency, Inventory,
 * Concentration, Operating Cash Flow. This used to only cover five (no Working
 * Capital, no Inventory, and Concentration counted customers but not
 * suppliers) and financialDiagnosisEngine.ts computed a second, independent
 * health score from a different formula — the two could (and did) disagree
 * for the same business. financialDiagnosisEngine.ts now derives its
 * overall score from this function instead of reimplementing its own.
 */
// Exported so a genuine partial preview elsewhere (e.g. the landing
// page's Quick Health Check, which only has 3 raw numbers to work with,
// not full transaction history) can score the same Profitability and
// Liquidity factors the real 8-factor score below does -- from the exact
// same real thresholds, not a second invented scale. GENERAL_HEALTH_WEIGHTS
// (below computeRiskScore) supplies the matching weights.
export function scoreProfitabilityMargin(marginPct: number): number {
    return marginPct >= 20 ? 100 : marginPct >= 10 ? 70 : marginPct >= 0 ? 40 : 0;
}
export function scoreLiquidityRunwayMonths(runwayMonths: number): number {
    return runwayMonths >= 6 ? 100 : runwayMonths >= 3 ? 70 : runwayMonths >= 1 ? 40 : 10;
}
// Exported so productivityAssessment.ts's Cash Velocity factor reuses the
// exact same cash-conversion-cycle scale as this score's own Working
// Capital factor below, rather than a second, independently-tuned one.
export function scoreCashConversionCycle(ccc: number): number {
    return ccc <= 15 ? 100 : ccc <= 30 ? 70 : ccc <= 60 ? 40 : 10;
}
// Exported so productivityAssessment.ts's Inventory Efficiency factor
// reuses the exact same slow-moving-stock scale as this score's own
// Inventory factor below, rather than a second, independently-tuned one.
export function scoreSlowMovingInventoryPct(slowPct: number): number {
    return slowPct <= 15 ? 100 : slowPct <= 35 ? 60 : 25;
}

export function computeRiskScore(
    finance: Pick<FinanceData, 'income' | 'profit' | 'cashBalance'>,
    loans: Loan[],
    transactions: Transaction[],
    inventory: InventoryItem[] = [],
): RiskScore {
    const factors: RiskFactor[] = [];

    // Profitability (weight 20)
    const margin = finance.income > 0 ? (finance.profit / finance.income) * 100 : 0;
    factors.push({
        name: 'Profitability',
        score: scoreProfitabilityMargin(margin),
        weight: GENERAL_HEALTH_WEIGHTS.Profitability,
        status: margin >= 20 ? 'good' : margin >= 0 ? 'warning' : 'danger',
        explanation: `Profit margin is ${margin.toFixed(1)}% -- ${
            margin >= 20 ? 'strong, well above the 20% benchmark.' :
            margin >= 10 ? 'moderate, below the 20% benchmark.' :
            margin >= 0  ? 'thin -- barely profitable.' :
                           'negative -- the business lost money this period.'
        }`,
    });

    // Liquidity / cash runway (weight 15 -- was 20, trimmed to make room for
    // the new Operating Cash Flow factor below, which now covers the "is
    // cash actually being generated" question this pillar used to carry
    // alone) — same trailing-30-day-paid-expenses
    // burn used everywhere else in the app (Dashboard, Cash Runway tab, Loans
    // & Debt), not an all-time cumulative total treated as an annual figure.
    // No burn rate is genuinely ambiguous: it could mean an established,
    // efficient business with real cash reserves and nothing to spend on
    // right now (healthy), or a brand-new account with zero history at all
    // (unknown, and definitely not "12+ months healthy" if cashBalance is
    // also 0 -- treating it as maximally healthy was exactly why a blank
    // guest account with ₦0 cash scored "88, Strong" on the Scoreboard
    // while the Dashboard alert bell simultaneously flagged that same ₦0 as
    // a critical low-cash warning).
    // Anchored to the latest date actually present in the transaction data,
    // not the real device clock -- computeCashRunway's own trailing-30-day
    // window otherwise measures "paid expenses in the last 30 REAL calendar
    // days," which reads as zero burn (falling back to the optimistic
    // "12 months, good" sentinel just below) for any account whose data
    // isn't current with real-world today. Same anchor-to-data-not-clock
    // fix already applied to computeFinancialResilience/ForecastEngine --
    // this is the exact reason Liquidity could score "good" here while the
    // Cash Health dimension (financialDiagnosisEngine.ts's own runwayDays,
    // which was already anchored correctly) reported a critical runway for
    // the same account at the same moment.
    const riskScoreReferenceDate = latestTransactionDate(transactions) ?? new Date();
    const monthlyBurn = computeCashRunway(transactions, finance.cashBalance, riskScoreReferenceDate).dailyBurn * 30;
    const runwayMonths = monthlyBurn > 0 ? finance.cashBalance / monthlyBurn : (finance.cashBalance > 0 ? 12 : 0);
    factors.push({
        name: 'Liquidity',
        score: scoreLiquidityRunwayMonths(runwayMonths),
        weight: GENERAL_HEALTH_WEIGHTS.Liquidity,
        status: runwayMonths >= 6 ? 'good' : runwayMonths >= 3 ? 'warning' : 'danger',
        explanation: monthlyBurn <= 0 && finance.cashBalance <= 0
            ? 'No cash on hand and no spending history yet to estimate a runway from.'
            : `${runwayMonths >= 12 ? '12+' : runwayMonths.toFixed(1)} months of cash runway at the current burn rate -- ${
                runwayMonths >= 6 ? 'a healthy buffer.' :
                runwayMonths >= 3 ? 'adequate, but worth building up.' :
                runwayMonths >= 1 ? 'tight -- a bad month would hurt.' :
                                    'critically low.'
            }`,
    });

    // Working capital (weight 5 -- was 10, trimmed for the same reason as
    // Liquidity above) — cash conversion cycle: how many days
    // cash is tied up between paying suppliers and collecting from
    // customers. Shorter (or negative) is better. ccc defaults to 0 with no
    // paid transactions at all, which reads identically to "instant cash
    // conversion" (100, good) -- distinguished here the same way Efficiency
    // already distinguishes "no history" from "genuinely fast," so a blank
    // account doesn't get credited for a cycle it has no data to prove.
    const wc = computeWorkingCapitalMetrics(transactions);
    const hasWcData = transactions.some(t => t.status === 'paid');
    factors.push({
        name: 'Working Capital',
        score: !hasWcData ? 50 : scoreCashConversionCycle(wc.ccc),
        weight: 5,
        status: !hasWcData ? 'warning' : wc.ccc <= 30 ? 'good' : wc.ccc <= 60 ? 'warning' : 'danger',
        explanation: !hasWcData
            ? 'Not enough paid transaction history yet to measure a cash conversion cycle.'
            : `Cash conversion cycle is ${Math.round(wc.ccc)} days -- ${
                wc.ccc <= 15 ? 'cash returns quickly.' :
                wc.ccc <= 30 ? 'a reasonable collection-and-payment cycle.' :
                wc.ccc <= 60 ? 'cash is tied up longer than ideal between paying suppliers and collecting from customers.' :
                               'cash is tied up for a long stretch -- a major drag on liquidity.'
            }`,
    });

    // Debt (weight 15) — DSCR
    const dscr = computeDSCR(transactions, loans);
    factors.push({
        name: 'Debt',
        score: dscr.dscr >= DSCR_THRESHOLDS.healthy ? 100 : dscr.dscr >= DSCR_THRESHOLDS.warning ? 60 : 20,
        weight: 15,
        status: dscr.status === 'healthy' ? 'good' : dscr.status,
        explanation: `Debt service coverage ratio is ${dscr.dscr.toFixed(2)}x -- ${
            dscr.dscr >= DSCR_THRESHOLDS.healthy ? 'comfortable room to cover loan payments.' :
            dscr.dscr >= DSCR_THRESHOLDS.warning  ? 'covers current obligations, but with little room to spare.' :
                                'income does not fully cover current debt payments.'
        }`,
    });

    // Efficiency (weight 10) — is expense growth outrunning revenue growth?
    // A business can be profitable today and still be getting less
    // efficient, which margin alone won't show until it's already eaten
    // the margin.
    const trend3 = computeMonthlyTrend(transactions, 3);
    let expenseGrowthGap = 0;
    // computeMonthlyTrend always backfills exactly `months` entries (zeros
    // for months with no activity), so trend3.length is never a signal of
    // missing data -- whether the earliest month has any recorded income or
    // expense at all is the real "is there enough history" question.
    const hasEfficiencyData = trend3.length >= 2 && (trend3[0].income > 0 || trend3[0].expense > 0);
    if (hasEfficiencyData) {
        const first = trend3[0];
        const last = trend3[trend3.length - 1];
        const revenueGrowthPct = first.income > 0 ? ((last.income - first.income) / first.income) * 100 : 0;
        const expenseGrowthPct = first.expense > 0 ? ((last.expense - first.expense) / first.expense) * 100 : 0;
        expenseGrowthGap = expenseGrowthPct - revenueGrowthPct; // positive = expenses outgrowing revenue
    }
    factors.push({
        name: 'Efficiency',
        // No history defaulted expenseGrowthGap to 0, which scored as if
        // expenses were confirmed to be growing slower than revenue -- the
        // explanation already said "not enough history," the score didn't
        // agree with it.
        score: !hasEfficiencyData ? 50 : expenseGrowthGap <= 0 ? 100 : expenseGrowthGap <= 10 ? 70 : expenseGrowthGap <= 25 ? 40 : 10,
        weight: 10,
        status: !hasEfficiencyData ? 'warning' : expenseGrowthGap <= 0 ? 'good' : expenseGrowthGap <= 25 ? 'warning' : 'danger',
        explanation: !hasEfficiencyData
            ? 'Not enough monthly history yet to compare revenue and expense growth.'
            : expenseGrowthGap <= 0
                ? 'Expenses are growing slower than revenue over the last 3 months.'
                : `Expenses are growing ${expenseGrowthGap.toFixed(0)} points faster than revenue over the last 3 months.`,
    });

    // Inventory (weight 10) — share of stock value sitting in slow movers.
    // No inventory recorded is treated as neutral (not penalized), same as
    // the "no data" convention computeStockVelocity itself uses.
    let inventoryScore = 100;
    let inventoryStatus: RiskFactor['status'] = 'good';
    let inventoryExplanation = 'No inventory recorded -- not a factor in this score.';
    if (inventory.length > 0) {
        const totalValue = inventory.reduce((s, i) => s + i.quantity * (i.costPrice ?? 0), 0);
        const slowValue = inventory
            .filter(i => computeStockVelocity(i, transactions, 30, riskScoreReferenceDate).tier === 'slow')
            .reduce((s, i) => s + i.quantity * (i.costPrice ?? 0), 0);
        const slowPct = totalValue > 0 ? (slowValue / totalValue) * 100 : 0;
        inventoryScore = scoreSlowMovingInventoryPct(slowPct);
        inventoryStatus = slowPct <= 15 ? 'good' : slowPct <= 35 ? 'warning' : 'danger';
        inventoryExplanation = `${slowPct.toFixed(0)}% of inventory value is sitting in slow-moving stock -- ${
            slowPct <= 15 ? 'a healthy turnover.' :
            slowPct <= 35 ? 'worth reviewing which items aren\'t selling.' :
                            'a lot of cash tied up in stock that isn\'t moving.'
        }`;
    }
    factors.push({ name: 'Inventory', score: inventoryScore, weight: 10, status: inventoryStatus, explanation: inventoryExplanation });

    // Concentration (weight 15) — the worse of customer or supplier
    // concentration, since either one alone can sink the business.
    const custConc = computeCustomerConcentration(transactions);
    const suppConc = computeSupplierConcentration(transactions);
    const worstPct = Math.max(custConc[0]?.percentage ?? 0, suppConc[0]?.percentage ?? 0);
    const worstIsCustomer = (custConc[0]?.percentage ?? 0) >= (suppConc[0]?.percentage ?? 0);
    factors.push({
        name: 'Concentration',
        // worstPct === 0 only ever happens with no transaction history --
        // real revenue/purchases always concentrate in *someone* at more
        // than 0%. The explanation already called this out as "not enough
        // history," but the score still credited it as 100/good.
        score: worstPct === 0 ? 50 : worstPct <= 20 ? 100 : worstPct <= 40 ? 60 : 20,
        // weight 10 -- was 15, trimmed alongside Profitability to make room
        // for the new Data Reliability factor below (see its own comment).
        weight: 10,
        status: worstPct === 0 ? 'warning' : worstPct <= 20 ? 'good' : worstPct <= 40 ? 'warning' : 'danger',
        explanation: worstPct === 0
            ? 'Not enough transaction history yet to assess customer or supplier concentration.'
            : `Your largest ${worstIsCustomer ? 'customer' : 'supplier'} makes up ${worstPct.toFixed(0)}% of your ${worstIsCustomer ? 'revenue' : 'purchases'} -- ${
                worstPct <= 20 ? 'well diversified.' :
                worstPct <= 40 ? 'moderate concentration risk.' :
                                 'high concentration risk -- losing them would hurt badly.'
              }`,
    });

    // Operating Cash Flow (weight 10) — is the business actually converting its own
    // operations into real cash, not just recognizing profit on paper?
    // Reuses computeProperCashFlow (already in this file) for the same
    // indirect-method operating cash flow the dedicated Cash Flow Health
    // tab (cashFlowHealth.ts) builds its own "is the business generating
    // cash" and "profit-to-cash conversion" steps from -- this factor is
    // deliberately a lighter, single-period version of that same idea
    // rather than importing cashFlowHealth.ts's full multi-quarter trend
    // engine (which needs a balance-sheet-trend reconstruction too heavy to
    // add to this canonical, widely-called scorer). assets is unavailable
    // in this function's scope, so the depreciation add-back is always 0
    // here -- a minor understatement of OCF, not a correctness issue.
    const cf = computeProperCashFlow(transactions, []);
    const hasCfData = transactions.some(t => t.status === 'paid' || t.status === 'pending' || t.status === 'overdue');
    let cashFlowScore: number;
    let cashFlowStatus: RiskFactor['status'];
    let cashFlowExplanation: string;
    if (!hasCfData) {
        cashFlowScore = 50;
        cashFlowStatus = 'warning';
        cashFlowExplanation = 'Not enough transaction history yet to measure operating cash flow.';
    } else if (cf.operatingCF < 0) {
        cashFlowScore = 15;
        cashFlowStatus = 'danger';
        cashFlowExplanation = 'Operating cash flow is negative -- normal operations are consuming cash rather than generating it.';
    } else {
        const conversionPct = cf.netProfit > 0 ? (cf.operatingCF / cf.netProfit) * 100 : null;
        if (conversionPct === null) {
            cashFlowScore = 60;
            cashFlowStatus = 'warning';
            cashFlowExplanation = 'Operating cash flow is positive despite no net profit this period -- likely from collecting older receivables or delaying payments, worth checking this isn\'t a one-off.';
        } else if (conversionPct >= 90) {
            cashFlowScore = 100;
            cashFlowStatus = 'good';
            cashFlowExplanation = `${conversionPct.toFixed(0)}% of profit converted into real cash -- strong earnings quality.`;
        } else if (conversionPct >= 50) {
            cashFlowScore = 70;
            cashFlowStatus = 'warning';
            cashFlowExplanation = `${conversionPct.toFixed(0)}% of profit converted into real cash -- some of it is still sitting in receivables or unpaid bills.`;
        } else {
            cashFlowScore = 35;
            cashFlowStatus = 'warning';
            cashFlowExplanation = `Only ${conversionPct.toFixed(0)}% of profit converted into real cash -- most of the profit shown on paper hasn't reached the bank yet.`;
        }
    }
    factors.push({ name: 'Operating Cash Flow', score: cashFlowScore, weight: 10, status: cashFlowStatus, explanation: cashFlowExplanation });

    // Data Reliability (weight 10 -- Profitability 20->15 and Concentration
    // 15->10 trimmed to make room, since those are the two factors whose
    // scores a thin or poorly-classified dataset distorts the most directly:
    // a profit margin or concentration split built on months of undated or
    // unclassified transactions isn't wrong on its own terms, it's just not
    // trustworthy enough to weigh as heavily as the harder ratios -- Debt,
    // Liquidity, Operating Cash Flow -- are left untouched, same as every
    // prior rebalancing in this function). Reuses computeDataQuality's own
    // coverage/classification numbers verbatim (the same ones already shown
    // to the user on Credit-Worthiness as "why should I trust this"), never
    // a second, independently-tuned estimate. This matters because every
    // other factor above assumes the transactions feeding it are real,
    // dated, and correctly categorized -- a business can look "Strong" on
    // paper from two sparse, mis-dated months, and a lender reading the
    // exported summary has no other way to tell the difference.
    const dq = computeDataQuality(transactions);
    let dataReliabilityScore: number;
    let dataReliabilityStatus: RiskFactor['status'];
    let dataReliabilityExplanation: string;
    if (dq.totalTransactions === 0) {
        dataReliabilityScore = 0;
        dataReliabilityStatus = 'danger';
        dataReliabilityExplanation = 'No transactions recorded yet -- there is no history for this score (or a lender) to read.';
    } else if (dq.confidence === 'strong') {
        dataReliabilityScore = Math.min(100, 90 + Math.round(dq.confidentPct / 10));
        dataReliabilityStatus = 'good';
        dataReliabilityExplanation = `${dq.summary} -- ${dq.confidentPct}% classified automatically. A reliable, consistently-dated record.`;
    } else if (dq.confidence === 'partial') {
        dataReliabilityScore = 60;
        dataReliabilityStatus = 'warning';
        dataReliabilityExplanation = `${dq.summary} -- ${dq.confidentPct}% classified automatically. Reasonably reliable, but gaps remain.`;
    } else {
        dataReliabilityScore = 30;
        dataReliabilityStatus = 'danger';
        dataReliabilityExplanation = `${dq.summary} -- sparse, undated, or inconsistently logged. This weakens how much a lender (or this score) can trust the numbers above.`;
    }
    factors.push({ name: 'Data Reliability', score: dataReliabilityScore, weight: 10, status: dataReliabilityStatus, explanation: dataReliabilityExplanation });

    const score = Math.round(factors.reduce((s, f) => s + (f.score * f.weight) / 100, 0));
    return { score, grade: riskGradeFromScore(score), band: riskBandFromScore(score), factors };
}

// General-health mirror of computeFinancingReadinessScore below --
// computeRiskScore's own weights (Profitability 20, Liquidity 15, Working
// Capital 5, Debt 15, Efficiency 10, Inventory 10, Concentration 15,
// Operating Cash Flow 10), reapplied to whatever RiskFactor[] is passed in. Exists so a
// factor array that's been reweighted for a lending-specific purpose (e.g.
// the Funding Readiness Pack's factors, or a hypothetical improvement
// projection) can still be scored as general business health from the
// exact same factor scores, without a second call to computeRiskScore
// against a different data window.
// Exported: also read directly by computeRiskScore above for its own
// Profitability/Liquidity weights (not just by computeGeneralHealthScore's
// reweighting below), and by the landing page's Quick Health Check partial
// preview -- one set of real weights, never a second copy.
export const GENERAL_HEALTH_WEIGHTS: Record<string, number> = {
    'Profitability': 15,
    'Liquidity': 15,
    'Working Capital': 5,
    'Debt': 15,
    'Efficiency': 10,
    'Inventory': 10,
    'Concentration': 10,
    'Operating Cash Flow': 10,
    'Data Reliability': 10,
};

export function computeGeneralHealthScore(factors: RiskFactor[]): RiskScore {
    const reweighted = factors.map(f => ({ ...f, weight: GENERAL_HEALTH_WEIGHTS[f.name] ?? f.weight }));
    const score = Math.round(reweighted.reduce((s, f) => s + (f.score * f.weight) / 100, 0));
    return { score, grade: riskGradeFromScore(score), band: riskBandFromScore(score), factors: reweighted };
}

// Financing readiness has been sitting behind the same number as general
// Financial Health throughout the app (Credit-Worthiness's headline score,
// the Funding Readiness Pack, and the lending-capacity estimate all just
// read computeRiskScore's own score) -- correct in that it's never a
// second, independently-tuned estimate, but wrong in that "is this
// business healthy" and "is this business ready to service debt" are
// different questions a lender weighs differently. Debt-service coverage,
// cash liquidity, and real operating cash generation predict repayment
// ability far more directly than the day-to-day operational factors
// (efficiency trend, inventory turnover) computeRiskScore also folds in --
// so this reweights the exact same factor scores computeRiskScore already
// produced, never recomputing them. Operating Cash Flow carries real weight here
// (15) since a business converting its profit into real cash is directly
// what services a loan; Liquidity and Working Capital are trimmed to make
// room for it, the same rebalancing computeRiskScore itself made. Inventory
// turnover drops to 0 here: it's specifically an asset-backed/trade-finance
// signal, already captured on its own by computeLendingCapacityEstimate's
// inventoryBacked branch, not a general borrowing-readiness factor.
const FINANCING_READINESS_WEIGHTS: Record<string, number> = {
    'Debt': 30,
    'Liquidity': 15,
    // Profitability 15->10 and Concentration 15->5 trimmed to make room for
    // Data Reliability below -- unreliable data undermines a lender's trust
    // in literally every other ratio here, so it earns weight comparable to
    // Liquidity and Operating Cash Flow, not a token amount. Debt and
    // Operating Cash Flow (repayment capacity, the two ratios a lender cares
    // about most directly) are left untouched.
    'Profitability': 10,
    'Concentration': 5,
    'Working Capital': 5,
    'Efficiency': 5,
    'Inventory': 0,
    'Operating Cash Flow': 15,
    'Data Reliability': 15,
};

export function computeFinancingReadinessScore(factors: RiskFactor[]): RiskScore {
    const reweighted = factors.map(f => ({ ...f, weight: FINANCING_READINESS_WEIGHTS[f.name] ?? f.weight }));
    const score = Math.round(reweighted.reduce((s, f) => s + (f.score * f.weight) / 100, 0));
    return { score, grade: riskGradeFromScore(score), band: riskBandFromScore(score), factors: reweighted };
}

// "After improvement" projection — if a business actually fixed its worst N
// issues (the same top diagnoses/actions already surfaced elsewhere in the
// app, see financialDiagnosisEngine.ts), how far would its scores move?
// Deliberately reuses the SAME real factor scores computeRiskScore already
// produced, never a separate estimate: each targeted factor's score is
// bumped by one realistic tier of improvement (capped at 100), then both
// the general-health and financing-readiness totals are recomputed from
// that adjusted factor set via the same weighting functions used everywhere
// else. This is a bounded, honestly-labeled "if you fixed these, roughly
// here's where you'd land" estimate, not a promise -- it does not model
// how a specific action (e.g. "reduce receivables by X") maps to a precise
// score delta, since that mapping isn't something transaction history alone
// can predict.
const PROJECTED_IMPROVEMENT_POINTS = 25;

export interface ImprovementProjection {
    health: RiskScore;             // projected, general weights
    financingReadiness: RiskScore; // projected, financing-readiness weights
}

export function computeImprovementProjection(
    factors: RiskFactor[],
    targetFactorNames: string[],
): ImprovementProjection {
    const projectedFactors = factors.map(f =>
        targetFactorNames.includes(f.name)
            ? { ...f, score: Math.min(100, f.score + PROJECTED_IMPROVEMENT_POINTS) }
            : f
    );
    return {
        health: computeGeneralHealthScore(projectedFactors),
        financingReadiness: computeFinancingReadinessScore(projectedFactors),
    };
}

// 9. Cash flow forecast (90 days, week by week) -- the 13-Week Cash
// Forecast every CFO tool has, since the horizon this weekly cadence
// naturally reaches is 13 weeks (90 days / 7).
export interface CashFlowForecastWeek {
    week: string;
    projectedInflow: number;
    projectedOutflow: number;
    netCash: number;
    // Running net delta from zero, NOT an absolute cash balance -- kept for
    // existing callers (CashFlowScreen's bar chart, GoalsScreen,
    // CFOScreen) that only ever compared weeks to each other. See
    // openingCash/closingCash below for the absolute-balance figures a
    // genuine 13-week cash forecast table needs.
    cumulativeCash: number;
    alert: boolean;
    usedBudget: boolean; // true if this week's outflow reflects a committed budget rather than just historical recurring spend
    // Absolute cash balance at the start/end of this week -- seeded from
    // currentCashBalance below (0 when a caller doesn't pass one, in which
    // case these just equal cumulativeCash's own running total and add no
    // new information for that caller).
    openingCash: number;
    closingCash: number;
    // Weeks of runway this week's closing cash would cover at this week's
    // OWN projected outflow rate (gross spend, not net of inflow -- same
    // "burn" convention computeCashRunway uses elsewhere). Infinity when
    // outflow is 0, matching computeCashRunway's own convention of
    // Infinity for genuinely unlimited runway rather than a magnitude
    // sentinel; 0 when closingCash has already gone negative.
    runwayWeeks: number;
}

// budgets is optional and defaults to [] so existing callers are unaffected.
// When the business has committed to a monthly budget that's higher than
// its recent recurring-expense average, the forecast should reflect what
// was actually planned/approved for the current month — not understate
// outflow just because spending hasn't caught up to the plan yet. This is
// what ties the Budget and Cash Flow Forecast screens together: a decision
// made on one immediately shows up in the other.
//
// currentCashBalance is likewise optional (default 0) so existing callers
// that only ever read cumulativeCash/netCash/alert are unaffected -- pass
// finance.cashBalance to also get real openingCash/closingCash/runwayWeeks
// figures, which is what a genuine 13-week cash forecast needs.
// economicPressure is likewise optional so existing callers that just want
// the plain historical-average forecast are unaffected. It is NEVER a
// fabricated economy-wide figure -- the caller is expected to pass in
// `costStressPctPerMonth`/`demandSwingPctPerMonth` from
// computeExternalScenarioStress (externalFactorsPanel.ts), the same real,
// corroborated, owner-entered macro assumptions already used to build the
// Conservative/Optimistic forecast range elsewhere (scenarioForecast.ts).
// Only the business's own baseline (ordinary, non-invoiced) spend and
// income respond to it -- already-dated invoices and already-contracted
// loan payments are fixed commitments an inflation/demand assumption
// doesn't change, and the adjustment compounds forward week by week
// (13 weeks ~= 3 months) rather than landing all at once.
export interface CashFlowEconomicPressure {
    costStressPctPerMonth?: number;
    demandSwingPctPerMonth?: number;
}

export function computeCashFlowForecast(
    transactions: Transaction[],
    loans: Loan[],
    invoices: Invoice[],
    budgets: Budget[] = [],
    currentCashBalance: number = 0,
    economicPressure: CashFlowEconomicPressure = {},
): CashFlowForecastWeek[] {
    const costStressPctPerMonth = economicPressure.costStressPctPerMonth ?? 0;
    const demandSwingPctPerMonth = economicPressure.demandSwingPctPerMonth ?? 0;
    const today = new Date();
    const result: CashFlowForecastWeek[] = [];

    // Monthly recurring expenses average
    const last90 = new Date(today); last90.setDate(today.getDate() - 90);
    const last90Str = localDateStr(last90);
    const recurringExpenses = transactions.filter(t => t.type === 'expense' && t.isRecurring && t.date >= last90Str);
    const weeklyRecurringExpenseBase = recurringExpenses.reduce((s, t) => s + (t.amount ?? 0), 0) / 13; // 13 weeks in 90 days

    // Ordinary (not explicitly tagged "recurring") paid activity over the
    // same trailing 90 days, averaged into a weekly baseline. Without this,
    // a business that just logs day-to-day sales and expenses one at a
    // time -- the normal way, never checking "recurring" -- got every week
    // projected at exactly zero inflow and only loan/budget outflow,
    // regardless of how much real cash was actually moving. This mirrors
    // the trailing-90-day historical baseline generateCashFlowForecast
    // (forecastEngine.ts) already uses for the same reason.
    const ordinaryRecent = transactions.filter(t => t.date >= last90Str && (t.status ?? 'paid') === 'paid' && !t.isRecurring);
    const weeklyOrdinaryIncomeBase = ordinaryRecent.filter(t => t.type === 'income').reduce((s, t) => s + (t.amount ?? 0), 0) / 13;
    const weeklyOrdinaryExpenseBase = ordinaryRecent.filter(t => t.type === 'expense').reduce((s, t) => s + (t.amount ?? 0), 0) / 13;
    const weeklyExpenseBase = weeklyRecurringExpenseBase + weeklyOrdinaryExpenseBase;

    // Monthly loan payments
    const monthlyLoanCost = loans.filter(l => l.status === 'active').reduce((s, l) => s + loanMonthlyPayment(l.principal, l.interestRate, l.termMonths), 0);
    const weeklyLoanCost = monthlyLoanCost / 4.33;

    // Committed monthly budget (current period only) — only applies to
    // weeks that actually fall within this calendar month, since a budget
    // is a plan for "this month," not an indefinite recurring commitment.
    const currentPeriod = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    const monthlyBudgetTotal = activeBudgetsForPeriod(budgets, currentPeriod).reduce((s, b) => s + b.monthlyAmount, 0);
    const weeklyBudgetOutflow = monthlyBudgetTotal / 4.33;

    // Map invoice due dates to weeks
    const invoiceMap = new Map<string, number>();
    for (const inv of invoices) {
        if (inv.status === 'paid') continue;
        const due = new Date(inv.dueDate);
        if (due < today) continue;
        const diffDays = Math.floor((due.getTime() - today.getTime()) / 86400000);
        const weekKey = `W${Math.floor(diffDays / 7) + 1}`;
        invoiceMap.set(weekKey, (invoiceMap.get(weekKey) ?? 0) + (inv.total ?? 0));
    }

    let cumulative = 0;
    let runningCash = currentCashBalance;
    for (let w = 0; w < 13; w++) {
        const weekStart = new Date(today); weekStart.setDate(today.getDate() + w * 7);
        const weekEnd   = new Date(today); weekEnd.setDate(today.getDate() + (w + 1) * 7 - 1);
        const weekKey = `W${w + 1}`;
        // How far into the compounding window this week sits -- week 1 is
        // barely adjusted, week 13 (~3 months out) carries the full
        // quarter's worth of the monthly cost-stress/demand-swing rate.
        const monthsElapsed = (w + 1) * (12 / 52);
        const costGrowthFactor = Math.pow(1 + costStressPctPerMonth / 100, monthsElapsed);
        const demandGrowthFactor = Math.pow(1 + demandSwingPctPerMonth / 100, monthsElapsed);

        // Invoiced amounts due this week, plus the ordinary day-to-day
        // sales baseline -- an invoice is a specific, already-committed
        // future payment (left as-is), while the baseline covers everything
        // else (walk-in sales, informal payments), which IS what a demand
        // assumption (stronger/weaker economy) would actually move.
        const inflow  = (invoiceMap.get(weekKey) ?? 0) + weeklyOrdinaryIncomeBase * demandGrowthFactor;
        // A committed budget only speaks for weeks that actually fall in the
        // period it was set for; use whichever base is higher, since the
        // budget represents a floor on planned spend, not a cap on real spend.
        // Loan payments are a fixed contractual amount, so they're added
        // after the cost-stress adjustment rather than inflated with it.
        const weekInCurrentPeriod = `${weekStart.getFullYear()}-${String(weekStart.getMonth() + 1).padStart(2, '0')}` === currentPeriod;
        const usedBudget = weekInCurrentPeriod && weeklyBudgetOutflow > weeklyExpenseBase;
        const outflow = (usedBudget ? weeklyBudgetOutflow : weeklyExpenseBase) * costGrowthFactor + weeklyLoanCost;
        const net = inflow - outflow;
        cumulative += net;

        const openingCash = runningCash;
        const closingCash = openingCash + net;
        runningCash = closingCash;
        const runwayWeeks = closingCash <= 0 ? 0 : outflow > 0 ? closingCash / outflow : Infinity;

        result.push({
            week: `${weekStart.toLocaleDateString('default', { month: 'short', day: 'numeric' })}`,
            projectedInflow: Math.round(inflow),
            projectedOutflow: Math.round(outflow),
            netCash: Math.round(net),
            cumulativeCash: Math.round(cumulative),
            alert: cumulative < 0,
            usedBudget,
            openingCash: Math.round(openingCash),
            closingCash: Math.round(closingCash),
            runwayWeeks,
        });
    }
    return result;
}

// 10. Payment timing optimiser
export interface PaymentAction {
    action: 'collect' | 'pay';
    description: string;
    amount: number;
    dueDate: string;
    urgency: 'urgent' | 'soon' | 'flexible';
    impact: string;
}

export function computePaymentOptimiser(transactions: Transaction[], invoices: Invoice[], cashBalance: number): PaymentAction[] {
    const today = new Date();
    const todayStr = localDateStr(today);
    const actions: PaymentAction[] = [];

    // Overdue / pending receivables
    const pendingAR = transactions.filter(t => t.type === 'income' && (t.status === 'pending' || t.status === 'overdue') && t.dueDate);
    for (const t of pendingAR) {
        const due = new Date(t.dueDate!);
        const daysUntilDue = Math.floor((due.getTime() - today.getTime()) / 86400000);
        const urgency: PaymentAction['urgency'] = daysUntilDue < 0 ? 'urgent' : daysUntilDue <= 7 ? 'soon' : 'flexible';
        actions.push({
            action: 'collect',
            description: t.description || 'this transaction',
            amount: t.amount ?? 0,
            dueDate: t.dueDate!,
            urgency,
            impact: daysUntilDue < 0 ? `Overdue by ${Math.abs(daysUntilDue)} days — chase immediately` : `Collecting adds ${(t.amount ?? 0).toLocaleString()} to cash`,
        });
    }

    // Pending payables
    const pendingAP = transactions.filter(t => t.type === 'expense' && (t.status === 'pending') && t.dueDate);
    for (const t of pendingAP) {
        const due = new Date(t.dueDate!);
        const daysUntilDue = Math.floor((due.getTime() - today.getTime()) / 86400000);
        const urgency: PaymentAction['urgency'] = daysUntilDue < 0 ? 'urgent' : daysUntilDue <= 7 ? 'soon' : 'flexible';
        actions.push({
            action: 'pay',
            description: t.description || 'this transaction',
            amount: t.amount ?? 0,
            dueDate: t.dueDate!,
            urgency,
            impact: urgency === 'flexible' ? `Delay payment to preserve ${cashBalance.toLocaleString()} cash balance` : `Pay to avoid late fees`,
        });
    }

    // Sort: urgent first, then collect before pay
    return actions.sort((a, b) => {
        const urgencyOrder = { urgent: 0, soon: 1, flexible: 2 };
        if (urgencyOrder[a.urgency] !== urgencyOrder[b.urgency]) return urgencyOrder[a.urgency] - urgencyOrder[b.urgency];
        if (a.action !== b.action) return a.action === 'collect' ? -1 : 1;
        return 0;
    });
}

// 11. Debt repayment optimiser
export interface DebtOptimizerResult {
    avalanche: { order: string[]; totalInterestSaved: number; monthsToPayoff: number };
    snowball: { order: string[]; totalInterestSaved: number; monthsToPayoff: number };
    recommendation: string;
}

export function computeDebtOptimiser(loans: Loan[], currency: string = ''): DebtOptimizerResult {
    const activeLoans = loans.filter(l => l.status === 'active');
    if (activeLoans.length === 0) {
        return {
            avalanche: { order: [], totalInterestSaved: 0, monthsToPayoff: 0 },
            snowball: { order: [], totalInterestSaved: 0, monthsToPayoff: 0 },
            recommendation: 'No active loans to optimize.',
        };
    }

    const getBalance = (l: Loan) => Math.max(0, l.principal - (l.payments ?? []).reduce((s, p) => s + p.amount, 0));

    // Avalanche/snowball only differ in real interest cost when a loan
    // that finishes early frees up its minimum payment, and that freed
    // amount gets redirected to the next loan in priority order — the
    // classic debt-snowball mechanism. Summing each loan's own
    // independent interest (the previous approach) is invariant to sort
    // order, since a+b === b+a regardless of which is listed first, so it
    // always produced a $0 "saving" no matter how far apart the real
    // rates were. This simulates the actual month-by-month payoff under a
    // fixed combined budget (the sum of every loan's own scheduled
    // payment) so reallocation — and the resulting interest/time
    // difference — is real.
    const simulatePayoff = (order: Loan[]): { totalInterest: number; months: number } => {
        const minPayments = new Map(order.map(l => [l.id, loanMonthlyPayment(l.principal, l.interestRate, l.termMonths)]));
        const monthlyRates = new Map(order.map(l => [l.id, (l.interestRate ?? 0) / 100 / 12]));
        const balances = new Map(order.map(l => [l.id, getBalance(l)]));
        const totalBudget = order.reduce((s, l) => s + (minPayments.get(l.id) ?? 0), 0);

        let totalInterest = 0;
        let months = 0;
        const maxMonths = 600; // 50-year safety cap against pathological inputs
        while (order.some(l => (balances.get(l.id) ?? 0) > 0.01) && months < maxMonths) {
            months++;
            let spent = 0;
            for (const l of order) {
                const bal0 = balances.get(l.id) ?? 0;
                if (bal0 <= 0.01) continue;
                const interest = bal0 * (monthlyRates.get(l.id) ?? 0);
                totalInterest += interest;
                const pay = Math.min(bal0 + interest, minPayments.get(l.id) ?? 0);
                balances.set(l.id, bal0 + interest - pay);
                spent += pay;
            }
            let extra = Math.max(0, totalBudget - spent);
            for (const l of order) {
                if (extra <= 0) break;
                const bal = balances.get(l.id) ?? 0;
                if (bal <= 0.01) continue;
                const applied = Math.min(bal, extra);
                balances.set(l.id, bal - applied);
                extra -= applied;
            }
        }
        return { totalInterest, months };
    };

    // Avalanche: highest interest rate first
    const avalancheOrder = [...activeLoans].sort((a, b) => (b.interestRate ?? 0) - (a.interestRate ?? 0));
    const avalancheResult = simulatePayoff(avalancheOrder);

    // Snowball: smallest balance first
    const snowballOrder = [...activeLoans].sort((a, b) => getBalance(a) - getBalance(b));
    const snowballResult = simulatePayoff(snowballOrder);

    const interestDiff = snowballResult.totalInterest - avalancheResult.totalInterest;
    const recommendation = interestDiff > 1
        ? `Avalanche method saves ${currency}${interestDiff.toFixed(0)} in interest. Focus on ${avalancheOrder[0]?.lenderName || 'your highest-rate lender'} first (${avalancheOrder[0]?.interestRate ?? 0}% rate).`
        : `Both methods yield similar results. Snowball may boost motivation by clearing ${snowballOrder[0]?.lenderName || 'your smallest loan'} first.`;

    return {
        avalanche: { order: avalancheOrder.map(l => l.lenderName || 'Unnamed lender'), totalInterestSaved: Math.round(interestDiff), monthsToPayoff: avalancheResult.months },
        snowball: { order: snowballOrder.map(l => l.lenderName || 'Unnamed lender'), totalInterestSaved: 0, monthsToPayoff: snowballResult.months },
        recommendation,
    };
}

// 12. Weekly CFO summary
export interface WeeklyCFOSummary {
    thisWeekIncome: number;
    lastWeekIncome: number;
    thisWeekExpense: number;
    lastWeekExpense: number;
    weeklyChange: number;
    topRisks: string[];
    topActions: string[];
    cashRunwayDays: number;
}

export function computeWeeklyCFOSummary(
    transactions: Transaction[],
    goals: FinancialGoal[],
    loans: Loan[],
    finance: FinanceData,
): WeeklyCFOSummary {
    const { weekStartStr, todayStr, lastWeekStartStr, lastWeekEndStr } = getWeekRanges();
    const thisWeekTx = transactionsInRange(transactions, weekStartStr, todayStr);
    const lastWeekTx = transactionsInRange(transactions, lastWeekStartStr, lastWeekEndStr);

    const thisWeekIncome  = sumByType(thisWeekTx, 'income');
    const lastWeekIncome  = sumByType(lastWeekTx, 'income');
    const thisWeekExpense = sumByType(thisWeekTx, 'expense');
    const lastWeekExpense = sumByType(lastWeekTx, 'expense');
    const weeklyChange = lastWeekIncome > 0 ? ((thisWeekIncome - lastWeekIncome) / lastWeekIncome) * 100 : 0;

    // Same trailing-30-day-paid-expenses burn used everywhere else in the
    // app — this used to divide finance.expense (an all-time cumulative
    // total) by 365, an unrelated window that made this screen's runway
    // disagree with the canonical figure shown on Dashboard/Cash Runway/
    // Cash Flow Stress Test.
    const { runwayDays: cashRunwayDays } = computeCashRunway(transactions, finance.cashBalance, latestTransactionDate(transactions) ?? new Date());

    const topRisks: string[] = [];
    if (finance.profit < 0) topRisks.push('Business is running at a loss');
    if (cashRunwayDays < 30) topRisks.push(`Only ${cashRunwayDays} days of cash runway remaining`);
    // isOverdueTransaction, not a raw status check -- nothing in this app
    // ever writes status: 'overdue' onto a real transaction (see
    // overdueTransactions.ts's own comment); a pending transaction becomes
    // overdue the moment its due date passes, without its stored status
    // ever changing. A raw check here always read 0, so this risk line
    // never fired for a real business no matter how overdue its AR/AP was.
    // General (receivable or payable), matching this risk line's own
    // "transactions," not "invoices," framing.
    const overdueCount = transactions.filter(t => isOverdueTransaction(t)).length;
    if (overdueCount > 0) topRisks.push(`${overdueCount} overdue transactions need attention`);
    const dscr = computeDSCR(transactions, loans);
    if (dscr.status === 'danger') topRisks.push('Debt service coverage ratio is critical');

    const topActions: string[] = [];
    if (weeklyChange < -10) topActions.push('Revenue dropped >10% vs last week — review sales pipeline');
    if (thisWeekExpense > thisWeekIncome) topActions.push('Expenses exceeding income this week — review discretionary costs');
    if (topRisks.length === 0) topActions.push('Business is healthy — focus on growth initiatives');

    return { thisWeekIncome, lastWeekIncome, thisWeekExpense, lastWeekExpense, weeklyChange, topRisks: topRisks.slice(0, 3), topActions: topActions.slice(0, 3), cashRunwayDays };
}

// 13. Budget vs actual
export interface BudgetVsActual {
    category: string;
    budgeted: number;
    actual: number;
    variance: number;
    variancePct: number;
    status: 'under' | 'over' | 'on_track';
}

export function computeBudgetVsActual(transactions: Transaction[], budgets: Budget[], month: string): BudgetVsActual[] {
    const monthTx = transactions.filter(t => t.date.startsWith(month) && t.type === 'expense');
    // A budget is a plan for one calendar month, not an indefinite
    // commitment -- previously this compared every budget ever created
    // against the given month's spend, so a category set once and never
    // revisited kept being silently evaluated (and shown as on-track/over)
    // months after its own period had passed, while every other consumer
    // of Budget[] (the Dashboard overspend check, the cash-flow forecast)
    // had already stopped counting it.
    return activeBudgetsForPeriod(budgets, month).map(b => {
        const actual = monthTx.filter(t => (t.category ?? '').toLowerCase() === b.category.toLowerCase()).reduce((s, t) => s + (t.amount ?? 0), 0);
        const variance = b.monthlyAmount - actual;
        const variancePct = b.monthlyAmount > 0 ? (variance / b.monthlyAmount) * 100 : 0;
        const status: BudgetVsActual['status'] = Math.abs(variancePct) <= 5 ? 'on_track' : variance < 0 ? 'over' : 'under';
        return { category: b.category, budgeted: b.monthlyAmount, actual, variance, variancePct, status };
    });
}

// Balance Sheet CSV export
export function generateBalanceSheetCSV(finance: FinanceData, assets: Asset[], loans: Loan[], transactions: Transaction[]): string {
    const rows: string[] = [];
    rows.push('BALANCE SHEET');
    rows.push(`Generated,${new Date().toLocaleDateString()}`);
    rows.push('');
    rows.push('ASSETS');
    rows.push('Item,Amount');
    rows.push(`Cash & Bank Balance,${finance.cashBalance.toFixed(2)}`);
    for (const a of assets.filter(a => a.status === 'active')) {
        const val = Math.max(a.residualValue, a.purchaseCost);
        rows.push(`${escapeCsvCell(a.name)} (${escapeCsvCell(a.category)}),${val.toFixed(2)}`);
    }
    rows.push(`Total Assets,${finance.assets.toFixed(2)}`);
    rows.push('');
    // Current/Non-current split (IAS 1.60 / ASC 210-10-45): the portion of
    // each loan due within 12 months is a current liability, the rest
    // non-current — a classified balance sheet must show both.
    rows.push('CURRENT LIABILITIES');
    rows.push('Item,Amount');
    const activeLoans = loans.filter(l => l.status === 'active');
    let loansCurrentTotal = 0, loansNonCurrentTotal = 0;
    const loanSplits = activeLoans.map(l => {
        const balance = Math.max(0, l.principal - (l.payments ?? []).reduce((s, p) => s + p.amount, 0));
        const split = computeLoanAmortizationSplit(l, balance);
        loansCurrentTotal += split.current;
        loansNonCurrentTotal += split.nonCurrent;
        return { loan: l, ...split };
    });
    for (const { loan, current } of loanSplits) {
        if (current > 0) rows.push(`Loan - ${escapeCsvCell(loan.lenderName)} (due within 1 year),${current.toFixed(2)}`);
    }
    rows.push(`Total Current Liabilities,${loansCurrentTotal.toFixed(2)}`);
    rows.push('');
    rows.push('NON-CURRENT LIABILITIES');
    rows.push('Item,Amount');
    for (const { loan, nonCurrent } of loanSplits) {
        if (nonCurrent > 0) rows.push(`Loan - ${escapeCsvCell(loan.lenderName)} (due after 1 year),${nonCurrent.toFixed(2)}`);
    }
    rows.push(`Total Non-Current Liabilities,${loansNonCurrentTotal.toFixed(2)}`);
    rows.push('');
    rows.push(`Total Liabilities,${finance.liabilities.toFixed(2)}`);
    rows.push('');
    rows.push('EQUITY');
    rows.push(`Retained Earnings / Equity,${finance.equity.toFixed(2)}`);
    return rows.join('\n');
}

// Full accountant report CSV
export function generateAccountantReportCSV(finance: FinanceData, transactions: Transaction[], assets: Asset[], loans: Loan[]): string {
    const sections: string[] = [];

    // P&L — full multi-step statement (Revenue -> COGS -> Gross Profit ->
    // Operating Expenses -> Operating Profit -> Interest -> Profit Before
    // Tax), not just the flat total-expense/net-profit summary this used to
    // export, which hid the same interest-folded-into-expenses issue fixed
    // elsewhere in the app.
    const pnl = computeEnhancedPnL(transactions, assets);
    sections.push('=== PROFIT & LOSS STATEMENT ===');
    sections.push('Item,Amount');
    sections.push(`Total Revenue,${pnl.revenue.toFixed(2)}`);
    sections.push(`Cost of Goods Sold,${pnl.cogs.toFixed(2)}`);
    sections.push(`Gross Profit,${pnl.grossProfit.toFixed(2)}`);
    sections.push(`Gross Margin,${pnl.grossMargin.toFixed(2)}%`);
    sections.push(`Operating Expenses,${pnl.sgaExpenses.toFixed(2)}`);
    sections.push(`Operating Profit (EBIT),${pnl.ebit.toFixed(2)}`);
    sections.push(`Operating Margin,${pnl.ebitMargin.toFixed(2)}%`);
    sections.push(`Interest Expense,${pnl.interestExpense.toFixed(2)}`);
    sections.push(`Profit Before Tax,${pnl.profitBeforeTax.toFixed(2)}`);
    sections.push(`Depreciation & Amortization,${pnl.depreciation.toFixed(2)}`);
    sections.push(`EBITDA,${pnl.ebitda.toFixed(2)}`);
    sections.push(`Net Profit,${pnl.netProfit.toFixed(2)}`);
    sections.push(`Net Margin,${pnl.netMargin.toFixed(2)}%`);
    sections.push('No income tax provision included — this app tracks transaction-level sales/VAT tax, not income tax on profit.');
    sections.push('');

    // Balance Sheet
    sections.push(generateBalanceSheetCSV(finance, assets, loans, transactions));
    sections.push('');

    // Cash Flow Summary
    sections.push('=== CASH FLOW SUMMARY ===');
    const collected = transactions.filter(t => t.type === 'income' && t.status === 'paid').reduce((s, t) => s + (t.amount ?? 0), 0);
    const paid = transactions.filter(t => t.type === 'expense' && t.status === 'paid').reduce((s, t) => s + (t.amount ?? 0), 0);
    sections.push(`Cash Collected,${collected.toFixed(2)}`);
    sections.push(`Cash Paid Out,${paid.toFixed(2)}`);
    sections.push(`Net Cash Flow,${(collected - paid).toFixed(2)}`);
    sections.push('');

    // Transaction list
    sections.push('=== TRANSACTION LIST ===');
    sections.push('Date,Description,Type,Category,Amount,Status');
    for (const t of transactions) {
        sections.push(`${t.date},"${t.description ?? ''}",${t.type},${t.category ?? ''},${(t.amount ?? 0).toFixed(2)},${t.status ?? 'paid'}`);
    }

    return sections.join('\n');
}
