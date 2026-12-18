import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
    SafeAreaView, ScrollView, View, Text, TextInput,
    TouchableOpacity, StyleSheet, Modal, Platform, useWindowDimensions,
    Animated, Easing,
} from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import { t } from '../utils/i18n';
import { Asset, AssetCategory } from '../types';
import { computeAssetCurrentValue, computeAssetAnnualDepreciation, computeAssetsNearingReplacement, computeAssetPaybackSummary, countActiveMonths, computeUnregisteredAssetPurchases, computeAssetReplacementForecast, computeRiskScore, computeDSCR, computeFinancingReadinessScore, formatCurrency } from '../utils/finance';
import { analyzeAcquisition } from '../utils/assetAcquisitionEngine';
import AssetProductivityAnalysis from '../components/AssetProductivityAnalysis';
import { monthlyPayment } from '../utils/loanMath';
import DateInput from '../components/DateInput';
import NextStepLink from '../components/NextStepLink';
import ProfitCashImpactCard from '../components/ProfitCashImpactCard';
import { computeProfitCashImpact } from '../utils/impactChain';
import { showAlert, confirmAction } from '../utils/webAlert';
import Icon from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { parseAssetQuickAddText } from '../utils/assetQuickAddParser';
import { localDateStr } from '../utils/localDate';
import { buildFinancingFitInput } from '../utils/financingFit';
import { computeLendingCapacityEstimate } from '../utils/lendingCapacity';
import { assessCapitalNeed } from '../utils/capitalNeedAssessment';
import { computeDataQuality } from '../utils/dataQuality';
import { computeInventoryValue } from '../utils/stockVelocity';
import { canDeleteRecords } from '../utils/rolePermissions';
import { auditEvents } from '../utils/auditLog';

const CATEGORIES: AssetCategory[] = ['equipment', 'vehicle', 'furniture', 'property', 'intangible', 'other'];

function categoryLabel(cat: AssetCategory, lang: Parameters<typeof t>[0]): string {
    const map: Record<AssetCategory, Parameters<typeof t>[1]> = {
        equipment: 'categoryEquipment', vehicle: 'categoryVehicle',
        furniture: 'categoryFurniture', property: 'categoryProperty',
        intangible: 'categoryIntangible', other: 'categoryOther',
    };
    return t(lang, map[cat]);
}

type FilterTab = 'active' | 'disposed' | 'all';

export default function AssetsScreen() {
    const { assets, addAsset, updateAsset, deleteAsset, disposeAsset, settings, language, setCurrentScreen, navigate, finance, addLoan, addTransaction, transactions, loans, inventory, user, userRole, isDemoMode } = useApp();
    const { currency } = settings;
    // Deleting/disposing an asset is a record-destroying action, same tier
    // as deleting a transaction/inventory item/bill (canDeleteRecords's own
    // doc comment) -- not currently reachable by staff/external_accountant/
    // viewer since 'assets' isn't in any of their screen allowlists, but
    // gated here too for defense in depth and parity with those screens.
    const canDelete = canDeleteRecords(userRole);
    const savingAssetRef = useRef(false);

    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom
    // sheets so they don't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    // Financing terms for the acquisition strategy comparison
    const [acqTerm, setAcqTerm] = useState('24');
    const [acqRate, setAcqRate] = useState('20');
    // Chosen acquisition method — drives what records get created on save
    const [acqMethod, setAcqMethod] = useState<'cash' | 'credit' | 'lease'>('cash');

    const [filter, setFilter] = useState<FilterTab>('active');
    const [showForm, setShowForm] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [showDispose, setShowDispose] = useState<string | null>(null);

    // Quick-add: one sentence ("Bought a laptop for 350000") parsed live into
    // the name/cost fields below, same progressive-disclosure pattern as
    // Dashboard's Quick Add -- only shown for a brand new asset, not editing.
    const [qaText, setQaText] = useState('');

    // Form state
    const [name, setName]             = useState('');
    const [category, setCategory]     = useState<AssetCategory>('equipment');
    const [description, setDesc]      = useState('');
    const [purchaseDate, setPDate]    = useState('');
    const [purchaseCost, setPCost]    = useState('');
    // Costs directly attributable to getting the asset ready for its
    // intended use -- delivery, installation, import duty -- which IAS 16
    // generally has a business capitalise alongside the purchase price,
    // not expense separately. Kept as its own field (rather than just
    // telling the owner to add it into Purchase Cost themselves) because
    // the common SME mistake this exists to prevent is under-capitalising
    // by forgetting these costs entirely, not over-capitalising; a visible
    // prompt catches that where a single combined field wouldn't. Summed
    // into the one purchaseCost figure actually stored on Asset -- this
    // app has no concept of a cost breakdown once saved, only the total.
    const [additionalCosts, setAdditionalCosts] = useState('');
    const [usefulLife, setLife]       = useState('');
    const [residualValue, setResidual]= useState('0');

    // Disposal form state
    const [disposalDate, setDispDate] = useState('');
    const [disposalValue, setDispVal] = useState('0');

    const resetForm = () => {
        savingAssetRef.current = false;
        setName(''); setCategory('equipment'); setDesc('');
        setPDate(localDateStr());
        setPCost(''); setAdditionalCosts(''); setLife('5'); setResidual('0');
        setAcqMethod('cash'); setAcqTerm('24'); setAcqRate('20');
        setEditingId(null);
        setQaText('');
    };

    const openAdd = () => { resetForm(); setShowForm(true); };

    const handleQaTextChange = (text: string) => {
        setQaText(text);
        const parsed = parseAssetQuickAddText(text);
        setName(parsed.name);
        if (parsed.cost !== null) setPCost(String(parsed.cost));
    };

    // Prefills the same Add Asset form with what the bank statement already
    // told us for real (name, cost, date) -- useful life/category/residual
    // still need a person's judgment, so those stay at resetForm()'s
    // defaults for the user to set rather than being guessed.
    const openAddFromTransaction = (name: string, cost: number, date: string) => {
        resetForm();
        setName(name);
        setPCost(String(cost));
        setPDate(date);
        setShowForm(true);
    };

    const unregisteredPurchases = useMemo(
        () => computeUnregisteredAssetPurchases(transactions, assets),
        [transactions, assets],
    );

    const openEdit = useCallback((a: Asset) => {
        savingAssetRef.current = false;
        setName(a.name); setCategory(a.category); setDesc(a.description ?? '');
        setPDate(a.purchaseDate); setPCost(String(a.purchaseCost));
        // The stored purchaseCost is already whatever total was saved --
        // this app has no breakdown to recover, so the full figure goes in
        // Purchase Cost and Additional Costs starts blank rather than
        // double-counting if the owner adds anything here.
        setAdditionalCosts('');
        setLife(String(a.usefulLifeYears)); setResidual(String(a.residualValue));
        setEditingId(a.id); setShowForm(true);
    }, []);

    const handleSave = () => {
        if (savingAssetRef.current) return;
        if (!name.trim()) { showAlert(t(language, 'error'), t(language, 'missingFields')); return; }
        const basePrice = parseFloat(purchaseCost) || 0;
        const readyForUseCosts = parseFloat(additionalCosts) || 0;
        const cost = basePrice + readyForUseCosts;
        const life = parseFloat(usefulLife);
        const resid = parseFloat(residualValue) || 0;
        if (isNaN(cost) || cost <= 0) { showAlert(t(language, 'error'), t(language, 'missingFields')); return; }
        if (isNaN(life) || life <= 0) { showAlert(t(language, 'error'), t(language, 'missingFields')); return; }
        // Validated against the RAW parsed term/rate, before either falls
        // back to a default -- `parseInt(acqTerm) || 24` on its own would
        // silently turn a typed "0" into 24 (0 is falsy in JS), so the
        // <= 0 check below could never actually catch it.
        const parsedTerm = parseInt(acqTerm);
        const rate = parseFloat(acqRate) || 0;
        if ((acqMethod === 'credit' || acqMethod === 'lease') && (isNaN(parsedTerm) || parsedTerm <= 0 || rate < 0)) {
            showAlert(t(language, 'error'), t(language, 'invalidTermRate'));
            return;
        }
        const term = parsedTerm || 24;
        savingAssetRef.current = true;

        const payload = {
            name: name.trim(), category, description: description.trim(),
            purchaseDate: purchaseDate || localDateStr(),
            purchaseCost: cost, usefulLifeYears: life, residualValue: resid,
            status: 'active' as const,
        };

        if (editingId) {
            updateAsset(editingId, payload);
        } else {
            // Wire the chosen acquisition method into the rest of the app.
            const startDate = payload.purchaseDate;

            if (acqMethod === 'lease') {
                // Leased — the business never owns this (see
                // analyzeAcquisition's ownsAsset: false and its own "you
                // won't own the asset" copy), so it must NOT be capitalized
                // in the Asset Register: doing so used to also depreciate
                // it and count its full purchaseCost as an Investing-
                // activities cash outflow (finance.ts's assetPurchases sums
                // every asset regardless of acquisition method) on top of
                // the real monthly lease expense below -- double-counting
                // the cost and overstating the cash outflow by the full
                // sticker price for an asset with zero upfront cash paid.
                // Only the recurring lease payment is ever real here.
                const leaseMonthly = monthlyPayment(cost, rate + 6, term);
                addTransaction({
                    date: startDate,
                    description: `Lease payment: ${payload.name}`,
                    type: 'expense',
                    category: 'Lease/Rental',
                    amount: Math.round(leaseMonthly),
                    status: 'paid',
                } as any);
                showAlert(t(language, 'recorded'), `A lease expense (${formatCurrency(leaseMonthly, currency)}/mo) was logged. This asset isn't added to your Asset Register since you don't own it — add each month's payment under Transactions as it recurs.`);
            } else {
                addAsset(payload);

                if (acqMethod === 'credit') {
                    // Owned asset financed by a loan — create the matching loan record.
                    addLoan({
                        lenderName: `Financing: ${payload.name}`,
                        purpose: 'asset',
                        principal: cost,
                        interestRate: rate,
                        termMonths: term,
                        startDate,
                        status: 'active',
                        payments: [],
                    } as any);
                    confirmAction(
                        t(language, 'recorded'),
                        `Asset added and a loan (${formatCurrency(monthlyPayment(cost, rate, term), currency)}/mo for ${term} months) was created under Loans.`,
                        t(language, 'viewInLoans'),
                        () => setCurrentScreen('loans'),
                        false,
                    );
                }
            }
        }
        setShowForm(false);
        resetForm();
    };

    const handleDispose = (id: string) => {
        const dVal = parseFloat(disposalValue) || 0;
        const dDate = disposalDate || localDateStr();
        disposeAsset(id, dDate, dVal);
        setShowDispose(null);
        setDispDate(''); setDispVal('0');
    };

    const confirmDelete = useCallback((id: string) => {
        confirmAction(t(language, 'delete'), t(language, 'confirm'), t(language, 'delete'), () => {
            const asset = assets.find(a => a.id === id);
            deleteAsset(id);
            if (!isDemoMode) auditEvents.assetDelete(id, asset?.name ?? '');
        });
    }, [language, deleteAsset, assets, isDemoMode]);

    const handleOpenDispose = useCallback((id: string) => {
        setShowDispose(id);
        setDispDate(localDateStr());
    }, []);

    const filtered = useMemo(() => {
        if (filter === 'all') return assets;
        return assets.filter(a => a.status === filter);
    }, [assets, filter]);

    // activeAssets/disposedCount/replacementAlerts were each their own
    // unmemoized `assets.filter(...)` pass run directly in JSX (three
    // separate O(n) scans -- one of them also calling computeAssetCurrentValue,
    // a depreciation calculation, per asset) on every render. Memoized once
    // here and reused everywhere they're read below.
    const activeAssets = useMemo(() => assets.filter(a => a.status === 'active'), [assets]);
    const disposedCount = useMemo(() => assets.filter(a => a.status === 'disposed').length, [assets]);
    // Projects forward from each active asset's own depreciation schedule to
    // say WHEN it will need replacing, not just which ones already do (that's
    // replacementAlerts below -- a current-state check, not a forward plan).
    // Moved here from Reports > Planning > Assets, which duplicated this
    // whole screen as a second "Assets" destination; this is now the one
    // home for it.
    const replacementForecast = useMemo(() => computeAssetReplacementForecast(assets, 24), [assets]);
    const inventoryValueForCapacity = useMemo(() => computeInventoryValue(inventory), [inventory]);
    // Same lending-capacity pipeline Financing Marketplace uses for its own
    // "can you actually support this ask" check -- reused here so a
    // replacement-due asset isn't just information, it's a one-tap path to
    // "can I afford this, and if not, here's financing sized to what I can
    // actually support" (assessCapitalNeed), not a second, independently
    // -invented affordability heuristic.
    const lendingCapacity = useMemo(() => {
        const risk = computeRiskScore(finance, loans, transactions, inventory);
        const dscr = computeDSCR(transactions, loans);
        const financingReadiness = computeFinancingReadinessScore(risk.factors);
        const dataQuality = computeDataQuality(transactions, settings.industry);
        const fitInput = buildFinancingFitInput(transactions, loans, settings, user, undefined);
        return computeLendingCapacityEstimate({
            overallCreditScore: financingReadiness.score,
            avgMonthlyRevenue: fitInput.avgMonthlyRevenue,
            dscr: dscr.dscr,
            hasReliableData: dataQuality.confidence !== 'none' && dataQuality.confidence !== 'limited',
            inventoryValue: inventoryValueForCapacity,
        });
    }, [finance, loans, transactions, inventory, settings, user, inventoryValueForCapacity]);
    const replacementAlerts = useMemo(
        () => computeAssetsNearingReplacement(activeAssets),
        [activeAssets],
    );

    const totalActiveValue = useMemo(
        () => activeAssets.reduce((sum, a) => sum + computeAssetCurrentValue(a), 0),
        [activeAssets],
    );

    const totalValueAnim = useRef(new Animated.Value(0)).current;
    const [animatedTotalValue, setAnimatedTotalValue] = useState(0);
    useEffect(() => {
        const id = totalValueAnim.addListener(({ value }) => setAnimatedTotalValue(value));
        Animated.timing(totalValueAnim, { toValue: totalActiveValue, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => totalValueAnim.removeListener(id);
    }, [totalActiveValue]);

    // "How long before this purchase pays for itself" -- how many months of
    // the business's own real average monthly profit this asset's cost
    // represents, and whether that many months have already passed since
    // it was bought. Business-wide profit, not a claim about what this one
    // asset specifically earned (the app has no way to attribute revenue to
    // one piece of equipment) -- the UI is explicit about that.
    const averageMonthlyProfit = useMemo(
        () => finance.profit / countActiveMonths(transactions),
        [finance.profit, transactions],
    );
    const paybackSummary = useMemo(
        () => computeAssetPaybackSummary(activeAssets, averageMonthlyProfit),
        [activeAssets, averageMonthlyProfit],
    );

    const grouped = useMemo(() => {
        const map = new Map<AssetCategory, Asset[]>();
        for (const a of filtered) {
            if (!map.has(a.category)) map.set(a.category, []);
            map.get(a.category)!.push(a);
        }
        return map;
    }, [filtered]);

    const TABS: FilterTab[] = ['active', 'disposed', 'all'];

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 }}>
                <TouchableOpacity onPress={() => navigate('dashboard')}>
                    <Text style={{ color: Colors.primary, fontSize: 14 }}>{`← ${t(language, 'dashboard')}`}</Text>
                </TouchableOpacity>
            </View>
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 14 }}>
                    <Text style={[s.title, { flex: 1, marginBottom: 0 }]}>{t(language, 'assetRegister')}</Text>
                    <TouchableOpacity
                        style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, backgroundColor: Colors.surface, borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 7, borderWidth: 1, borderColor: Colors.border }}
                        onPress={() => setCurrentScreen('loans')}>
                        <Icon name="briefcase" size={13} color={Colors.primary} />
                        <Text style={{ fontSize: 12, color: Colors.primary, fontWeight: '600' }}>{`${t(language, 'loanRegisterTitle')} →`}</Text>
                    </TouchableOpacity>
                </View>

                {/* Summary */}
                <View style={s.summaryCard}>
                    <Text style={s.summaryLabel}>{t(language, 'totalActiveValue')}</Text>
                    <Text style={s.summaryValue}>{formatCurrency(animatedTotalValue, currency)}</Text>
                    <Text style={s.summaryMeta}>{activeAssets.length} {t(language, 'active')} · {disposedCount} {t(language, 'assetDisposed')}</Text>
                </View>

                {/* Asset productivity: are these assets actually earning their
                    keep — ROA, turnover, efficiency — not just their book value. */}
                {activeAssets.length > 0 && (
                    <AssetProductivityAnalysis finance={finance} assets={assets} currency={currency} />
                )}

                {/* Payback / break-even: how long before each purchase has
                    paid for itself, at the business's own real profit rate. */}
                {paybackSummary.available && (
                    <View style={s.summaryCard}>
                        <Text style={s.summaryLabel}>{t(language, 'assetPayback')}</Text>
                        <Text style={s.paybackCaveat}>
                            {averageMonthlyProfit > 0
                                ? `Based on your business's average profit of ${formatCurrency(averageMonthlyProfit, currency)}/month — an aggregate estimate, not a claim about what any one asset itself earned.`
                                : "Your business hasn't been profitable on average, so a payback estimate can't be calculated yet."}
                        </Text>
                        {paybackSummary.items.map(item => (
                            <View key={item.id} style={s.paybackRow}>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.paybackName}>{item.name}</Text>
                                    <Text style={s.paybackDetail}>
                                        {item.paybackMonths === null
                                            ? `${formatCurrency(item.purchaseCost, currency)} — no payback estimate available`
                                            : item.recovered
                                            ? item.paybackMonths === 0
                                                ? `Recovered — pays for itself in under a month at this rate`
                                                : `Recovered — ${item.monthsElapsed} months since purchase covers the ${item.paybackMonths}-month estimate`
                                            : `~${item.monthsRemaining} month${item.monthsRemaining === 1 ? '' : 's'} left of an estimated ${item.paybackMonths}-month payback`}
                                    </Text>
                                </View>
                                {item.paybackMonths !== null && (
                                    <View style={[s.paybackBadge, { backgroundColor: (item.recovered ? Colors.income : Colors.warning) + '20' }]}>
                                        <Text style={[s.paybackBadgeText, { color: item.recovered ? Colors.income : Colors.warning }]}>
                                            {item.recovered ? t(language, 'paidBack') : `${item.paybackMonths}mo est.`}
                                        </Text>
                                    </View>
                                )}
                            </View>
                        ))}
                    </View>
                )}

                {/* Asset purchases the import classifier already flagged
                    ("Asset Purchase" category) that never became a real
                    Asset record -- the real cost/date is filled in, only
                    category/useful life need a person's input. */}
                {unregisteredPurchases.length > 0 && (
                    <View style={s.detectedAlert}>
                        <View style={s.replaceAlertRow}>
                            <Icon name="upload" size={14} color={Colors.primary} />
                            <Text style={[s.replaceAlertText, { color: Colors.primary }]}>
                                {unregisteredPurchases.length} {t(language, 'assetPurchasesFound')}
                            </Text>
                        </View>
                        {unregisteredPurchases.slice(0, 3).map(p => (
                            <View key={p.transactionId} style={s.unregisteredRow}>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.unregisteredName} numberOfLines={1}>{p.description}</Text>
                                    <Text style={s.unregisteredMeta}>{p.date} · {formatCurrency(p.amount, currency)}</Text>
                                </View>
                                <TouchableOpacity onPress={() => openAddFromTransaction(p.description, p.amount, p.date)}>
                                    <Text style={s.unregisteredAdd}>{`${t(language, 'addToRegister')} →`}</Text>
                                </TouchableOpacity>
                            </View>
                        ))}
                    </View>
                )}

                {/* Replacement alerts */}
                {replacementAlerts.map(a => (
                    <View key={a.id} style={s.replaceAlert}>
                        <View style={s.replaceAlertRow}>
                            <Icon name="bell" size={14} color={Colors.warning} />
                            <Text style={s.replaceAlertText}>
                                <Text style={{ fontWeight: '700' }}>{a.name}</Text> {t(language, 'nearlyFullyDepreciated')} ({Math.round((computeAssetCurrentValue(a) / a.purchaseCost) * 100)}% {t(language, 'remainingValue')}) — {t(language, 'planForReplacement')}.
                            </Text>
                        </View>
                        <NextStepLink text={t(language, 'setReplacementFundGoal')} onPress={() => navigate('goals')} />
                    </View>
                ))}

                {/* Asset Replacement Forecast -- projects forward from each
                    active asset's own depreciation schedule to say WHEN it
                    will need replacing over the next 24 months, not just
                    which ones already do (the current-state alerts above).
                    Moved here from Reports > Planning & Forecasts, which
                    duplicated this entire screen as a second "Assets"
                    destination. */}
                {activeAssets.length > 0 && (
                    <View style={s.forecastCard}>
                        <Text style={s.forecastCardTitle}>{t(language, 'assetReplacementForecastTitle')}</Text>
                        {!replacementForecast.available ? (
                            <Text style={s.forecastCardSub}>{replacementForecast.reason}</Text>
                        ) : replacementForecast.items.length === 0 ? (
                            <Text style={s.forecastCardSub}>{t(language, 'noAssetsNearingReplacement')}</Text>
                        ) : (
                            <>
                                <Text style={s.forecastCardSub}>
                                    Based on each asset's own purchase cost, useful life and elapsed time — projecting when it depreciates to 20% of its original cost, the same threshold the replacement alerts above use.
                                </Text>
                                {replacementForecast.items.map(item => {
                                    const need = assessCapitalNeed(item.purchaseCost, lendingCapacity.minAmount, lendingCapacity.maxAmount, currency);
                                    return (
                                        <View key={item.id} style={s.assetForecastRow}>
                                            <View style={{ flex: 1 }}>
                                                <Text style={s.assetForecastName}>{item.name}</Text>
                                                <Text style={s.assetForecastSub}>
                                                    {item.monthsUntilThreshold === 0
                                                        ? t(language, 'alreadyAtReplacementThreshold')
                                                        : `${t(language, 'dueAround')} ${item.projectedThresholdMonth} (${item.monthsUntilThreshold} ${t(language, 'moAway')})`}
                                                    {' · '}{Math.round(item.pctValueRemaining)}% {t(language, 'remainingValue')}
                                                </Text>
                                                <Text style={s.assetForecastSub}>{need.message}</Text>
                                                <NextStepLink
                                                    text={need.withinCapacity === false ? t(language, 'seeFinancingOptions') : t(language, 'planFinancingForThis')}
                                                    onPress={() => navigate('financing-marketplace', { prefill: { category: 'asset_equipment', amount: item.purchaseCost } })}
                                                />
                                            </View>
                                            <Text style={s.assetForecastCost}>{formatCurrency(item.purchaseCost, currency)}</Text>
                                        </View>
                                    );
                                })}
                                <View style={s.assetForecastTotalRow}>
                                    <Text style={s.assetForecastTotalLabel}>{t(language, 'totalOriginalCostDue')}</Text>
                                    <Text style={s.assetForecastTotalValue}>{formatCurrency(replacementForecast.totalReplacementCostDue, currency)}</Text>
                                </View>
                                <Text style={s.assetForecastCaveat}>
                                    This is what these assets originally cost, not a prediction of tomorrow's replacement price — use it as a floor when budgeting, not the full expected outlay.
                                </Text>
                            </>
                        )}
                    </View>
                )}

                {/* Filter tabs */}
                <View style={s.tabRow}>
                    {TABS.map(tab => (
                        <TouchableOpacity key={tab} style={[s.tab, filter === tab && s.tabActive]} onPress={() => setFilter(tab)}>
                            <Text style={[s.tabText, filter === tab && s.tabTextActive]}>
                                {t(language, tab === 'active' ? 'statusActive' : tab === 'disposed' ? 'assetDisposed' : 'all')}
                            </Text>
                        </TouchableOpacity>
                    ))}
                </View>

                {filtered.length === 0 ? (
                    <Text style={s.empty}>{t(language, 'noAssetsYet')}</Text>
                ) : (
                    Array.from(grouped.entries()).map(([cat, items]) => (
                        <View key={cat}>
                            <Text style={s.groupHeader}>{categoryLabel(cat, language)}</Text>
                            {items.map(a => <AssetCard key={a.id} asset={a} currency={currency} language={language}
                                canDelete={canDelete}
                                onEdit={openEdit}
                                onDispose={handleOpenDispose}
                                onDelete={confirmDelete}
                            />)}
                        </View>
                    ))
                )}
            </ScrollView>

            <TouchableOpacity style={s.fab} onPress={openAdd}>
                <Text style={s.fabText}>+</Text>
            </TouchableOpacity>

            {/* Add / Edit Modal */}
            <Modal visible={showForm} animationType="slide" transparent>
                <View style={s.overlay}>
                    <View style={[s.sheet, constrainSheetWidth && s.sheetWide]}>
                        <ScrollView keyboardShouldPersistTaps="handled">
                            <Text style={s.modalTitle}>{editingId ? t(language, 'edit') : t(language, 'addAsset')}</Text>

                            {!editingId && (
                                <>
                                    <Label text={t(language, 'quickAdd')} />
                                    <TextInput
                                        style={[s.input, { minHeight: 60, textAlignVertical: 'top' }]}
                                        value={qaText}
                                        onChangeText={handleQaTextChange}
                                        placeholderTextColor={Colors.muted}
                                        placeholder="e.g. Bought a laptop for 350000"
                                        multiline
                                        autoFocus
                                    />
                                </>
                            )}

                            {(!!editingId || qaText.trim().length > 0) && (
                            <>
                            <Label text={t(language, 'assetName')} />
                            <TextInput style={s.input} value={name} onChangeText={setName} placeholderTextColor={Colors.muted} placeholder="e.g. Dell Laptop" />

                            <Label text={t(language, 'assetCategory')} />
                            <View style={s.chipRow}>
                                {CATEGORIES.map(c => (
                                    <TouchableOpacity key={c} style={[s.chip, category === c && s.chipActive]} onPress={() => setCategory(c)}>
                                        <Text style={[s.chipText, category === c && s.chipTextActive]}>{categoryLabel(c, language)}</Text>
                                    </TouchableOpacity>
                                ))}
                            </View>

                            <Label text={t(language, 'assetDescription')} />
                            <TextInput style={s.input} value={description} onChangeText={setDesc} placeholderTextColor={Colors.muted} placeholder="optional" />

                            <Label text={t(language, 'purchaseDate')} />
                            <DateInput value={purchaseDate} onChange={setPDate} />

                            <Label text={`${t(language, 'purchaseCost')} (${currency})`} />
                            <TextInput style={s.input} value={purchaseCost} onChangeText={setPCost} placeholderTextColor={Colors.muted} keyboardType="decimal-pad" placeholder="0" />

                            <Label text={`${t(language, 'additionalCostsLabel')} (${currency}) -- ${t(language, 'optional')}`} />
                            <TextInput style={s.input} value={additionalCosts} onChangeText={setAdditionalCosts} placeholderTextColor={Colors.muted} keyboardType="decimal-pad" placeholder="0" />
                            <Text style={s.hint}>
                                Delivery, installation, or anything else needed to get this asset working -- these are usually added to the asset's cost, not logged as a separate expense. Staff training and ongoing running costs should still be logged separately as expenses, not added here.
                            </Text>
                            {(parseFloat(additionalCosts) || 0) > 0 && (
                                <Text style={s.hint}>
                                    {t(language, 'totalAssetCost')} {formatCurrency((parseFloat(purchaseCost) || 0) + (parseFloat(additionalCosts) || 0), currency)}
                                </Text>
                            )}

                            <Label text={t(language, 'usefulLife')} />
                            <TextInput style={s.input} value={usefulLife} onChangeText={setLife} placeholderTextColor={Colors.muted} keyboardType="decimal-pad" placeholder="5" />

                            <Label text={`${t(language, 'residualValue')} (${currency})`} />
                            <TextInput style={s.input} value={residualValue} onChangeText={setResidual} placeholderTextColor={Colors.muted} keyboardType="decimal-pad" placeholder="0" />

                            {/* Acquisition Strategy: cash vs credit vs lease */}
                            {(() => {
                                // Same combined total as handleSave -- financing a purchase
                                // based on only the base price would understate what's
                                // actually needed to get the asset running.
                                const cost = (parseFloat(purchaseCost) || 0) + (parseFloat(additionalCosts) || 0);
                                if (isNaN(cost) || cost <= 0) return null;
                                const analysis = analyzeAcquisition({
                                    cost,
                                    usefulLifeYears: parseFloat(usefulLife) || 5,
                                    residualValue: parseFloat(residualValue) || 0,
                                    termMonths: parseInt(acqTerm) || 24,
                                    aprPercent: parseFloat(acqRate) || 0,
                                    cashBalance: finance?.cashBalance ?? 0,
                                    monthlyProfit: finance?.profit ?? 0,
                                    minReserve: parseFloat(settings.minReserve || '0') || 0,
                                    currency,
                                });
                                const recColor = Colors.primary;
                                return (
                                    <View style={s.acqCard}>
                                        <View style={s.acqTitleRow}>
                                            <Icon name="zap" size={14} color={Colors.text} />
                                            <Text style={s.acqTitle}>{t(language, 'howAcquireAsset')}</Text>
                                        </View>
                                        <View style={s.acqTermRow}>
                                            <View style={{ flex: 1 }}>
                                                <Label text={t(language, 'financeTermMonths')} />
                                                <TextInput style={s.input} value={acqTerm} onChangeText={setAcqTerm} keyboardType="number-pad" placeholder="24" placeholderTextColor={Colors.muted} />
                                            </View>
                                            <View style={{ width: 12 }} />
                                            <View style={{ flex: 1 }}>
                                                <Label text={t(language, 'interestRateApr')} />
                                                <TextInput style={s.input} value={acqRate} onChangeText={setAcqRate} keyboardType="decimal-pad" placeholder="20" placeholderTextColor={Colors.muted} />
                                            </View>
                                        </View>

                                        <Text style={s.acqHint}>{t(language, 'acqMethodHint')}</Text>
                                        {analysis.options.map(opt => {
                                            const isRec = opt.method === analysis.recommended;
                                            const isSelected = opt.method === acqMethod;
                                            return (
                                                <TouchableOpacity
                                                    key={opt.method}
                                                    activeOpacity={0.8}
                                                    onPress={() => setAcqMethod(opt.method)}
                                                    style={[s.acqOption, isSelected && { borderColor: recColor, borderWidth: 2, backgroundColor: recColor + '10' }]}
                                                >
                                                    <View style={s.acqOptHeader}>
                                                        <Text style={s.acqOptLabel}>{isSelected ? '● ' : '○ '}{opt.label}{isRec ? '  ⭐' : ''}</Text>
                                                        <Text style={s.acqOptOwns}>{opt.ownsAsset ? t(language, 'youOwnIt') : t(language, 'rented')}</Text>
                                                    </View>
                                                    <Text style={s.acqLine}>{t(language, 'upfrontCash')} <Text style={s.acqVal}>{formatCurrency(opt.upfront, currency)}</Text>{opt.monthly > 0 ? <Text> · {t(language, 'monthlyLabel')} <Text style={s.acqVal}>{formatCurrency(opt.monthly, currency)}</Text> × {opt.termMonths}</Text> : null}</Text>
                                                    <Text style={s.acqLine}>{t(language, 'totalPaid')} <Text style={s.acqVal}>{formatCurrency(opt.totalCashPaid, currency)}</Text>{opt.extraVsCash > 0 ? <Text style={{ color: Colors.expense }}>  (+{formatCurrency(opt.extraVsCash, currency)} {t(language, 'vsCash')})</Text> : null}</Text>
                                                    <Text style={s.acqLine}>{t(language, 'monthlyProfitImpact')} <Text style={[s.acqVal, { color: Colors.expense }]}>-{formatCurrency(opt.monthlyProfitImpact, currency)}</Text></Text>
                                                    {opt.method === 'cash' && (
                                                        <Text style={[s.acqFlag, { color: opt.keepsReserve ? Colors.income : Colors.expense }]}>
                                                            {opt.affordableNow
                                                                ? (opt.keepsReserve
                                                                    ? `✓ ${t(language, 'cashAfter')} ${formatCurrency(opt.cashAfterUpfront, currency)} (${t(language, 'reserveKept')})`
                                                                    : `⚠ ${t(language, 'cashAfter')} ${formatCurrency(opt.cashAfterUpfront, currency)} — ${t(language, 'belowMinReserve')}`)
                                                                : `⚠ ${t(language, 'notEnoughCash')} (${t(language, 'shortBy')} ${formatCurrency(cost - (finance?.cashBalance ?? 0), currency)})`}
                                                        </Text>
                                                    )}
                                                    {opt.method !== 'cash' && (
                                                        <Text style={[s.acqFlag, { color: opt.serviceable ? Colors.income : Colors.expense }]}>
                                                            {opt.serviceable
                                                                ? `✓ ${formatCurrency(opt.monthly, currency)}${t(language, 'coveredByProfit')}`
                                                                : `⚠ ${formatCurrency(opt.monthly, currency)}${t(language, 'exceedsMonthlyProfit')}`}
                                                        </Text>
                                                    )}
                                                </TouchableOpacity>
                                            );
                                        })}

                                        <View style={[s.acqVerdict, { borderColor: recColor }]}>
                                            <Text style={[s.acqVerdictText, { color: recColor }]}>{analysis.rationale}</Text>
                                        </View>

                                        {acqMethod !== 'cash' && (
                                            <View style={[s.acqFlagBox, analysis.termVsUsefulLife.exceeds && s.acqFlagBoxWarn]}>
                                                <Icon name={analysis.termVsUsefulLife.exceeds ? 'alert-triangle' : 'check-circle'} size={13} color={analysis.termVsUsefulLife.exceeds ? Colors.expense : Colors.income} />
                                                <Text style={s.acqFlagBoxText}>{analysis.termVsUsefulLife.message}</Text>
                                            </View>
                                        )}

                                        {(() => {
                                            const selected = analysis.options.find(o => o.method === acqMethod);
                                            if (!selected) return null;
                                            return (
                                                <ProfitCashImpactCard
                                                    impact={computeProfitCashImpact(finance?.profit ?? 0, (finance?.cashBalance ?? 0) - selected.upfront, -selected.monthlyProfitImpact)}
                                                    source="asset"
                                                    currency={currency}
                                                    onSeeFullPicture={() => navigate('scoreboard')}
                                                />
                                            );
                                        })()}
                                    </View>
                                );
                            })()}
                            </>
                            )}

                            <View style={s.btnRow}>
                                <TouchableOpacity style={[s.btn, s.btnSecondary]} onPress={() => { setShowForm(false); resetForm(); }}>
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

            {/* Dispose Modal */}
            {showDispose && (
                <Modal visible animationType="slide" transparent>
                    <View style={s.overlay}>
                        <View style={[s.sheet, { maxHeight: 320 }, constrainSheetWidth && s.sheetWide]}>
                            <Text style={s.modalTitle}>{t(language, 'disposeAsset')}</Text>

                            <Label text={t(language, 'disposalDate')} />
                            <DateInput value={disposalDate} onChange={setDispDate} />

                            <Label text={`${t(language, 'disposalValue')} (${currency})`} />
                            <TextInput style={s.input} value={disposalValue} onChangeText={setDispVal} keyboardType="decimal-pad" placeholderTextColor={Colors.muted} />

                            <View style={s.btnRow}>
                                <TouchableOpacity style={[s.btn, s.btnSecondary]} onPress={() => setShowDispose(null)}>
                                    <Text style={s.btnSecText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={[s.btn, { backgroundColor: Colors.warning }]} onPress={() => handleDispose(showDispose)}>
                                    <Text style={s.btnText}>{t(language, 'confirmDispose')}</Text>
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

// React.memo + stable (useCallback'd) handlers from the parent -- see the
// matching note on LoanCard in LoansScreen.tsx for why both halves matter.
const AssetCard = React.memo(function AssetCard({ asset, currency, language, canDelete, onEdit, onDispose, onDelete }: {
    asset: Asset; currency: string; language: Parameters<typeof t>[0]; canDelete: boolean;
    onEdit: (asset: Asset) => void; onDispose: (id: string) => void; onDelete: (id: string) => void;
}) {
    const currentVal  = computeAssetCurrentValue(asset);
    const annualDep   = computeAssetAnnualDepreciation(asset);
    const accumulated = asset.purchaseCost - currentVal;
    const disposed    = asset.status === 'disposed';
    const valueRetained = asset.purchaseCost > 0 ? (currentVal / asset.purchaseCost) * 100 : 0;
    const healthColor = valueRetained > 60 ? Colors.income : valueRetained > 25 ? Colors.warning : Colors.expense;

    const barAnim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        Animated.timing(barAnim, {
            toValue: Math.max(2, Math.min(valueRetained, 100)),
            duration: 700,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
        }).start();
    }, [valueRetained]);

    return (
        <View style={[s.card, disposed && s.cardDisposed]}>
            <View style={s.cardHeader}>
                <View style={{ flex: 1 }}>
                    <Text style={s.assetName}>{asset.name}</Text>
                    {asset.description ? <Text style={s.assetDesc}>{asset.description}</Text> : null}
                </View>
                {disposed && <View style={s.disposedBadge}><Text style={s.disposedBadgeText}>{t(language, 'assetDisposed')}</Text></View>}
            </View>

            <View style={s.metricsRow}>
                <Metric label={t(language, 'purchaseCost')} value={formatCurrency(asset.purchaseCost, currency)} />
                <Metric label={t(language, 'currentValue')} value={formatCurrency(currentVal, currency)} color={Colors.income} />
                <Metric label={t(language, 'accumulated')} value={formatCurrency(accumulated, currency)} color={Colors.expense} />
            </View>

            {!disposed && (
                <>
                    {/* Value health bar */}
                    <View style={s.healthBarBg}>
                        <Animated.View style={[s.healthBarFill, {
                            backgroundColor: healthColor,
                            width: barAnim.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
                        }]} />
                    </View>
                    <Text style={[s.healthLabel, { color: healthColor }]}>
                        {valueRetained.toFixed(0)}% value retained · {t(language, 'annualDepreciation')}: {formatCurrency(annualDep, currency)}/yr
                    </Text>
                </>
            )}

            {disposed && asset.disposalValue !== undefined && (
                <Text style={s.depLine}>{t(language, 'assetDisposed')} {asset.disposalDate} · {t(language, 'sale')} {formatCurrency(asset.disposalValue, currency)}</Text>
            )}

            <Text style={s.dateLine}>{t(language, 'purchased')} {asset.purchaseDate}</Text>

            {!disposed && (
                <View style={s.actionRow}>
                    <TouchableOpacity style={s.actionBtn} onPress={() => onEdit(asset)}>
                        <Text style={s.actionBtnText}>{t(language, 'edit')}</Text>
                    </TouchableOpacity>
                    {canDelete && (
                        <TouchableOpacity style={[s.actionBtn, { borderColor: Colors.warning }]} onPress={() => onDispose(asset.id)}>
                            <Text style={[s.actionBtnText, { color: Colors.warning }]}>{t(language, 'disposeAsset')}</Text>
                        </TouchableOpacity>
                    )}
                    {canDelete && (
                        <TouchableOpacity style={[s.actionBtn, { borderColor: Colors.expense }]} onPress={() => onDelete(asset.id)}>
                            <Text style={[s.actionBtnText, { color: Colors.expense }]}>{t(language, 'delete')}</Text>
                        </TouchableOpacity>
                    )}
                </View>
            )}
            {disposed && canDelete && (
                <TouchableOpacity style={[s.actionBtn, { borderColor: Colors.expense }]} onPress={() => onDelete(asset.id)}>
                    <Text style={[s.actionBtnText, { color: Colors.expense }]}>{t(language, 'delete')}</Text>
                </TouchableOpacity>
            )}
        </View>
    );
});

function Metric({ label, value, color }: { label: string; value: string; color?: string }) {
    return (
        <View style={{ flex: 1, alignItems: 'center' }}>
            <Text style={s.metricLabel}>{label}</Text>
            <Text style={[s.metricValue, color ? { color } : {}]}>{value}</Text>
        </View>
    );
}

function Label({ text }: { text: string }) {
    return <Text style={s.label}>{text}</Text>;
}

const s = StyleSheet.create({
    safe:  { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad:   { padding: Spacing.lg, paddingBottom: 100 },
    title: { fontSize: 22, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 14 },

    summaryCard: {
        backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.lg,
        marginBottom: 14, alignItems: 'center',
        borderWidth: 1, borderColor: Colors.border, ...Shadow.sm,
    },
    summaryLabel: { fontSize: 12, color: Colors.textMuted, marginBottom: Spacing.xs },
    summaryValue: { fontSize: 28, fontWeight: 'bold', color: Colors.income },
    summaryMeta:  { fontSize: 11, color: Colors.textMuted, marginTop: Spacing.xs },

    forecastCard:  { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: 16, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    forecastCardTitle: { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 12 },
    forecastCardSub:   { fontSize: 12, color: Colors.textMuted, lineHeight: 17, marginBottom: 12 },
    assetForecastRow:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: Colors.border, gap: 10 },
    assetForecastName:       { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginBottom: 2 },
    assetForecastSub:        { fontSize: 11, color: Colors.textMuted },
    assetForecastCost:       { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    assetForecastTotalRow:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 12, marginTop: 4 },
    assetForecastTotalLabel: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, flex: 1, marginRight: 10 },
    assetForecastTotalValue: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary },
    assetForecastCaveat:     { fontSize: 10.5, color: Colors.textMuted, fontStyle: 'italic', marginTop: 8, lineHeight: 14 },

    paybackCaveat: { fontSize: 11, color: Colors.textMuted, lineHeight: 15, marginTop: Spacing.xs, marginBottom: Spacing.md },
    paybackRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.border, gap: Spacing.sm },
    paybackName: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    paybackDetail: { fontSize: 11.5, color: Colors.textSecondary, marginTop: 2, lineHeight: 15 },
    paybackBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: Radius.pill },
    paybackBadgeText: { fontSize: 10.5, fontWeight: '800' },

    tabRow: { flexDirection: 'row', marginBottom: 14, gap: Spacing.sm },
    tab:        { flex: 1, paddingVertical: 7, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, alignItems: 'center' },
    tabActive:  { backgroundColor: Colors.primary, borderColor: Colors.primary },
    tabText:    { fontSize: 12, color: Colors.textMuted },
    tabTextActive: { color: '#fff', fontWeight: '600' },

    empty: { color: Colors.textMuted, textAlign: 'center', marginTop: 40, fontSize: 13 },

    groupHeader: { fontSize: 12, fontWeight: '700', color: Colors.textSecondary, marginBottom: Spacing.sm, marginTop: Spacing.xs, textTransform: 'uppercase', letterSpacing: 0.8 },

    card: {
        backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14,
        marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border,
        ...Shadow.sm,
    },
    cardDisposed: { opacity: 0.65 },
    cardHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 10 },
    assetName: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    assetDesc: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    disposedBadge: { backgroundColor: 'rgba(156,163,175,0.2)', borderRadius: 6, paddingHorizontal: Spacing.sm, paddingVertical: 3 },
    disposedBadgeText: { fontSize: 10, color: Colors.textMuted, fontWeight: '600' },

    metricsRow: { flexDirection: 'row', marginBottom: Spacing.sm, paddingBottom: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.border },
    metricLabel: { fontSize: 9, color: Colors.textMuted, textAlign: 'center', marginBottom: 2 },
    metricValue: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary, textAlign: 'center' },

    depLine:  { fontSize: 11, color: Colors.textSecondary, marginBottom: 2 },
    dateLine: { fontSize: 11, color: Colors.textMuted, marginBottom: Spacing.sm },
    healthBarBg:   { height: 5, backgroundColor: Colors.border, borderRadius: 3, marginBottom: 3 },
    healthBarFill: { height: 5, borderRadius: 3 },
    healthLabel:   { fontSize: 10, fontWeight: '600', marginBottom: 4 },
    replaceAlert:  { backgroundColor: 'rgba(245,158,11,0.12)', borderWidth: 1, borderColor: Colors.warning, borderRadius: 10, padding: Spacing.md, marginBottom: 10 },
    replaceAlertRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
    replaceAlertText: { flex: 1, fontSize: 12, color: Colors.warning, lineHeight: 18 },

    detectedAlert: { backgroundColor: Colors.primary + '12', borderWidth: 1, borderColor: Colors.primary, borderRadius: 10, padding: Spacing.md, marginBottom: 10 },
    unregisteredRow: { flexDirection: 'row', alignItems: 'center', paddingTop: Spacing.sm, marginTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.primary + '30', gap: Spacing.sm },
    unregisteredName: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary },
    unregisteredMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    unregisteredAdd: { fontSize: 11.5, color: Colors.primary, fontWeight: '700' },

    actionRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.xs },
    actionBtn: { flex: 1, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: Colors.border, alignItems: 'center' },
    actionBtnText: { fontSize: 11, fontWeight: '600', color: Colors.textSecondary },

    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
    sheet: {
        backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl,
        padding: Spacing.xxl, maxHeight: '90%',
    },
    sheetWide: { maxWidth: 640, width: '100%', alignSelf: 'center' },
    modalTitle: { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 16 },

    label: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginBottom: 5, marginTop: 10 },
    input: {
        backgroundColor: Colors.bg, borderColor: Colors.border, borderWidth: 1,
        borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 10,
        color: Colors.textPrimary, fontSize: 14,
    },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: Spacing.xs },
    chip:         { paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.lg, backgroundColor: Colors.bg },
    chipActive:   { borderColor: Colors.primary, backgroundColor: Colors.primary + '22' },
    chipText:     { fontSize: 11, color: Colors.textMuted },
    chipTextActive: { color: Colors.primary, fontWeight: '600' },

    btnRow: { flexDirection: 'row', gap: 10, marginTop: Spacing.xxl, marginBottom: 10 },

    acqCard:     { backgroundColor: Colors.primary + '0D', borderRadius: Radius.md, padding: Spacing.md, marginTop: Spacing.lg, borderLeftWidth: 3, borderLeftColor: Colors.primary },
    acqTitleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginBottom: 10 },
    acqTitle:    { fontSize: 13, fontWeight: '800', color: Colors.text },
    acqTermRow:  { flexDirection: 'row', marginBottom: Spacing.sm },
    acqHint:     { fontSize: 10, color: Colors.muted, fontStyle: 'italic', marginBottom: 2 },
    hint:        { fontSize: 11.5, color: Colors.muted, lineHeight: 16, marginTop: 4, marginBottom: Spacing.sm },
    acqOption:   { backgroundColor: Colors.card, borderRadius: 10, padding: 10, marginTop: Spacing.sm, borderWidth: 1, borderColor: Colors.border },
    acqOptHeader:{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
    acqOptLabel: { fontSize: 12, fontWeight: '800', color: Colors.text },
    acqOptOwns:  { fontSize: 10, color: Colors.muted, fontWeight: '600' },
    acqLine:     { fontSize: 11, color: Colors.textSecondary, marginBottom: 3, lineHeight: 16 },
    acqVal:      { fontWeight: '700', color: Colors.text },
    acqFlag:     { fontSize: 11, fontWeight: '700', marginTop: 4 },
    acqVerdict:  { borderRadius: Radius.sm, borderWidth: 1, padding: 10, marginTop: Spacing.md, backgroundColor: Colors.primary + '12' },
    acqVerdictText: { fontSize: 11, fontWeight: '600', lineHeight: 16 },
    acqFlagBox: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, padding: 10, marginTop: Spacing.sm, backgroundColor: Colors.income + '10' },
    acqFlagBoxWarn: { borderColor: Colors.expense + '88', backgroundColor: Colors.expense + '12' },
    acqFlagBoxText: { flex: 1, fontSize: 11, color: Colors.textSecondary, lineHeight: 15 },
    btn:        { flex: 1, backgroundColor: Colors.primary, paddingVertical: 13, borderRadius: Radius.sm, alignItems: 'center' },
    btnSecondary: { backgroundColor: 'transparent', borderWidth: 1, borderColor: Colors.border },
    btnText:    { color: '#fff', fontWeight: 'bold', fontSize: 14 },
    btnSecText: { color: Colors.textSecondary, fontWeight: '600', fontSize: 14 },

    fab: {
        position: 'absolute', right: 20, bottom: 80,
        width: 54, height: 54, borderRadius: 27,
        backgroundColor: Colors.primary, alignItems: 'center', justifyContent: 'center',
        ...Shadow.md,
    },
    fabText: { fontSize: 28, color: '#fff', lineHeight: 32 },
});
