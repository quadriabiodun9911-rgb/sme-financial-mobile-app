/**
 * Margin Watch -- one screen for the inflation/cost-pressure and FX
 * questions that don't already have a home elsewhere in the app:
 *
 * 0. Hidden Growth Risk (hiddenGrowthRisk.ts) -- a leading banner, not a
 *    card: is revenue growing while several of inventory cost, expenses,
 *    margin and cash burn are quietly weakening underneath it. The one
 *    place several existing individual diagnoses get checked together.
 * 1. Supplier Price Pressure (supplierPricePressure.ts) -- which items'
 *    real purchase cost is outrunning the price charged for them, shown
 *    as margin at old cost vs. margin at today's replacement cost.
 * 2. Affordable Stock Level (affordableInventory.ts) -- how much new
 *    inventory the current cash position can actually absorb without
 *    pushing runway below the app's own safe-runway benchmark.
 * 3. Discretionary Cash (discretionaryCash.ts) -- the cash balance, plus
 *    what customers already owe that isn't seriously overdue, minus
 *    what's already spoken for (near-term operating burn, scheduled loan
 *    repayments, vendor bills awaiting review, and any planned purchase
 *    entered in the FX calculator below), so "how much is actually free
 *    to spend" replaces just watching the raw balance.
 * 4. FX Purchase Impact (fxPurchaseImpact.ts) -- what one upcoming
 *    foreign-currency purchase costs across a few rate scenarios, and
 *    what paying it today would do to runway -- deliberately narrower
 *    than MacroShield's whole-business inflation/FX shock, for the
 *    concrete "I need $X, what if the rate moves" question an owner
 *    staring at one import actually has. Below it, FX Hedges lets the
 *    owner log a rate already locked in elsewhere (their bank's forward
 *    contract) so a selected hedge's cost shows next to the unhedged
 *    scenario spread -- Quad360 never executes FX trades itself.
 * 4b. Tariff / Import Duty Impact (tariffImpact.ts) -- the same
 *    single-shipment scenario modeling as FX Purchase Impact, but for
 *    import duty: what one shipment costs landed if the duty rate rises,
 *    and whether it can still be sold at a profit at the sale price
 *    entered.
 * 5. Product Cash Contribution (productCashContribution.ts) -- which
 *    products convert to real cash fastest vs which ones just tie
 *    working capital up in stock.
 *
 * Each already has a partial answer elsewhere (margin-compression
 * diagnosis on Insights, MacroShield's inflation/FX shock simulator,
 * CustomerProfitability's customer-side view) -- this screen is
 * deliberately the one place that keeps the SUPPLY-SIDE, ITEM-LEVEL view
 * together, so "is inflation quietly costing me money, and where" has a
 * single, findable answer instead of being scattered across screens.
 */
import React, { useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, StyleSheet, TouchableOpacity, TextInput } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { t } from '../utils/i18n';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon from '../components/ui/Icon';
import { detectSupplierPricePressure } from '../utils/supplierPricePressure';
import { computeAffordableInventoryLevel } from '../utils/affordableInventory';
import { computeSupplierCreditOfferAssessment } from '../utils/supplierCreditOffer';
import { computeProductCashContribution, ProductCashContribution } from '../utils/productCashContribution';
import { computeDiscretionaryCash } from '../utils/discretionaryCash';
import { computeFxPurchaseImpact } from '../utils/fxPurchaseImpact';
import { computeTariffImpact } from '../utils/tariffImpact';
import { computeHiddenGrowthRisk } from '../utils/hiddenGrowthRisk';
import { computeCashRunway } from '../utils/cashRunway';
import { loanMonthlyPayment, latestTransactionDate, formatCurrency } from '../utils/finance';
import { localDateStr } from '../utils/localDate';
import { FOREIGN_CURRENCY_CODES } from '../utils/foreignCurrency';
import { FxHedge } from '../types';
import StockInvestmentPlanner from '../components/StockInvestmentPlanner';

function fmt(currency: string, value: number): string {
    const sign = value < 0 ? '-' : '';
    const abs = Math.abs(value);
    if (abs >= 1_000_000) return `${sign}${currency}${(abs / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `${sign}${currency}${(abs / 1_000).toFixed(1)}K`;
    return `${sign}${formatCurrency(abs, currency)}`;
}

function SectionCard({ icon, title, subtitle, children }: { icon: string; title: string; subtitle: string; children: React.ReactNode }) {
    return (
        <View style={s.card}>
            <View style={s.cardHead}>
                <View style={s.cardIconWrap}><Icon name={icon as any} size={16} color={Colors.primary} /></View>
                <View style={{ flex: 1 }}>
                    <Text style={s.cardTitle}>{title}</Text>
                    <Text style={s.cardSubtitle}>{subtitle}</Text>
                </View>
            </View>
            {children}
        </View>
    );
}

export default function MarginWatchScreen() {
    const { inventory, transactions, finance, settings, updateSettings, loans, bills, invoices, cashPockets, language } = useApp() as ReturnType<typeof useApp>;
    const cur = settings.currency || '';
    const [sortBy, setSortBy] = useState<'efficiency' | 'revenue' | 'tiedUp' | 'profit'>('efficiency');
    const [fxAmount, setFxAmount] = useState('');
    const [fxRate, setFxRate] = useState('');
    const [selectedHedgeId, setSelectedHedgeId] = useState<string | null>(null);
    const [offerAmount, setOfferAmount] = useState('');
    const [offerDueDays, setOfferDueDays] = useState('');
    const [offerItemId, setOfferItemId] = useState<string | null>(null);

    // FX Hedge form (add a new locked-in rate record)
    const [hedgeLabel, setHedgeLabel] = useState('');
    const [hedgeCurrency, setHedgeCurrency] = useState(FOREIGN_CURRENCY_CODES[0]);
    const [hedgeAmount, setHedgeAmount] = useState('');
    const [hedgeRateInput, setHedgeRateInput] = useState('');
    const [hedgeMaturity, setHedgeMaturity] = useState('');
    const [showHedgeForm, setShowHedgeForm] = useState(false);

    // Tariff / Import Duty Impact calculator
    const [tariffCost, setTariffCost] = useState('');
    const [tariffRate, setTariffRate] = useState('');
    const [tariffSalePrice, setTariffSalePrice] = useState('');

    const pressureFlags = useMemo(() => detectSupplierPricePressure(inventory), [inventory]);

    const hiddenRisk = useMemo(
        () => computeHiddenGrowthRisk(transactions, inventory, finance.cashBalance),
        [transactions, inventory, finance.cashBalance]
    );

    const affordable = useMemo(
        () => computeAffordableInventoryLevel(transactions, finance.cashBalance, inventory),
        [transactions, finance.cashBalance, inventory]
    );

    const offerAmountNum = parseFloat(offerAmount) || 0;
    const offerDueDaysNum = parseFloat(offerDueDays) || 0;
    const creditOfferAssessment = useMemo(
        () => (offerAmountNum > 0 && offerDueDaysNum > 0)
            ? computeSupplierCreditOfferAssessment(
                { amount: offerAmountNum, dueInDays: offerDueDaysNum, itemId: offerItemId ?? undefined },
                transactions,
                finance.cashBalance,
                inventory,
            )
            : null,
        [offerAmountNum, offerDueDaysNum, offerItemId, transactions, finance.cashBalance, inventory]
    );

    const fxHedges = settings.fxHedges ?? [];
    const activeFxHedges = useMemo(() => fxHedges.filter(h => !h.settled), [fxHedges]);
    const selectedHedge = useMemo(() => activeFxHedges.find(h => h.id === selectedHedgeId) ?? null, [activeFxHedges, selectedHedgeId]);

    const fxAmountNum = parseFloat(fxAmount) || 0;
    const fxRateNum = parseFloat(fxRate) || 0;
    const fxImpact = useMemo(
        () => (fxAmountNum > 0 && fxRateNum > 0)
            ? computeFxPurchaseImpact(fxAmountNum, fxRateNum, {
                transactions, cashBalance: finance.cashBalance,
                hedgeRate: selectedHedge?.lockedRate,
            })
            : null,
        [fxAmountNum, fxRateNum, transactions, finance.cashBalance, selectedHedge]
    );

    const tariffCostNum = parseFloat(tariffCost) || 0;
    const tariffRateNum = parseFloat(tariffRate) || 0;
    const tariffSalePriceNum = parseFloat(tariffSalePrice) || 0;
    const tariffImpact = useMemo(
        () => (tariffCostNum > 0 && tariffRateNum >= 0)
            ? computeTariffImpact(tariffCostNum, tariffRateNum, {
                salePrice: tariffSalePriceNum > 0 ? tariffSalePriceNum : null,
                transactions, cashBalance: finance.cashBalance,
            })
            : null,
        [tariffCostNum, tariffRateNum, tariffSalePriceNum, transactions, finance.cashBalance]
    );

    // A purchase actively being sized in the FX calculator above counts as
    // a planned commitment here too -- the two cards are answering related
    // questions about the same real, specific spend, not independent ones.
    // Same reserve target the low-cash alert (alertEngine.ts) already
    // compares current cash against -- netting it here too so "safe to
    // spend" doesn't show a number that would immediately eat into the
    // business's own rainy-day target.
    const emergencyBufferTarget = parseFloat(settings?.minReserve || '') || 0;
    // Cash sitting in a pocket is still real, spendable cash -- same
    // inclusion Dashboard's own Safe to Spend figure uses (totalCash
    // there), so tapping through from the Dashboard headline to this
    // breakdown never lands on a different cash basis/total.
    const pocketsTotal = useMemo(() => (cashPockets ?? []).reduce((s, p) => s + p.amount, 0), [cashPockets]);

    const discretionary = useMemo(
        () => computeDiscretionaryCash(transactions, finance.cashBalance + pocketsTotal, loans, bills, invoices, fxImpact?.baseCost ?? 0, new Date(), emergencyBufferTarget),
        [transactions, finance.cashBalance, pocketsTotal, loans, bills, invoices, fxImpact, emergencyBufferTarget]
    );

    const productRows = useMemo(() => {
        const rows = computeProductCashContribution(inventory, transactions);
        const sorted = [...rows].sort((a, b) => {
            if (sortBy === 'revenue') return b.revenue - a.revenue;
            if (sortBy === 'tiedUp') return b.cashTiedUp - a.cashTiedUp;
            if (sortBy === 'profit') return b.grossProfit - a.grossProfit;
            // 'efficiency' -- items with no cash tied up (null efficiency) sort last, not first.
            // Comparing two nulls as -Infinity - -Infinity would be NaN, an
            // invalid comparator result that leaves their relative order
            // undefined/engine-dependent instead of a stable "sort last".
            if (a.cashEfficiency == null && b.cashEfficiency == null) return 0;
            if (a.cashEfficiency == null) return 1;
            if (b.cashEfficiency == null) return -1;
            return b.cashEfficiency - a.cashEfficiency;
        });
        return sorted.slice(0, 8);
    }, [inventory, transactions, sortBy]);

    // "Sells well but thin margin" -- a fast seller isn't automatically a
    // profitable one. Flagged against this business's own average revenue
    // per item (not a fixed naira cutoff) so it scales to the business,
    // the same relative threshold ProductPerformance.tsx's category-level
    // version of this insight uses.
    const thinMarginHighRevenue = useMemo(() => {
        const rows = computeProductCashContribution(inventory, transactions);
        if (rows.length === 0) return [];
        const avgRevenue = rows.reduce((s, p) => s + p.revenue, 0) / rows.length;
        return rows
            .filter(p => p.marginPct < 20 && p.revenue > avgRevenue)
            .sort((a, b) => b.revenue - a.revenue)
            .slice(0, 3);
    }, [inventory, transactions]);

    // Same trailing-30-day burn/profit clock LoansAndDebt.tsx uses for its
    // own Loan Affordability Checker -- one canonical source for "how much
    // does this business make/spend a month" so the Stock Investment
    // Planner below never disagrees with Loans & Debt about it.
    const { dailyBurn } = computeCashRunway(transactions, finance.cashBalance, latestTransactionDate(transactions) ?? new Date());
    const monthlyBurn = dailyBurn * 30;
    const last30 = new Date();
    last30.setDate(last30.getDate() - 30);
    const income30 = transactions
        .filter(tx => tx.type === 'income' && tx.status === 'paid' && tx.date >= localDateStr(last30) && tx.date <= localDateStr())
        .reduce((s, tx) => s + (tx.amount ?? 0), 0);
    const monthlyProfit = income30 - monthlyBurn;
    const existingMonthlyDebtService = (loans ?? [])
        .filter(l => l.status === 'active')
        .reduce((s, l) => s + loanMonthlyPayment(l.principal, l.interestRate, l.termMonths), 0);

    const addHedge = () => {
        const amountForeign = parseFloat(hedgeAmount) || 0;
        const lockedRate = parseFloat(hedgeRateInput) || 0;
        if (!hedgeLabel.trim() || amountForeign <= 0 || lockedRate <= 0 || !hedgeMaturity) return;
        const newHedge: FxHedge = {
            id: `hedge-${Date.now()}`,
            label: hedgeLabel.trim(),
            currencyCode: hedgeCurrency,
            amountForeign,
            lockedRate,
            maturityDate: hedgeMaturity,
            createdAt: new Date().toISOString(),
        };
        updateSettings({ fxHedges: [...fxHedges, newHedge] });
        setHedgeLabel(''); setHedgeAmount(''); setHedgeRateInput(''); setHedgeMaturity('');
        setShowHedgeForm(false);
    };

    const deleteHedge = (id: string) => {
        updateSettings({ fxHedges: fxHedges.filter(h => h.id !== id) });
        if (selectedHedgeId === id) setSelectedHedgeId(null);
    };

    const toggleHedgeSettled = (id: string) => {
        updateSettings({ fxHedges: fxHedges.map(h => h.id === id ? { ...h, settled: !h.settled } : h) });
    };

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={{ paddingBottom: 48 }}>
                <View style={s.pad}>
                    <Text style={s.title}>{t(language, 'navMarginWatch')}</Text>
                    <Text style={s.subtitle}>
                        Where rising costs are quietly eating into your business, and how much room you actually have to respond.
                    </Text>

                    {hiddenRisk.available && hiddenRisk.flagged && (
                        <View style={s.riskBanner}>
                            <Icon name="alert-triangle" size={18} color="#92400E" />
                            <View style={{ flex: 1 }}>
                                <Text style={s.riskBannerTitle}>{t(language, 'marginWatchHiddenRiskTitle')}</Text>
                                <Text style={s.riskBannerText}>{hiddenRisk.headline}</Text>
                                <Text style={s.riskBannerDetail}>
                                    Revenue is up {hiddenRisk.revenueGrowthPct!.toFixed(0)}%, but {hiddenRisk.flaggedSignals.map(sig =>
                                        sig === 'inventoryCost' ? 'inventory cost is outrunning it' :
                                        sig === 'expenses' ? 'expenses are outrunning it' :
                                        sig === 'margin' ? 'margin is compressing' : 'the burn rate is climbing'
                                    ).join(', ')}.
                                </Text>
                            </View>
                        </View>
                    )}

                    {/* 1. Supplier Price Pressure */}
                    <SectionCard
                        icon="trending-up"
                        title={t(language, 'marginWatchSupplierPressureTitle')}
                        subtitle={t(language, 'marginWatchSupplierPressureSubtitle')}
                    >
                        {pressureFlags.length === 0 ? (
                            <View style={s.emptyBox}>
                                <Icon name="check-circle" size={18} color={Colors.income} />
                                <Text style={s.emptyText}>
                                    No item's cost is currently outrunning its price by a meaningful margin. This needs at least two recorded purchase lots per item to say anything — restock through Inventory's Stock In to build that history.
                                </Text>
                            </View>
                        ) : (
                            pressureFlags.slice(0, 6).map(f => (
                                <View key={f.itemId} style={s.flagRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.flagItemName}>{f.itemName}</Text>
                                        <Text style={s.flagSupplier}>{f.supplier}</Text>
                                    </View>
                                    <View style={{ alignItems: 'flex-end' }}>
                                        <Text style={s.flagGap}>{f.marginAtOldCostPct.toFixed(0)}% → {f.marginAtReplacementCostPct.toFixed(0)}% margin</Text>
                                        <Text style={s.flagDetail}>
                                            cost +{f.costGrowthPct.toFixed(0)}% · price +{f.priceGrowthPct.toFixed(0)}%
                                        </Text>
                                    </View>
                                </View>
                            ))
                        )}
                        {pressureFlags.length > 0 && (
                            <Text style={s.footnote}>
                                Margin shown is at the item's earliest recorded cost vs. today's replacement cost, both against the same selling price basis — the gap is what's silently happening to your margin even if you haven't touched your price.
                            </Text>
                        )}
                    </SectionCard>

                    {/* 2. Affordable Stock Level */}
                    <SectionCard
                        icon="shield"
                        title={t(language, 'marginWatchAffordableStockTitle')}
                        subtitle={t(language, 'marginWatchAffordableStockSubtitle')}
                    >
                        {affordable.alreadyTightRunway ? (
                            <View style={s.warnBox}>
                                <Icon name="alert-triangle" size={16} color={Colors.warning} />
                                <Text style={s.warnText}>
                                    Runway is already {Number.isFinite(affordable.currentRunwayDays) ? `${affordable.currentRunwayDays} days` : 'unavailable'} — under the {affordable.safeRunwayDays}-day safe line. Any new stock purchase right now would stretch it further, not just spend cash.
                                </Text>
                            </View>
                        ) : (
                            <View style={s.affordRow}>
                                <View style={s.affordFigure}>
                                    <Text style={s.affordValue}>{fmt(cur, affordable.maxAffordableSpend)}</Text>
                                    <Text style={s.affordLabel}>{t(language, 'marginWatchAffordLabelPrefix')} {affordable.safeRunwayDays}+ {t(language, 'marginWatchAffordLabelSuffix')}</Text>
                                </View>
                            </View>
                        )}
                        <View style={s.affordMetaRow}>
                            <View style={s.affordMetaItem}>
                                <Text style={s.affordMetaValue}>{Number.isFinite(affordable.currentRunwayDays) ? `${affordable.currentRunwayDays}d` : '∞'}</Text>
                                <Text style={s.affordMetaLabel}>{t(language, 'marginWatchCurrentRunwayLabel')}</Text>
                            </View>
                            <View style={s.affordMetaItem}>
                                <Text style={s.affordMetaValue}>{fmt(cur, affordable.currentInventoryValue)}</Text>
                                <Text style={s.affordMetaLabel}>{t(language, 'marginWatchStockOnHandLabel')}</Text>
                            </View>
                            <View style={s.affordMetaItem}>
                                <Text style={[s.affordMetaValue, affordable.slowMovingValue > 0 && { color: Colors.warning }]}>{fmt(cur, affordable.slowMovingValue)}</Text>
                                <Text style={s.affordMetaLabel}>{t(language, 'marginWatchTrappedSlowStockLabel')}</Text>
                            </View>
                        </View>
                    </SectionCard>

                    {/* 2b. Supplier Credit Offer */}
                    <SectionCard
                        icon="truck"
                        title={t(language, 'marginWatchSupplierCreditOfferTitle')}
                        subtitle={t(language, 'marginWatchSupplierCreditOfferSubtitle')}
                    >
                        <View style={s.fxInputRow}>
                            <View style={{ flex: 1 }}>
                                <Text style={s.fieldLabel}>{t(language, 'marginWatchOfferAmountLabel')}</Text>
                                <TextInput style={s.input} value={offerAmount} onChangeText={setOfferAmount} keyboardType="numeric" placeholder="e.g. 500000" placeholderTextColor={Colors.textMuted} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={s.fieldLabel}>{t(language, 'marginWatchDaysToPayLabel')}</Text>
                                <TextInput style={s.input} value={offerDueDays} onChangeText={setOfferDueDays} keyboardType="numeric" placeholder="e.g. 30" placeholderTextColor={Colors.textMuted} />
                            </View>
                        </View>

                        {inventory.length > 0 && (
                            <>
                                <Text style={s.fieldLabel}>{t(language, 'marginWatchWhichItemLabel')}</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: Spacing.sm }}>
                                    <View style={s.sortRow}>
                                        <TouchableOpacity onPress={() => setOfferItemId(null)} style={[s.sortChip, offerItemId === null && s.sortChipActive]}>
                                            <Text style={[s.sortChipText, offerItemId === null && s.sortChipTextActive]}>{t(language, 'marginWatchNotSureNewItemChip')}</Text>
                                        </TouchableOpacity>
                                        {inventory.map(i => (
                                            <TouchableOpacity key={i.id} onPress={() => setOfferItemId(i.id)} style={[s.sortChip, offerItemId === i.id && s.sortChipActive]}>
                                                <Text style={[s.sortChipText, offerItemId === i.id && s.sortChipTextActive]}>{i.name}</Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                </ScrollView>
                            </>
                        )}

                        {!creditOfferAssessment ? (
                            <View style={s.emptyBox}>
                                <Icon name="truck" size={18} color={Colors.textMuted} />
                                <Text style={s.emptyText}>Enter the offer amount and how many days you'd have to pay to see whether taking it is safe.</Text>
                            </View>
                        ) : (
                            <>
                                <View style={[
                                    creditOfferAssessment.verdict === 'safe' ? s.verdictBoxSafe
                                        : creditOfferAssessment.verdict === 'tight' ? s.verdictBoxTight
                                        : s.verdictBoxRisky,
                                ]}>
                                    <Icon
                                        name={creditOfferAssessment.verdict === 'safe' ? 'check-circle' : creditOfferAssessment.verdict === 'tight' ? 'alert-triangle' : 'x-circle'}
                                        size={18}
                                        color={creditOfferAssessment.verdict === 'safe' ? Colors.income : creditOfferAssessment.verdict === 'tight' ? Colors.warning : Colors.danger}
                                    />
                                    <Text style={[
                                        s.verdictText,
                                        { color: creditOfferAssessment.verdict === 'safe' ? Colors.income : creditOfferAssessment.verdict === 'tight' ? '#92400E' : Colors.danger },
                                    ]}>
                                        {creditOfferAssessment.verdict === 'safe' ? t(language, 'marginWatchVerdictSafe') : creditOfferAssessment.verdict === 'tight' ? t(language, 'marginWatchVerdictTight') : t(language, 'marginWatchVerdictRisky')}
                                    </Text>
                                </View>
                                {creditOfferAssessment.reasons.map((r, idx) => (
                                    <Text key={idx} style={s.footnote}>{r}</Text>
                                ))}
                            </>
                        )}
                    </SectionCard>

                    {/* 3. Discretionary Cash */}
                    <SectionCard
                        icon="unlock"
                        title={t(language, 'marginWatchDiscretionaryCashTitle')}
                        subtitle={t(language, 'marginWatchDiscretionaryCashSubtitle')}
                    >
                        <View style={s.affordRow}>
                            <View style={s.affordFigure}>
                                <Text style={[s.affordValue, discretionary.discretionaryCash <= 0 && { color: Colors.danger }]}>
                                    {fmt(cur, discretionary.discretionaryCash)}
                                </Text>
                                <Text style={s.affordLabel}>{t(language, 'marginWatchDiscretionaryAffordLabelPrefix')} {fmt(cur, discretionary.cashBalance)} {t(language, 'marginWatchDiscretionaryAffordLabelSuffix')}</Text>
                            </View>
                        </View>
                        {discretionary.discretionaryCash <= 0 && (
                            <View style={s.warnBox}>
                                <Icon name="alert-triangle" size={16} color={Colors.warning} />
                                <Text style={s.warnText}>
                                    Everything in the account is already committed to near-term costs, loan repayments and bills awaiting your review — there's nothing free to spend right now.
                                </Text>
                            </View>
                        )}
                        <View style={s.commitList}>
                            {discretionary.expectedNearTermReceivables > 0 && (
                                <View style={s.commitRow}>
                                    <Text style={s.commitLabel}>{t(language, 'marginWatchCommitReceivables')}</Text>
                                    <Text style={[s.commitValue, { color: Colors.income }]}>{fmt(cur, discretionary.expectedNearTermReceivables)}</Text>
                                </View>
                            )}
                            <View style={s.commitRow}>
                                <Text style={s.commitLabel}>{t(language, 'marginWatchCommitOperatingCosts')}</Text>
                                <Text style={s.commitValue}>{fmt(cur, discretionary.operatingCommitment)}</Text>
                            </View>
                            <View style={s.commitRow}>
                                <Text style={s.commitLabel}>{t(language, 'marginWatchCommitLoanRepayments')}</Text>
                                <Text style={s.commitValue}>{fmt(cur, discretionary.debtServiceCommitment)}</Text>
                            </View>
                            <View style={s.commitRow}>
                                <Text style={s.commitLabel}>{t(language, 'marginWatchCommitVendorBills')}</Text>
                                <Text style={s.commitValue}>{fmt(cur, discretionary.pendingBillsCommitment)}</Text>
                            </View>
                            {discretionary.plannedPurchasesCommitment > 0 && (
                                <View style={s.commitRow}>
                                    <Text style={s.commitLabel}>{t(language, 'marginWatchCommitPlannedPurchase')}</Text>
                                    <Text style={s.commitValue}>{fmt(cur, discretionary.plannedPurchasesCommitment)}</Text>
                                </View>
                            )}
                            {discretionary.emergencyBufferCommitment > 0 && (
                                <View style={s.commitRow}>
                                    <Text style={s.commitLabel}>{t(language, 'marginWatchCommitEmergencyBuffer')}</Text>
                                    <Text style={s.commitValue}>{fmt(cur, discretionary.emergencyBufferCommitment)}</Text>
                                </View>
                            )}
                        </View>
                        {discretionary.emergencyBufferCommitment === 0 && (
                            <Text style={s.footnote}>
                                No reserve target set yet — set one in Settings to have it counted as spoken-for here too, not just spendable cash.
                            </Text>
                        )}
                    </SectionCard>

                    {/* 4. FX Purchase Impact */}
                    <SectionCard
                        icon="repeat"
                        title={t(language, 'marginWatchFxPurchaseImpactTitle')}
                        subtitle={t(language, 'marginWatchFxPurchaseImpactSubtitle')}
                    >
                        <View style={s.fxInputRow}>
                            <View style={{ flex: 1 }}>
                                <Text style={s.fieldLabel}>{t(language, 'marginWatchPurchaseAmountForeignLabel')}</Text>
                                <TextInput style={s.input} value={fxAmount} onChangeText={setFxAmount} keyboardType="numeric" placeholder="e.g. 10000" placeholderTextColor={Colors.textMuted} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={s.fieldLabel}>{t(language, 'marginWatchCurrentRateLabelPrefix')} {cur})</Text>
                                <TextInput style={s.input} value={fxRate} onChangeText={setFxRate} keyboardType="numeric" placeholder="e.g. 1330" placeholderTextColor={Colors.textMuted} />
                            </View>
                        </View>

                        {activeFxHedges.length > 0 && (
                            <>
                                <Text style={s.fieldLabel}>{t(language, 'marginWatchCompareHedgeLabel')}</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: Spacing.sm }}>
                                    <View style={s.sortRow}>
                                        <TouchableOpacity onPress={() => setSelectedHedgeId(null)} style={[s.sortChip, selectedHedgeId === null && s.sortChipActive]}>
                                            <Text style={[s.sortChipText, selectedHedgeId === null && s.sortChipTextActive]}>{t(language, 'marginWatchNoHedgeChip')}</Text>
                                        </TouchableOpacity>
                                        {activeFxHedges.map(h => (
                                            <TouchableOpacity key={h.id} onPress={() => setSelectedHedgeId(h.id)} style={[s.sortChip, selectedHedgeId === h.id && s.sortChipActive]}>
                                                <Text style={[s.sortChipText, selectedHedgeId === h.id && s.sortChipTextActive]}>{h.label} ({h.currencyCode} @ {h.lockedRate})</Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                </ScrollView>
                            </>
                        )}

                        {!fxImpact ? (
                            <View style={s.emptyBox}>
                                <Icon name="repeat" size={18} color={Colors.textMuted} />
                                <Text style={s.emptyText}>Enter an amount and your current rate to see what this purchase costs if the rate moves before you pay.</Text>
                            </View>
                        ) : (
                            <>
                                {fxImpact.hedgedCost != null && (
                                    <View style={s.hedgeCompareRow}>
                                        <Icon name="lock" size={14} color={Colors.primary} />
                                        <Text style={s.hedgeCompareText}>
                                            Locked at {selectedHedge?.lockedRate}: {fmt(cur, fxImpact.hedgedCost)} — {fxImpact.hedgedCost < fxImpact.baseCost ? `${fmt(cur, fxImpact.baseCost - fxImpact.hedgedCost)} cheaper` : `${fmt(cur, fxImpact.hedgedCost - fxImpact.baseCost)} more`} than today's rate
                                        </Text>
                                    </View>
                                )}
                                {fxImpact.scenarios.map(sc => (
                                    <View key={sc.ratePct} style={s.fxScenarioRow}>
                                        <View style={{ flex: 1 }}>
                                            <Text style={s.fxScenarioLabel}>
                                                {sc.ratePct === 0 ? t(language, 'marginWatchAtCurrentRateLabel') : `${sc.ratePct > 0 ? '+' : ''}${sc.ratePct}% (${fmt(cur, sc.rate)})`}
                                            </Text>
                                            {sc.runwayDaysAfter != null && (
                                                <Text style={s.fxScenarioDetail}>
                                                    {t(language, 'marginWatchRunwayAfterLabel')} {Number.isFinite(sc.runwayDaysAfter) ? `${sc.runwayDaysAfter}d` : '∞'}
                                                </Text>
                                            )}
                                        </View>
                                        <View style={{ alignItems: 'flex-end' }}>
                                            <Text style={s.fxScenarioCost}>{fmt(cur, sc.totalCost)}</Text>
                                            {sc.deltaVsBase !== 0 && (
                                                <Text style={[s.fxScenarioDelta, sc.deltaVsBase > 0 && { color: Colors.danger }]}>
                                                    {sc.deltaVsBase > 0 ? '+' : ''}{fmt(cur, sc.deltaVsBase)}
                                                </Text>
                                            )}
                                        </View>
                                    </View>
                                ))}
                            </>
                        )}
                    </SectionCard>

                    {/* 4a. FX Hedges */}
                    <SectionCard
                        icon="lock"
                        title={t(language, 'marginWatchFxHedgesTitle')}
                        subtitle={t(language, 'marginWatchFxHedgesSubtitle')}
                    >
                        {fxHedges.length === 0 && !showHedgeForm ? (
                            <View style={s.emptyBox}>
                                <Icon name="lock" size={18} color={Colors.textMuted} />
                                <Text style={s.emptyText}>No hedges logged yet. If your bank has already guaranteed a rate for an upcoming purchase, log it here so you can compare it against the market rate above.</Text>
                            </View>
                        ) : (
                            fxHedges.map(h => (
                                <View key={h.id} style={s.hedgeRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={[s.flagItemName, h.settled && { color: Colors.textMuted, textDecorationLine: 'line-through' }]}>{h.label}</Text>
                                        <Text style={s.flagSupplier}>
                                            {h.currencyCode} {h.amountForeign.toLocaleString()} @ {h.lockedRate} · matures {h.maturityDate}
                                        </Text>
                                    </View>
                                    <TouchableOpacity onPress={() => toggleHedgeSettled(h.id)} style={s.hedgeActionBtn}>
                                        <Text style={s.hedgeActionText}>{h.settled ? t(language, 'marginWatchReopenBtn') : t(language, 'marginWatchSettleBtn')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity onPress={() => deleteHedge(h.id)} style={s.hedgeActionBtn}>
                                        <Icon name="trash-2" size={14} color={Colors.danger} />
                                    </TouchableOpacity>
                                </View>
                            ))
                        )}

                        {!showHedgeForm ? (
                            <TouchableOpacity style={s.addHedgeBtn} onPress={() => setShowHedgeForm(true)}>
                                <Icon name="plus" size={14} color={Colors.primary} />
                                <Text style={s.addHedgeBtnText}>{t(language, 'marginWatchLogHedgeBtn')}</Text>
                            </TouchableOpacity>
                        ) : (
                            <View style={{ marginTop: Spacing.sm }}>
                                <Text style={s.fieldLabel}>{t(language, 'marginWatchHedgeLabelField')}</Text>
                                <TextInput style={[s.input, { marginBottom: Spacing.sm }]} value={hedgeLabel} onChangeText={setHedgeLabel} placeholder="e.g. Q1 fabric import" placeholderTextColor={Colors.textMuted} />

                                <Text style={s.fieldLabel}>{t(language, 'currency')}</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: Spacing.sm }}>
                                    <View style={s.sortRow}>
                                        {FOREIGN_CURRENCY_CODES.map(code => (
                                            <TouchableOpacity key={code} onPress={() => setHedgeCurrency(code)} style={[s.sortChip, hedgeCurrency === code && s.sortChipActive]}>
                                                <Text style={[s.sortChipText, hedgeCurrency === code && s.sortChipTextActive]}>{code}</Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                </ScrollView>

                                <View style={s.fxInputRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.fieldLabel}>{t(language, 'amountLabel')} ({hedgeCurrency})</Text>
                                        <TextInput style={s.input} value={hedgeAmount} onChangeText={setHedgeAmount} keyboardType="numeric" placeholder="e.g. 10000" placeholderTextColor={Colors.textMuted} />
                                    </View>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.fieldLabel}>{t(language, 'marginWatchLockedRateLabelPrefix')}{hedgeCurrency} = ? {cur})</Text>
                                        <TextInput style={s.input} value={hedgeRateInput} onChangeText={setHedgeRateInput} keyboardType="numeric" placeholder="e.g. 1250" placeholderTextColor={Colors.textMuted} />
                                    </View>
                                </View>
                                <View style={{ marginTop: Spacing.sm }}>
                                    <Text style={s.fieldLabel}>{t(language, 'marginWatchMaturityDateLabel')}</Text>
                                    <TextInput style={s.input} value={hedgeMaturity} onChangeText={setHedgeMaturity} placeholder="e.g. 2026-12-31" placeholderTextColor={Colors.textMuted} />
                                </View>
                                <View style={{ flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.md }}>
                                    <TouchableOpacity style={s.hedgeCancelBtn} onPress={() => setShowHedgeForm(false)}>
                                        <Text style={s.hedgeCancelText}>{t(language, 'cancel')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={s.hedgeSaveBtn} onPress={addHedge}>
                                        <Text style={s.hedgeSaveText}>{t(language, 'marginWatchSaveHedgeBtn')}</Text>
                                    </TouchableOpacity>
                                </View>
                            </View>
                        )}
                    </SectionCard>

                    {/* 4b. Tariff / Import Duty Impact */}
                    <SectionCard
                        icon="flag"
                        title={t(language, 'marginWatchTariffImpactTitle')}
                        subtitle={t(language, 'marginWatchTariffImpactSubtitle')}
                    >
                        <View style={s.fxInputRow}>
                            <View style={{ flex: 1 }}>
                                <Text style={s.fieldLabel}>{t(language, 'marginWatchPreDutyCostLabelPrefix')}{cur})</Text>
                                <TextInput style={s.input} value={tariffCost} onChangeText={setTariffCost} keyboardType="numeric" placeholder="e.g. 1000000" placeholderTextColor={Colors.textMuted} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={s.fieldLabel}>{t(language, 'marginWatchCurrentDutyRateLabel')}</Text>
                                <TextInput style={s.input} value={tariffRate} onChangeText={setTariffRate} keyboardType="numeric" placeholder="e.g. 10" placeholderTextColor={Colors.textMuted} />
                            </View>
                        </View>
                        <View style={{ marginTop: Spacing.sm }}>
                            <Text style={s.fieldLabel}>{t(language, 'marginWatchExpectedSalePriceLabelPrefix')}{cur}{t(language, 'marginWatchExpectedSalePriceLabelSuffix')}</Text>
                            <TextInput style={s.input} value={tariffSalePrice} onChangeText={setTariffSalePrice} keyboardType="numeric" placeholder="e.g. 1300000" placeholderTextColor={Colors.textMuted} />
                        </View>

                        {!tariffImpact ? (
                            <View style={[s.emptyBox, { marginTop: Spacing.sm }]}>
                                <Icon name="flag" size={18} color={Colors.textMuted} />
                                <Text style={s.emptyText}>Enter the shipment's pre-duty cost and today's duty rate to see what it costs landed if the rate rises.</Text>
                            </View>
                        ) : (
                            <View style={{ marginTop: Spacing.sm }}>
                                {tariffImpact.scenarios.map(sc => (
                                    <View key={sc.dutyRatePct} style={s.fxScenarioRow}>
                                        <View style={{ flex: 1 }}>
                                            <Text style={s.fxScenarioLabel}>
                                                {sc.dutyRatePct === tariffImpact.baseDutyRatePct ? t(language, 'marginWatchAtTodayDutyRateLabel') : `${sc.dutyRatePct}% duty`}
                                            </Text>
                                            {sc.marginPctAfter != null && (
                                                <Text style={[s.fxScenarioDetail, sc.marginPctAfter < 0 && { color: Colors.danger }]}>
                                                    {t(language, 'marginLabel')}: {sc.marginPctAfter.toFixed(0)}%
                                                </Text>
                                            )}
                                            {sc.runwayDaysAfter != null && (
                                                <Text style={s.fxScenarioDetail}>
                                                    {t(language, 'marginWatchRunwayAfterLabel')} {Number.isFinite(sc.runwayDaysAfter) ? `${sc.runwayDaysAfter}d` : '∞'}
                                                </Text>
                                            )}
                                        </View>
                                        <View style={{ alignItems: 'flex-end' }}>
                                            <Text style={s.fxScenarioCost}>{fmt(cur, sc.landedCost)}</Text>
                                            {sc.deltaVsBase !== 0 && (
                                                <Text style={[s.fxScenarioDelta, sc.deltaVsBase > 0 && { color: Colors.danger }]}>
                                                    {sc.deltaVsBase > 0 ? '+' : ''}{fmt(cur, sc.deltaVsBase)}
                                                </Text>
                                            )}
                                        </View>
                                    </View>
                                ))}
                            </View>
                        )}
                    </SectionCard>

                    {/* 5. Product Cash Contribution */}
                    <SectionCard
                        icon="bar-chart-2"
                        title={t(language, 'marginWatchProductCashContributionTitle')}
                        subtitle={t(language, 'marginWatchProductCashContributionSubtitle')}
                    >
                        <View style={s.sortRow}>
                            {(['efficiency', 'profit', 'revenue', 'tiedUp'] as const).map(key => (
                                <TouchableOpacity key={key} onPress={() => setSortBy(key)} style={[s.sortChip, sortBy === key && s.sortChipActive]}>
                                    <Text style={[s.sortChipText, sortBy === key && s.sortChipTextActive]}>
                                        {key === 'efficiency' ? t(language, 'marginWatchSortCashEfficiency') : key === 'profit' ? t(language, 'statProfit') : key === 'revenue' ? t(language, 'revenueLabel') : t(language, 'marginWatchSortCashTiedUp')}
                                    </Text>
                                </TouchableOpacity>
                            ))}
                        </View>

                        {productRows.length === 0 ? (
                            <View style={s.emptyBox}>
                                <Icon name="inbox" size={18} color={Colors.textMuted} />
                                <Text style={s.emptyText}>No products with recorded sales or stock on hand yet.</Text>
                            </View>
                        ) : (
                            productRows.map((p: ProductCashContribution) => (
                                <View key={p.itemId} style={s.productRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.productName}>{p.itemName}</Text>
                                        <Text style={s.productDetail}>
                                            {fmt(cur, p.revenue)} revenue · {p.marginPct.toFixed(0)}% margin · {fmt(cur, p.cashTiedUp)} tied up
                                        </Text>
                                    </View>
                                    <Text style={s.productEfficiency}>
                                        {p.cashEfficiency == null ? '—' : `${p.cashEfficiency.toFixed(2)}×`}
                                    </Text>
                                </View>
                            ))
                        )}
                        <Text style={s.footnote}>
                            Cash efficiency = gross profit ÷ cash tied up in that product's stock. Higher means a product turns working capital into profit faster.
                        </Text>

                        {thinMarginHighRevenue.length > 0 && (
                            <View style={s.warnBox}>
                                <Icon name="alert-triangle" size={16} color={Colors.warning} />
                                <Text style={s.warnText}>
                                    Sells well but thin margin: {thinMarginHighRevenue.map(p => `${p.itemName} (${p.marginPct.toFixed(0)}%)`).join(', ')}. Above-average revenue doesn't mean above-average profit here.
                                </Text>
                            </View>
                        )}
                    </SectionCard>

                    {/* 6. Stock Investment Planner */}
                    <SectionCard
                        icon="trending-up"
                        title={t(language, 'marginWatchStockInvestmentPlannerTitle')}
                        subtitle={t(language, 'marginWatchStockInvestmentPlannerSubtitle')}
                    >
                        <StockInvestmentPlanner
                            currency={cur}
                            inventory={inventory}
                            transactions={transactions}
                            currentCashBalance={finance.cashBalance}
                            monthlyProfit={monthlyProfit}
                            existingMonthlyDebtService={existingMonthlyDebtService}
                            monthlyOperatingBurn={monthlyBurn}
                        />
                    </SectionCard>
                </View>
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg },
    title: { fontSize: 22, fontWeight: '800', color: Colors.textPrimary },
    subtitle: { fontSize: 13, color: Colors.textMuted, marginTop: 4, marginBottom: Spacing.lg, lineHeight: 18 },

    card: {
        backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg,
        marginBottom: Spacing.md, ...Shadow.sm,
    },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, marginBottom: Spacing.md },
    cardIconWrap: {
        width: 30, height: 30, borderRadius: 15, backgroundColor: Colors.surfaceVariant,
        alignItems: 'center', justifyContent: 'center',
    },
    cardTitle: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary },
    cardSubtitle: { fontSize: 12, color: Colors.textMuted, marginTop: 2, lineHeight: 16 },

    emptyBox: { flexDirection: 'row', gap: Spacing.sm, alignItems: 'flex-start', backgroundColor: Colors.bg, borderRadius: Radius.sm, padding: Spacing.md },
    emptyText: { flex: 1, fontSize: 12.5, color: Colors.textMuted, lineHeight: 17 },

    flagRow: {
        flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm,
        borderTopWidth: 1, borderTopColor: Colors.border,
    },
    flagItemName: { fontSize: 13.5, fontWeight: '600', color: Colors.textPrimary },
    flagSupplier: { fontSize: 11.5, color: Colors.textMuted, marginTop: 1 },
    flagGap: { fontSize: 13, fontWeight: '700', color: Colors.danger },
    flagDetail: { fontSize: 11, color: Colors.textMuted, marginTop: 1 },

    warnBox: { flexDirection: 'row', gap: Spacing.sm, backgroundColor: '#FEF3C7', borderRadius: Radius.sm, padding: Spacing.md, alignItems: 'flex-start' },
    warnText: { flex: 1, fontSize: 12.5, color: '#92400E', lineHeight: 17 },
    verdictBoxSafe: { flexDirection: 'row', gap: Spacing.sm, backgroundColor: Colors.income + '15', borderRadius: Radius.sm, padding: Spacing.md, alignItems: 'center', marginBottom: Spacing.xs },
    verdictBoxTight: { flexDirection: 'row', gap: Spacing.sm, backgroundColor: '#FEF3C7', borderRadius: Radius.sm, padding: Spacing.md, alignItems: 'center', marginBottom: Spacing.xs },
    verdictBoxRisky: { flexDirection: 'row', gap: Spacing.sm, backgroundColor: Colors.danger + '15', borderRadius: Radius.sm, padding: Spacing.md, alignItems: 'center', marginBottom: Spacing.xs },
    verdictText: { fontSize: 14, fontWeight: '800' },

    riskBanner: {
        flexDirection: 'row', gap: Spacing.sm, backgroundColor: '#FEF3C7', borderRadius: Radius.md,
        padding: Spacing.lg, marginBottom: Spacing.md, borderWidth: 1, borderColor: '#FDE68A', alignItems: 'flex-start',
    },
    riskBannerTitle: { fontSize: 12, fontWeight: '700', color: '#92400E', textTransform: 'uppercase', letterSpacing: 0.4 },
    riskBannerText: { fontSize: 14.5, fontWeight: '700', color: '#78350F', marginTop: 4, lineHeight: 19 },
    riskBannerDetail: { fontSize: 12, color: '#92400E', marginTop: 4, lineHeight: 16 },

    affordRow: { alignItems: 'center', paddingVertical: Spacing.sm },
    affordFigure: { alignItems: 'center' },
    affordValue: { fontSize: 28, fontWeight: '800', color: Colors.income },
    affordLabel: { fontSize: 12, color: Colors.textMuted, marginTop: 4, textAlign: 'center', maxWidth: 240 },

    affordMetaRow: { flexDirection: 'row', marginTop: Spacing.md, borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: Spacing.sm },
    affordMetaItem: { flex: 1, alignItems: 'center' },
    affordMetaValue: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    affordMetaLabel: { fontSize: 10.5, color: Colors.textMuted, marginTop: 2, textAlign: 'center' },

    sortRow: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.sm },
    sortChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border },
    sortChipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    sortChipText: { fontSize: 11.5, fontWeight: '600', color: Colors.textMuted },
    sortChipTextActive: { color: '#fff' },

    commitList: { marginTop: Spacing.md, borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: Spacing.sm },
    commitRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5 },
    commitLabel: { fontSize: 12.5, color: Colors.textMuted, flex: 1, paddingRight: Spacing.sm },
    commitValue: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary },

    fieldLabel: { fontSize: 11.5, fontWeight: '700', color: Colors.textMuted, marginBottom: 6 },
    input: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary, backgroundColor: Colors.bg },
    fxInputRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.sm },
    fxScenarioRow: {
        flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm,
        borderTopWidth: 1, borderTopColor: Colors.border,
    },
    fxScenarioLabel: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    fxScenarioDetail: { fontSize: 11, color: Colors.textMuted, marginTop: 1 },
    fxScenarioCost: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    fxScenarioDelta: { fontSize: 11.5, fontWeight: '600', color: Colors.income, marginTop: 1 },

    productRow: {
        flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm,
        borderTopWidth: 1, borderTopColor: Colors.border,
    },
    productName: { fontSize: 13.5, fontWeight: '600', color: Colors.textPrimary },
    productDetail: { fontSize: 11, color: Colors.textMuted, marginTop: 1 },
    productEfficiency: { fontSize: 14, fontWeight: '700', color: Colors.primary, marginLeft: Spacing.sm },
    footnote: { fontSize: 10.5, color: Colors.textMuted, marginTop: Spacing.sm, lineHeight: 14 },

    hedgeCompareRow: {
        flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: Colors.primary + '12',
        borderRadius: Radius.sm, padding: Spacing.sm, marginBottom: Spacing.xs,
    },
    hedgeCompareText: { flex: 1, fontSize: 11.5, fontWeight: '600', color: Colors.primary, lineHeight: 15 },
    hedgeRow: {
        flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm,
        borderTopWidth: 1, borderTopColor: Colors.border,
    },
    hedgeActionBtn: { paddingHorizontal: 8, paddingVertical: 6 },
    hedgeActionText: { fontSize: 11.5, fontWeight: '700', color: Colors.primary },
    addHedgeBtn: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
        marginTop: Spacing.sm, paddingVertical: 10, borderRadius: Radius.sm,
        borderWidth: 1, borderColor: Colors.border, borderStyle: 'dashed',
    },
    addHedgeBtnText: { fontSize: 12.5, fontWeight: '700', color: Colors.primary },
    hedgeCancelBtn: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: Radius.sm, backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border },
    hedgeCancelText: { fontSize: 12.5, fontWeight: '700', color: Colors.textMuted },
    hedgeSaveBtn: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: Radius.sm, backgroundColor: Colors.primary },
    hedgeSaveText: { fontSize: 12.5, fontWeight: '700', color: '#fff' },
});
