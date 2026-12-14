import { Screen, NavParams } from '../types';
import { PRO_MONTHLY_PRICE_LABEL } from './subscription';

export interface FeatureEntry {
    id: string;
    label: string;
    description: string;
    icon: string;
    keywords: string[]; // extra search terms beyond label/description
    screen: Screen;
    navParams?: NavParams;
}

/**
 * A static index of every screen/report a user might look for, searchable by
 * name — not just transaction/invoice/asset data. Card-grid navigation is
 * fragile (a fixed-width grid silently hides a card if one more is added
 * without flexWrap — this happened once already with Weekly Dashboard); a
 * feature that's in this list stays reachable even if its nav card is buried,
 * removed, or overflows off-screen.
 */
export const FEATURE_INDEX: FeatureEntry[] = [
    // These five top-level screens were reachable only through the More
    // menu grid (FooterNav.tsx) -- exactly the fragile card-grid path this
    // whole index exists to back up, per the file doc comment above. Found
    // missing during a full-app search sweep.
    {
        id: 'budget', label: 'Budget', icon: '💵',
        description: 'Put a spending plan behind a target, and see how each category is tracking against it',
        keywords: ['budget', 'spending plan', 'overspend', 'budget health'],
        screen: 'budget',
    },
    {
        id: 'analysis', label: 'Analysis & Decisions', icon: '🥧',
        description: "Why is this happening, and what if I...? Root-cause diagnosis of profit/cash changes, plus what-if scenario modeling for a hire, price change, loan, or new product",
        keywords: ['why', 'what if', 'root cause', 'scenario', 'decisions', 'diagnosis'],
        screen: 'analysis',
    },
    {
        id: 'growth-intelligence', label: 'Growth', icon: '📈',
        description: 'Growth score, momentum, top-performing products and customers, and what is actually driving growth',
        keywords: ['growth', 'momentum', 'top performers', 'top customers', 'growth drivers', 'growth score'],
        screen: 'growth',
    },
    {
        id: 'risk-management-overview', label: 'Risk', icon: '📻',
        description: 'Risk score overview, customer/supplier concentration risk, seasonal risk, and MacroShield economic stress-testing',
        keywords: ['risk', 'concentration', 'seasonal risk', 'macroshield', 'economic risk', 'risk radar', 'risk score'],
        screen: 'risk-management',
    },
    {
        id: 'future-financial-statements', label: 'Forecast', icon: '🧭',
        description: 'Multi-year projected P&L, balance sheet, and cash flow statements built from your real trends and assumptions',
        keywords: ['forecast', 'projection', 'projected statements', 'future p&l', 'future balance sheet'],
        screen: 'future-statements',
    },
    {
        id: 'weekly-dashboard', label: 'Weekly Dashboard', icon: '🗓️',
        description: 'Wins, problems, revenue/cost, cash position & top priorities for this week',
        keywords: ['week', 'summary', 'priorities', 'wins', 'growth levers'],
        screen: 'dashboard', navParams: { openWeeklyReport: true },
    },
    {
        id: 'monthly-review', label: 'Monthly Review', icon: '📊',
        description: 'Income, expenses and profit vs last month, top expense categories, unpaid invoices, goal progress, and one recommendation',
        keywords: ['month', 'recap', 'summary', 'review', 'income vs expenses', 'profit trend'],
        screen: 'dashboard', navParams: { openMonthlyReview: true },
    },
    {
        id: 'daily-report', label: 'Daily Report', icon: '📆',
        description: "Today's revenue, expenses and profit vs your goal-derived daily targets, a verdict on how the day went, and tomorrow's action plan",
        keywords: ['day', 'today', 'end of day', 'eod', 'recap', 'daily targets', 'verdict'],
        screen: 'dashboard', navParams: { openDailyReport: true },
    },
    {
        id: 'quality-of-growth', label: 'Quality of Growth', icon: '🌱',
        description: 'Is revenue growth healthy? Compares revenue growth against profit, cash, receivables and debt growth year over year',
        keywords: ['growth quality', 'healthy growth', 'fragile growth', 'revenue growth', 'year over year', 'yoy'],
        screen: 'reports', navParams: { reportSection: 'growth', reportTab: 'quality' },
    },
    {
        id: 'cost-exposure', label: 'Cost Exposure', icon: '⚠️',
        description: 'Which expense category is taking a bigger share of revenue, and a multi-month forward projection of the profit impact if it keeps rising',
        keywords: ['cost concentration', 'energy risk', 'rising costs', 'expense category', 'margin erosion', 'early warning', 'forecast', 'trajectory'],
        screen: 'transactions', navParams: { tab: 'exposure' },
    },
    {
        id: 'upgrade', label: 'Quad360 Pro', icon: '⭐',
        description: `Upgrade for Credit-Worthiness, Business Passport, MacroShield, Future Financial Statements and the full Financial Assessment — ${PRO_MONTHLY_PRICE_LABEL}/month`,
        keywords: ['upgrade', 'pro', 'subscription', 'billing', 'pricing', 'plan', 'paid', 'premium'],
        screen: 'upgrade',
    },
    {
        id: 'macro-assumptions', label: 'Macro Assumptions', icon: '🌍',
        description: 'Tell Quad360 what\'s happening with energy prices, FX, interest rates, inflation or other external factors, linked to the expense categories they affect',
        keywords: ['macro', 'external', 'energy prices', 'fx', 'interest rates', 'inflation', 'commodity', 'regulation', 'supply chain', 'diesel', 'fuel price'],
        screen: 'macro-assumptions',
    },
    {
        id: 'future-events', label: 'Known Future Events', icon: '📅',
        description: 'Add planned expansions, hires, contracts or equipment purchases so the forecast places them in the right month',
        keywords: ['future events', 'known future events', 'planned expansion', 'new hire', 'new branch', 'equipment purchase', 'signed contract', 'upcoming plans'],
        screen: 'future-statements', navParams: { openEventsManager: true },
    },
    // 'Inventory' itself had no entry -- searching that exact word only
    // surfaced its Pricing Optimization sub-feature and matching Stock
    // transactions below, never the screen a user actually typed the word
    // to find. Found while live-testing the Inventory flow.
    {
        id: 'inventory', label: 'Inventory', icon: '📦',
        description: 'Stock levels, cost & selling price per item, margins, and Sell/Stock In actions that keep quantities and linked transactions in sync',
        keywords: ['inventory', 'stock', 'stock levels', 'sell', 'stock in', 'restock', 'products', 'goods', 'margin'],
        screen: 'inventory',
    },
    {
        id: 'pricing-optimizer', label: 'Pricing Optimization', icon: '💰',
        description: 'Set prices per product against real inventory and sales data, hit a revenue target, or protect your margin after a cost rise',
        keywords: ['price', 'margin', 'scenario', 'cost increase', 'price adjustment', 'inflation', 'revenue target', 'inventory', 'goods'],
        screen: 'inventory', navParams: { tab: 'pricing' },
    },
    {
        id: 'break-even', label: 'Break-Even Calculator (Plan a Price or Product)', icon: '⚖️',
        description: 'What-if: units and revenue needed to cover a hypothetical cost/price, and your margin of safety',
        keywords: ['breakeven', 'break even', 'margin of safety', 'unit economics'],
        // Previously landed at the top of the Decide tab, not the
        // calculator itself -- decideFocusTool force-opens and scrolls to
        // it directly, same as every other Decide-tab entry below.
        screen: 'analysis', navParams: { tab: 'decide', decideFocusTool: 'breakEvenCalc' },
    },
    {
        id: 'cost-switch', label: 'Will Switching This Cost Pay For Itself?', icon: '🔁',
        description: 'Compare a current recurring cost against a cheaper alternative, including any one-off switching cost, to see when (or if) it actually pays off',
        keywords: ['switch supplier', 'switch cost', 'cheaper alternative', 'switching cost', 'payback', 'recurring cost'],
        screen: 'analysis', navParams: { tab: 'decide', decideFocusTool: 'costSwitchCalc' },
    },
    {
        id: 'price-volume-sim', label: 'Would This Price Change Pay Off?', icon: '📊',
        description: 'Model how a price increase or decrease, and the volume change it causes, actually affects revenue and margin',
        keywords: ['price change', 'price increase', 'price decrease', 'volume', 'demand', 'elasticity'],
        screen: 'analysis', navParams: { tab: 'decide', decideFocusTool: 'priceVolumeSim' },
    },
    {
        id: 'breakeven-analysis', label: 'Breakeven Analysis (Your Actual Business)', icon: '⚖️',
        description: 'Whether your actual revenue this period is above or below breakeven, paths to close the gap, and how a discount would affect it',
        keywords: ['breakeven', 'break even', 'profit cushion', 'shortfall', 'discount'],
        screen: 'cashflow', navParams: { tab: 'breakeven' },
    },
    {
        id: 'balance-sheet', label: 'What I Own & Owe (Balance Sheet)', icon: '🏦',
        description: 'Assets, liabilities and net worth, with a month-by-month trend',
        keywords: ['balance sheet', 'assets', 'liabilities', 'net worth', 'equity'],
        screen: 'reports', navParams: { reportSection: 'statements', reportTab: 'balancesheet' },
    },
    {
        id: 'pnl', label: 'Profit & Loss', icon: '📊',
        description: 'Revenue, costs, and profit for any period, with monthly/quarterly/yearly comparison',
        keywords: ['pnl', 'p&l', 'profit and loss', 'income statement', 'revenue', 'expenses'],
        screen: 'reports', navParams: { reportSection: 'statements', reportTab: 'pnl' },
    },
    {
        id: 'cash-flow-statement', label: 'Cash Flow', icon: '💵',
        description: 'Cash in vs cash out as an actual flow, not a running balance',
        keywords: ['cashflow', 'cash in', 'cash out'],
        screen: 'reports', navParams: { reportSection: 'statements', reportTab: 'accrual' },
    },
    {
        id: 'stock-report', label: 'Stock Report', icon: '📦',
        description: 'Inventory value and stock sales performance',
        keywords: ['inventory', 'stock', 'goods'],
        screen: 'reports', navParams: { reportSection: 'statements', reportTab: 'inventory' },
    },
    {
        id: 'loans-debt', label: 'Loans & Debt', icon: '🏛️',
        description: 'Debt ratios, solvency, a borrowing-cost-vs-ROI calculator, buy-vs-finance equipment comparison, a growth affordability check, and a should-I-take-this-loan checker',
        keywords: ['loan', 'debt', 'interest', 'solvency', 'leverage', 'dscr', 'equipment', 'buy vs finance', 'runway', 'growth', 'hiring', 'expansion', 'afford', 'should i borrow', 'repayment', 'safe', 'high risk'],
        screen: 'loans',
    },
    {
        id: 'compare-loan-offers', label: 'Compare Two Loan Offers', icon: '⚖️',
        description: 'Puts a competing lender\'s rate, margin and every fee on one page -- the cheaper loan isn\'t always the one with the lower headline rate',
        keywords: ['compare loans', 'two offers', 'loan offer', 'arrangement fee', 'loan fee', 'which loan is cheaper', 'margin', 'headline rate'],
        screen: 'analysis', navParams: { tab: 'decide', decideFocusTool: 'compareLoanOffers' },
    },
    {
        id: 'cash-timeline', label: 'Cash Timeline (Forecast)', icon: '📈',
        description: 'Forward-looking cash forecast and runway',
        keywords: ['forecast', 'runway', 'projection'],
        // Cash Flow Outlook and Cash Safety were merged into one "Safety &
        // Reserve" tab on the Cash Flow screen (More menu) -- both search
        // entries now land there. 'cashflow' (the Statement of Cash Flows,
        // in Reports' statements section) remains the separate historical
        // statement.
        screen: 'cashflow', navParams: { tab: 'safety' },
    },
    {
        id: 'cash-safety', label: 'Cash Safety', icon: '🛡️',
        description: 'Reserve coverage and AR/AP aging -- how exposed cash is to overdue receivables or payables',
        keywords: ['reserve', 'aging', 'receivables', 'payables'],
        screen: 'cashflow', navParams: { tab: 'safety' },
    },
    {
        // The stress test itself moved to the Decide tab (see
        // CashFlowSafety.tsx's own comment); this screen now only links
        // onward to it. 'cash-safety' above used to also claim this tool
        // lived there -- stale the moment it moved, so split out with the
        // correct destination instead of leaving a search result one extra
        // tap short of the thing it promised.
        id: 'cash-stress-test', label: 'Cash Flow Stress Test', icon: '⚡',
        description: 'Model a cost spike or a delayed payment against your real cash position, with scenario comparison',
        keywords: ['stress test', 'shock', 'fuel', 'delay', 'shipping', 'scenario', 'compare', 'cost increase'],
        screen: 'analysis', navParams: { tab: 'decide', decideFocusTool: 'stressTest' },
    },
    {
        id: 'growth-scenarios', label: 'Growth Trends & Scenarios', icon: '🚀',
        description: 'Your actual revenue growth history, plus modeled growth paths and their impact on the business',
        keywords: ['budget', 'scenario', 'growth plan', 'growth trend', 'revenue growth', 'growth rate'],
        screen: 'reports', navParams: { reportSection: 'growth', reportTab: 'growth' },
    },
    {
        id: 'best-customers', label: 'Best Customers (Customer Profitability)', icon: '⭐',
        description: 'Which customers are most profitable, by revenue, profit and margin',
        keywords: ['customer profitability', 'top customers'],
        screen: 'reports', navParams: { reportSection: 'growth', reportTab: 'customers' },
    },
    {
        id: 'who-owes-me', label: 'Who Owes Me (Aging)', icon: '⏳',
        description: 'Overdue and upcoming invoices, grouped by how late they are',
        keywords: ['aging', 'overdue', 'receivables', 'ar'],
        screen: 'reports', navParams: { reportSection: 'customers', reportTab: 'aging' },
    },
    {
        id: 'tax-summary', label: 'Tax Summary', icon: '🧾',
        description: 'Tax charged to customers vs tax paid, and net position',
        keywords: ['tax', 'vat'],
        screen: 'reports', navParams: { reportSection: 'tax', reportTab: 'tax' },
    },
    {
        id: 'tax-filing-readiness', label: 'Tax Filing Readiness', icon: '🧾',
        description: 'Whether your records are clean enough to hand to an accountant — does not file returns itself',
        keywords: ['tax filing', 'file taxes', 'tax return', 'accountant', 'ready'],
        screen: 'reports', navParams: { reportSection: 'tax', reportTab: 'tax-filing' },
    },
    {
        id: 'scoreboard', label: 'Scoreboard', icon: '🏆',
        description: 'Business Health Score, this week\'s performance, cash reserve resilience, risk radar and goals — the main bottom-tab home for "how is my business doing"',
        keywords: ['score', 'scoreboard', 'health score', 'business health', 'dashboard'],
        screen: 'scoreboard',
    },
    {
        id: 'business-passport', label: 'Business Passport', icon: '🛂',
        description: 'A shareable financial identity document — export a PDF summary for lenders or investors. Reached from the Scoreboard\'s own "Export" link',
        keywords: ['position', 'strategy', 'passport', 'identity', 'clarity', 'export', 'pdf', 'share with lender'],
        screen: 'business-passport',
    },
    {
        id: 'credit-worthiness', label: 'Credit-Worthiness', icon: '💳',
        description: 'Payment history, credit utilization, cash flow health, Estimated Lending Capacity, and a Lender-Ready Summary export',
        keywords: ['credit score', 'creditworthiness', 'lender', 'bank', 'loan readiness', 'visibility score'],
        screen: 'credit-worthiness',
    },
    {
        id: 'customer-ledger', label: 'Customer Ledger', icon: '🧾',
        description: 'Everyone who owes you money right now — unpaid invoices and credit sales logged without one, merged into one per-customer view with a call action',
        keywords: ['customer debt', 'who owes me', 'credit sale', 'receivables', 'owing', 'debtors', 'ledger', 'collections'],
        screen: 'customer-ledger',
    },
    {
        id: 'locations', label: 'Locations', icon: '📍',
        description: 'Manage your business\'s stores/branches and tag transactions, invoices, and inventory by location -- the Business Health Score always combines all of them',
        keywords: ['location', 'branch', 'store', 'outlet', 'multi-store', 'multi-location', 'shop'],
        screen: 'locations',
    },
    {
        id: 'checkout', label: 'New Sale', icon: '🛒',
        description: 'Ring up a sale -- products or services, cash/bank/credit/deposit, with a digital receipt at the end',
        keywords: ['checkout', 'pos', 'point of sale', 'new sale', 'sell', 'cart', 'receipt', 'cashier'],
        screen: 'checkout',
    },
    {
        id: 'services', label: 'Services', icon: '✂️',
        description: 'Your service catalog -- what you offer and its price, ready to sell from Checkout',
        keywords: ['services', 'service catalog', 'pricing', 'offerings', 'pos'],
        screen: 'services',
    },
    {
        id: 'storefront-settings', label: 'Online Storefront', icon: '🛍️',
        description: 'Publish a public, no-login page where customers browse your catalog and place an order -- shareable link and QR code included',
        keywords: ['storefront', 'online store', 'ecommerce', 'online selling', 'public catalog', 'shop online', 'sell online', 'shareable link'],
        screen: 'storefront-settings',
    },
    {
        id: 'online-orders', label: 'Online Orders', icon: '📦',
        description: 'Incoming orders from your Online Storefront -- accept, decline, or mark fulfilled and record the sale',
        keywords: ['online orders', 'storefront orders', 'online sales', 'order inbox', 'fulfil order'],
        screen: 'online-orders',
    },
    {
        id: 'financing-marketplace', label: 'Financing Marketplace', icon: '🤝',
        description: 'Sample financing products matched against your business — fit score, why, and what to improve for each',
        keywords: ['financing', 'lenders', 'loan marketplace', 'asset financing', 'working capital', 'invoice financing', 'trade finance', 'fit score'],
        screen: 'financing-marketplace',
    },
    {
        id: 'financial-health', label: 'Income Verification (Mobile Money)', icon: '📱',
        description: 'Pulls income and account signals from mobile money data via phone number — requires the backend integration to be deployed',
        keywords: ['mobile money', 'pngme', 'phone', 'income verification', 'financial health'],
        screen: 'financial-health',
    },
    {
        id: 'mission-vision', label: 'Mission, Vision & Values', icon: '🧭',
        description: 'Set your destination, how you get there daily, and how your team behaves — shown on your Business Passport and weekly priorities',
        keywords: ['mission', 'vision', 'values', 'purpose', 'guideline', 'north star', 'culture'],
        screen: 'business-passport',
    },
    {
        id: 'financial-assessment', label: 'Financial Assessment', icon: '🔍',
        description: 'Diagnose the business\'s current financial issues',
        keywords: ['diagnose', 'health check'],
        screen: 'financial-assessment',
    },
    {
        id: 'action-tracker', label: 'Action Tracker', icon: '⚡',
        description: 'Prioritized tactics to improve the business',
        keywords: ['tactics', 'tasks', 'todo'],
        screen: 'action-tracker',
    },
    {
        id: 'goal-bridge', label: 'Goal Bridge', icon: '🌉',
        description: 'Connect today\'s numbers to your financial goals — open a goal\'s "View Plan" on the Goals screen',
        keywords: ['goals', 'targets'],
        screen: 'goals',
    },
    {
        id: 'import-bank-statement', label: 'Import Bank Statement', icon: '🏦',
        description: 'Upload a bank statement to auto-import transactions',
        keywords: ['import', 'bank statement', 'csv', 'upload'],
        screen: 'import-transactions',
    },
    {
        id: 'invoices', label: 'Invoices', icon: '📄',
        description: 'Create, send and track customer invoices',
        keywords: ['invoice', 'billing'],
        screen: 'invoices',
    },
    {
        id: 'margin-watch', label: 'Margin Watch', icon: '🛡️',
        description: 'Supplier cost pressure, FX purchase impact, discretionary cash, affordable stock, and which products convert to cash fastest',
        keywords: ['inflation', 'margin', 'supplier price', 'cost pressure', 'affordable inventory', 'runway', 'product profitability', 'cash efficiency', 'working capital', 'fx', 'exchange rate', 'dollar', 'naira', 'discretionary cash'],
        screen: 'margin-watch',
    },
    {
        id: 'business-resilience', label: 'Business Resilience', icon: '🧭',
        description: 'What rising costs and falling demand are doing to your sales and margins, a pricing/discount impact simulator, and what to check before applying for a loan',
        keywords: ['inflation', 'low sales', 'declining revenue', 'pricing simulator', 'discount impact', 'contribution margin', 'break-even', 'price increase', 'demand decline', 'before borrowing', 'economic conditions'],
        screen: 'business-resilience',
    },
    {
        id: 'internal-funding', label: 'Internal Funding & Financial Stability', icon: '🔓',
        description: 'How much the business could realistically fund itself before borrowing, plus the stability indicators that say whether using it would weaken the business',
        keywords: ['internal financing', 'financial stability', 'funding gap', 'should I borrow', 'reserve', 'working capital', 'cash runway', 'debt service coverage', 'inventory turnover', 'before borrowing'],
        screen: 'internal-funding',
    },
    {
        id: 'assets', label: 'Assets', icon: '🏗️',
        description: 'Equipment and property register, with depreciation',
        keywords: ['equipment', 'depreciation', 'property'],
        screen: 'assets',
    },
    {
        id: 'general-ledger', label: 'General Ledger', icon: '📒',
        description: 'Trial Balance and every journal entry posted from your records — double-entry bookkeeping for a professional bookkeeper',
        keywords: ['ledger', 'bookkeeping', 'bookkeeper', 'journal entry', 'trial balance', 'double entry', 'chart of accounts', 'debit', 'credit', 'accounting'],
        screen: 'general-ledger',
    },
    {
        id: 'production-cycles', label: 'Production Cycles', icon: '🔁',
        description: 'Cost and profit per unit (bird, loaf, batch) for a production run, built from your real recorded transactions',
        keywords: ['production', 'cost per unit', 'cost per bird', 'batch', 'cycle', 'break even', 'break-even', 'poultry', 'broiler', 'manufacturing cost', 'unit economics'],
        screen: 'production-cycles',
    },
    {
        id: 'bills', label: 'Vendor Bills', icon: '📥',
        description: 'Collect, review and record supplier invoices — with duplicate, threshold and cash-impact checks',
        keywords: ['bills', 'vendor', 'supplier invoice', 'accounts payable', 'ap', 'expense intake'],
        screen: 'bills',
    },
    {
        id: 'payroll', label: 'Payroll', icon: '👥',
        description: 'Staff, pay runs, payroll costs, and payroll provider status',
        keywords: ['staff', 'salary', 'wages', 'gusto', 'deel', 'provider'],
        screen: 'payroll',
    },
    {
        id: 'reconciliation', label: 'Reconciliation', icon: '✅',
        description: 'Match transactions against your bank statement',
        keywords: ['reconcile', 'bank match'],
        screen: 'reconciliation',
    },
    {
        id: 'tax-planning', label: 'Tax Planning', icon: '🧮',
        description: 'Plan ahead for upcoming tax obligations',
        keywords: ['tax plan'],
        screen: 'reports', navParams: { reportSection: 'tax', reportTab: 'tax-planning' },
    },
    {
        id: 'goals', label: 'Goals', icon: '🎯',
        description: 'Set and track financial goals',
        keywords: ['target', 'objective'],
        screen: 'goals',
    },
    {
        id: 'settings', label: 'Settings', icon: '⚙️',
        description: 'Business details, currency, and preferences',
        keywords: ['preferences', 'profile', 'currency'],
        screen: 'settings',
    },
    {
        id: 'security-center', label: 'Security Center', icon: '🔒',
        description: 'What is actually protecting your data right now — encryption, two-factor authentication, cloud backup, activity log, and lender data-sharing, all in one place, no jargon',
        keywords: ['security', 'privacy', 'safe', 'protection', 'encryption', '2fa', 'two-factor', 'trust', 'activity log', 'sign out everywhere'],
        screen: 'security-center',
    },
    {
        id: 'data-permission-centre', label: 'Data Permission Centre', icon: '🛡️',
        description: 'One honest list of everyone with an ongoing view of your business data — team members, lenders, and financing marketplace listings — with a working revoke button on each',
        keywords: ['data', 'privacy', 'permission', 'who can see', 'access', 'revoke', 'team members', 'lender share', 'trust'],
        screen: 'data-permission-centre',
    },
];

function matches(entry: FeatureEntry, q: string): boolean {
    if (entry.label.toLowerCase().includes(q)) return true;
    if (entry.description.toLowerCase().includes(q)) return true;
    return entry.keywords.some(k => k.toLowerCase().includes(q));
}

export function searchFeatures(query: string, limit: number = 6): FeatureEntry[] {
    const q = query.toLowerCase().trim();
    if (q.length < 2) return [];
    return FEATURE_INDEX.filter(entry => matches(entry, q)).slice(0, limit);
}
