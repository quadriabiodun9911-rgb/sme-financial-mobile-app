import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
    SafeAreaView, ScrollView, View, Text,
    TouchableOpacity, StyleSheet, Modal,
    TextInput, KeyboardAvoidingView, Platform, useWindowDimensions,
    Animated, Easing, Image,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useApp } from '../contexts/AppContext';
import { getWorkspaceOwnerId } from '../utils/storage';
import { uploadInventoryItemPhoto, getInventoryItemPhotoSignedUrl } from '../utils/itemPhotos';
import { canDeleteRecords } from '../utils/rolePermissions';
import { auditEvents } from '../utils/auditLog';
import { Colors } from '../theme/colors';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import RadialGauge from '../components/RadialGauge';
import NextStepLink from '../components/NextStepLink';
import PeriodComparisonTable from '../components/PeriodComparisonTable';
import { suggestSolution } from '../utils/impactChain';
import { computeStockVelocity, computeInventoryValue, computeInventoryWriteDownTotal } from '../utils/stockVelocity';
import { applyStockIn, getEffectiveBatches, consumeFifo, recomputeCostPrice, addCountSurplusBatch } from '../utils/inventoryCosting';
import { computeDiscountAmount, DiscountType } from '../utils/saleDiscount';
import { computeDiscountSummary } from '../utils/inventorySalesTrend';
import { appendPriceChange, computeMarginPct } from '../utils/priceHistory';
import { appendStockCount, describeStockCount } from '../utils/stockCount';
import { computeInventoryPace, computeSlowMovingValue } from '../utils/inventoryIntelligence';
import { computeInventoryHealth } from '../utils/inventoryHealth';
import { computeDiscretionaryCash } from '../utils/discretionaryCash';
import { computeWorkingCapitalMetrics, computeUnlinkedInventoryCostPurchases, formatCurrency, latestTransactionDate } from '../utils/finance';
import { computeStockReconciliation } from '../utils/stockReconciliation';
import { computeDeliveryTracking } from '../utils/deliveryTracking';
import { buildBuyerFulfillmentSnapshotExport, BuyerFulfillmentItem } from '../utils/partnerSnapshotExport';
import { generatePDF, sharePDF } from '../utils/pdfExport';
import RecipeCostCalculator from '../components/RecipeCostCalculator';
import ProductionCostCalculator from '../components/ProductionCostCalculator';
import DateInput from '../components/DateInput';
import { InventoryItem, InventoryWriteDown, PendingDelivery } from '../types';
import { showAlert, confirmAction } from '../utils/webAlert';
import InventoryPricingTab from '../components/InventoryPricingTab';
import { localDateStr } from '../utils/localDate';
import { computeExpiringStock } from '../utils/foodExpiry';
import BarcodeScannerModal from '../components/BarcodeScannerModal';
import { matchInventoryBySku } from '../utils/barcodeMatch';
import { t } from '../utils/i18n';

type InventoryTab = 'stock' | 'analytics' | 'pricing';

type FormState = {
    name: string;
    sku: string;
    category: string;
    quantity: string;
    unit: string;
    costPrice: string;
    sellingPrice: string;
    lowStockThreshold: string;
    supplier: string;
    expiryDate: string;
    itemType: '' | 'raw_material' | 'finished_good';
    locationId: string;
    photoUrl?: string;
};

// Assigned the moment the Add form opens (see openAdd) so a photo can be
// uploaded against a real id before the item itself has ever been saved --
// addInventoryItem accepts this same id, so the row it creates lines up
// with whatever was already uploaded under it. Only ever read as a photo-
// upload target, never persisted as anything itself.
function genDraftItemId(): string {
    return `item-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const EMPTY_FORM: FormState = {
    name: '',
    sku: '',
    category: '',
    quantity: '',
    unit: '',
    costPrice: '',
    expiryDate: '',
    itemType: '',
    sellingPrice: '',
    lowStockThreshold: '5',
    supplier: '',
    locationId: '',
    photoUrl: undefined,
};

type StockInForm = {
    quantityAdded: string;
    costPerUnit: string;
    supplier: string;
    purchaseDate: string;
    // This lot's OWN expiry -- not the item's, and not pre-filled from
    // item.expiryDate, since a fresh purchase's shelf life has nothing to
    // do with whatever an earlier lot's date happened to be. Optional,
    // same as the Add/Edit form's field -- only entered for perishable
    // stock.
    expiryDate: string;
    recordCashPurchase: boolean;
};

const emptyStockInForm = (item: InventoryItem): StockInForm => ({
    quantityAdded: '',
    costPerUnit: item.costPrice != null ? String(item.costPrice) : '',
    supplier: item.supplier ?? '',
    purchaseDate: localDateStr(),
    expiryDate: '',
    recordCashPurchase: true,
});

type OrderForm = {
    quantity: string;
    supplier: string;
    expectedDeliveryDate: string;
    note: string;
};

const emptyOrderForm = (item: InventoryItem): OrderForm => ({
    quantity: '',
    supplier: item.supplier ?? '',
    expectedDeliveryDate: '',
    note: '',
});

type PriceChangeForm = {
    newPrice: string;
    effectiveDate: string;
    reason: string;
};

const emptyPriceChangeForm = (item: InventoryItem): PriceChangeForm => ({
    newPrice: item.sellingPrice != null ? String(item.sellingPrice) : '',
    effectiveDate: localDateStr(),
    reason: '',
});

type InventoryInsightTier = 'good' | 'warning' | 'critical';
interface InventoryInsight { tier: InventoryInsightTier; title: string; detail: string; }

const PRICE_CHANGE_REASONS = [
    'Supplier cost increased',
    'Market price changed',
    'Promotional pricing',
    'Business decision',
    'Other',
];

// A stock-level fill bar for one item card. "Full" is set at 3x the item's
// own low-stock threshold -- comfortably above the 1.2x point stockColor()
// already treats as a warning -- so the bar reads as "how much runway above
// the reorder line" rather than an arbitrary absolute scale. Owns its own
// Animated.Value so it grows in independently, same pattern as GoalsScreen.
function StockBar({ quantity, threshold, color }: { quantity: number; threshold: number; color: string }) {
    const full = Math.max(threshold * 3, 1);
    const pct = Math.min(quantity / full, 1) * 100;
    const anim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        Animated.timing(anim, {
            toValue: pct,
            duration: 600,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
        }).start();
    }, [pct]);
    return (
        <View style={styles.stockBarTrack}>
            <Animated.View style={[styles.stockBarFill, {
                backgroundColor: color,
                width: anim.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
            }]} />
        </View>
    );
}

export default function InventoryScreen() {
    const { inventory: allInventoryItems, addInventoryItem, updateInventoryItem, deleteInventoryItem, stockInInventory, linkInventoryCostTransaction, settings, navigate, addTransaction, transactions, finance, navParams, canViewFinancials, inventoryWriteDowns, addInventoryWriteDown, reverseInventoryWriteDown, stockAdjustments, addStockAdjustment, invoices, user, locations, selectedLocationId, userRole, isDemoMode, loans, bills, cashPockets, language } = useApp() as ReturnType<typeof useApp>;
    // Same tier as deleting a transaction or an invoice (see
    // canDeleteRecords's own doc comment) -- an invited 'staff' account is
    // meant to log sales and manage stock day-to-day, not erase the record
    // of either, so deleting an inventory item outright is locked out
    // alongside the rest of that tier rather than left open to anyone who
    // can reach this screen at all.
    const canDelete = canDeleteRecords(userRole);
    // Unlike Transaction/Invoice (one business-wide ledger, viewed through a
    // location lens), stock is genuinely separate per location -- the same
    // SKU at two shops is two real piles, not one record two locations
    // happened to touch. So this screen filters its one `inventory` array
    // once, here, rather than every read switching between a filtered and
    // unfiltered copy: with a Location selected, EVERY list, total, and
    // lookup below -- barcode scans included -- sees only that location's
    // stock (plus nothing else, by design: see Location's locationId
    // comment in types/index.ts). With "All Locations" selected
    // (selectedLocationId is null), nothing changes from before this
    // feature shipped.
    const inventory = useMemo(
        () => selectedLocationId ? allInventoryItems.filter(i => i.locationId === selectedLocationId) : allInventoryItems,
        [allInventoryItems, selectedLocationId],
    );
    const viewingLocation = useMemo(
        () => selectedLocationId ? locations.find(l => l.id === selectedLocationId) ?? null : null,
        [locations, selectedLocationId],
    );
    // 'staff' can open Inventory (STAFF_ALLOWED_SCREENS in rolePermissions.ts
    // -- "manage stock" is explicitly their job) but is documented app-wide
    // as having "no visibility into P&L, cash balance, bank/loan details"
    // (canViewFinancials's own comment). Cost/unit, Margin, and Stock Value
    // are P&L data derived from cost price -- unlike quantity, reorder
    // level, and selling price, which staff genuinely needs to do the job
    // -- and the whole Analytics/Pricing tabs are margin/profitability
    // analysis with nothing operational on them. None of this had a
    // canViewFinancials check anywhere in this screen before.
    const canSeeMargins = canViewFinancials;
    const { currency } = settings;

    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom
    // sheets so they don't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    const [activeTab, setActiveTab] = useState<InventoryTab>(
        (['stock', 'analytics', 'pricing'] as InventoryTab[]).includes(navParams?.tab as InventoryTab) ? (navParams!.tab as InventoryTab) : 'stock'
    );
    const [modalOpen, setModalOpen] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    // The Stock tab renders every item as its own heavy card (6 action
    // buttons, a metrics grid, a velocity row) inside one plain ScrollView
    // with no virtualization -- fine for a few dozen SKUs, but a catalog
    // in the hundreds mounts all of them at once on every screen open.
    // Capping the initial render and letting the owner reveal more is a
    // much smaller change than restructuring this screen's single
    // ScrollView (shared with the Analytics/Pricing tabs) into a FlatList.
    const [visibleItemCount, setVisibleItemCount] = useState(50);
    // Guards every confirmSell/confirmStockIn/confirmPriceChange/
    // confirmWriteDown/confirmCount/confirmAdjust below -- each is a
    // synchronous stock/cash mutation with no loading state on its button,
    // so a fast double-tap (common on mobile) could otherwise fire the same
    // handler twice before the modal closes and re-renders, e.g. selling
    // the last unit of an item twice and recording two income transactions
    // for one sale. Only one of these modals is ever open at a time, so one
    // shared ref is enough instead of a separate one per handler.
    const stockMutationRef = useRef(false);
    const savingItemRef = useRef(false);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);
    const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
    const [uploadingItemPhoto, setUploadingItemPhoto] = useState(false);
    const [draftItemId, setDraftItemId] = useState<string | null>(null);
    const [sellModal, setSellModal] = useState<{ item: InventoryItem } | null>(null);
    const [sellQty, setSellQty] = useState('');
    const [discountType, setDiscountType] = useState<DiscountType>('percentage');
    const [discountValue, setDiscountValue] = useState('');
    const [stockInModal, setStockInModal] = useState<{ item: InventoryItem } | null>(null);
    const [stockInForm, setStockInForm] = useState<StockInForm | null>(null);
    const [orderModal, setOrderModal] = useState<{ item: InventoryItem } | null>(null);
    const [orderForm, setOrderForm] = useState<OrderForm | null>(null);
    const [buyerSnapshotOpen, setBuyerSnapshotOpen] = useState(false);
    const [buyerSnapshotItemIds, setBuyerSnapshotItemIds] = useState<Set<string>>(new Set());
    const [priceModal, setPriceModal] = useState<{ item: InventoryItem } | null>(null);
    const [priceForm, setPriceForm] = useState<PriceChangeForm | null>(null);
    const [writeDownModal, setWriteDownModal] = useState<{ item: InventoryItem } | null>(null);
    const [writeDownNrv, setWriteDownNrv] = useState('');
    const [writeDownNote, setWriteDownNote] = useState('');
    const [countModal, setCountModal] = useState<{ item: InventoryItem } | null>(null);
    const [countQty, setCountQty] = useState('');
    const [countNote, setCountNote] = useState('');
    const [adjustModal, setAdjustModal] = useState<{ item: InventoryItem } | null>(null);
    const [adjustKind, setAdjustKind] = useState<'return' | 'damaged'>('return');
    const [adjustQty, setAdjustQty] = useState('');
    const [adjustRefund, setAdjustRefund] = useState(false);
    const [adjustNote, setAdjustNote] = useState('');
    const [linkModal, setLinkModal] = useState<{ transactionId: string; date: string; description: string; amount: number } | null>(null);
    const [linkItemId, setLinkItemId] = useState<string | null>(null);
    const [linkQty, setLinkQty] = useState('');
    // Scans a barcode straight into the SKU field on the Add/Edit form --
    // separate from restockScannerOpen below since they land in different
    // places (a form field vs an item lookup) even though both open the
    // same BarcodeScannerModal.
    const [skuScannerOpen, setSkuScannerOpen] = useState(false);
    // "Scan to Restock" from the list header -- looks the scanned code up
    // against every item's sku and jumps straight to that item's existing
    // Stock In modal, so restocking a product already in the catalog is
    // "point camera, done" instead of scrolling/searching the list by name.
    const [restockScannerOpen, setRestockScannerOpen] = useState(false);

    // ── Summary calculations ──────────────────────────────────────────────────
    // computeInventoryValue and the category breakdown both scan the full
    // inventory array -- memoized so a re-render triggered by unrelated
    // state (a modal opening, a form keystroke) doesn't redo those scans.
    const totalStockValue = useMemo(() => computeInventoryValue(inventory), [inventory]);
    const totalItems = inventory.length;
    const lowStockItems = useMemo(() => inventory.filter(item => item.quantity <= item.lowStockThreshold), [inventory]);
    const deliveryTracking = useMemo(() => computeDeliveryTracking(inventory), [inventory]);
    const stockReconciliation = useMemo(
        () => computeStockReconciliation(transactions, inventory.length > 0, currency),
        [transactions, inventory.length, currency]
    );
    // A bank-statement import can tag a row "Cost of Goods" (see
    // transactionCategorization.ts) but has no quantity to work with -- this
    // finds those so they can be applied to an actual item's stock levels
    // instead of just sitting in the transaction list unlinked. Restricted
    // to this location's own (or never-tagged) purchases when one is
    // selected -- otherwise a purchase tagged to another branch could be
    // linked to a visible item here, misattributing that branch's cost and
    // quantity into this one's stock.
    const unlinkedCostPurchases = useMemo(
        () => computeUnlinkedInventoryCostPurchases(transactions)
            .filter(p => !selectedLocationId || !p.locationId || p.locationId === selectedLocationId),
        [transactions, selectedLocationId],
    );

    const openLinkModal = (p: { transactionId: string; date: string; description: string; amount: number }) => {
        setLinkModal(p);
        setLinkItemId(inventory[0]?.id ?? null);
        setLinkQty('');
    };
    const confirmLink = () => {
        if (!linkModal || !linkItemId) return;
        const qty = parseFloat(linkQty);
        if (!qty || qty <= 0) { showAlert(t(language, 'inventoryEnterValidQuantityTitle'), 'How many units did this purchase add to stock?'); return; }
        const item = inventory.find(i => i.id === linkItemId);
        linkInventoryCostTransaction(linkModal.transactionId, linkItemId, qty);
        showAlert(t(language, 'inventoryLinkedTitle'), `"${linkModal.description}" was applied to ${item?.name ?? 'that item'}'s stock and won't be flagged again.`);
        setLinkModal(null); setLinkItemId(null); setLinkQty('');
    };

    // ── Analytics calculations ────────────────────────────────────────────────
    const { totalPotentialRevenue, grossProfitIfAllSold, overallMargin } = useMemo(() => {
        const revenue = inventory.reduce((sum, item) => sum + item.quantity * (item.sellingPrice ?? 0), 0);
        const profit = revenue - totalStockValue;
        return { totalPotentialRevenue: revenue, grossProfitIfAllSold: profit, overallMargin: computeMarginPct(revenue, totalStockValue) };
    }, [inventory, totalStockValue]);

    // Category breakdown
    const categories = useMemo(() => {
        const categoryMap = new Map<string, { items: InventoryItem[] }>();
        for (const item of inventory) {
            const cat = item.category || 'General';
            if (!categoryMap.has(cat)) categoryMap.set(cat, { items: [] });
            categoryMap.get(cat)!.items.push(item);
        }
        return Array.from(categoryMap.entries()).map(([cat, { items }]) => {
            const stockVal = computeInventoryValue(items);
            const avgMargin = items.length > 0
                ? items.reduce((s, i) => s + computeMarginPct(i.sellingPrice ?? 0, i.costPrice ?? 0), 0) / items.length
                : 0;
            return { cat, count: items.length, stockVal, avgMargin };
        });
    }, [inventory]);

    // Anchored to the business's own data timeline, not the real device
    // clock -- see latestTransactionDate's own comment. Shared by every
    // stock-velocity read on this screen so they all agree.
    const velocityReferenceDate = useMemo(() => latestTransactionDate(transactions) ?? new Date(), [transactions]);

    // Per-item stock velocity — computed once per inventory/transactions
    // change rather than inline in the render loop (computeStockVelocity
    // itself scans transactions per item, so leaving it unmemoized redid
    // that scan for every item on every render).
    const velocityByItemId = useMemo(
        () => new Map(inventory.map(item => [item.id, computeStockVelocity(item, transactions, 30, velocityReferenceDate)])),
        [inventory, transactions, velocityReferenceDate],
    );

    // Latest active (non-reversed) write-down per item -- an item can only
    // be written down once at a time in this UI (reverse before raising
    // another), so "latest" is really "the" active one.
    const activeWriteDownByItemId = useMemo(() => {
        const map = new Map<string, InventoryWriteDown>();
        for (const w of inventoryWriteDowns) {
            if (w.reversedAt) continue;
            map.set(w.inventoryItemId, w);
        }
        return map;
    }, [inventoryWriteDowns]);

    // All-time discount impact across every sale recorded through the Sell
    // button (same "Sell-only" scope as the rest of this screen's sales
    // analytics -- see inventorySalesTrend.ts).
    const discountSummary = useMemo(() => computeDiscountSummary(transactions), [transactions]);

    // Inventory Intelligence: how much cash is tied up, and whether it's
    // becoming a problem (slow-moving stock, purchases outpacing sales).
    const inventoryPace = useMemo(() => computeInventoryPace(transactions), [transactions]);
    const slowMovingValue = useMemo(() => computeSlowMovingValue(inventory, transactions, velocityReferenceDate), [inventory, transactions, velocityReferenceDate]);
    // Same Safe-to-Spend engine the Dashboard's own headline figure uses
    // (discretionaryCash.ts) -- so a reorder this screen calls "affordable"
    // can never disagree with what the Dashboard says is actually free to
    // spend right now. totalCash/emergencyBufferTarget mirror
    // DashboardScreen's own computation verbatim.
    const totalCash = useMemo(() => (cashPockets ?? []).reduce((s, p) => s + p.amount, 0), [cashPockets]);
    const emergencyBufferTarget = parseFloat(settings?.minReserve || '') || 0;
    const discretionaryCash = useMemo(
        () => computeDiscretionaryCash(transactions, (finance?.cashBalance ?? 0) + totalCash, loans ?? [], bills ?? [], invoices ?? [], 0, new Date(), emergencyBufferTarget),
        [transactions, finance?.cashBalance, totalCash, loans, bills, invoices, emergencyBufferTarget],
    );
    const inventoryHealth = useMemo(
        () => computeInventoryHealth(inventory, transactions, finance?.cashBalance ?? 0, currency, discretionaryCash.discretionaryCash),
        [inventory, transactions, finance?.cashBalance, currency, discretionaryCash.discretionaryCash],
    );
    // Food Service only -- see foodExpiry.ts's own comment for why
    // perishability needs a separate signal from Inventory Health's
    // cash-tied-up framing above.
    const expiringStock = useMemo(() => computeExpiringStock(inventory), [inventory]);
    const workingCapital = useMemo(() => computeWorkingCapitalMetrics(transactions, invoices), [transactions, invoices]);
    const totalWorkingCapitalTiedUp = (finance?.cashBalance ?? 0) + totalStockValue + workingCapital.accountsReceivable;

    const inventoryInsights: InventoryInsight[] = useMemo(() => {
        const list: InventoryInsight[] = [];
        const riskyCount = inventory.filter(i => i.quantity <= i.lowStockThreshold).length;
        if (riskyCount > 0) {
            list.push({
                tier: 'critical', title: t(language, 'inventoryLowStockRiskTitle'),
                detail: `${riskyCount} product${riskyCount !== 1 ? 's are' : ' is'} approaching or at stock-out.`,
            });
        }
        if (slowMovingValue > 0) {
            list.push({
                tier: 'warning', title: t(language, 'inventoryCashTiedUpSlowMovingTitle'),
                detail: `${formatCurrency(slowMovingValue, currency)} of inventory has had limited movement over the last 30 days.`,
            });
        }
        const { purchaseGrowthPct, salesGrowthPct } = inventoryPace;
        if (purchaseGrowthPct !== null && salesGrowthPct !== null && purchaseGrowthPct > salesGrowthPct) {
            list.push({
                tier: 'warning', title: t(language, 'inventoryGrowingFasterThanSalesTitle'),
                detail: `Stock purchases ${purchaseGrowthPct >= 0 ? 'rose' : 'fell'} ${Math.abs(purchaseGrowthPct).toFixed(0)}% this month, while sales ${salesGrowthPct >= 0 ? 'grew' : 'fell'} ${Math.abs(salesGrowthPct).toFixed(0)}%.`,
            });
        }
        if (list.length === 0) {
            list.push({ tier: 'good', title: t(language, 'inventoryHealthyStockTitle'), detail: 'Your inventory level is within a healthy range, and nothing is moving unusually slowly.' });
        }
        return list;
    }, [inventory, slowMovingValue, inventoryPace, currency, language]);
    const insightColor = (tier: InventoryInsightTier) => tier === 'good' ? Colors.income : tier === 'critical' ? Colors.expense : Colors.warning;
    const inventoryHealthColor = (status: typeof inventoryHealth.status) =>
        status === 'good' ? Colors.income : status === 'warning' ? Colors.warning : Colors.expense;

    // Best margin items (top 3)
    const itemsWithMargin = inventory.map(item => ({
        ...item,
        margin: computeMarginPct(item.sellingPrice ?? 0, item.costPrice ?? 0),
    }));
    const bestMarginItems = [...itemsWithMargin].sort((a, b) => b.margin - a.margin).slice(0, 3);
    const lowMarginItems  = itemsWithMargin.filter(i => i.margin < 10);

    // Stock health score
    const outOfStockCount = inventory.filter(i => i.quantity === 0).length;
    const lowStockCount   = inventory.filter(i => i.quantity > 0 && i.quantity <= i.lowStockThreshold).length;
    let stockHealth = 100 - (outOfStockCount > 0 ? 20 : 0) - lowStockCount * 10;
    stockHealth = Math.max(0, Math.min(100, stockHealth));
    const healthColor = stockHealth >= 80 ? Colors.income : stockHealth >= 50 ? Colors.warning : Colors.expense;

    const stockHealthAnim = useRef(new Animated.Value(0)).current;
    const [animatedStockHealth, setAnimatedStockHealth] = useState(0);
    useEffect(() => {
        const id = stockHealthAnim.addListener(({ value }) => setAnimatedStockHealth(value));
        Animated.timing(stockHealthAnim, { toValue: stockHealth, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
        return () => stockHealthAnim.removeListener(id);
    }, [stockHealth]);

    // ── Modal helpers ─────────────────────────────────────────────────────────
    const openAdd = () => {
        savingItemRef.current = false;
        setEditingId(null);
        // Generated up front so a photo can be attached in the SAME Add
        // flow, before this item has ever been saved -- see genDraftItemId's
        // own comment.
        setDraftItemId(genDraftItemId());
        // Defaults to whatever Location the Header is currently switched to
        // -- stock just added is almost always sitting at the location
        // you're looking at, not "Unassigned."
        setForm({ ...EMPTY_FORM, locationId: selectedLocationId ?? '' });
        setModalOpen(true);
    };

    const openEdit = (item: InventoryItem) => {
        savingItemRef.current = false;
        setEditingId(item.id);
        setForm({
            name: item.name,
            sku: item.sku ?? '',
            category: item.category,
            quantity: String(item.quantity),
            unit: item.unit,
            costPrice: item.costPrice != null ? String(item.costPrice) : '',
            sellingPrice: item.sellingPrice != null ? String(item.sellingPrice) : '',
            lowStockThreshold: String(item.lowStockThreshold),
            supplier: item.supplier ?? '',
            expiryDate: item.expiryDate ?? '',
            itemType: item.itemType ?? '',
            locationId: item.locationId ?? '',
            photoUrl: item.photoUrl,
        });
        setModalOpen(true);
    };

    const closeModal = () => {
        setModalOpen(false);
        setEditingId(null);
        setDraftItemId(null);
        setForm(EMPTY_FORM);
    };

    // Refreshes the preview's signed URL whenever the form's photoUrl
    // changes (opening the edit form for an item that has one, or just
    // having uploaded/replaced one) -- a signed URL is time-limited, so
    // this is never persisted, only ever requested fresh for display.
    useEffect(() => {
        let cancelled = false;
        if (!form.photoUrl) { setPhotoPreviewUrl(null); return; }
        getInventoryItemPhotoSignedUrl(form.photoUrl).then(url => { if (!cancelled) setPhotoPreviewUrl(url); });
        return () => { cancelled = true; };
    }, [form.photoUrl]);

    const uploadItemPhotoFromBase64 = async (base64: string, contentType: string) => {
        // editingId for an existing item; draftItemId (set by openAdd, see
        // its own comment) for a brand-new one still being filled in --
        // either way there's a real id to upload against before Save is
        // ever tapped.
        const targetId = editingId ?? draftItemId;
        if (!targetId) return;
        setUploadingItemPhoto(true);
        try {
            const ownerUserId = await getWorkspaceOwnerId();
            if (!ownerUserId) {
                showAlert(t(language, 'inventoryCouldNotSavePhotoTitle'), 'Could not verify your account. Please try again.');
                return;
            }
            const result = await uploadInventoryItemPhoto(ownerUserId, targetId, base64, contentType);
            if (!result.ok || !result.path) {
                showAlert(t(language, 'inventoryCouldNotSavePhotoTitle'), result.error || 'Please try again.');
                return;
            }
            // Only an EXISTING item can be patched directly -- a draft
            // (editingId null) has no row in `inventory` yet for
            // updateInventoryItem to find; its photoUrl instead rides along
            // in `form` until submitForm's own payload saves it with the
            // rest of the new item.
            if (editingId) updateInventoryItem(editingId, { photoUrl: result.path });
            setForm(f => ({ ...f, photoUrl: result.path }));
        } finally {
            setUploadingItemPhoto(false);
        }
    };

    const captureItemPhotoNative = async (source: 'camera' | 'library') => {
        try {
            const perm = source === 'camera'
                ? await ImagePicker.requestCameraPermissionsAsync()
                : await ImagePicker.requestMediaLibraryPermissionsAsync();
            if (!perm.granted) {
                showAlert(t(language, 'inventoryPermissionNeededTitle'), source === 'camera' ? 'Camera permission is needed to photograph this item.' : 'Photo library permission is needed to pick a photo.');
                return;
            }
            const pick = source === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
            const result = await pick({ mediaTypes: ImagePicker.MediaTypeOptions.Images, base64: true, quality: 0.7 });
            if (result.canceled || !result.assets?.[0]?.base64) return;
            await uploadItemPhotoFromBase64(result.assets[0].base64, 'image/jpeg');
        } catch (e: any) {
            showAlert(t(language, 'inventoryCouldNotOpenCameraGalleryTitle'), e?.message || 'Please try again.');
        }
    };

    // Web -- hidden file input, same pattern as CheckoutScreen's own
    // post-sale photo capture.
    const captureItemPhotoWeb = (useCamera: boolean) => {
        if (typeof document === 'undefined') return;
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        if (useCamera) input.setAttribute('capture', 'environment');
        input.onchange = async (e: any) => {
            const file: File = e.target?.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = async () => {
                const result = String(reader.result || '');
                const idx = result.indexOf(',');
                const base64 = idx >= 0 ? result.slice(idx + 1) : result;
                await uploadItemPhotoFromBase64(base64, file.type || 'image/jpeg');
            };
            reader.onerror = () => showAlert(t(language, 'inventoryCouldNotReadPhotoTitle'), 'Please try again.');
            reader.readAsDataURL(file);
        };
        input.click();
    };

    const captureItemPhoto = (source: 'camera' | 'library') =>
        Platform.OS === 'web' ? captureItemPhotoWeb(source === 'camera') : captureItemPhotoNative(source);

    const handleSkuScanned = (code: string) => {
        setForm(f => ({ ...f, sku: code.trim() }));
        setSkuScannerOpen(false);
    };

    const handleRestockScanned = (code: string) => {
        const match = matchInventoryBySku(inventory, code);
        setRestockScannerOpen(false);
        if (match) {
            openStockIn(match);
        } else {
            confirmAction(
                t(language, 'inventoryNoItemFoundConfirmTitle'),
                `No inventory item has the barcode "${code.trim()}". Add it as a new item?`,
                t(language, 'inventoryAddNewItemBtn'),
                () => { openAdd(); setForm(f => ({ ...f, sku: code.trim() })); },
                false,
            );
        }
    };

    const submitForm = () => {
        if (savingItemRef.current) return;
        const qty = parseFloat(form.quantity);
        const costRaw = parseFloat(form.costPrice);
        const sell = parseFloat(form.sellingPrice);
        // Not `|| 5` -- that silently overwrote an explicit, meaningful "0"
        // (only alert when this item is completely out of stock) back to 5
        // on every single save, since 0 is falsy. Only an actually blank or
        // invalid field falls back to the default; a real 0 is honored.
        const parsedThreshold = parseFloat(form.lowStockThreshold);
        const threshold = form.lowStockThreshold.trim() !== '' && !isNaN(parsedThreshold) ? parsedThreshold : 5;

        if (!form.name.trim()) { showAlert(t(language, 'inventoryValidationTitle'), 'Item name is required.'); return; }
        if (isNaN(qty) || qty < 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a valid quantity.'); return; }
        // A role without canSeeMargins never sees the cost-price field above
        // (it's hidden, not just blanked), so it can't be validated the same
        // way: editing an existing item still carries its real cost through
        // untouched (form.costPrice was prefilled by openEdit before this
        // modal ever rendered for them), but a brand-new item has nothing
        // to prefill, and blocking the add over a field they have no way to
        // fill in would lock staff out of adding stock entirely. Falls back
        // to 0 in that case -- the owner/accountant can set the real cost
        // later from their own view of this same screen.
        if (canSeeMargins && (isNaN(costRaw) || costRaw < 0)) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a valid cost price.'); return; }
        const cost = !isNaN(costRaw) && costRaw >= 0 ? costRaw : 0;
        if (isNaN(sell) || sell < 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a valid selling price.'); return; }
        savingItemRef.current = true;

        const payload = {
            name: form.name.trim(),
            sku: form.sku.trim() || undefined,
            category: form.category.trim() || 'General',
            quantity: qty,
            unit: form.unit.trim() || 'pcs',
            costPrice: cost,
            sellingPrice: sell,
            lowStockThreshold: threshold,
            supplier: form.supplier.trim() || undefined,
            expiryDate: form.expiryDate.trim() || undefined,
            itemType: form.itemType || undefined,
            locationId: form.locationId || undefined,
        };

        if (editingId) {
            // A plain Edit is a manual override -- "this is the truth now,"
            // the same tool a Count uses but without needing a reason/note.
            // Rather than silently leave stale batches whose total no
            // longer matches the quantity just typed, whose costs no
            // longer match what the average now claims, OR whose expiry
            // date is no longer what was just entered (batch-aware expiry
            // reads each batch's own date, not item.expiryDate -- leaving
            // batches untouched here would silently keep the OLD date
            // driving alerts even after the owner corrected it), any of
            // those three changes collapses batches to a single new one
            // reflecting exactly what was just entered -- same tradeoff
            // Count's surplus path already makes: no real purchase record
            // exists for a manual override, so per-batch history can't be
            // preserved through one. Editing anything else (name, price,
            // reorder level, ...) leaves batches untouched.
            const current = inventory.find(i => i.id === editingId);
            const changedStock = !!current && (qty !== current.quantity || cost !== current.costPrice || (payload.expiryDate ?? '') !== (current.expiryDate ?? ''));
            const now = new Date().toISOString();
            updateInventoryItem(editingId, {
                ...payload,
                ...(changedStock ? {
                    batches: qty > 0 ? [{
                        id: `manual-edit-${now}`,
                        quantity: qty,
                        remainingQuantity: qty,
                        costPrice: cost,
                        expiryDate: payload.expiryDate,
                        purchaseDate: localDateStr(),
                        createdAt: now,
                    }] : [],
                } : {}),
            });
        } else {
            // id: draftItemId -- so this row lines up with whatever photo
            // was already uploaded against it before Save was tapped (see
            // openAdd/uploadItemPhotoFromBase64's own comments).
            addInventoryItem({ ...payload, id: draftItemId ?? undefined, photoUrl: form.photoUrl });
        }
        closeModal();
    };

    const confirmDelete = (item: InventoryItem) => {
        confirmAction(t(language, 'inventoryDeleteItemConfirmTitle'), `Remove "${item.name}" from inventory?`, t(language, 'delete'), () => {
            deleteInventoryItem(item.id);
            if (!isDemoMode) auditEvents.inventoryDelete(item.id, item.name);
        });
    };

    const openSell = (item: InventoryItem) => {
        stockMutationRef.current = false;
        setSellModal({ item });
        setSellQty('');
        setDiscountType('percentage');
        setDiscountValue('');
    };

    const closeSellModal = () => {
        setSellModal(null);
        setSellQty('');
        setDiscountValue('');
    };

    const confirmSell = () => {
        if (stockMutationRef.current) return;
        if (!sellModal) return;
        const { item } = sellModal;
        const qty = parseFloat(sellQty);
        if (isNaN(qty) || qty <= 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a valid quantity.'); return; }
        if (qty > item.quantity) { showAlert(t(language, 'inventoryValidationTitle'), `Only ${item.quantity} ${item.unit} in stock.`); return; }
        stockMutationRef.current = true;
        const subtotal = qty * (item.sellingPrice ?? 0);
        const discAmount = computeDiscountAmount(subtotal, discountType, parseFloat(discountValue) || 0);
        // FIFO: this sale draws from the OLDEST batch(es) first, so its real
        // cost of goods sold is whatever those specific units actually cost
        // -- not the item's blended average, which can be higher or lower
        // than what's really leaving the shelf. costPrice is then
        // recomputed from whatever batches remain, so it keeps being an
        // accurate average of what's still in stock for every other screen
        // that reads it.
        const { batches: newBatches, totalCost } = consumeFifo(getEffectiveBatches(item), qty);
        const newCostPrice = recomputeCostPrice(newBatches, item.costPrice);
        updateInventoryItem(item.id, { quantity: item.quantity - qty, batches: newBatches, costPrice: newCostPrice });
        addTransaction({
            type: 'income',
            amount: subtotal - discAmount,
            description: `Sale: ${item.name}`,
            category: 'Sales',
            date: localDateStr(),
            status: 'paid',
            transactionCategory: 'sale',
            costOfGoodsSold: totalCost,
            inventoryItemId: item.id,
            unitsSold: qty,
            discountAmount: discAmount > 0 ? discAmount : undefined,
            locationId: item.locationId,
        });
        closeSellModal();
        showAlert(t(language, 'recorded'), `${qty} ${item.unit} of ${item.name} sold.`);
    };

    const openStockIn = (item: InventoryItem) => {
        stockMutationRef.current = false;
        setStockInModal({ item });
        setStockInForm(emptyStockInForm(item));
    };

    const confirmStockIn = () => {
        if (stockMutationRef.current) return;
        if (!stockInModal || !stockInForm) return;
        const { item } = stockInModal;
        const qtyAdded = parseFloat(stockInForm.quantityAdded);
        const cost = parseFloat(stockInForm.costPerUnit);
        if (isNaN(qtyAdded) || qtyAdded <= 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a valid quantity received.'); return; }
        if (isNaN(cost) || cost < 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a valid cost per unit.'); return; }
        stockMutationRef.current = true;
        stockInInventory(item.id, {
            quantityAdded: qtyAdded,
            costPerUnit: cost,
            supplier: stockInForm.supplier.trim() || undefined,
            purchaseDate: stockInForm.purchaseDate || localDateStr(),
            expiryDate: stockInForm.expiryDate.trim() || undefined,
            recordCashPurchase: stockInForm.recordCashPurchase,
        });
        setStockInModal(null);
        setStockInForm(null);
        showAlert(t(language, 'inventoryStockInRecordedTitle'), `${qtyAdded} ${item.unit} added to ${item.name}.`);
    };

    const openOrder = (item: InventoryItem) => {
        setOrderModal({ item });
        setOrderForm(emptyOrderForm(item));
    };

    const confirmOrder = () => {
        if (!orderModal || !orderForm) return;
        const { item } = orderModal;
        const qty = parseFloat(orderForm.quantity);
        if (isNaN(qty) || qty <= 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a valid quantity ordered.'); return; }
        if (!orderForm.expectedDeliveryDate.trim()) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter the expected delivery date.'); return; }
        const entry: PendingDelivery = {
            id: `delivery-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            quantity: qty,
            supplier: orderForm.supplier.trim() || undefined,
            orderedDate: localDateStr(),
            expectedDeliveryDate: orderForm.expectedDeliveryDate.trim(),
            note: orderForm.note.trim() || undefined,
        };
        updateInventoryItem(item.id, { pendingDeliveries: [...(item.pendingDeliveries ?? []), entry] });
        setOrderModal(null);
        setOrderForm(null);
        showAlert(t(language, 'inventoryOrderRecordedTitle'), `Expecting ${qty} ${item.unit} of ${item.name} by ${entry.expectedDeliveryDate}.`);
    };

    // Deliberately decoupled from Stock In -- confirming an order arrived
    // is a different real-world event from logging what was physically
    // received (and the real quantity/cost can differ from the order), so
    // this never touches quantity/batches itself. The owner still does a
    // separate Stock In once they've checked what actually showed up.
    const markDeliveryReceived = (item: InventoryItem, deliveryId: string) => {
        const updated = (item.pendingDeliveries ?? []).map(d =>
            d.id === deliveryId ? { ...d, receivedAt: new Date().toISOString() } : d
        );
        updateInventoryItem(item.id, { pendingDeliveries: updated });
    };

    const toggleBuyerSnapshotItem = (id: string) => {
        setBuyerSnapshotItemIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    // Scoped to only the item(s) the owner picks -- never the whole
    // catalog, and never pricing/cost/margin, see
    // buildBuyerFulfillmentSnapshotExport's own comment for why. A buyer
    // asking "can you fulfil my order" only needs stock + sales track
    // record for the specific product(s) in question.
    const confirmBuyerSnapshot = async () => {
        const picked = inventory.filter(i => buyerSnapshotItemIds.has(i.id));
        if (picked.length === 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Select at least one item to share.'); return; }
        try {
            const items: BuyerFulfillmentItem[] = picked.map(item => {
                const velocity = computeStockVelocity(item, transactions, 30, velocityReferenceDate);
                const saleDescription = `Sale: ${item.name}`;
                const totalUnitsSoldAllTime = transactions
                    .filter(tx => tx.type === 'income' && tx.transactionCategory === 'sale'
                        && (tx.inventoryItemId ? tx.inventoryItemId === item.id : tx.description === saleDescription))
                    .reduce((s, tx) => s + (tx.unitsSold ?? 0), 0);
                return {
                    name: item.name,
                    unit: item.unit,
                    currentStock: item.quantity,
                    avgDailyUnitsSold: velocity.avgDailyUnitsSold,
                    daysOfStockLeft: velocity.daysOfStockLeft,
                    velocityTier: velocity.tier,
                    totalUnitsSoldAllTime,
                };
            });
            const exportData = buildBuyerFulfillmentSnapshotExport(user?.businessName ?? 'My Business', user?.daysActive ?? 0, items);
            const filePath = await generatePDF(exportData);
            await sharePDF(filePath, exportData.title);
            setBuyerSnapshotOpen(false);
            setBuyerSnapshotItemIds(new Set());
        } catch (e) {
            showAlert(t(language, 'error'), 'Failed to generate the fulfillment snapshot. Please try again.');
        }
    };

    const openPriceChange = (item: InventoryItem) => {
        stockMutationRef.current = false;
        setPriceModal({ item });
        setPriceForm(emptyPriceChangeForm(item));
    };

    const confirmPriceChange = () => {
        if (stockMutationRef.current) return;
        if (!priceModal || !priceForm) return;
        const { item } = priceModal;
        const newPrice = parseFloat(priceForm.newPrice);
        if (isNaN(newPrice) || newPrice < 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a valid selling price.'); return; }
        if (newPrice === item.sellingPrice) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a price different from the current one.'); return; }
        stockMutationRef.current = true;
        const priceHistory = appendPriceChange(item, newPrice, priceForm.effectiveDate || localDateStr(), priceForm.reason || undefined);
        updateInventoryItem(item.id, { sellingPrice: newPrice, priceHistory });
        setPriceModal(null);
        setPriceForm(null);
        showAlert(t(language, 'inventoryPriceUpdatedTitle'), `${item.name} is now ${currency}${newPrice.toLocaleString()}/unit.`);
    };

    const openWriteDown = (item: InventoryItem) => {
        stockMutationRef.current = false;
        setWriteDownModal({ item });
        setWriteDownNrv(item.sellingPrice != null ? String(item.sellingPrice) : '');
        setWriteDownNote('');
    };

    const confirmWriteDown = () => {
        if (stockMutationRef.current) return;
        if (!writeDownModal) return;
        const { item } = writeDownModal;
        const nrv = parseFloat(writeDownNrv);
        if (isNaN(nrv) || nrv < 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter a valid net realisable value.'); return; }
        if (nrv >= item.costPrice) { showAlert(t(language, 'inventoryValidationTitle'), 'Net realisable value must be below cost for a write-down -- this stock isn\'t impaired at this estimate.'); return; }
        stockMutationRef.current = true;
        addInventoryWriteDown(item.id, nrv, localDateStr(), item.name, writeDownNote.trim() || undefined);
        setWriteDownModal(null);
        setWriteDownNrv('');
        setWriteDownNote('');
        showAlert(t(language, 'inventoryWriteDownRecordedTitle'), `${item.name}'s stock is now carried at its estimated net realisable value.`);
    };

    const confirmReverseWriteDown = (item: InventoryItem, writeDownId: string) => {
        confirmAction(t(language, 'inventoryReverseWriteDownConfirmTitle'), `Reverse the write-down on "${item.name}"? It will go back to being carried at cost.`, t(language, 'inventoryReverseBtn'), () => reverseInventoryWriteDown(writeDownId));
    };

    const openCount = (item: InventoryItem) => {
        stockMutationRef.current = false;
        setCountModal({ item });
        setCountQty(String(item.quantity));
        setCountNote('');
    };

    const confirmCount = () => {
        if (stockMutationRef.current) return;
        if (!countModal) return;
        const { item } = countModal;
        const actual = parseFloat(countQty);
        if (isNaN(actual) || actual < 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter what you actually counted.'); return; }
        stockMutationRef.current = true;
        const entry = appendStockCount(item, actual, localDateStr(), countNote.trim() || undefined);
        // A count below records reconciles as shrinkage -- consumed FIFO
        // like a sale, oldest stock first, just with no sale/COGS
        // transaction attached (nothing was sold, it's just gone). A count
        // ABOVE records as found stock with no purchase record behind it,
        // so it becomes its own batch at the item's current average cost --
        // there's no real receipt to attribute a truer cost to.
        const currentBatches = getEffectiveBatches(item);
        const diff = actual - item.quantity;
        const newBatches = diff < 0
            ? consumeFifo(currentBatches, -diff).batches
            : addCountSurplusBatch(currentBatches, diff, item.costPrice, localDateStr());
        updateInventoryItem(item.id, {
            quantity: actual,
            batches: newBatches,
            costPrice: recomputeCostPrice(newBatches, item.costPrice),
            stockCountHistory: [...(item.stockCountHistory ?? []), entry],
        });
        setCountModal(null);
        setCountQty('');
        setCountNote('');
        showAlert(entry.differenceUnits === 0 ? t(language, 'inventoryCountMatchesTitle') : t(language, 'inventoryCountRecordedTitle'), describeStockCount(entry, item.unit));
    };

    const openAdjust = (item: InventoryItem, kind: 'return' | 'damaged') => {
        stockMutationRef.current = false;
        setAdjustModal({ item });
        setAdjustKind(kind);
        setAdjustQty('');
        setAdjustRefund(false);
        setAdjustNote('');
    };

    const confirmAdjust = () => {
        if (stockMutationRef.current) return;
        if (!adjustModal) return;
        const { item } = adjustModal;
        const qty = parseFloat(adjustQty);
        if (isNaN(qty) || qty <= 0) { showAlert(t(language, 'inventoryValidationTitle'), 'Enter how many units.'); return; }
        if (adjustKind === 'damaged' && qty > item.quantity) { showAlert(t(language, 'inventoryValidationTitle'), `Only ${item.quantity} ${item.unit} on hand -- can't record more than that as damaged or lost.`); return; }
        stockMutationRef.current = true;
        addStockAdjustment(item.id, adjustKind, qty, localDateStr(), {
            refundIssued: adjustKind === 'return' ? adjustRefund : undefined,
            note: adjustNote.trim() || undefined,
        });
        setAdjustModal(null);
        setAdjustQty('');
        setAdjustRefund(false);
        setAdjustNote('');
        showAlert(
            adjustKind === 'return' ? t(language, 'inventoryReturnRecordedTitle') : t(language, 'inventoryDamagedLostStockRecordedTitle'),
            adjustKind === 'return'
                ? `${qty} ${item.unit} of ${item.name} added back to stock.${adjustRefund ? ' Refund logged as an expense.' : ''}`
                : `${qty} ${item.unit} of ${item.name} removed from stock.`
        );
    };

    // ── Stock colour helper ───────────────────────────────────────────────────
    const stockColor = (item: InventoryItem): string => {
        if (item.quantity <= item.lowStockThreshold) return Colors.expense;
        if (item.quantity <= item.lowStockThreshold * 1.2) return Colors.warning;
        return Colors.textPrimary;
    };

    // ── Margin colour helper ──────────────────────────────────────────────────
    const marginColor = (pct: number): string => {
        if (pct >= 20) return Colors.income;
        if (pct >= 10) return Colors.warning;
        return Colors.expense;
    };

    // ── Stock velocity helpers ────────────────────────────────────────────────
    const velocityColor = (tier: ReturnType<typeof computeStockVelocity>['tier']): string => {
        if (tier === 'fast') return Colors.warning;
        if (tier === 'moderate') return Colors.income;
        if (tier === 'slow') return Colors.expense;
        return Colors.textMuted;
    };
    const velocityIcon = (tier: ReturnType<typeof computeStockVelocity>['tier']): IconName => {
        if (tier === 'fast') return 'zap';
        if (tier === 'moderate') return 'activity';
        if (tier === 'slow') return 'trending-down';
        return 'info';
    };

    return (
        <SafeAreaView style={styles.safe}>
            <Header />

            {/* ── Tab bar ─────────────────────────────────────────────────── */}
            <View style={styles.tabBar}>
                <TouchableOpacity
                    style={[styles.tabBtn, activeTab === 'stock' && styles.tabBtnActive]}
                    onPress={() => setActiveTab('stock')}
                >
                    <Text style={[styles.tabText, activeTab === 'stock' && styles.tabTextActive]}>{t(language, 'inventoryStockLabel')}</Text>
                </TouchableOpacity>
                {canSeeMargins && (
                    <TouchableOpacity
                        style={[styles.tabBtn, activeTab === 'analytics' && styles.tabBtnActive]}
                        onPress={() => setActiveTab('analytics')}
                    >
                        <Text style={[styles.tabText, activeTab === 'analytics' && styles.tabTextActive]}>{t(language, 'inventoryAnalyticsLabel')}</Text>
                    </TouchableOpacity>
                )}
                {canSeeMargins && (
                    <TouchableOpacity
                        style={[styles.tabBtn, activeTab === 'pricing' && styles.tabBtnActive]}
                        onPress={() => setActiveTab('pricing')}
                    >
                        <Text style={[styles.tabText, activeTab === 'pricing' && styles.tabTextActive]}>{t(language, 'inventoryPricingLabel')}</Text>
                    </TouchableOpacity>
                )}
            </View>

            <ScrollView style={styles.scroll} contentContainerStyle={styles.pad}>

                {/* ── Title row ──────────────────────────────────────────── */}
                <View style={styles.titleRow}>
                    <Text style={styles.title}>{t(language, 'inventoryScreenTitle')}</Text>
                    <View style={styles.titleActions}>
                        <TouchableOpacity style={styles.scanBtn} onPress={() => setRestockScannerOpen(true)}>
                            <Icon name="camera" size={15} color={Colors.primary} />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.scanBtn} onPress={() => setBuyerSnapshotOpen(true)}>
                            <Icon name="share-2" size={15} color={Colors.primary} />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.addBtn} onPress={openAdd}>
                            <Text style={styles.addBtnText}>+ {t(language, 'inventoryAddItemSubmitBtn')}</Text>
                        </TouchableOpacity>
                    </View>
                </View>

                {viewingLocation && (
                    <View style={styles.locationBanner}>
                        <Icon name="map-pin" size={12} color={Colors.primary} />
                        <Text style={styles.locationBannerText}>
                            {t(language, 'inventoryShowingLocationPrefix')} {viewingLocation.name} {t(language, 'inventoryShowingLocationSuffix')}
                        </Text>
                    </View>
                )}

                {/* ── STOCK TAB ──────────────────────────────────────────── */}
                {activeTab === 'stock' && (
                    <>
                        {/* Summary cards */}
                        <View style={styles.summaryRow}>
                            {canSeeMargins && (
                                <View style={[styles.summaryCard, styles.flex]}>
                                    <Text style={styles.summaryLabel}>{t(language, 'inventoryStockValueLabel')}</Text>
                                    <Text style={[styles.summaryVal, { color: Colors.asset }]}>
                                        {currency}{totalStockValue.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                                    </Text>
                                </View>
                            )}
                            <View style={[styles.summaryCard, styles.flex]}>
                                <Text style={styles.summaryLabel}>{t(language, 'inventoryTotalItemsLabel')}</Text>
                                <Text style={[styles.summaryVal, { color: Colors.textPrimary }]}>{totalItems}</Text>
                            </View>
                            <View style={[styles.summaryCard, styles.flex]}>
                                <Text style={styles.summaryLabel}>{t(language, 'inventoryLowStockLabel')}</Text>
                                <Text style={[styles.summaryVal, { color: lowStockItems.length > 0 ? Colors.expense : Colors.income }]}>
                                    {lowStockItems.length}
                                </Text>
                            </View>
                        </View>

                        {/* Low stock alert */}
                        {lowStockItems.length > 0 && (
                            <View style={styles.lowStockBanner}>
                                <Icon name="alert-triangle" size={14} color={Colors.warning} />
                                <Text style={styles.lowStockBannerText}>
                                    {lowStockItems.length} item{lowStockItems.length > 1 ? 's' : ''} {lowStockItems.length > 1 ? 'are' : 'is'} running low — reorder soon
                                </Text>
                            </View>
                        )}

                        {/* Stock reconciliation -- sales revenue with no matching
                            inventory record, see stockReconciliation.ts */}
                        {stockReconciliation.show && stockReconciliation.summary && (
                            <View style={styles.lowStockBanner}>
                                <Icon name="alert-triangle" size={14} color={Colors.warning} />
                                <Text style={styles.lowStockBannerText}>{stockReconciliation.summary}</Text>
                            </View>
                        )}

                        {/* Overdue / upcoming deliveries -- see deliveryTracking.ts.
                            Shown to every role, not just canSeeMargins, since
                            "did the order show up" is an operational question,
                            not a margin one. */}
                        {deliveryTracking.overdue.length > 0 && (
                            <View style={[styles.lowStockBanner, { backgroundColor: 'rgba(239,68,68,0.1)' }]}>
                                <Icon name="truck" size={14} color={Colors.expense} />
                                <Text style={[styles.lowStockBannerText, { color: Colors.expense }]}>
                                    {deliveryTracking.overdue.length} {deliveryTracking.overdue.length === 1 ? 'delivery is' : 'deliveries are'} overdue
                                </Text>
                            </View>
                        )}
                        {(deliveryTracking.overdue.length > 0 || deliveryTracking.upcoming.length > 0) && (
                            <View style={styles.analyticsCard}>
                                <Text style={styles.analyticsCardTitle}>{t(language, 'inventoryIncomingDeliveriesTitle')}</Text>
                                <Text style={styles.cardSubtitle}>Orders you've recorded as on the way -- tap Mark Received once the goods actually arrive, then use Stock In to log what you got.</Text>
                                {deliveryTracking.overdue.map(f => (
                                    <View key={f.delivery.id} style={[styles.insightBanner, { borderColor: Colors.expense }]}>
                                        <Text style={[styles.insightTitle, { color: Colors.expense }]}>
                                            {f.itemName} — {f.daysOverdue} day{f.daysOverdue === 1 ? '' : 's'} overdue
                                        </Text>
                                        <Text style={styles.insightDetail}>
                                            {f.delivery.quantity} {inventory.find(i => i.id === f.itemId)?.unit ?? 'units'}{f.delivery.supplier ? ` from ${f.delivery.supplier}` : ''} · expected {f.delivery.expectedDeliveryDate}
                                        </Text>
                                        <TouchableOpacity
                                            style={styles.markReceivedBtn}
                                            onPress={() => { const item = inventory.find(i => i.id === f.itemId); if (item) markDeliveryReceived(item, f.delivery.id); }}
                                        >
                                            <Text style={styles.markReceivedBtnText}>{t(language, 'inventoryMarkReceivedBtn')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                ))}
                                {deliveryTracking.upcoming.map(f => (
                                    <View key={f.delivery.id} style={[styles.insightBanner, { borderColor: Colors.warning }]}>
                                        <Text style={[styles.insightTitle, { color: Colors.warning }]}>
                                            {f.itemName} — due {f.daysUntil === 0 ? 'today' : `in ${f.daysUntil} day${f.daysUntil === 1 ? '' : 's'}`}
                                        </Text>
                                        <Text style={styles.insightDetail}>
                                            {f.delivery.quantity} {inventory.find(i => i.id === f.itemId)?.unit ?? 'units'}{f.delivery.supplier ? ` from ${f.delivery.supplier}` : ''} · expected {f.delivery.expectedDeliveryDate}
                                        </Text>
                                        <TouchableOpacity
                                            style={styles.markReceivedBtn}
                                            onPress={() => { const item = inventory.find(i => i.id === f.itemId); if (item) markDeliveryReceived(item, f.delivery.id); }}
                                        >
                                            <Text style={styles.markReceivedBtnText}>{t(language, 'inventoryMarkReceivedBtn')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                ))}
                            </View>
                        )}

                        {/* Unlinked stock purchases -- same "found in your
                            transaction history" pattern as Assets' unregistered-
                            purchase nudge. Deliberately doesn't auto-apply: a
                            bank line has a total, not a quantity, so someone
                            has to say which item and how many units arrived. */}
                        {inventory.length > 0 && unlinkedCostPurchases.length > 0 && (
                            <View style={styles.detectedAlert}>
                                <View style={styles.replaceAlertRow}>
                                    <Icon name="upload" size={14} color={Colors.primary} />
                                    <Text style={[styles.replaceAlertText, { color: Colors.primary }]}>
                                        {unlinkedCostPurchases.length} stock purchase{unlinkedCostPurchases.length > 1 ? 's' : ''} found in your transaction history {unlinkedCostPurchases.length > 1 ? "aren't" : "isn't"} reflected in your stock levels yet.
                                    </Text>
                                </View>
                                {unlinkedCostPurchases.slice(0, 3).map(p => (
                                    <View key={p.transactionId} style={styles.unregisteredRow}>
                                        <View style={{ flex: 1 }}>
                                            <Text style={styles.unregisteredName} numberOfLines={1}>{p.description}</Text>
                                            <Text style={styles.unregisteredMeta}>{p.date} · {currency}{p.amount.toLocaleString()}</Text>
                                        </View>
                                        <TouchableOpacity onPress={() => openLinkModal(p)}>
                                            <Text style={styles.unregisteredAdd}>{t(language, 'inventoryLinkToItemBtn')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                ))}
                            </View>
                        )}

                        {/* Empty state */}
                        {inventory.length === 0 && (
                            <View style={styles.emptyState}>
                                <View style={styles.emptyIconWrap}>
                                    <Icon name="package" size={40} color={Colors.textMuted} />
                                </View>
                                <Text style={styles.emptyText}>{t(language, 'inventoryNoItemsYetText')}</Text>
                                <Text style={styles.emptySubText}>{t(language, 'inventoryEmptyAddHint')}</Text>
                            </View>
                        )}

                        {/* Item list -- capped to visibleItemCount, see its
                            own comment above for why. */}
                        {inventory.slice(0, visibleItemCount).map(item => {
                            const margin = computeMarginPct(item.sellingPrice ?? 0, item.costPrice ?? 0);
                            const stockVal = item.quantity * (item.costPrice ?? 0);
                            const velocity = velocityByItemId.get(item.id)!;

                            return (
                                <View key={item.id} style={styles.itemCard}>
                                    <View style={styles.itemHeader}>
                                        <View style={styles.flex}>
                                            <Text style={styles.itemName}>{item.name}</Text>
                                            <Text style={styles.itemCategory}>
                                                {item.category}{item.sku ? ` · ${item.sku}` : ''}
                                                {/* Only worth naming the location when "All Locations" is
                                                    selected -- with one location picked, every card below
                                                    already belongs to it (see the banner above). */}
                                                {!viewingLocation && locations.filter(l => l.isActive).length > 1 && item.locationId && (
                                                    ` · ${locations.find(l => l.id === item.locationId)?.name ?? ''}`
                                                )}
                                            </Text>
                                            {canSeeMargins && activeWriteDownByItemId.has(item.id) && (
                                                <View style={styles.writeDownBadge}>
                                                    <Icon name="trending-down" size={10} color={Colors.expense} />
                                                    <Text style={styles.writeDownBadgeText}>{t(language, 'inventoryWrittenDownBadge')}</Text>
                                                </View>
                                            )}
                                        </View>
                                        <View style={styles.itemActions}>
                                            <TouchableOpacity style={styles.actionBtn} onPress={() => openStockIn(item)}>
                                                <Icon name="download" size={14} color={Colors.textPrimary} />
                                            </TouchableOpacity>
                                            <TouchableOpacity style={styles.actionBtn} onPress={() => openOrder(item)}>
                                                <Icon name="truck" size={14} color={Colors.textPrimary} />
                                            </TouchableOpacity>
                                            <TouchableOpacity style={[styles.actionBtn, { backgroundColor: Colors.income }]} onPress={() => openSell(item)}>
                                                <Text style={[styles.actionBtnText, { color: '#fff' }]}>{t(language, 'inventorySellBtn')}</Text>
                                            </TouchableOpacity>
                                            <TouchableOpacity style={styles.actionBtn} onPress={() => openPriceChange(item)}>
                                                <Icon name="tag" size={14} color={Colors.textPrimary} />
                                            </TouchableOpacity>
                                            {canSeeMargins && (
                                                activeWriteDownByItemId.has(item.id) ? (
                                                    <TouchableOpacity style={[styles.actionBtn, { backgroundColor: 'rgba(239,68,68,0.12)' }]} onPress={() => confirmReverseWriteDown(item, activeWriteDownByItemId.get(item.id)!.id)}>
                                                        <Icon name="trending-down" size={14} color={Colors.expense} />
                                                    </TouchableOpacity>
                                                ) : (
                                                    <TouchableOpacity style={styles.actionBtn} onPress={() => openWriteDown(item)}>
                                                        <Icon name="trending-down" size={14} color={Colors.textPrimary} />
                                                    </TouchableOpacity>
                                                )
                                            )}
                                            <TouchableOpacity style={styles.actionBtn} onPress={() => openCount(item)}>
                                                <Icon name="clipboard" size={14} color={Colors.textPrimary} />
                                            </TouchableOpacity>
                                            <TouchableOpacity style={styles.actionBtn} onPress={() => openAdjust(item, 'return')}>
                                                <Icon name="corner-up-left" size={14} color={Colors.textPrimary} />
                                            </TouchableOpacity>
                                            <TouchableOpacity style={styles.actionBtn} onPress={() => openEdit(item)}>
                                                <Icon name="edit-2" size={14} color={Colors.textPrimary} />
                                            </TouchableOpacity>
                                            {canDelete && (
                                                <TouchableOpacity style={[styles.actionBtn, styles.deleteBtn]} onPress={() => confirmDelete(item)}>
                                                    <Icon name="trash-2" size={14} color={Colors.expense} />
                                                </TouchableOpacity>
                                            )}
                                        </View>
                                    </View>

                                    <View style={styles.metricsGrid}>
                                        <View style={styles.metricCell}>
                                            <Text style={styles.metricLabel}>{t(language, 'inventoryStockLabel')}</Text>
                                            <Text style={[styles.metricVal, { color: stockColor(item) }]}>
                                                {item.quantity} {item.unit}
                                            </Text>
                                        </View>
                                        {canSeeMargins && (
                                            <View style={styles.metricCell}>
                                                <Text style={styles.metricLabel}>{t(language, 'inventoryCostPerUnitLabel')}</Text>
                                                <Text style={styles.metricVal}>{currency}{(item.costPrice ?? 0).toLocaleString()}</Text>
                                            </View>
                                        )}
                                        <View style={styles.metricCell}>
                                            <Text style={styles.metricLabel}>{t(language, 'inventorySellPerUnitLabel')}</Text>
                                            <Text style={styles.metricVal}>{currency}{(item.sellingPrice ?? 0).toLocaleString()}</Text>
                                        </View>
                                        {canSeeMargins && (
                                            <View style={styles.metricCell}>
                                                <Text style={styles.metricLabel}>{t(language, 'marginLabel')}</Text>
                                                <Text style={[styles.metricVal, { color: marginColor(margin) }]}>
                                                    {margin.toFixed(1)}%
                                                </Text>
                                            </View>
                                        )}
                                    </View>

                                    <StockBar quantity={item.quantity} threshold={item.lowStockThreshold} color={stockColor(item)} />

                                    {canSeeMargins && (
                                        <View style={styles.itemFooter}>
                                            <Text style={styles.stockValLabel}>{t(language, 'inventoryStockValuePrefixLabel')} </Text>
                                            <Text style={styles.stockValNum}>{currency}{stockVal.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</Text>
                                        </View>
                                    )}

                                    <View style={[styles.velocityRow, { borderColor: velocityColor(velocity.tier) }]}>
                                        <Icon name={velocityIcon(velocity.tier)} size={13} color={velocityColor(velocity.tier)} />
                                        <Text style={[styles.velocityText, { color: velocityColor(velocity.tier) }]}>{velocity.summary}</Text>
                                    </View>

                                    {/* Most recent physical stock count, if it found a
                                        real difference -- see stockCount.ts */}
                                    {(() => {
                                        const lastCount = item.stockCountHistory?.[item.stockCountHistory.length - 1];
                                        if (!lastCount || lastCount.differenceUnits === 0) return null;
                                        return (
                                            <View style={[styles.lowStockBanner, { marginTop: Spacing.sm, marginBottom: 0 }]}>
                                                <Icon name="alert-triangle" size={13} color={Colors.warning} />
                                                <Text style={styles.lowStockBannerText}>{describeStockCount(lastCount, item.unit)}</Text>
                                            </View>
                                        );
                                    })()}
                                </View>
                            );
                        })}

                        {inventory.length > visibleItemCount && (
                            <TouchableOpacity style={styles.showMoreBtn} onPress={() => setVisibleItemCount(n => n + 50)}>
                                <Text style={styles.showMoreBtnText}>Show {Math.min(50, inventory.length - visibleItemCount)} more items ({inventory.length - visibleItemCount} remaining)</Text>
                            </TouchableOpacity>
                        )}
                    </>
                )}

                {/* ── ANALYTICS TAB ──────────────────────────────────────── */}
                {activeTab === 'analytics' && canSeeMargins && (
                    <>
                        {/* Expiring Stock -- shown purely on whether there's
                            an expiryDate to warn about, not on industry:
                            that field is only ever enterable for Food
                            Service/Retail (see the Add/Edit form below), so
                            this naturally never fires for a business that
                            has no perishable stock to begin with. Placed
                            ahead of Inventory Health: a batch that's about
                            to spoil is more urgent than cash tied up in
                            stock that's merely slow to sell. */}
                        {(expiringStock.itemsExpired.length > 0 || expiringStock.itemsExpiringSoon.length > 0) && (
                            <View style={[styles.analyticsCard, { borderColor: Colors.expense, borderWidth: 1 }]}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 }}>
                                  <Icon name="clock" size={14} color={Colors.expense} />
                                  <Text style={[styles.analyticsCardTitle, { marginBottom: 0 }]}>{t(language, 'inventoryExpiringStockTitle')}</Text>
                                </View>
                                <Text style={styles.cardSubtitle}>
                                    {currency}{Math.round(expiringStock.totalValueAtRisk).toLocaleString()} at risk of becoming a total write-off, not just a slow sale.
                                </Text>
                                {expiringStock.itemsExpired.map(e => (
                                    <View key={`${e.item.id}-${e.batchId}`} style={[styles.insightBanner, { borderColor: Colors.expense }]}>
                                        <Text style={[styles.insightTitle, { color: Colors.expense }]}>
                                            {e.item.name} — expired {Math.abs(e.daysUntilExpiry)} day{Math.abs(e.daysUntilExpiry) === 1 ? '' : 's'} ago
                                        </Text>
                                        <Text style={styles.insightDetail}>{e.remainingQuantity} {e.item.unit} · {currency}{Math.round(e.valueAtRisk).toLocaleString()} at cost</Text>
                                    </View>
                                ))}
                                {expiringStock.itemsExpiringSoon.map(e => (
                                    <View key={`${e.item.id}-${e.batchId}`} style={[styles.insightBanner, { borderColor: Colors.warning }]}>
                                        <Text style={[styles.insightTitle, { color: Colors.warning }]}>
                                            {e.item.name} — expires {e.daysUntilExpiry === 0 ? 'today' : `in ${e.daysUntilExpiry} day${e.daysUntilExpiry === 1 ? '' : 's'}`}
                                        </Text>
                                        <Text style={styles.insightDetail}>{e.remainingQuantity} {e.item.unit} · {currency}{Math.round(e.valueAtRisk).toLocaleString()} at cost</Text>
                                    </View>
                                ))}
                            </View>
                        )}

                        {/* Inventory Health */}
                        <View style={styles.analyticsCard}>
                            <View style={styles.inventoryHealthHeader}>
                                <Text style={styles.analyticsCardTitle}>{t(language, 'inventoryInventoryHealthTitle')}</Text>
                                <View style={[styles.inventoryHealthBadge, { backgroundColor: inventoryHealthColor(inventoryHealth.status) }]}>
                                    <Text style={styles.inventoryHealthBadgeText}>{inventoryHealth.score}/100</Text>
                                </View>
                            </View>
                            <Text style={styles.cardSubtitle}>
                                How much of your stock's VALUE is stuck not selling — a cash-flow question, not a running-out-of-stock one (see Stock Health below for that).
                            </Text>
                            <Text style={styles.intelligenceAdvisory}>{inventoryHealth.narrative}</Text>

                            {inventoryHealth.topDecisions.length > 0 && (
                                <>
                                    <Text style={[styles.discountLabel, { marginTop: Spacing.md, marginBottom: 4 }]}>{t(language, 'inventoryWhatToDoLabel')}</Text>
                                    <Text style={styles.cardSubtitle}>Top items only -- see Inventory Decisions on the Pricing tab for the full list.</Text>
                                    {inventoryHealth.topDecisions.map(decision => (
                                        <View key={decision.itemId} style={[styles.insightBanner, { borderColor: decision.action === 'reorder' ? Colors.income : decision.action === 'reduce' ? Colors.warning : Colors.expense }]}>
                                            <Text style={[styles.insightTitle, { color: decision.action === 'reorder' ? Colors.income : decision.action === 'reduce' ? Colors.warning : Colors.expense }]}>
                                                {decision.action === 'reorder' ? t(language, 'inventoryReorderActionLabel') : decision.action === 'reduce' ? t(language, 'inventoryHoldOffReorderingActionLabel') : t(language, 'inventoryDiscontinueActionLabel')} — {decision.itemName}
                                            </Text>
                                            <Text style={styles.insightDetail}>{decision.detail}</Text>
                                        </View>
                                    ))}
                                </>
                            )}
                        </View>

                        {/* Inventory Intelligence */}
                        <View style={styles.analyticsCard}>
                            <Text style={styles.analyticsCardTitle}>{t(language, 'inventoryIntelligenceTitle')}</Text>
                            <Text style={styles.intelligenceHeadline}>
                                {currency}{totalStockValue.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                            </Text>
                            <Text style={styles.intelligenceSub}>of your business's money is currently tied up in inventory.</Text>

                            <Text style={[styles.discountLabel, { marginTop: Spacing.lg, marginBottom: 4 }]}>{t(language, 'inventoryWhereMoneyTiedUpLabel')}</Text>
                            <View style={styles.analyticsRow}>
                                <Text style={styles.analyticsLabel}>{t(language, 'inventoryCashLabel')}</Text>
                                <Text style={styles.analyticsVal}>{currency}{(finance?.cashBalance ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                            </View>
                            <View style={styles.analyticsRow}>
                                <Text style={styles.analyticsLabel}>{t(language, 'inventoryRowLabel')}</Text>
                                <Text style={[styles.analyticsVal, { color: Colors.asset }]}>{currency}{totalStockValue.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                            </View>
                            <View style={styles.analyticsRow}>
                                <Text style={styles.analyticsLabel}>{t(language, 'inventoryReceivablesLabel')}</Text>
                                <Text style={styles.analyticsVal}>{currency}{workingCapital.accountsReceivable.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                            </View>
                            <View style={[styles.analyticsRow, styles.analyticsBorderTop]}>
                                <Text style={[styles.analyticsLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'inventoryTotalTiedUpLabel')}</Text>
                                <Text style={[styles.analyticsVal, { fontWeight: 'bold' }]}>{currency}{totalWorkingCapitalTiedUp.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                            </View>

                            <Text style={styles.intelligenceAdvisory}>
                                {currency}{totalStockValue.toLocaleString(undefined, { maximumFractionDigits: 0 })} of your business capital is currently tied up in inventory. Consider your sales velocity and upcoming cash needs before purchasing additional stock.
                            </Text>

                            {inventoryInsights.map((insight, i) => (
                                <View key={i} style={[styles.insightBanner, { borderColor: insightColor(insight.tier) }]}>
                                    <Text style={[styles.insightTitle, { color: insightColor(insight.tier) }]}>{insight.title}</Text>
                                    <Text style={styles.insightDetail}>{insight.detail}</Text>
                                </View>
                            ))}
                        </View>

                        {/* Cost of Goods Summary */}
                        <View style={styles.analyticsCard}>
                            <Text style={styles.analyticsCardTitle}>{t(language, 'inventoryCostOfGoodsSummaryTitle')}</Text>
                            <View style={styles.analyticsRow}>
                                <Text style={styles.analyticsLabel}>{t(language, 'inventoryTotalInventoryValueLabel')}</Text>
                                <Text style={[styles.analyticsVal, { color: Colors.asset }]}>
                                    {currency}{totalStockValue.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                </Text>
                            </View>
                            <View style={styles.analyticsRow}>
                                <Text style={styles.analyticsLabel}>{t(language, 'inventoryTotalPotentialRevenueLabel')}</Text>
                                <Text style={[styles.analyticsVal, { color: Colors.income }]}>
                                    {currency}{totalPotentialRevenue.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                </Text>
                            </View>
                            <View style={[styles.analyticsRow, styles.analyticsBorderTop]}>
                                <Text style={[styles.analyticsLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'inventoryGrossProfitIfAllSoldLabel')}</Text>
                                <Text style={[styles.analyticsVal, { color: grossProfitIfAllSold >= 0 ? Colors.income : Colors.expense, fontWeight: 'bold' }]}>
                                    {currency}{grossProfitIfAllSold.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                </Text>
                            </View>
                            <View style={styles.analyticsRow}>
                                <Text style={styles.analyticsLabel}>{t(language, 'inventoryOverallMarginPctLabel')}</Text>
                                <Text style={[styles.analyticsVal, { color: marginColor(overallMargin) }]}>
                                    {overallMargin.toFixed(1)}%
                                </Text>
                            </View>
                        </View>

                        {/* Discount Impact */}
                        {discountSummary.totalSaleCount > 0 && (
                            <View style={styles.analyticsCard}>
                                <Text style={styles.analyticsCardTitle}>{t(language, 'inventoryDiscountImpactTitle')}</Text>
                                <View style={styles.analyticsRow}>
                                    <Text style={styles.analyticsLabel}>{t(language, 'inventoryGrossSalesLabel')}</Text>
                                    <Text style={styles.analyticsVal}>
                                        {currency}{discountSummary.grossSales.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                    </Text>
                                </View>
                                <View style={styles.analyticsRow}>
                                    <Text style={styles.analyticsLabel}>{t(language, 'inventoryLessDiscountsLabel')}</Text>
                                    <Text style={[styles.analyticsVal, { color: Colors.warning }]}>
                                        −{currency}{discountSummary.discounts.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                    </Text>
                                </View>
                                <View style={[styles.analyticsRow, styles.analyticsBorderTop]}>
                                    <Text style={[styles.analyticsLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'inventoryNetSalesLabel')}</Text>
                                    <Text style={[styles.analyticsVal, { fontWeight: 'bold', color: Colors.income }]}>
                                        {currency}{discountSummary.netSales.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                    </Text>
                                </View>
                                {discountSummary.discountedSaleCount > 0 ? (
                                    <>
                                        <View style={styles.analyticsRow}>
                                            <Text style={styles.analyticsLabel}>{t(language, 'inventoryMarginStdVsRealisedLabel')}</Text>
                                            <Text style={styles.analyticsVal}>
                                                <Text style={{ color: marginColor(discountSummary.normalMarginPct) }}>{discountSummary.normalMarginPct.toFixed(1)}%</Text>
                                                {'  →  '}
                                                <Text style={{ color: marginColor(discountSummary.actualMarginPct) }}>{discountSummary.actualMarginPct.toFixed(1)}%</Text>
                                            </Text>
                                        </View>
                                        <Text style={styles.discountInsight}>
                                            {discountSummary.discountedSaleCount} of {discountSummary.totalSaleCount} sale{discountSummary.totalSaleCount !== 1 ? 's' : ''} included a discount, averaging {discountSummary.avgDiscountPct.toFixed(1)}% off. That's {currency}{discountSummary.discounts.toLocaleString(undefined, { maximumFractionDigits: 0 })} of revenue given up so far.
                                        </Text>
                                    </>
                                ) : (
                                    <Text style={styles.discountInsight}>{t(language, 'inventoryNoDiscountsGivenText')}</Text>
                                )}
                            </View>
                        )}

                        {/* Category Breakdown */}
                        <View style={styles.analyticsCard}>
                            <Text style={styles.analyticsCardTitle}>{t(language, 'inventoryCategoryBreakdownTitle')}</Text>
                            <Text style={styles.cardSubtitle}>
                                Margin here is the plain average across a category's items -- it can look very different from "Overall Margin %" above, which weights by each item's actual stock value.
                            </Text>
                            {categories.length === 0 && (
                                <Text style={styles.analyticsEmpty}>{t(language, 'inventoryNoItemsToAnalyseText')}</Text>
                            )}
                            {categories.map(({ cat, count, stockVal, avgMargin }) => (
                                <View key={cat} style={styles.categoryRow}>
                                    <View style={styles.flex}>
                                        <Text style={styles.categoryName}>{cat}</Text>
                                        <Text style={styles.categoryMeta}>{count} item{count !== 1 ? 's' : ''}</Text>
                                    </View>
                                    <View style={styles.categoryRight}>
                                        <Text style={[styles.analyticsVal, { color: Colors.asset }]}>
                                            {currency}{stockVal.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                        </Text>
                                        <Text style={[styles.categoryMeta, { color: marginColor(avgMargin) }]}>
                                            {avgMargin.toFixed(1)}% margin
                                        </Text>
                                    </View>
                                </View>
                            ))}
                        </View>

                        {/* Best Margin Items */}
                        {bestMarginItems.length > 0 && (
                            <View style={styles.analyticsCard}>
                                <Text style={styles.analyticsCardTitle}>{t(language, 'inventoryBestMarginItemsTitle')}</Text>
                                {bestMarginItems.map(item => (
                                    <View key={item.id} style={styles.bestItemRow}>
                                        <View style={styles.flex}>
                                            <Text style={styles.bestItemName}>{item.name}</Text>
                                            <Text style={styles.categoryMeta}>{item.category}</Text>
                                        </View>
                                        <View style={[styles.marginBadge, { backgroundColor: 'rgba(34,197,94,0.15)' }]}>
                                            <Text style={[styles.marginBadgeText, { color: Colors.income }]}>
                                                {item.margin.toFixed(1)}%
                                            </Text>
                                        </View>
                                    </View>
                                ))}
                            </View>
                        )}

                        {/* Low Margin Warning */}
                        {lowMarginItems.length > 0 && (
                            <View style={[styles.analyticsCard, { borderWidth: 1, borderColor: Colors.expense }]}>
                                <Text style={[styles.analyticsCardTitle, { color: Colors.expense }]}>{t(language, 'inventoryLowMarginWarningTitle')}</Text>
                                {lowMarginItems.map(item => (
                                    <View key={item.id} style={styles.bestItemRow}>
                                        <View style={styles.flex}>
                                            <Text style={styles.bestItemName}>{item.name}</Text>
                                            <Text style={styles.categoryMeta}>{item.category}</Text>
                                        </View>
                                        <View style={[styles.marginBadge, { backgroundColor: 'rgba(239,68,68,0.15)' }]}>
                                            <Text style={[styles.marginBadgeText, { color: Colors.expense }]}>
                                                {item.margin.toFixed(1)}%
                                            </Text>
                                        </View>
                                    </View>
                                ))}
                                <NextStepLink
                                    text={t(language, 'inventorySeePricingStrategiesLink')}
                                    onPress={() => setActiveTab('pricing')}
                                />
                            </View>
                        )}

                        {/* Stock Health Score */}
                        <View style={styles.analyticsCard}>
                            <Text style={styles.analyticsCardTitle}>{t(language, 'inventoryStockHealthTitle')}</Text>
                            <Text style={styles.cardSubtitle}>
                                How close you are to running OUT of things — counts items low or out of stock. A different question from Inventory Health above, which is about cash tied up in stock that isn't selling.
                            </Text>
                            <View style={styles.healthRow}>
                                <RadialGauge
                                    displayValue={`${Math.round(animatedStockHealth)}`}
                                    label="/100"
                                    progress={stockHealth / 100}
                                    color={healthColor}
                                    size={96}
                                    strokeWidth={8}
                                />
                            </View>
                            {outOfStockCount > 0 && (
                                <Text style={styles.healthNote}>• {outOfStockCount} item{outOfStockCount !== 1 ? 's' : ''} out of stock (-20)</Text>
                            )}
                            {lowStockCount > 0 && (
                                <Text style={styles.healthNote}>• {lowStockCount} item{lowStockCount !== 1 ? 's' : ''} at/below threshold (-{lowStockCount * 10})</Text>
                            )}
                            {stockHealth === 100 && (
                                <Text style={[styles.healthNote, { color: Colors.income }]}>{t(language, 'inventoryAllStockHealthyText')}</Text>
                            )}
                        </View>

                        {/* Daily / weekly sales pace — how fast stock is actually moving */}
                        {transactions.length > 0 && (
                            <PeriodComparisonTable transactions={transactions} currency={currency} defaultGrouping="daily" />
                        )}

                        {/* Recipe / menu item food cost — built on the same ingredient
                            cost-per-unit data as the rest of Inventory. Food Service
                            only: showing this to a retailer or distributor would just
                            be clutter that doesn't apply to how their business works. */}
                        {settings.industry === 'food-service' && (
                            <RecipeCostCalculator inventory={inventory} currency={currency} />
                        )}

                        {/* Production/unit costing — Manufacturing only, same reasoning
                            as Recipe Costing being Food Service only. */}
                        {settings.industry === 'manufacturing' && (
                            <ProductionCostCalculator inventory={inventory} currency={currency} />
                        )}

                        {/* Use in Reports button */}
                        <TouchableOpacity
                            style={styles.reportsBtn}
                            onPress={() => navigate('reports', { reportSection: 'statements', reportTab: 'inventory' })}
                        >
                            <Text style={styles.reportsBtnText}>{t(language, 'inventoryUseInReportsBtn')}</Text>
                        </TouchableOpacity>
                    </>
                )}

                {/* ── COST EXPOSURE TAB ─────────────────────────────────── */}

                {/* ── PRICING TAB ────────────────────────────────────────── */}
                {activeTab === 'pricing' && canSeeMargins && <InventoryPricingTab />}

            </ScrollView>

            <FooterNav />

            {/* ── Add / Edit Modal ─────────────────────────────────────────────── */}
            <Modal visible={modalOpen} transparent animationType="slide" onRequestClose={closeModal}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={closeModal} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{editingId ? t(language, 'inventoryEditItemModalTitle') : t(language, 'inventoryAddItemModalTitle')}</Text>

                    <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                        {isDemoMode ? (
                            <Text style={styles.photoHintNew}>📷 Item photos aren't available in Guest/Demo Mode -- sign up for a real account to use this.</Text>
                        ) : (
                            <View style={styles.photoSection}>
                                {photoPreviewUrl ? (
                                    <Image source={{ uri: photoPreviewUrl }} style={styles.photoPreview} />
                                ) : (
                                    <View style={styles.photoPlaceholder}>
                                        <Icon name="image" size={22} color={Colors.textMuted} />
                                    </View>
                                )}
                                <View style={styles.photoActions}>
                                    <Text style={styles.photoHint}>A photo helps staff spot this item by sight at Checkout.</Text>
                                    {uploadingItemPhoto ? (
                                        <Text style={styles.photoUploading}>{t(language, 'inventoryUploadingStatus')}</Text>
                                    ) : (
                                        <View style={styles.photoBtnRow}>
                                            <TouchableOpacity style={styles.photoBtn} onPress={() => captureItemPhoto('camera')}>
                                                <Text style={styles.photoBtnText}>{t(language, 'inventoryCameraBtn')}</Text>
                                            </TouchableOpacity>
                                            <TouchableOpacity style={styles.photoBtn} onPress={() => captureItemPhoto('library')}>
                                                <Text style={styles.photoBtnText}>{t(language, 'inventoryGalleryBtn')}</Text>
                                            </TouchableOpacity>
                                        </View>
                                    )}
                                </View>
                            </View>
                        )}
                        <TextInput
                            style={styles.input}
                            placeholder="Item name"
                            placeholderTextColor={Colors.textMuted}
                            value={form.name}
                            onChangeText={v => setForm(f => ({ ...f, name: v }))}
                        />
                        <View style={styles.inputRow}>
                            <TextInput
                                style={[styles.input, styles.flex, { marginRight: 8 }]}
                                placeholder="SKU / barcode (optional)"
                                placeholderTextColor={Colors.textMuted}
                                value={form.sku}
                                onChangeText={v => setForm(f => ({ ...f, sku: v }))}
                            />
                            <TouchableOpacity style={[styles.scanBtn, { marginRight: 8 }]} onPress={() => setSkuScannerOpen(true)}>
                                <Icon name="camera" size={15} color={Colors.primary} />
                            </TouchableOpacity>
                            <TextInput
                                style={[styles.input, styles.flex]}
                                placeholder="Category (e.g. Electronics, Food)"
                                placeholderTextColor={Colors.textMuted}
                                value={form.category}
                                onChangeText={v => setForm(f => ({ ...f, category: v }))}
                            />
                        </View>
                        <TextInput
                            style={styles.input}
                            placeholder="Supplier (optional)"
                            placeholderTextColor={Colors.textMuted}
                            value={form.supplier}
                            onChangeText={v => setForm(f => ({ ...f, supplier: v }))}
                        />
                        <View style={styles.inputRow}>
                            <TextInput
                                style={[styles.input, styles.flex, { marginRight: 8 }]}
                                placeholder="Quantity"
                                placeholderTextColor={Colors.textMuted}
                                keyboardType="decimal-pad"
                                value={form.quantity}
                                onChangeText={v => setForm(f => ({ ...f, quantity: v }))}
                            />
                            <TextInput
                                style={[styles.input, styles.flex]}
                                placeholder="Unit (pcs / kg / litres)"
                                placeholderTextColor={Colors.textMuted}
                                value={form.unit}
                                onChangeText={v => setForm(f => ({ ...f, unit: v }))}
                            />
                        </View>
                        {/* Cost price is P&L data (same canSeeMargins this screen
                            already gates Cost/unit, Margin and Stock Value behind
                            in the list view) -- a 'staff' role is documented
                            app-wide as having no visibility into P&L, so this
                            field is hidden from them rather than just display-only
                            elsewhere while staying freely editable here. Hiding it
                            leaves `form.costPrice` itself untouched, so editing an
                            existing item preserves its real cost unchanged
                            (openEdit already prefilled it before this ever
                            renders) -- submitForm's own validation is relaxed to
                            match, for the new-item case where there's nothing to
                            prefill. */}
                        {canSeeMargins && (
                            <TextInput
                                style={styles.input}
                                placeholder={`Cost price per unit (${currency})`}
                                placeholderTextColor={Colors.textMuted}
                                keyboardType="decimal-pad"
                                value={form.costPrice}
                                onChangeText={v => setForm(f => ({ ...f, costPrice: v }))}
                            />
                        )}
                        <TextInput
                            style={styles.input}
                            placeholder={`Selling price per unit (${currency})`}
                            placeholderTextColor={Colors.textMuted}
                            keyboardType="decimal-pad"
                            value={form.sellingPrice}
                            onChangeText={v => setForm(f => ({ ...f, sellingPrice: v }))}
                        />
                        <TextInput
                            style={styles.input}
                            placeholder="Reorder level — alert below this (default 5)"
                            placeholderTextColor={Colors.textMuted}
                            keyboardType="number-pad"
                            value={form.lowStockThreshold}
                            onChangeText={v => setForm(f => ({ ...f, lowStockThreshold: v }))}
                        />

                        {/* Expiry Date — Food Service and Retail/Wholesale.
                            Perishability isn't unique to prepared food: it's
                            about the GOODS, not the business category, and
                            a produce farm or fresh-goods wholesaler (which
                            has no better fit than Retail/Wholesale among
                            these five options) carries exactly the same
                            spoilage risk as a restaurant's ingredients --
                            an item can go from asset to write-off on its
                            own, with no sale involved, which
                            inventoryHealth's cash-tied-up framing doesn't
                            capture. See foodExpiry.ts. Manufacturing/
                            Professional Services excluded: durable
                            components and billable time don't spoil. */}
                        {(settings.industry === 'food-service' || settings.industry === 'retail') && (
                            <View style={{ marginBottom: 12 }}>
                                <Text style={styles.discountLabel}>{t(language, 'inventoryExpiryDateOptionalLabel')}</Text>
                                <DateInput value={form.expiryDate} onChange={v => setForm(f => ({ ...f, expiryDate: v }))} />
                            </View>
                        )}

                        {/* Which Location this stock sits at -- only shown once a
                            second location actually exists (same threshold as the
                            Header's switcher pill), since a single-location
                            business has nothing to choose between. */}
                        {locations.filter(l => l.isActive).length > 1 && (
                            <View style={{ marginBottom: 12 }}>
                                <Text style={styles.discountLabel}>{t(language, 'inventoryLocationOptionalLabel')}</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                                    <View style={{ flexDirection: 'row', gap: 8 }}>
                                        {locations.filter(l => l.isActive).map(loc => (
                                            <TouchableOpacity
                                                key={loc.id}
                                                style={[styles.discountTypePill, form.locationId === loc.id && styles.discountTypePillActive]}
                                                onPress={() => setForm(f => ({ ...f, locationId: f.locationId === loc.id ? '' : loc.id }))}
                                            >
                                                <Text style={[styles.discountTypePillText, form.locationId === loc.id && styles.discountTypePillTextActive]}>{loc.name}</Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                </ScrollView>
                            </View>
                        )}

                        {/* Raw Material vs. Finished Good — Manufacturing
                            only, so the Production Cost Calculator's
                            material picker doesn't offer a business's own
                            finished product as an input into building
                            itself. Untagged items still show up there --
                            this only starts excluding an item once it's
                            explicitly marked Finished Good. */}
                        {settings.industry === 'manufacturing' && (
                            <View style={{ marginBottom: 12 }}>
                                <Text style={styles.discountLabel}>{t(language, 'inventoryItemTypeOptionalLabel')}</Text>
                                <View style={{ flexDirection: 'row', gap: 8 }}>
                                    {([
                                        { value: 'raw_material' as const, label: t(language, 'inventoryRawMaterialLabel') },
                                        { value: 'finished_good' as const, label: t(language, 'inventoryFinishedGoodLabel') },
                                    ]).map(opt => (
                                        <TouchableOpacity
                                            key={opt.value}
                                            style={[styles.discountTypePill, form.itemType === opt.value && styles.discountTypePillActive]}
                                            onPress={() => setForm(f => ({ ...f, itemType: f.itemType === opt.value ? '' : opt.value }))}
                                        >
                                            <Text style={[styles.discountTypePillText, form.itemType === opt.value && styles.discountTypePillTextActive]}>{opt.label}</Text>
                                        </TouchableOpacity>
                                    ))}
                                </View>
                            </View>
                        )}

                        {/* Margin preview — same "harmful gets a fix" pattern as the
                            rest of the app, applied to what this item actually earns.
                            Gated behind canSeeMargins same as the cost-price field
                            above: without it, editing an existing item would still
                            compute and show this from the item's real cost that was
                            prefilled into form.costPrice by openEdit before the
                            field was hidden, even though the input itself is gone. */}
                        {canSeeMargins && (() => {
                            const cost = parseFloat(form.costPrice);
                            const sell = parseFloat(form.sellingPrice);
                            if (isNaN(cost) || isNaN(sell) || sell <= 0) return null;
                            const margin = ((sell - cost) / sell) * 100;
                            const severity = margin < 0 ? 'harmful' : margin < 10 ? 'caution' : 'none';
                            const color = severity === 'harmful' ? Colors.expense : severity === 'caution' ? Colors.warning : Colors.income;
                            return (
                                <View style={[styles.marginPreview, { borderColor: color }]}>
                                    <Text style={styles.marginPreviewLabel}>{t(language, 'inventoryMarginOnItemLabel')}</Text>
                                    <Text style={[styles.marginPreviewVal, { color }]}>{margin.toFixed(1)}%</Text>
                                    {severity !== 'none' && (
                                        <>
                                            <View style={styles.marginPreviewNoteRow}>
                                                <Icon name="alert-triangle" size={12} color={color} />
                                                <Text style={[styles.marginPreviewNote, { color }]}>
                                                    {severity === 'harmful'
                                                        ? t(language, 'inventorySellingBelowCostWarning')
                                                        : t(language, 'inventoryThinMarginWarning')}
                                                </Text>
                                            </View>
                                            <Text style={styles.marginPreviewSolution}>
                                                {suggestSolution('pricing').title} — {suggestSolution('pricing').detail}
                                            </Text>
                                        </>
                                    )}
                                </View>
                            );
                        })()}

                        <TouchableOpacity style={styles.submitBtn} onPress={submitForm}>
                            <Text style={styles.submitBtnText}>{editingId ? t(language, 'saveChanges') : t(language, 'inventoryAddItemSubmitBtn')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.cancelBtn} onPress={closeModal}>
                            <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                        </TouchableOpacity>
                    </ScrollView>
                </KeyboardAvoidingView>
            </Modal>

            {/* ── Sell Stock Modal ──────────────────────────────────────────────── */}
            <Modal visible={!!sellModal} transparent animationType="slide" onRequestClose={closeSellModal}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={closeSellModal} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{t(language, 'inventoryRecordSaleLabel')}</Text>
                    {sellModal && (() => {
                        const { item } = sellModal;
                        const qty = parseFloat(sellQty);
                        const hasQty = !isNaN(qty) && qty > 0;
                        const subtotal = hasQty ? qty * (item.sellingPrice ?? 0) : 0;
                        const discAmount = hasQty ? computeDiscountAmount(subtotal, discountType, parseFloat(discountValue) || 0) : 0;
                        const revenue = subtotal - discAmount;
                        const cogs = hasQty ? qty * (item.costPrice ?? 0) : 0;
                        const grossProfit = revenue - cogs;
                        const marginPct = revenue > 0 ? (grossProfit / revenue) * 100 : 0;
                        const normalGrossProfit = subtotal - cogs;
                        const belowCost = hasQty && grossProfit < 0;
                        const exceedsStock = hasQty && qty > item.quantity;

                        return (
                            <>
                                <Text style={{ color: Colors.textSecondary, marginBottom: 8 }}>
                                    {item.name} — {item.quantity} {item.unit} in stock at {currency}{(item.sellingPrice ?? 0).toLocaleString()}/unit
                                </Text>
                                <TextInput
                                    style={styles.input}
                                    placeholder={`Quantity sold (${item.unit})`}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType="decimal-pad"
                                    value={sellQty}
                                    onChangeText={setSellQty}
                                />

                                <Text style={styles.discountLabel}>{t(language, 'inventoryDiscountOptionalLabel')}</Text>
                                <View style={styles.discountTypeRow}>
                                    <TouchableOpacity
                                        style={[styles.discountTypePill, discountType === 'percentage' && styles.discountTypePillActive]}
                                        onPress={() => setDiscountType('percentage')}
                                    >
                                        <Text style={[styles.discountTypePillText, discountType === 'percentage' && styles.discountTypePillTextActive]}>％ {t(language, 'inventoryPercentageOptionLabel')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[styles.discountTypePill, discountType === 'fixed' && styles.discountTypePillActive]}
                                        onPress={() => setDiscountType('fixed')}
                                    >
                                        <Text style={[styles.discountTypePillText, discountType === 'fixed' && styles.discountTypePillTextActive]}>{currency} {t(language, 'inventoryFixedAmountLabel')}</Text>
                                    </TouchableOpacity>
                                </View>
                                <TextInput
                                    style={styles.input}
                                    placeholder={discountType === 'percentage' ? 'Discount %' : `Discount amount (${currency})`}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType="decimal-pad"
                                    value={discountValue}
                                    onChangeText={setDiscountValue}
                                />

                                {hasQty && (
                                    <View style={styles.previewCard}>
                                        <View style={styles.previewRow}>
                                            <Text style={styles.previewLabel}>{t(language, 'inventorySubtotalLabel')}</Text>
                                            <Text style={styles.previewVal}>{currency}{subtotal.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                                        </View>
                                        {discAmount > 0 && (
                                            <View style={styles.previewRow}>
                                                <Text style={styles.previewLabel}>{t(language, 'inventoryDiscountLabel')}</Text>
                                                <Text style={[styles.previewVal, { color: Colors.warning }]}>−{currency}{discAmount.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                                            </View>
                                        )}
                                        <View style={[styles.previewRow, styles.previewBorderTop]}>
                                            <Text style={[styles.previewLabel, { fontWeight: '700', color: Colors.textPrimary }]}>
                                                {discAmount > 0 ? t(language, 'inventoryCustomerPaysLabel') : t(language, 'inventoryRevenueLabel')}
                                            </Text>
                                            <Text style={[styles.previewVal, { fontWeight: '700', color: Colors.income }]}>{currency}{revenue.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                                        </View>
                                        {/* COGS/Gross profit/Margin are P&L data derived from
                                            cost price -- same canSeeMargins gate the list view
                                            already applies to Cost/unit, Margin and Stock Value,
                                            applied here too. Subtotal/Discount/Revenue above stay
                                            visible to every role: that's just the sale amount the
                                            customer is charged, not cost-derived. */}
                                        {canSeeMargins && (
                                            <>
                                                <View style={styles.previewRow}>
                                                    <Text style={styles.previewLabel}>{t(language, 'inventoryCostOfGoodsSoldLabel')}</Text>
                                                    <Text style={[styles.previewVal, { color: Colors.expense }]}>−{currency}{cogs.toLocaleString(undefined, { maximumFractionDigits: 0 })}</Text>
                                                </View>
                                                <View style={styles.previewRow}>
                                                    <Text style={[styles.previewLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'inventoryGrossProfitLabel')}</Text>
                                                    <Text style={[styles.previewVal, { fontWeight: '700', color: grossProfit >= 0 ? Colors.income : Colors.expense }]}>
                                                        {currency}{grossProfit.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                                    </Text>
                                                </View>
                                                <View style={styles.previewRow}>
                                                    <Text style={styles.previewLabel}>{t(language, 'marginLabel')}</Text>
                                                    <Text style={[styles.previewVal, { color: marginColor(marginPct) }]}>{marginPct.toFixed(1)}%</Text>
                                                </View>
                                            </>
                                        )}
                                    </View>
                                )}

                                {/* Both warnings below quote gross-profit/cost figures directly
                                    in their text, so they're gated the same as the rows above
                                    rather than just display-only everywhere else. */}
                                {canSeeMargins && discAmount > 0 && normalGrossProfit > 0 && !belowCost && (
                                    <View style={[styles.marginPreview, { borderColor: Colors.warning }]}>
                                        <View style={styles.marginPreviewNoteRow}>
                                            <Icon name="alert-triangle" size={12} color={Colors.warning} />
                                            <Text style={[styles.marginPreviewNote, { color: Colors.warning }]}>
                                                This discount cuts gross profit from {currency}{normalGrossProfit.toLocaleString(undefined, { maximumFractionDigits: 0 })} to {currency}{grossProfit.toLocaleString(undefined, { maximumFractionDigits: 0 })} ({Math.round((discAmount / normalGrossProfit) * 100)}% less).
                                            </Text>
                                        </View>
                                    </View>
                                )}
                                {canSeeMargins && belowCost && (
                                    <View style={[styles.marginPreview, { borderColor: Colors.expense }]}>
                                        <View style={styles.marginPreviewNoteRow}>
                                            <Icon name="alert-triangle" size={12} color={Colors.expense} />
                                            <Text style={[styles.marginPreviewNote, { color: Colors.expense }]}>
                                                This sale is below cost{discAmount > 0 ? ', after the discount,' : ''} — it loses {currency}{Math.abs(grossProfit).toLocaleString(undefined, { maximumFractionDigits: 0 })}. You can still record it if that's correct.
                                            </Text>
                                        </View>
                                    </View>
                                )}
                                {exceedsStock && (
                                    <Text style={{ color: Colors.expense, fontSize: 12, marginBottom: 8 }}>
                                        Only {item.quantity} {item.unit} in stock.
                                    </Text>
                                )}

                                <TouchableOpacity style={[styles.submitBtn, { backgroundColor: Colors.income }]} onPress={confirmSell}>
                                    <Text style={styles.submitBtnText}>{t(language, 'inventoryRecordSaleLabel')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.cancelBtn} onPress={closeSellModal}>
                                    <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                            </>
                        );
                    })()}
                </KeyboardAvoidingView>
            </Modal>

            {/* ── Stock In Modal ────────────────────────────────────────────────── */}
            <Modal visible={!!stockInModal} transparent animationType="slide" onRequestClose={() => { setStockInModal(null); setStockInForm(null); }}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => { setStockInModal(null); setStockInForm(null); }} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{t(language, 'inventoryStockInModalTitle')}</Text>
                    {stockInModal && stockInForm && (() => {
                        const { item } = stockInModal;
                        const qtyAdded = parseFloat(stockInForm.quantityAdded);
                        const cost = parseFloat(stockInForm.costPerUnit);
                        const preview = !isNaN(qtyAdded) && qtyAdded > 0 && !isNaN(cost) && cost >= 0
                            ? applyStockIn(item, qtyAdded, cost)
                            : null;

                        return (
                            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                                <Text style={{ color: Colors.textSecondary, marginBottom: 8 }}>
                                    {item.name} — {item.quantity} {item.unit} in stock
                                    {canSeeMargins ? ` at ${currency}${(item.costPrice ?? 0).toLocaleString()}/unit` : ''}
                                </Text>
                                <TextInput
                                    style={styles.input}
                                    placeholder={`Quantity received (${item.unit})`}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType="decimal-pad"
                                    value={stockInForm.quantityAdded}
                                    onChangeText={v => setStockInForm(f => f && ({ ...f, quantityAdded: v }))}
                                />
                                <TextInput
                                    style={styles.input}
                                    placeholder={`Cost per unit (${currency})`}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType="decimal-pad"
                                    value={stockInForm.costPerUnit}
                                    onChangeText={v => setStockInForm(f => f && ({ ...f, costPerUnit: v }))}
                                />
                                <TextInput
                                    style={styles.input}
                                    placeholder="Supplier (optional)"
                                    placeholderTextColor={Colors.textMuted}
                                    value={stockInForm.supplier}
                                    onChangeText={v => setStockInForm(f => f && ({ ...f, supplier: v }))}
                                />
                                <DateInput value={stockInForm.purchaseDate} onChange={v => setStockInForm(f => f && ({ ...f, purchaseDate: v }))} />

                                {/* Same industry gate as the Add/Edit form's
                                    Expiry Date field -- see that field's own
                                    comment. This is what keeps a perishable
                                    business's expiry alerts accurate batch to
                                    batch instead of only being set once, on
                                    the item, when it was first added. */}
                                {(settings.industry === 'food-service' || settings.industry === 'retail') && (
                                    <>
                                        <Text style={{ color: Colors.textSecondary, marginTop: 4, marginBottom: 4 }}>
                                            {t(language, 'inventoryExpiryDateForBatchLabel')}
                                        </Text>
                                        <DateInput value={stockInForm.expiryDate} onChange={v => setStockInForm(f => f && ({ ...f, expiryDate: v }))} />
                                    </>
                                )}

                                <TouchableOpacity
                                    style={styles.cashPurchaseToggleRow}
                                    onPress={() => setStockInForm(f => f && ({ ...f, recordCashPurchase: !f.recordCashPurchase }))}
                                    activeOpacity={0.7}
                                >
                                    <View style={[styles.checkbox, stockInForm.recordCashPurchase && styles.checkboxChecked]}>
                                        {stockInForm.recordCashPurchase && <Icon name="check" size={13} color="#fff" />}
                                    </View>
                                    <View style={styles.flex}>
                                        <Text style={styles.cashPurchaseToggleLabel}>{t(language, 'inventoryRecordAsCashPurchaseLabel')}</Text>
                                        <Text style={styles.cashPurchaseToggleHint}>
                                            Logs an expense for this purchase now. Turn off if you already recorded it, or if it's on supplier credit.
                                        </Text>
                                    </View>
                                </TouchableOpacity>

                                {preview && (
                                    <View style={styles.previewCard}>
                                        <View style={styles.previewRow}>
                                            <Text style={styles.previewLabel}>{t(language, 'inventoryPreviousStockLabel')}</Text>
                                            <Text style={styles.previewVal}>{item.quantity} {item.unit}</Text>
                                        </View>
                                        <View style={styles.previewRow}>
                                            <Text style={styles.previewLabel}>+ {t(language, 'inventoryReceivedLabel')}</Text>
                                            <Text style={styles.previewVal}>{qtyAdded} {item.unit}</Text>
                                        </View>
                                        <View style={[styles.previewRow, styles.previewBorderTop]}>
                                            <Text style={[styles.previewLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'inventoryNewStockLabel')}</Text>
                                            <Text style={[styles.previewVal, { fontWeight: '700' }]}>{preview.quantity} {item.unit}</Text>
                                        </View>
                                        {canSeeMargins && (
                                            <>
                                                <View style={styles.previewRow}>
                                                    <Text style={styles.previewLabel}>{t(language, 'inventoryNewAvgCostPerUnitLabel')}</Text>
                                                    <Text style={styles.previewVal}>{currency}{preview.costPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}</Text>
                                                </View>
                                                <View style={styles.previewRow}>
                                                    <Text style={styles.previewLabel}>{t(language, 'inventoryNewStockValueLabel')}</Text>
                                                    <Text style={[styles.previewVal, { color: Colors.asset }]}>
                                                        {currency}{(preview.quantity * preview.costPrice).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                                    </Text>
                                                </View>
                                            </>
                                        )}
                                    </View>
                                )}

                                <TouchableOpacity style={styles.submitBtn} onPress={confirmStockIn}>
                                    <Text style={styles.submitBtnText}>{t(language, 'inventoryConfirmStockInBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.cancelBtn} onPress={() => { setStockInModal(null); setStockInForm(null); }}>
                                    <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                            </ScrollView>
                        );
                    })()}
                </KeyboardAvoidingView>
            </Modal>

            {/* ── Record Order Modal ───────────────────────────────────────────────
                Deliberately NOT the same modal as Stock In: this records an
                order that hasn't arrived yet (see PendingDelivery), so it
                never touches quantity/cost/batches -- only Stock In does
                that, once the goods are actually in hand. */}
            <Modal visible={!!orderModal} transparent animationType="slide" onRequestClose={() => { setOrderModal(null); setOrderForm(null); }}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => { setOrderModal(null); setOrderForm(null); }} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{t(language, 'inventoryRecordOrderModalTitle')}</Text>
                    {orderModal && orderForm && (
                        <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                            <Text style={{ color: Colors.textSecondary, marginBottom: 8 }}>
                                {orderModal.item.name} — {orderModal.item.quantity} {orderModal.item.unit} currently in stock
                            </Text>
                            <TextInput
                                style={styles.input}
                                placeholder={`Quantity ordered (${orderModal.item.unit})`}
                                placeholderTextColor={Colors.textMuted}
                                keyboardType="decimal-pad"
                                value={orderForm.quantity}
                                onChangeText={v => setOrderForm(f => f && ({ ...f, quantity: v }))}
                            />
                            <TextInput
                                style={styles.input}
                                placeholder="Supplier (optional)"
                                placeholderTextColor={Colors.textMuted}
                                value={orderForm.supplier}
                                onChangeText={v => setOrderForm(f => f && ({ ...f, supplier: v }))}
                            />
                            <Text style={{ color: Colors.textSecondary, marginTop: 4, marginBottom: 4 }}>
                                {t(language, 'inventoryExpectedDeliveryDateLabel')}
                            </Text>
                            <DateInput value={orderForm.expectedDeliveryDate} onChange={v => setOrderForm(f => f && ({ ...f, expectedDeliveryDate: v }))} />
                            <TextInput
                                style={styles.input}
                                placeholder="Note (optional)"
                                placeholderTextColor={Colors.textMuted}
                                value={orderForm.note}
                                onChangeText={v => setOrderForm(f => f && ({ ...f, note: v }))}
                            />
                            <TouchableOpacity style={styles.submitBtn} onPress={confirmOrder}>
                                <Text style={styles.submitBtnText}>{t(language, 'inventorySaveOrderBtn')}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={styles.cancelBtn} onPress={() => { setOrderModal(null); setOrderForm(null); }}>
                                <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                            </TouchableOpacity>
                        </ScrollView>
                    )}
                </KeyboardAvoidingView>
            </Modal>

            {/* ── Buyer Fulfillment Snapshot Modal ─────────────────────────────────
                Shares ONLY the item(s) picked here -- current stock and
                sales track record, never pricing/cost/margin -- see
                buildBuyerFulfillmentSnapshotExport's own comment. */}
            <Modal visible={buyerSnapshotOpen} transparent animationType="slide" onRequestClose={() => { setBuyerSnapshotOpen(false); setBuyerSnapshotItemIds(new Set()); }}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => { setBuyerSnapshotOpen(false); setBuyerSnapshotItemIds(new Set()); }} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{t(language, 'inventoryShareFulfillmentSnapshotModalTitle')}</Text>
                    <Text style={{ color: Colors.textSecondary, marginBottom: 8 }}>
                        Pick the item(s) a buyer is asking about. Shares only current stock and sales history for these -- no pricing or cost data.
                    </Text>
                    <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 320 }}>
                        {inventory.map(item => (
                            <TouchableOpacity
                                key={item.id}
                                style={styles.cashPurchaseToggleRow}
                                onPress={() => toggleBuyerSnapshotItem(item.id)}
                                activeOpacity={0.7}
                            >
                                <View style={[styles.checkbox, buyerSnapshotItemIds.has(item.id) && styles.checkboxChecked]}>
                                    {buyerSnapshotItemIds.has(item.id) && <Icon name="check" size={13} color="#fff" />}
                                </View>
                                <View style={styles.flex}>
                                    <Text style={styles.cashPurchaseToggleLabel}>{item.name}</Text>
                                    <Text style={styles.cashPurchaseToggleHint}>{item.quantity} {item.unit} in stock</Text>
                                </View>
                            </TouchableOpacity>
                        ))}
                    </ScrollView>
                    <TouchableOpacity style={styles.submitBtn} onPress={confirmBuyerSnapshot}>
                        <Text style={styles.submitBtnText}>{t(language, 'inventoryShareSnapshotBtn')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.cancelBtn} onPress={() => { setBuyerSnapshotOpen(false); setBuyerSnapshotItemIds(new Set()); }}>
                        <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                    </TouchableOpacity>
                </KeyboardAvoidingView>
            </Modal>

            {/* ── Link Purchase to Item Modal ──────────────────────────────────────
                For an unlinked cost-category transaction (see
                computeUnlinkedInventoryCostPurchases): a bank line has a
                total, not a quantity, so this asks which item it was and how
                many units arrived, then applies the same weighted-average
                costing Stock In uses -- without creating a second
                transaction for money already recorded once. */}
            <Modal visible={!!linkModal} transparent animationType="slide" onRequestClose={() => { setLinkModal(null); setLinkItemId(null); setLinkQty(''); }}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => { setLinkModal(null); setLinkItemId(null); setLinkQty(''); }} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{t(language, 'inventoryLinkPurchaseToItemModalTitle')}</Text>
                    {linkModal && (() => {
                        const selectedItem = inventory.find(i => i.id === linkItemId);
                        const qty = parseFloat(linkQty);
                        const costPerUnit = selectedItem && qty > 0 ? linkModal.amount / qty : null;
                        const preview = selectedItem && costPerUnit !== null ? applyStockIn(selectedItem, qty, costPerUnit) : null;
                        return (
                            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                                <Text style={{ color: Colors.textSecondary, marginBottom: 8 }}>
                                    "{linkModal.description}" — {linkModal.date} · {currency}{linkModal.amount.toLocaleString()}
                                </Text>
                                <Text style={styles.fieldLabel}>{t(language, 'inventoryWhichItemRestockLabel')}</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
                                    {inventory.map(item => (
                                        <TouchableOpacity
                                            key={item.id}
                                            style={[styles.linkItemChip, linkItemId === item.id && styles.linkItemChipActive]}
                                            onPress={() => setLinkItemId(item.id)}
                                        >
                                            <Text style={[styles.linkItemChipText, linkItemId === item.id && styles.linkItemChipTextActive]}>{item.name}</Text>
                                        </TouchableOpacity>
                                    ))}
                                </ScrollView>
                                <TextInput
                                    style={styles.input}
                                    placeholder={`Quantity received${selectedItem ? ` (${selectedItem.unit})` : ''}`}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType="decimal-pad"
                                    value={linkQty}
                                    onChangeText={setLinkQty}
                                />
                                {preview && costPerUnit !== null && (
                                    <View style={styles.previewCard}>
                                        <View style={styles.previewRow}>
                                            <Text style={styles.previewLabel}>{t(language, 'inventoryCostPerUnitFromPurchaseLabel')}</Text>
                                            <Text style={styles.previewVal}>{currency}{costPerUnit.toLocaleString(undefined, { maximumFractionDigits: 2 })}</Text>
                                        </View>
                                        <View style={[styles.previewRow, styles.previewBorderTop]}>
                                            <Text style={[styles.previewLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'inventoryNewStockLabel')}</Text>
                                            <Text style={[styles.previewVal, { fontWeight: '700' }]}>{preview.quantity} {selectedItem!.unit}</Text>
                                        </View>
                                        <View style={styles.previewRow}>
                                            <Text style={styles.previewLabel}>{t(language, 'inventoryNewAvgCostPerUnitLabel')}</Text>
                                            <Text style={styles.previewVal}>{currency}{preview.costPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}</Text>
                                        </View>
                                    </View>
                                )}
                                <TouchableOpacity style={styles.submitBtn} onPress={confirmLink}>
                                    <Text style={styles.submitBtnText}>{t(language, 'inventoryConfirmLinkBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.cancelBtn} onPress={() => { setLinkModal(null); setLinkItemId(null); setLinkQty(''); }}>
                                    <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                            </ScrollView>
                        );
                    })()}
                </KeyboardAvoidingView>
            </Modal>

            {/* ── Change Price Modal ────────────────────────────────────────────── */}
            <Modal visible={!!priceModal} transparent animationType="slide" onRequestClose={() => { setPriceModal(null); setPriceForm(null); }}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => { setPriceModal(null); setPriceForm(null); }} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{t(language, 'inventoryChangePriceModalTitle')}</Text>
                    {priceModal && priceForm && (() => {
                        const { item } = priceModal;
                        const newPrice = parseFloat(priceForm.newPrice);
                        const hasNewPrice = !isNaN(newPrice) && newPrice >= 0;
                        const currentMargin = computeMarginPct(item.sellingPrice, item.costPrice);
                        const newMargin = hasNewPrice ? computeMarginPct(newPrice, item.costPrice) : currentMargin;
                        const belowCost = hasNewPrice && newPrice < item.costPrice;
                        const history = [...(item.priceHistory ?? [])].reverse();

                        return (
                            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                                <Text style={{ color: Colors.textSecondary, marginBottom: 8 }}>
                                    {item.name} — current price {currency}{item.sellingPrice.toLocaleString()}/unit
                                </Text>
                                <TextInput
                                    style={styles.input}
                                    placeholder={`New selling price (${currency})`}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType="decimal-pad"
                                    value={priceForm.newPrice}
                                    onChangeText={v => setPriceForm(f => f && ({ ...f, newPrice: v }))}
                                />
                                <DateInput value={priceForm.effectiveDate} onChange={v => setPriceForm(f => f && ({ ...f, effectiveDate: v }))} />

                                <Text style={[styles.discountLabel, { marginTop: Spacing.md }]}>{t(language, 'inventoryReasonOptionalLabel')}</Text>
                                <View style={styles.reasonWrap}>
                                    {PRICE_CHANGE_REASONS.map(r => (
                                        <TouchableOpacity
                                            key={r}
                                            style={[styles.reasonPill, priceForm.reason === r && styles.reasonPillActive]}
                                            onPress={() => setPriceForm(f => f && ({ ...f, reason: f.reason === r ? '' : r }))}
                                        >
                                            <Text style={[styles.reasonPillText, priceForm.reason === r && styles.reasonPillTextActive]}>{r}</Text>
                                        </TouchableOpacity>
                                    ))}
                                </View>

                                {/* Margin %, cost price and the Cost/Margin history columns
                                    below are P&L data -- same canSeeMargins gate the rest of
                                    this screen already applies (Sell modal, list view). The
                                    price itself (what a customer actually pays, same as a
                                    receipt/price tag) and its history stay visible to every
                                    role; only what it costs to make and the resulting margin
                                    are restricted. */}
                                {hasNewPrice && canSeeMargins && (
                                    <View style={styles.previewCard}>
                                        <View style={styles.previewRow}>
                                            <Text style={styles.previewLabel}>{t(language, 'inventoryCurrentMarginLabel')}</Text>
                                            <Text style={[styles.previewVal, { color: marginColor(currentMargin) }]}>{currentMargin.toFixed(1)}%</Text>
                                        </View>
                                        <View style={[styles.previewRow, styles.previewBorderTop]}>
                                            <Text style={[styles.previewLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'inventoryNewMarginLabel')}</Text>
                                            <Text style={[styles.previewVal, { fontWeight: '700', color: marginColor(newMargin) }]}>{newMargin.toFixed(1)}%</Text>
                                        </View>
                                    </View>
                                )}

                                {belowCost && canSeeMargins && (
                                    <View style={[styles.marginPreview, { borderColor: Colors.expense }]}>
                                        <View style={styles.marginPreviewNoteRow}>
                                            <Icon name="alert-triangle" size={12} color={Colors.expense} />
                                            <Text style={[styles.marginPreviewNote, { color: Colors.expense }]}>
                                                This price is below cost ({currency}{item.costPrice.toLocaleString()}/unit) — every sale at this price loses money. You can still set it if that's correct.
                                            </Text>
                                        </View>
                                    </View>
                                )}

                                {history.length > 0 && (
                                    <View style={styles.previewCard}>
                                        <Text style={[styles.discountLabel, { marginBottom: 8 }]}>{t(language, 'inventoryPriceHistoryLabel')}</Text>
                                        <View style={styles.historyHeaderRow}>
                                            <Text style={[styles.historyCell, styles.historyHeaderText, { flex: 1.2 }]}>{t(language, 'dateLabel')}</Text>
                                            <Text style={[styles.historyCell, styles.historyHeaderText]}>{t(language, 'priceLabel')}</Text>
                                            {canSeeMargins && <Text style={[styles.historyCell, styles.historyHeaderText]}>{t(language, 'inventoryCostLabel')}</Text>}
                                            {canSeeMargins && <Text style={[styles.historyCell, styles.historyHeaderText]}>{t(language, 'marginLabel')}</Text>}
                                        </View>
                                        {history.map((h, i) => (
                                            <View key={`${h.date}-${i}`} style={styles.historyRow}>
                                                <Text style={[styles.historyCell, { flex: 1.2, color: Colors.textSecondary }]}>{h.date}</Text>
                                                <Text style={styles.historyCell}>{currency}{h.sellingPrice.toLocaleString()}</Text>
                                                {canSeeMargins && <Text style={styles.historyCell}>{currency}{h.costPrice.toLocaleString()}</Text>}
                                                {canSeeMargins && (
                                                    <Text style={[styles.historyCell, { color: marginColor(computeMarginPct(h.sellingPrice, h.costPrice)) }]}>
                                                        {computeMarginPct(h.sellingPrice, h.costPrice).toFixed(1)}%
                                                    </Text>
                                                )}
                                            </View>
                                        ))}
                                    </View>
                                )}

                                <TouchableOpacity style={styles.submitBtn} onPress={confirmPriceChange}>
                                    <Text style={styles.submitBtnText}>{t(language, 'inventoryConfirmPriceChangeBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.cancelBtn} onPress={() => { setPriceModal(null); setPriceForm(null); }}>
                                    <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                            </ScrollView>
                        );
                    })()}
                </KeyboardAvoidingView>
            </Modal>

            {/* ── Write Down to Net Realisable Value Modal (IFRS for SMEs
                13.19-13.21) ─────────────────────────────────────────────── */}
            <Modal visible={!!writeDownModal} transparent animationType="slide" onRequestClose={() => { setWriteDownModal(null); setWriteDownNrv(''); setWriteDownNote(''); }}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => { setWriteDownModal(null); setWriteDownNrv(''); setWriteDownNote(''); }} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{t(language, 'inventoryWriteDownModalTitle')}</Text>
                    {writeDownModal && (() => {
                        const { item } = writeDownModal;
                        const nrv = parseFloat(writeDownNrv);
                        const hasNrv = !isNaN(nrv) && nrv >= 0;
                        const shortfallPerUnit = hasNrv ? Math.max(0, item.costPrice - nrv) : 0;
                        const writeDownAmount = shortfallPerUnit * item.quantity;

                        return (
                            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                                <Text style={{ color: Colors.textSecondary, marginBottom: 8 }}>
                                    {item.name} — {item.quantity} {item.unit} in stock at {currency}{item.costPrice.toLocaleString()}/unit cost
                                </Text>
                                <Text style={{ color: Colors.textSecondary, marginBottom: 12, fontSize: 12 }}>
                                    If this stock is worth less than you paid for it — damaged, slow-moving, out of season — record what you could actually sell it for now. The difference is written off as a loss, without touching the price customers see.
                                </Text>
                                <TextInput
                                    style={styles.input}
                                    placeholder={`Net realisable value per unit (${currency})`}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType="decimal-pad"
                                    value={writeDownNrv}
                                    onChangeText={setWriteDownNrv}
                                />
                                <TextInput
                                    style={[styles.input, { marginTop: Spacing.sm }]}
                                    placeholder="Note (optional) — why is this stock impaired?"
                                    placeholderTextColor={Colors.textMuted}
                                    value={writeDownNote}
                                    onChangeText={setWriteDownNote}
                                />

                                {hasNrv && nrv < item.costPrice && writeDownAmount > 0 && (
                                    <View style={styles.previewCard}>
                                        <View style={styles.previewRow}>
                                            <Text style={styles.previewLabel}>{t(language, 'inventoryShortfallPerUnitLabel')}</Text>
                                            <Text style={styles.previewVal}>{currency}{shortfallPerUnit.toLocaleString()}</Text>
                                        </View>
                                        <View style={[styles.previewRow, styles.previewBorderTop]}>
                                            <Text style={[styles.previewLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'inventoryTotalWriteDownLabel')}</Text>
                                            <Text style={[styles.previewVal, { fontWeight: '700', color: Colors.expense }]}>{currency}{writeDownAmount.toLocaleString()}</Text>
                                        </View>
                                    </View>
                                )}

                                {hasNrv && nrv >= item.costPrice && (
                                    <View style={[styles.marginPreview, { borderColor: Colors.expense }]}>
                                        <View style={styles.marginPreviewNoteRow}>
                                            <Icon name="alert-triangle" size={12} color={Colors.expense} />
                                            <Text style={[styles.marginPreviewNote, { color: Colors.expense }]}>
                                                That's not below cost ({currency}{item.costPrice.toLocaleString()}/unit) — there's nothing to write down at this estimate.
                                            </Text>
                                        </View>
                                    </View>
                                )}

                                <TouchableOpacity style={styles.submitBtn} onPress={confirmWriteDown}>
                                    <Text style={styles.submitBtnText}>{t(language, 'inventoryConfirmWriteDownBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.cancelBtn} onPress={() => { setWriteDownModal(null); setWriteDownNrv(''); setWriteDownNote(''); }}>
                                    <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                            </ScrollView>
                        );
                    })()}
                </KeyboardAvoidingView>
            </Modal>

            <Modal visible={!!countModal} transparent animationType="slide" onRequestClose={() => setCountModal(null)}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setCountModal(null)} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{t(language, 'inventoryPhysicalStockCountModalTitle')}</Text>
                    {countModal && (() => {
                        const { item } = countModal;
                        const actual = parseFloat(countQty);
                        const hasActual = !isNaN(actual) && actual >= 0;
                        const diff = hasActual ? actual - item.quantity : null;
                        return (
                            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                                <Text style={{ color: Colors.textSecondary, marginBottom: 8 }}>
                                    {item.name} — your records currently show {item.quantity} {item.unit}. Count what's actually on the shelf.
                                </Text>
                                <TextInput
                                    style={styles.input}
                                    placeholder={`Actual count (${item.unit})`}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType="decimal-pad"
                                    value={countQty}
                                    onChangeText={setCountQty}
                                />
                                <TextInput
                                    style={styles.input}
                                    placeholder="Note (optional) — e.g. where the count was taken"
                                    placeholderTextColor={Colors.textMuted}
                                    value={countNote}
                                    onChangeText={setCountNote}
                                />

                                {diff !== null && diff !== 0 && (
                                    <View style={[styles.marginPreview, { borderColor: Colors.warning }]}>
                                        <View style={styles.marginPreviewNoteRow}>
                                            <Icon name="alert-triangle" size={12} color={Colors.warning} />
                                            <Text style={[styles.marginPreviewNote, { color: Colors.warning }]}>
                                                Difference: {Math.abs(diff)} {item.unit} {diff < 0 ? 'fewer' : 'more'} than your records suggest.
                                            </Text>
                                        </View>
                                    </View>
                                )}

                                {(item.stockCountHistory && item.stockCountHistory.length > 0) && (
                                    <View style={styles.previewCard}>
                                        <Text style={[styles.discountLabel, { marginBottom: 8 }]}>{t(language, 'inventoryCountHistoryLabel')}</Text>
                                        <View style={styles.historyHeaderRow}>
                                            <Text style={[styles.historyCell, styles.historyHeaderText, { flex: 1.2 }]}>{t(language, 'dateLabel')}</Text>
                                            <Text style={[styles.historyCell, styles.historyHeaderText]}>{t(language, 'inventoryExpectedLabel')}</Text>
                                            <Text style={[styles.historyCell, styles.historyHeaderText]}>{t(language, 'inventoryActualLabel')}</Text>
                                            <Text style={[styles.historyCell, styles.historyHeaderText]}>{t(language, 'inventoryDiffLabel')}</Text>
                                        </View>
                                        {[...item.stockCountHistory].reverse().map((h, i) => (
                                            <View key={`${h.date}-${i}`} style={styles.historyRow}>
                                                <Text style={[styles.historyCell, { flex: 1.2, color: Colors.textSecondary }]}>{h.date}</Text>
                                                <Text style={styles.historyCell}>{h.expectedQuantity}</Text>
                                                <Text style={styles.historyCell}>{h.actualQuantity}</Text>
                                                <Text style={[styles.historyCell, { color: h.differenceUnits === 0 ? Colors.income : Colors.warning }]}>
                                                    {h.differenceUnits > 0 ? '+' : ''}{h.differenceUnits}
                                                </Text>
                                            </View>
                                        ))}
                                    </View>
                                )}

                                <TouchableOpacity style={styles.submitBtn} onPress={confirmCount}>
                                    <Text style={styles.submitBtnText}>{t(language, 'inventoryConfirmCountBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.cancelBtn} onPress={() => setCountModal(null)}>
                                    <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                            </ScrollView>
                        );
                    })()}
                </KeyboardAvoidingView>
            </Modal>

            {/* ── Return / Damaged or Lost Stock Modal ─────────────────────────── */}
            <Modal visible={!!adjustModal} transparent animationType="slide" onRequestClose={() => setAdjustModal(null)}>
                <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setAdjustModal(null)} />
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.modalSheet, constrainSheetWidth && styles.modalSheetWide]}>
                    <View style={styles.modalHandle} />
                    <Text style={styles.modalTitle}>{adjustKind === 'return' ? t(language, 'inventoryRecordReturnModalTitle') : t(language, 'inventoryRecordDamagedLostModalTitle')}</Text>
                    {adjustModal && (() => {
                        const { item } = adjustModal;
                        const qty = parseFloat(adjustQty);
                        const hasQty = !isNaN(qty) && qty > 0;
                        const value = hasQty ? qty * (item.costPrice || 0) : 0;
                        const refundAmount = hasQty ? qty * (item.sellingPrice || 0) : 0;
                        const itemAdjustments = [...stockAdjustments].filter(a => a.inventoryItemId === item.id).reverse();

                        return (
                            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                                <View style={styles.reasonWrap}>
                                    <TouchableOpacity
                                        style={[styles.reasonPill, adjustKind === 'return' && styles.reasonPillActive]}
                                        onPress={() => setAdjustKind('return')}
                                    >
                                        <Text style={[styles.reasonPillText, adjustKind === 'return' && styles.reasonPillTextActive]}>{t(language, 'inventoryCustomerReturnLabel')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[styles.reasonPill, adjustKind === 'damaged' && styles.reasonPillActive]}
                                        onPress={() => setAdjustKind('damaged')}
                                    >
                                        <Text style={[styles.reasonPillText, adjustKind === 'damaged' && styles.reasonPillTextActive]}>{t(language, 'inventoryDamagedLostLabel')}</Text>
                                    </TouchableOpacity>
                                </View>

                                <Text style={{ color: Colors.textSecondary, marginVertical: 8 }}>
                                    {item.name} — {item.quantity} {item.unit} currently on hand.{' '}
                                    {adjustKind === 'return'
                                        ? 'Adds the returned units back to stock.'
                                        : "Removes units that broke, spoiled, or went missing -- they're already counted in your costs, so this doesn't add a new expense."}
                                </Text>

                                <TextInput
                                    style={styles.input}
                                    placeholder={`Quantity (${item.unit})`}
                                    placeholderTextColor={Colors.textMuted}
                                    keyboardType="decimal-pad"
                                    value={adjustQty}
                                    onChangeText={setAdjustQty}
                                />

                                {adjustKind === 'return' && (
                                    <View style={styles.recurringRow}>
                                        <Text style={styles.recurringLabel}>{t(language, 'inventoryRefundGivenLabel')}</Text>
                                        <TouchableOpacity
                                            style={[styles.toggleBtn, adjustRefund && styles.toggleBtnOn]}
                                            onPress={() => setAdjustRefund(v => !v)}
                                        >
                                            <Text style={[styles.toggleBtnText, adjustRefund && styles.toggleBtnTextOn]}>{adjustRefund ? t(language, 'onLabel') : t(language, 'offLabel')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                )}

                                <TextInput
                                    style={[styles.input, { marginTop: Spacing.sm }]}
                                    placeholder="Note (optional)"
                                    placeholderTextColor={Colors.textMuted}
                                    value={adjustNote}
                                    onChangeText={setAdjustNote}
                                />

                                {hasQty && (
                                    <View style={styles.previewCard}>
                                        <View style={styles.previewRow}>
                                            <Text style={styles.previewLabel}>{adjustKind === 'return' ? t(language, 'inventoryStockValueRestoredLabel') : t(language, 'inventoryLossAtCostLabel')}</Text>
                                            <Text style={styles.previewVal}>{currency}{value.toLocaleString()}</Text>
                                        </View>
                                        {adjustKind === 'return' && adjustRefund && (
                                            <View style={[styles.previewRow, styles.previewBorderTop]}>
                                                <Text style={[styles.previewLabel, { fontWeight: '700', color: Colors.textPrimary }]}>{t(language, 'inventoryRefundExpenseLabel')}</Text>
                                                <Text style={[styles.previewVal, { fontWeight: '700', color: Colors.expense }]}>{currency}{refundAmount.toLocaleString()}</Text>
                                            </View>
                                        )}
                                    </View>
                                )}

                                {itemAdjustments.length > 0 && (
                                    <View style={styles.previewCard}>
                                        <Text style={[styles.discountLabel, { marginBottom: 8 }]}>{t(language, 'inventoryRecentReturnsDamagedLostLabel')}</Text>
                                        {itemAdjustments.slice(0, 10).map(a => (
                                            <View key={a.id} style={styles.historyRow}>
                                                <Text style={[styles.historyCell, { flex: 1.4, color: Colors.textSecondary }]}>{a.date}</Text>
                                                <Text style={[styles.historyCell, { flex: 1.2 }]}>{a.kind === 'return' ? t(language, 'inventoryReturnStatusLabel') : t(language, 'inventoryDamagedLostStatusLabel')}</Text>
                                                <Text style={styles.historyCell}>{a.kind === 'return' ? '+' : '-'}{a.quantity}</Text>
                                                <Text style={[styles.historyCell, { color: Colors.textMuted }]}>{currency}{a.value.toLocaleString()}</Text>
                                            </View>
                                        ))}
                                    </View>
                                )}

                                <TouchableOpacity style={styles.submitBtn} onPress={confirmAdjust}>
                                    <Text style={styles.submitBtnText}>{adjustKind === 'return' ? t(language, 'inventoryConfirmReturnBtn') : t(language, 'inventoryConfirmDamagedLostBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={styles.cancelBtn} onPress={() => setAdjustModal(null)}>
                                    <Text style={styles.cancelBtnText}>{t(language, 'cancel')}</Text>
                                </TouchableOpacity>
                            </ScrollView>
                        );
                    })()}
                </KeyboardAvoidingView>
            </Modal>

            <BarcodeScannerModal
                visible={skuScannerOpen}
                onClose={() => setSkuScannerOpen(false)}
                onScanned={handleSkuScanned}
                title={t(language, 'inventoryScanProductBarcodeTitle')}
                hint="Fills the SKU field with the scanned code."
            />
            <BarcodeScannerModal
                visible={restockScannerOpen}
                onClose={() => setRestockScannerOpen(false)}
                onScanned={handleRestockScanned}
                title={t(language, 'inventoryScanToRestockTitle')}
                hint="Scan a product already in your catalog to jump straight to Stock In."
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safe:   { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1, backgroundColor: Colors.bg },
    pad:    { padding: Spacing.lg, paddingBottom: 100 },
    flex:   { flex: 1 },

    locationBanner: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: Colors.primary + '12', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 12 },
    locationBannerText: { fontSize: 11.5, color: Colors.primary, fontWeight: '600', flex: 1 },

    // Tab bar
    tabBar:         { flexDirection: 'row', backgroundColor: Colors.surface, borderBottomWidth: 1, borderBottomColor: Colors.border },
    tabBtn:         { flex: 1, paddingVertical: Spacing.md, alignItems: 'center' },
    tabBtnActive:   { borderBottomWidth: 2, borderBottomColor: Colors.primary },
    tabText:        { fontSize: 13, color: Colors.textMuted, fontWeight: '500' },
    tabTextActive:  { color: Colors.primary, fontWeight: '700' },

    titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
    titleActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    scanBtn: {
        width: 34, height: 34, borderRadius: Radius.sm, alignItems: 'center', justifyContent: 'center',
        backgroundColor: Colors.primary + '15', borderWidth: 1, borderColor: Colors.primary + '30',
    },
    title:    { fontSize: 22, fontWeight: 'bold', color: Colors.textPrimary },
    addBtn:   { backgroundColor: Colors.primary, paddingHorizontal: 14, paddingVertical: Spacing.sm, borderRadius: Radius.sm, ...Shadow.sm },
    addBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 13 },
    showMoreBtn: { alignItems: 'center', paddingVertical: 12, marginTop: 4, marginBottom: 12, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.surface },
    showMoreBtnText: { color: Colors.primary, fontWeight: '700', fontSize: 13 },

    summaryRow:  { flexDirection: 'row', gap: 10, marginBottom: Spacing.md },
    summaryCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: Spacing.md, alignItems: 'center' },
    summaryLabel:{ fontSize: 10, color: Colors.textMuted, marginBottom: Spacing.xs },
    summaryVal:  { fontSize: 16, fontWeight: 'bold' },

    lowStockBanner: {
        flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
        backgroundColor: 'rgba(245,158,11,0.12)', borderWidth: 1,
        borderColor: Colors.warning, borderRadius: 10, padding: Spacing.md, marginBottom: Spacing.md,
    },
    lowStockBannerText: { flex: 1, color: Colors.warning, fontWeight: '600', fontSize: 13 },

    // Same "found in your transaction history" nudge card as AssetsScreen's
    // unregistered-purchase alert -- kept visually identical since it's the
    // same pattern (an imported transaction not yet reflected elsewhere).
    detectedAlert: { backgroundColor: Colors.primary + '12', borderWidth: 1, borderColor: Colors.primary, borderRadius: 10, padding: Spacing.md, marginBottom: Spacing.md },
    replaceAlertRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
    replaceAlertText: { flex: 1, fontSize: 12, lineHeight: 18 },
    unregisteredRow: { flexDirection: 'row', alignItems: 'center', paddingTop: Spacing.sm, marginTop: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.primary + '30', gap: Spacing.sm },
    unregisteredName: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary },
    unregisteredMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    unregisteredAdd: { fontSize: 11.5, color: Colors.primary, fontWeight: '700' },

    emptyState:    { alignItems: 'center', paddingVertical: 60 },
    emptyIconWrap: { marginBottom: Spacing.lg },
    emptyText:     { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 6 },
    emptySubText:  { fontSize: 13, color: Colors.textMuted, textAlign: 'center', paddingHorizontal: 32 },

    itemCard: {
        backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14,
        marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm,
    },
    // Was a single `flexDirection: 'row'` with the name/category block
    // (flex: 1, flexBasis 0%) racing 8 action buttons (itemActions, no
    // flexShrink/flexWrap -- RN's default flexShrink is 0, not web's 1) for
    // the same row. The actions never shrank, so on a phone-width card the
    // name column was squeezed to ~0 width, and long names like "Ankara
    // fabric (yards)" rendered one character per line down the whole card.
    // Stacking name-block-then-actions removes the race entirely: the name
    // always gets the card's full width to wrap normally, and the actions
    // get their own row with flexWrap as a safety net if they ever overflow.
    itemHeader:   { marginBottom: Spacing.md },
    itemName:     { fontSize: 15, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 2 },
    itemCategory: { fontSize: 11, color: Colors.textMuted },
    writeDownBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
    writeDownBadgeText: { fontSize: 10, color: Colors.expense, fontWeight: '600' },
    itemActions:  { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
    actionBtn:    { backgroundColor: Colors.muted, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6, alignItems: 'center', justifyContent: 'center' },
    deleteBtn:    { backgroundColor: 'rgba(239,68,68,0.2)' },
    actionBtnText:{ fontSize: 14 },

    metricsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: 10 },
    metricCell:  { minWidth: '45%', flex: 1 },
    metricLabel: { fontSize: 10, color: Colors.textMuted, marginBottom: 2 },
    metricVal:   { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },

    itemFooter:    { flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: Spacing.sm },
    stockValLabel: { fontSize: 11, color: Colors.textMuted },
    stockValNum:   { fontSize: 12, fontWeight: 'bold', color: Colors.asset },
    velocityRow:   { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: Spacing.sm, borderWidth: 1, borderRadius: Radius.sm, padding: Spacing.sm },
    velocityText:  { flex: 1, fontSize: 11, lineHeight: 15 },

    // Analytics
    analyticsCard:      { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    analyticsCardTitle: { fontSize: 14, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 10 },
    // Distinguishes Inventory Health from Stock Health -- two separately
    // computed scores that otherwise sit right next to each other on this
    // tab with near-identical names, easy to mistake for duplicates.
    cardSubtitle: { fontSize: 11.5, color: Colors.textMuted, marginTop: -6, marginBottom: 8, lineHeight: 15, fontStyle: 'italic' },
    inventoryHealthHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 },
    inventoryHealthBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
    inventoryHealthBadgeText: { fontSize: 12, fontWeight: '800', color: '#fff' },
    analyticsRow:       { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: Colors.border },
    analyticsBorderTop: { borderTopWidth: 1, borderTopColor: Colors.textMuted, marginTop: 4, paddingTop: 10, borderBottomWidth: 0 },
    analyticsLabel:     { fontSize: 13, color: Colors.textSecondary, flex: 1 },
    analyticsVal:       { fontSize: 13, fontWeight: '600' },
    analyticsEmpty:     { fontSize: 12, color: Colors.textMuted, fontStyle: 'italic' },
    discountInsight:    { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginTop: 6 },

    intelligenceHeadline: { fontSize: 32, fontWeight: '800', color: Colors.asset, marginTop: 6 },
    intelligenceSub:      { fontSize: 13, color: Colors.textSecondary, marginTop: 2 },
    intelligenceAdvisory: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17, marginTop: Spacing.md },
    insightBanner: { borderWidth: 1, borderRadius: 10, padding: Spacing.md, marginTop: Spacing.sm },
    insightTitle:  { fontSize: 13, fontWeight: '700', marginBottom: 3 },
    insightDetail: { fontSize: 12, color: Colors.textSecondary, lineHeight: 17 },
    markReceivedBtn: { alignSelf: 'flex-start', marginTop: Spacing.sm, paddingHorizontal: 10, paddingVertical: 5, borderRadius: Radius.sm, backgroundColor: Colors.primary },
    markReceivedBtnText: { fontSize: 11.5, fontWeight: '700', color: '#fff' },

    categoryRow:  { flexDirection: 'row', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: Colors.border },
    categoryName: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    categoryMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    categoryRight:{ alignItems: 'flex-end' },

    bestItemRow:     { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.border },
    bestItemName:    { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
    marginBadge:     { paddingHorizontal: 10, paddingVertical: Spacing.xs, borderRadius: Radius.md },
    marginBadgeText: { fontSize: 12, fontWeight: 'bold' },

    healthRow:  { alignItems: 'center', marginVertical: Spacing.sm },
    healthNote: { fontSize: 12, color: Colors.textMuted, marginTop: 2 },

    stockBarTrack: { height: 6, backgroundColor: Colors.border, borderRadius: 3, overflow: 'hidden', marginBottom: 10 },
    stockBarFill:  { height: '100%', borderRadius: 3 },

    reportsBtn:     { backgroundColor: Colors.primary, paddingVertical: 14, borderRadius: 10, alignItems: 'center', marginTop: 4, marginBottom: Spacing.sm, ...Shadow.sm },
    reportsBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 15 },

    // Modal
    modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)' },
    modalSheet: {
        backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl,
        padding: Spacing.xxl, paddingBottom: Spacing.huge, maxHeight: '90%',
    },
    modalSheetWide: { maxWidth: 560, width: '100%', alignSelf: 'center' },
    modalHandle: { width: 40, height: 4, backgroundColor: Colors.border, borderRadius: 2, alignSelf: 'center', marginBottom: Spacing.lg },
    modalTitle:  { fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: Spacing.lg },

    photoSection: { flexDirection: 'row', gap: 12, alignItems: 'center', marginBottom: Spacing.md },
    photoPreview: { width: 64, height: 64, borderRadius: Radius.sm, backgroundColor: Colors.surfaceVariant },
    photoPlaceholder: { width: 64, height: 64, borderRadius: Radius.sm, backgroundColor: Colors.surfaceVariant, alignItems: 'center', justifyContent: 'center' },
    photoActions: { flex: 1 },
    photoHint: { fontSize: 11.5, color: Colors.textMuted, marginBottom: 6, lineHeight: 15 },
    photoUploading: { fontSize: 12.5, color: Colors.primary, fontWeight: '600' },
    photoBtnRow: { flexDirection: 'row', gap: 8 },
    photoBtn: { backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingHorizontal: 12, paddingVertical: 7 },
    photoBtnText: { color: '#fff', fontWeight: '700', fontSize: 12 },
    photoHintNew: { fontSize: 12, color: Colors.textMuted, fontStyle: 'italic', marginBottom: Spacing.md },
    inputRow:    { flexDirection: 'row' },
    input: {
        backgroundColor: Colors.bg, borderColor: Colors.border, borderWidth: 1,
        borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 11,
        color: Colors.textPrimary, fontSize: 14, marginBottom: Spacing.md,
    },
    submitBtn:     { backgroundColor: Colors.primary, paddingVertical: 14, borderRadius: 10, alignItems: 'center', marginTop: 4, ...Shadow.sm },
    submitBtnText: { color: '#fff', fontWeight: 'bold', fontSize: 15 },
    marginPreview:      { borderWidth: 1, borderRadius: 10, padding: Spacing.md, marginBottom: Spacing.md },
    marginPreviewLabel: { fontSize: 11, color: Colors.textMuted, marginBottom: 3 },
    marginPreviewVal:   { fontSize: 18, fontWeight: '800', marginBottom: Spacing.xs },
    marginPreviewNoteRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginBottom: 6 },
    marginPreviewNote:  { flex: 1, fontSize: 12, fontWeight: '600', lineHeight: 17 },
    marginPreviewSolution: { fontSize: 11, color: Colors.textSecondary, lineHeight: 16 },
    cancelBtn:     { paddingVertical: Spacing.md, borderRadius: 10, alignItems: 'center', marginTop: Spacing.sm },
    cancelBtnText: { color: Colors.textMuted, fontSize: 14 },

    checkbox: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: Colors.border, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
    checkboxChecked: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    cashPurchaseToggleRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', marginTop: Spacing.sm, marginBottom: Spacing.md },
    cashPurchaseToggleLabel: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary, marginBottom: 2 },
    cashPurchaseToggleHint: { fontSize: 11, color: Colors.textMuted, lineHeight: 15 },

    discountLabel:      { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginBottom: 6 },
    discountTypeRow:    { flexDirection: 'row', gap: 8, marginBottom: Spacing.md },
    discountTypePill:       { flex: 1, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingVertical: 9, alignItems: 'center' },
    discountTypePillActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    discountTypePillText:       { fontSize: 12, fontWeight: '600', color: Colors.textSecondary },
    discountTypePillTextActive: { color: '#fff' },

    reasonWrap:      { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: Spacing.md },
    reasonPill:          { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: 12, paddingVertical: 7 },
    reasonPillActive:    { backgroundColor: Colors.primary, borderColor: Colors.primary },
    reasonPillText:      { fontSize: 12, color: Colors.textSecondary },
    reasonPillTextActive:{ color: '#fff', fontWeight: '600' },

    recurringRow:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.sm },
    recurringLabel: { fontSize: 13, color: Colors.textSecondary, flex: 1, marginRight: Spacing.sm },
    toggleBtn:      { backgroundColor: Colors.muted ?? Colors.bg, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: 12, paddingVertical: 6 },
    toggleBtnOn:    { backgroundColor: Colors.primary, borderColor: Colors.primary },
    toggleBtnText:  { fontSize: 12, fontWeight: '600', color: Colors.textSecondary },
    toggleBtnTextOn:{ color: '#fff' },

    historyHeaderRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: Colors.border, paddingBottom: 6, marginBottom: 4 },
    historyHeaderText:{ fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase' as const, fontSize: 10 },
    historyRow:       { flexDirection: 'row', paddingVertical: 5 },
    historyCell:      { flex: 1, fontSize: 12, color: Colors.textPrimary },

    previewCard:        { backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, borderRadius: 10, padding: Spacing.md, marginBottom: Spacing.md },
    previewRow:      { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5 },
    previewLabel:    { fontSize: 12, color: Colors.textSecondary },
    previewVal:      { fontSize: 12, color: Colors.textPrimary },
    previewBorderTop:{ borderTopWidth: 1, borderTopColor: Colors.border, marginTop: 2, paddingTop: 7 },

    fieldLabel: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginBottom: 6 },
    linkItemChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bg, marginRight: 8 },
    linkItemChipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    linkItemChipText: { fontSize: 12, color: Colors.textSecondary },
    linkItemChipTextActive: { color: '#fff' },
});
