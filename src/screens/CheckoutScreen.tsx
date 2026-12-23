import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, TextInput, StyleSheet, Platform, Image } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import QRCode from 'react-native-qrcode-svg';
import { useApp, useAppReady } from '../contexts/OptimizedContexts';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon from '../components/ui/Icon';
import BarcodeScannerModal from '../components/BarcodeScannerModal';
import { matchInventoryBySku } from '../utils/barcodeMatch';
import { localDateStr } from '../utils/localDate';
import { showAlert, confirmAction } from '../utils/webAlert';
import { DiscountType } from '../utils/saleDiscount';
import { buildCheckoutResult, CartLine, CheckoutPaymentMethod, CheckoutSaleType, CheckoutValidationError, PAYMENT_METHOD_OPTIONS, genTransactionReference } from '../utils/checkoutCart';
import { formatCurrency } from '../utils/finance';
import { buildReceiptExportData } from '../utils/receiptBuilder';
import { generatePDF, sharePDF } from '../utils/pdfExport';
import { getConnectedProviders } from '../utils/paymentSecrets';
import { invokePaymentInit } from '../utils/paymentGateway';
import { claimIncomingPayments } from '../utils/incomingPayments';
import { getWorkspaceOwnerId } from '../utils/storage';
import { auditEvents } from '../utils/auditLog';
import { uploadSalePhoto } from '../utils/salePhotos';
import { getInventoryItemPhotoSignedUrl } from '../utils/itemPhotos';
import { Transaction } from '../types';
import { t, TranslationKey } from '../utils/i18n';

const SALE_TYPES: { value: CheckoutSaleType; labelKey: TranslationKey }[] = [
    { value: 'full', labelKey: 'checkoutSaleTypeFullLabel' },
    { value: 'credit', labelKey: 'checkoutSaleTypeCreditLabel' },
    { value: 'deposit', labelKey: 'checkoutSaleTypeDepositLabel' },
];

// Returns are retail-only -- there's no concept of "returning" a service
// that's already been performed, and StockAdjustment (what this ultimately
// files) is keyed on an inventory item, not a service.
const RECENT_SALES_LOOKBACK = 60;

export default function CheckoutScreen() {
    const { inventory: allInventoryItems, services, transactions, staff, stockAdjustments, updateInventoryItem, addTransaction, updateTransaction, addStockAdjustment, navigate, settings, selectedLocationId, openTabs, addOpenTab, updateOpenTabLines, closeOpenTab, isDemoMode, language } = useApp() as ReturnType<typeof useApp>;
    const hydrated = useAppReady();
    // Stock is genuinely separate per location (same SKU at two shops is two
    // real piles, not one record two locations happened to touch -- see
    // InventoryScreen's own `inventory` memo for the full reasoning this
    // mirrors). Without this filter, a sale rung up at Location A could
    // scan/add/sell a product whose single shared InventoryItem row is
    // physically Location B's stock, decrementing B while the Transaction is
    // tagged A. With "All Locations" selected (selectedLocationId is null),
    // nothing changes from before this feature shipped.
    const inventory = useMemo(
        () => selectedLocationId ? allInventoryItems.filter(i => i.locationId === selectedLocationId) : allInventoryItems,
        [allInventoryItems, selectedLocationId],
    );
    // A service-only business starts on Services, a product-only one on
    // Products -- 'both' (the common case: a salon that also sells retail
    // product) starts on Products but either tab is always reachable.
    const [tab, setTab] = useState<'products' | 'services' | 'returns'>(settings?.businessType === 'service' ? 'services' : 'products');
    const [returningTxId, setReturningTxId] = useState<string | null>(null);
    const [returnQty, setReturnQty] = useState('1');
    const [returnRefund, setReturnRefund] = useState(true);
    const [returnNote, setReturnNote] = useState('');
    const [cart, setCart] = useState<CartLine[]>([]);
    // Running tabs/table management -- which open tab (if any) `cart` is
    // currently editing. null means an ordinary one-shot sale, exactly the
    // behavior this screen already had. See OpenTab's own comment in
    // types/index.ts for why a tab is just a cart that persists across
    // visits/devices rather than a separate kind of sale.
    const [activeTabId, setActiveTabId] = useState<string | null>(null);
    const [showNewTabInput, setShowNewTabInput] = useState(false);
    const [newTabLabel, setNewTabLabel] = useState('');
    const activeTab = openTabs.find(tb => tb.id === activeTabId) ?? null;
    const [discountType, setDiscountType] = useState<DiscountType>('fixed');
    const [discountValue, setDiscountValue] = useState('');
    const [scannerOpen, setScannerOpen] = useState(false);
    const [paymentMethod, setPaymentMethod] = useState<CheckoutPaymentMethod>('cash');
    const [saleType, setSaleType] = useState<CheckoutSaleType>('full');
    const [depositAmount, setDepositAmount] = useState('');
    const [customerName, setCustomerName] = useState('');
    const [staffId, setStaffId] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    // Which gateway(s) this business has actually connected its own live
    // account for -- see paymentSecrets.ts. Starts all-false, same as
    // PaymentLinkScreen, rather than trusting anything cached client-side.
    const [connectedGateways, setConnectedGateways] = useState({ paystack: false, flutterwave: false });
    const [onlinePayment, setOnlinePayment] = useState<{ link: string; reference: string } | null>(null);
    const [payingOnline, setPayingOnline] = useState(false);
    const [checkingPayment, setCheckingPayment] = useState(false);
    // Which just-completed sale's transactions are still waiting on an
    // optional "photograph the goods" step -- null means no prompt is
    // showing (the normal state). Set right after a product sale completes
    // (see completeSale), cleared once the cashier either uploads a photo
    // or skips. Independent of `cart` (already reset by then) and keyed by
    // the ids completeSale itself assigned, since addTransaction's own
    // auto-generated id is never handed back to the caller.
    const [photoPromptTxIds, setPhotoPromptTxIds] = useState<string[] | null>(null);
    const [uploadingPhoto, setUploadingPhoto] = useState(false);
    // Reentrancy guards for completeSale/payOnline, separate from the
    // `submitting`/`payingOnline` STATE above -- a ref is read/written
    // synchronously, so it actually blocks a second tap fired before React
    // has re-rendered the button as disabled, which state alone can't do.
    const completingRef = useRef(false);
    const payingOnlineRef = useRef(false);
    const recordingReturnRef = useRef(false);

    const currency = settings?.currency || '';
    const currencyCode = settings?.currencyCode || 'NGN';
    // Only active staff -- same reasoning as Locations' active/inactive
    // split: someone no longer with the business shouldn't be pickable for
    // a brand-new sale, even though past sales still show their name.
    const activeStaff = useMemo(() => staff.filter(s => s.status === 'active'), [staff]);

    useEffect(() => {
        let cancelled = false;
        getConnectedProviders().then(result => {
            if (!cancelled) setConnectedGateways({ paystack: result.paystack, flutterwave: result.flutterwave });
        });
        return () => { cancelled = true; };
    }, []);

    // Thumbnails for the product grid below -- fetched once per distinct
    // set of (item id, photoUrl) pairs, not on every inventory change (a
    // quantity/price edit shouldn't re-fetch every signed URL on this
    // screen). itemPhotoKey is the real dependency; `inventory` itself
    // stays out of the deps array on purpose.
    const [itemPhotoUrls, setItemPhotoUrls] = useState<Record<string, string>>({});
    const itemPhotoKey = useMemo(
        () => inventory.filter(i => i.photoUrl).map(i => `${i.id}:${i.photoUrl}`).join('|'),
        [inventory],
    );
    useEffect(() => {
        let cancelled = false;
        // No real Supabase session in Guest/Demo Mode (see completeSale's
        // own comment on the post-sale photo prompt) -- a signed-url
        // request would just fail quietly, so skip it outright rather than
        // firing one for every demo item on every mount.
        if (isDemoMode) { setItemPhotoUrls({}); return; }
        const withPhotos = inventory.filter(i => i.photoUrl);
        if (withPhotos.length === 0) { setItemPhotoUrls({}); return; }
        (async () => {
            const entries = await Promise.all(withPhotos.map(async i => [i.id, await getInventoryItemPhotoSignedUrl(i.photoUrl!)] as const));
            if (cancelled) return;
            const map: Record<string, string> = {};
            for (const [id, url] of entries) if (url) map[id] = url;
            setItemPhotoUrls(map);
        })();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [itemPhotoKey, isDemoMode]);

    // Only references of transactions already PAID -- never pending ones.
    // Checkout's own "Pay Online" tags a PENDING sale with the gateway
    // reference the moment the QR is generated (see payOnline below), so if
    // this included pending references too, claimIncomingPayments would see
    // that reference as "already recorded" the instant the webhook actually
    // confirms it and skip settling it entirely (see that function's own
    // comment on existingReferences).
    const buildPaidReferenceSet = () =>
        new Set<string>(
            transactions.filter((tx: Transaction) => tx.status === 'paid').map((tx: Transaction) => tx.reference).filter(Boolean) as string[]
        );

    // Catches a payment the gateway's webhook already confirmed while this
    // screen was closed -- see checkForOnlinePayment's own comment for why
    // this can't rely on a redirect-back the way PaymentLinkScreen does.
    // Gated on `hydrated` (not an empty-deps one-shot) so this never runs
    // against the placeholder empty `transactions` array OptimizedContexts
    // starts with before its own async AsyncStorage/Supabase load resolves
    // -- running against that stale empty snapshot would miss a matching
    // pending sale and let claimIncomingPayments create a duplicate "paid"
    // transaction instead of settling the real one.
    useEffect(() => {
        if (!hydrated) return;
        let cancelled = false;
        (async () => {
            const ownerUserId = await getWorkspaceOwnerId();
            if (!ownerUserId || cancelled) return;
            await claimIncomingPayments(ownerUserId, buildPaidReferenceSet(), addTransaction, undefined, transactions, updateTransaction);
        })();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hydrated]);

    // Keeps the active tab's own stored lines in lockstep with every cart
    // edit (adding an item, changing a quantity, removing a line) -- a tab
    // is meant to be addable-to across visits/devices, so it has to persist
    // as it's built, not only once at the end the way an ordinary one-shot
    // sale's cart does. updateOpenTabLines isn't a stable reference (a new
    // closure every render, like every other context mutator here), so it's
    // deliberately left out of the deps below rather than refiring this on
    // every render.
    useEffect(() => {
        if (!activeTabId) return;
        updateOpenTabLines(activeTabId, cart);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cart, activeTabId]);

    const addToCart = (kind: CartLine['kind'], id: string, name: string, unitPrice: number, category: string) => {
        setCart(prev => {
            const existing = prev.find(l => l.kind === kind && l.id === id);
            if (existing) return prev.map(l => (l === existing ? { ...l, quantity: l.quantity + 1 } : l));
            return [...prev, { kind, id, name, unitPrice, category, quantity: 1 }];
        });
    };

    const setQty = (kind: CartLine['kind'], id: string, quantity: number) => {
        setCart(prev => {
            if (quantity <= 0) return prev.filter(l => !(l.kind === kind && l.id === id));
            return prev.map(l => (l.kind === kind && l.id === id ? { ...l, quantity } : l));
        });
    };

    const removeLine = (kind: CartLine['kind'], id: string) => setCart(prev => prev.filter(l => !(l.kind === kind && l.id === id)));

    const handleScanned = (code: string) => {
        setScannerOpen(false);
        const match = matchInventoryBySku(inventory, code);
        if (!match) { showAlert(t(language, 'notFoundTitle'), 'No product matches that barcode.'); return; }
        // Same out-of-stock guard the product grid's own tap handler enforces
        // (it disables the tile and shows "Out of stock" below) -- without
        // it, scanning a zero-stock item's barcode slips past that guard
        // entirely and adds it to the cart anyway.
        if (match.quantity <= 0) { showAlert(t(language, 'checkoutOutOfStockLabel'), `${match.name} has none left in stock.`); return; }
        addToCart('product', match.id, match.name, match.sellingPrice ?? 0, 'Sales');
    };

    const subtotal = useMemo(() => cart.reduce((s, l) => s + l.quantity * l.unitPrice, 0), [cart]);
    const discountValueNum = parseFloat(discountValue) || 0;

    // Only a sale that actually moved stock (has inventoryItemId) can be
    // returned against -- a plain manually-typed income transaction has
    // nothing in Inventory to put back.
    const recentSales = useMemo(
        () => transactions
            .filter((tx: Transaction) => tx.type === 'income' && !!tx.inventoryItemId)
            .sort((a: Transaction, b: Transaction) => b.date.localeCompare(a.date))
            .slice(0, RECENT_SALES_LOOKBACK),
        [transactions],
    );

    const openReturn = (tx: Transaction) => {
        recordingReturnRef.current = false;
        setReturningTxId(tx.id);
        setReturnQty(String(tx.unitsSold ?? 1));
        setReturnRefund(true);
        setReturnNote('');
    };

    // Units already returned against this exact sale, so a second visit to
    // the same row (or a qty typed larger than what's left) can't put back
    // more stock / log more refund expense than this sale actually sold.
    const alreadyReturnedQty = (txId: string) =>
        stockAdjustments
            .filter(a => a.saleTransactionId === txId && a.kind === 'return')
            .reduce((s, a) => s + a.quantity, 0);

    const confirmReturn = (tx: Transaction) => {
        if (recordingReturnRef.current) return;
        const qty = parseFloat(returnQty);
        if (isNaN(qty) || qty <= 0) { showAlert(t(language, 'checkoutValidationTitle'), 'Enter how many units are being returned.'); return; }
        const maxReturnable = (tx.unitsSold ?? 0) - alreadyReturnedQty(tx.id);
        if (qty > maxReturnable) {
            showAlert(
                t(language, 'checkoutValidationTitle'),
                maxReturnable <= 0
                    ? 'This sale has already been fully returned.'
                    : `Only ${maxReturnable} unit${maxReturnable === 1 ? '' : 's'} can still be returned from this sale.`
            );
            return;
        }
        recordingReturnRef.current = true;
        // Refund at the price actually charged on this sale (tx.amount is
        // already net of any line discount -- see buildCheckoutResult's
        // lineAmounts), not today's catalog sellingPrice, which may have
        // moved since. Falls back to undefined (today's price) only if this
        // sale somehow has no units/amount to derive a per-unit price from.
        const actualUnitPrice = tx.unitsSold ? tx.amount / tx.unitsSold : undefined;
        addStockAdjustment(tx.inventoryItemId!, 'return', qty, localDateStr(), {
            refundIssued: returnRefund,
            note: returnNote.trim() || undefined,
            saleTransactionId: tx.id,
            actualUnitPrice,
        });
        setReturningTxId(null);
        showAlert(t(language, 'checkoutReturnRecordedTitle'), `${qty} unit${qty === 1 ? '' : 's'} added back to stock.${returnRefund ? ' Refund logged as an expense.' : ''}`);
    };

    const resetCart = () => {
        setCart([]);
        setDiscountValue('');
        setDepositAmount('');
        setCustomerName('');
        setSaleType('full');
        // Deliberately NOT resetting staffId -- the same person is almost
        // always ringing up the next sale too, so keeping the pick spares
        // them re-selecting themselves every single time.
    };

    // Guards every tab switch/creation that would silently throw away an
    // in-progress AD-HOC sale (one not yet tied to any tab, so it has
    // nowhere else it's saved) -- a tab's own lines are never at risk here,
    // since the sync effect above already persists them on every edit.
    const withUnsavedCartGuard = (action: () => void) => {
        if (!activeTabId && cart.length > 0) {
            confirmAction(
                t(language, 'checkoutDiscardSaleTitle'),
                'This will discard the items already added to the current sale -- they were never saved to a tab. Continue?',
                t(language, 'checkoutDiscardContinueBtn'),
                action,
            );
        } else {
            action();
        }
    };

    const openNewTab = () => {
        const label = newTabLabel.trim();
        if (!label) return;
        withUnsavedCartGuard(() => {
            const id = addOpenTab(label, selectedLocationId || undefined);
            setActiveTabId(id);
            setCart([]);
            setNewTabLabel('');
            setShowNewTabInput(false);
        });
    };

    const switchToTab = (tabId: string) => {
        if (tabId === activeTabId) return;
        const target = openTabs.find(tb => tb.id === tabId);
        if (!target) return;
        withUnsavedCartGuard(() => {
            setActiveTabId(tabId);
            setCart(target.lines as CartLine[]);
        });
    };

    // Stops editing the active tab and returns to an ordinary one-shot
    // sale -- the tab itself is untouched (its lines are already saved via
    // the sync effect), so coming back to it later picks up right where
    // this left off.
    const exitTabEditing = () => {
        setActiveTabId(null);
        setCart([]);
    };

    // Called right alongside resetCart() on every successful checkout --
    // closing a tab here means it's now a real, finalized sale (the
    // Transaction rows just written ARE the permanent record), so there's
    // nothing left for the tab itself to track. Clearing activeTabId in the
    // same handler (same React batch) as resetCart's setCart([]) is what
    // stops the sync effect above from writing an empty line list back
    // into a tab this is about to delete anyway.
    const closeActiveTabIfAny = () => {
        if (!activeTabId) return;
        closeOpenTab(activeTabId);
        setActiveTabId(null);
    };

    // Shared by the camera and gallery buttons below -- uploads once,
    // then stamps photoUrl onto every transaction this sale produced (see
    // completeSale's createdTxIds) so the one photo of the bagged-up order
    // shows up against each line, not just one of them.
    const uploadAndAttachPhoto = async (base64: string, contentType: string) => {
        if (!photoPromptTxIds) return;
        setUploadingPhoto(true);
        try {
            const ownerUserId = await getWorkspaceOwnerId();
            if (!ownerUserId) {
                showAlert(t(language, 'checkoutPhotoSaveFailedTitle'), 'Could not verify your account. Please try again.');
                return;
            }
            const result = await uploadSalePhoto(ownerUserId, base64, contentType);
            if (!result.ok || !result.path) {
                showAlert(t(language, 'checkoutPhotoSaveFailedTitle'), result.error || 'Please try again.');
                return;
            }
            photoPromptTxIds.forEach(id => updateTransaction(id, { photoUrl: result.path }));
            setPhotoPromptTxIds(null);
        } finally {
            setUploadingPhoto(false);
        }
    };

    const capturePhotoNative = async (source: 'camera' | 'library') => {
        try {
            const perm = source === 'camera'
                ? await ImagePicker.requestCameraPermissionsAsync()
                : await ImagePicker.requestMediaLibraryPermissionsAsync();
            if (!perm.granted) {
                showAlert(t(language, 'checkoutPermissionNeededTitle'), source === 'camera' ? 'Camera permission is needed to photograph the goods.' : 'Photo library permission is needed to pick a photo.');
                return;
            }
            const pick = source === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
            const result = await pick({ mediaTypes: ImagePicker.MediaTypeOptions.Images, base64: true, quality: 0.7 });
            if (result.canceled || !result.assets?.[0]?.base64) return;
            await uploadAndAttachPhoto(result.assets[0].base64, 'image/jpeg');
        } catch (e: any) {
            showAlert(t(language, 'checkoutCameraGalleryErrorTitle'), e?.message || 'Please try again.');
        }
    };

    // Web -- hidden file input, same pattern as BillsScreen/DashboardScreen's
    // own receipt-photo capture.
    const capturePhotoWeb = (useCamera: boolean) => {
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
                await uploadAndAttachPhoto(base64, file.type || 'image/jpeg');
            };
            reader.onerror = () => showAlert(t(language, 'checkoutPhotoReadErrorTitle'), 'Please try again.');
            reader.readAsDataURL(file);
        };
        input.click();
    };

    const capturePhoto = (source: 'camera' | 'library') =>
        Platform.OS === 'web' ? capturePhotoWeb(source === 'camera') : capturePhotoNative(source);

    const completeSale = async () => {
        if (completingRef.current) return;
        completingRef.current = true;
        try {
            if (cart.length === 0) { showAlert(t(language, 'checkoutCartEmptyTitle'), 'Add a product or service first.'); return; }
            if ((saleType === 'credit' || saleType === 'deposit') && !customerName.trim()) {
                showAlert(t(language, 'checkoutCustomerNeededTitle'), 'A credit sale or deposit needs a customer name so the balance can be tracked.');
                return;
            }
            const depositNum = parseFloat(depositAmount) || 0;
            if (saleType === 'deposit' && depositNum <= 0) {
                showAlert(t(language, 'checkoutDepositNeededTitle'), 'Enter how much is being paid now.');
                return;
            }

            const pickedStaff = activeStaff.find(s => s.id === staffId);

            let result;
            try {
                result = buildCheckoutResult({
                    cart,
                    discountType,
                    discountValue: discountValueNum,
                    paymentMethod,
                    saleType,
                    depositAmount: depositNum,
                    customerName: customerName.trim() || undefined,
                    locationId: selectedLocationId || undefined,
                    date: localDateStr(),
                    inventory,
                    staffId: pickedStaff?.id,
                    staffNameLabel: pickedStaff?.name,
                    savedRecipes: settings?.savedRecipes,
                });
            } catch (e) {
                showAlert(t(language, 'checkoutCannotCompleteSaleTitle'), e instanceof CheckoutValidationError ? e.message : 'Something went wrong.');
                return;
            }

            if (saleType === 'deposit' && depositNum >= result.total) {
                showAlert(t(language, 'checkoutDepositTooHighTitle'), `The deposit can't be the full ${formatCurrency(result.total, currency)} -- use "Full payment" instead.`);
                return;
            }

            setSubmitting(true);
            try {
                result.inventoryUpdates.forEach(u => updateInventoryItem(u.id, { quantity: u.quantity, batches: u.batches, costPrice: u.costPrice }));
                // Assigned here (not left to addTransaction's own auto-id)
                // purely so the post-sale photo prompt below has something
                // to call updateTransaction(id, {photoUrl}) against later --
                // addTransaction never hands its auto-generated id back to
                // the caller.
                const createdTxIds = result.transactions.map(() => genTransactionReference('tx'));
                result.transactions.forEach((tx, i) => addTransaction({ ...tx, id: createdTxIds[i] }));
                auditEvents.saleCompleted(result.total, cart.length, paymentMethod, saleType, pickedStaff?.name);

                // The sale is already recorded above regardless of what
                // happens next -- a receipt failure (storage full, a flaky
                // renderer, a share-sheet exception) must never swallow the
                // "Sale recorded" confirmation or skip resetCart, or the
                // cashier sees nothing happen and taps Complete Sale again,
                // recording the same physical sale a second time.
                let receiptFailed = false;
                try {
                    const receiptData = buildReceiptExportData({
                        businessName: settings?.businessName || 'Quad360',
                        currency,
                        date: localDateStr(),
                        lines: result.receiptLines,
                        subtotal: result.subtotal,
                        discountAmount: result.discountAmount,
                        total: result.total,
                        paymentMethod: PAYMENT_METHOD_OPTIONS.find(p => p.value === paymentMethod)?.label || paymentMethod,
                        amountPaid: saleType === 'deposit' ? depositNum : undefined,
                        amountOutstanding: saleType === 'credit' ? result.total : saleType === 'deposit' ? result.total - depositNum : undefined,
                        customerName: customerName.trim() || undefined,
                    });
                    const uri = await generatePDF(receiptData);
                    if (uri) await sharePDF(uri, 'Receipt');
                } catch {
                    receiptFailed = true;
                }

                showAlert(
                    t(language, 'checkoutSaleRecordedTitle'),
                    `${formatCurrency(result.total, currency)} total.${receiptFailed ? ' (The receipt could not be generated.)' : ''}`
                );
                // Offered only for a sale that actually included a product
                // line -- there's nothing physical to photograph after a
                // pure-service sale (a haircut, a repair job already done).
                // Never offered in Guest/Demo Mode: both run with no real
                // Supabase session at all (see enterGuest/enterDemo's own
                // comments), so getWorkspaceOwnerId() always resolves to
                // null there -- showing the prompt just to have every tap
                // fail with "Could not verify your account" would be worse
                // than not offering it, exactly the same reasoning every
                // other cloud-synced feature in this app already applies
                // via its own `!isDemoMode` save-effect gate.
                if (cart.some(l => l.kind === 'product') && !isDemoMode) setPhotoPromptTxIds(createdTxIds);
                closeActiveTabIfAny();
                resetCart();
            } finally {
                setSubmitting(false);
            }
        } finally {
            completingRef.current = false;
        }
    };

    // Pay Online -- a real hosted checkout against this business's OWN
    // connected Paystack/Flutterwave account (the exact same payment-init
    // call PaymentLinkScreen's "Pay with X" buttons make), shown here as a
    // QR code rather than a redirect: the cashier's own device/screen must
    // stay on Checkout, so the CUSTOMER's phone is what visits the
    // provider's page, not this tab. The sale is recorded (pending, stock
    // already decremented) the moment the QR is generated -- same as a
    // credit sale -- tagged with the gateway reference so checkForOnline
    // Payment below can find and settle these exact transactions once the
    // provider confirms, instead of creating a second, duplicate record.
    const payOnline = async () => {
        if (payingOnlineRef.current) return;
        payingOnlineRef.current = true;
        try {
            if (cart.length === 0) { showAlert(t(language, 'checkoutCartEmptyTitle'), 'Add a product or service first.'); return; }
            // A deposit means "collect part of this now, in person" -- Pay
            // Online always bills the full amount through the gateway, so
            // silently billing the whole total instead of just the deposit
            // the cashier typed in would overcharge the customer with no
            // warning. Block the combination outright rather than guess
            // which amount was really meant.
            if (saleType === 'deposit') {
                showAlert(
                    t(language, 'checkoutSwitchSaleTypeTitle'),
                    'Pay Online always charges the full amount through the gateway. For a deposit, collect it via Cash/Bank/POS/Transfer and use "Complete Sale" instead.'
                );
                return;
            }
            if (!customerName.trim()) {
                showAlert(t(language, 'checkoutCustomerNeededTitle'), 'Enter a customer name so this sale can be tracked until payment is confirmed.');
                return;
            }
            const pickedStaff = activeStaff.find(s => s.id === staffId);

            let result;
            try {
                result = buildCheckoutResult({
                    cart,
                    discountType,
                    discountValue: discountValueNum,
                    paymentMethod: 'transfer',
                    saleType: 'credit',
                    customerName: customerName.trim() || undefined,
                    locationId: selectedLocationId || undefined,
                    date: localDateStr(),
                    inventory,
                    staffId: pickedStaff?.id,
                    staffNameLabel: pickedStaff?.name,
                    savedRecipes: settings?.savedRecipes,
                });
            } catch (e) {
                showAlert(t(language, 'checkoutCannotStartPaymentTitle'), e instanceof CheckoutValidationError ? e.message : 'Something went wrong.');
                return;
            }

            setPayingOnline(true);
            try {
                const reference = genTransactionReference('sale');
                const provider = connectedGateways.paystack ? 'paystack' : 'flutterwave';
                const data = await invokePaymentInit({
                    provider,
                    ownerUserId: await getWorkspaceOwnerId(),
                    amount: result.total,
                    currency: currencyCode,
                    email: undefined,
                    name: customerName.trim() || undefined,
                    reference,
                    description: `Checkout sale${customerName.trim() ? ` — ${customerName.trim()}` : ''}`,
                });
                const link = data.authorization_url || data.data?.authorization_url || data.checkoutUrl;
                if (!link) throw new Error('Could not generate a payment link. Please try again.');
                const finalReference = data.reference || reference;

                result.inventoryUpdates.forEach(u => updateInventoryItem(u.id, { quantity: u.quantity, batches: u.batches, costPrice: u.costPrice }));
                result.transactions.forEach(tx => addTransaction({ ...tx, reference: finalReference }));
                auditEvents.saleCompleted(result.total, cart.length, 'other', saleType, pickedStaff?.name);

                setOnlinePayment({ link, reference: finalReference });
                closeActiveTabIfAny();
                resetCart();
            } catch (e: any) {
                showAlert(t(language, 'checkoutCannotStartPaymentTitle'), e?.message || 'Could not reach the payment server. Please try again.');
            } finally {
                setPayingOnline(false);
            }
        } finally {
            payingOnlineRef.current = false;
        }
    };

    // There's no redirect-back to hook into here the way PaymentCompleteScreen
    // has -- the CUSTOMER's phone is what visits and returns from the
    // provider's page, not this device -- so confirming payment means asking
    // the same payment-webhook staging table PaymentLinkScreen polls on
    // mount, on demand instead.
    const checkForOnlinePayment = async () => {
        if (!onlinePayment) return;
        setCheckingPayment(true);
        try {
            const ownerUserId = await getWorkspaceOwnerId();
            if (!ownerUserId) {
                showAlert(t(language, 'checkoutCannotCheckNowTitle'), 'Could not verify your account. Please try again in a moment.');
                return;
            }
            const claimed = await claimIncomingPayments(ownerUserId, buildPaidReferenceSet(), addTransaction, undefined, transactions, updateTransaction);
            if (claimed > 0) {
                showAlert(t(language, 'checkoutPaymentConfirmedTitle'), 'The sale has been marked paid.');
                setOnlinePayment(null);
            } else {
                showAlert(t(language, 'checkoutNotYetReceivedTitle'), 'No confirmed payment found for this sale yet. Ask the customer to complete payment, then tap this again.');
            }
        } finally {
            setCheckingPayment(false);
        }
    };

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                {photoPromptTxIds && (
                    <View style={s.photoPromptCard}>
                        <Text style={s.photoPromptTitle}>{t(language, 'checkoutPhotoPromptTitle')}</Text>
                        <Text style={s.photoPromptHint}>A quick photo of what's being handed over -- useful if there's ever a dispute about what was sold.</Text>
                        {uploadingPhoto ? (
                            <Text style={s.photoPromptUploading}>{t(language, 'checkoutUploadingLabel')}</Text>
                        ) : (
                            <View style={s.photoPromptActions}>
                                <TouchableOpacity style={s.photoPromptBtn} onPress={() => capturePhoto('camera')} accessibilityRole="button" accessibilityLabel="Take a photo of the goods">
                                    <Icon name="camera" size={14} color="#fff" />
                                    <Text style={s.photoPromptBtnText}>{t(language, 'checkoutCameraBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={s.photoPromptBtn} onPress={() => capturePhoto('library')} accessibilityRole="button" accessibilityLabel="Choose a photo of the goods from the gallery">
                                    <Icon name="image" size={14} color="#fff" />
                                    <Text style={s.photoPromptBtnText}>{t(language, 'checkoutGalleryBtn')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={s.photoPromptSkip} onPress={() => setPhotoPromptTxIds(null)} accessibilityRole="button" accessibilityLabel="Skip photographing the goods">
                                    <Text style={s.photoPromptSkipText}>{t(language, 'checkoutSkipBtn')}</Text>
                                </TouchableOpacity>
                            </View>
                        )}
                    </View>
                )}

                <TouchableOpacity onPress={() => navigate('transactions')} accessibilityRole="button" accessibilityLabel="Back to Transactions">
                    <Text style={s.backLink}>{t(language, 'checkoutBackToTransactionsLink')}</Text>
                </TouchableOpacity>

                <View style={s.titleRow}>
                    <Icon name="shopping-cart" size={22} color={Colors.textPrimary} />
                    <Text style={s.title}>{t(language, 'checkoutTitle')}</Text>
                </View>

                <View style={s.tabRow}>
                    <TouchableOpacity style={[s.tabBtn, tab === 'products' && s.tabBtnActive]} onPress={() => setTab('products')} accessibilityRole="tab" accessibilityState={{ selected: tab === 'products' }} accessibilityLabel="Products">
                        <Text style={[s.tabBtnText, tab === 'products' && s.tabBtnTextActive]}>{t(language, 'checkoutProductsTab')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[s.tabBtn, tab === 'services' && s.tabBtnActive]} onPress={() => setTab('services')} accessibilityRole="tab" accessibilityState={{ selected: tab === 'services' }} accessibilityLabel="Services">
                        <Text style={[s.tabBtnText, tab === 'services' && s.tabBtnTextActive]}>{t(language, 'servicesTitle')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[s.tabBtn, tab === 'returns' && s.tabBtnActive]} onPress={() => setTab('returns')} accessibilityRole="tab" accessibilityState={{ selected: tab === 'returns' }} accessibilityLabel="Returns">
                        <Text style={[s.tabBtnText, tab === 'returns' && s.tabBtnTextActive]}>{t(language, 'checkoutReturnsTab')}</Text>
                    </TouchableOpacity>
                    {tab !== 'returns' && (
                        <TouchableOpacity style={s.scanBtn} onPress={() => setScannerOpen(true)} accessibilityRole="button" accessibilityLabel="Scan a product barcode">
                            <Icon name="camera" size={14} color={Colors.primary} />
                            <Text style={s.scanBtnText}>{t(language, 'checkoutScanBtn')}</Text>
                        </TouchableOpacity>
                    )}
                </View>

                {tab !== 'returns' && (
                    <View style={s.tabsBar}>
                        <View style={s.tabsBarHeader}>
                            <Text style={s.sectionLabel}>{t(language, 'checkoutOpenTabsLabel')}</Text>
                            <TouchableOpacity onPress={() => setShowNewTabInput(v => !v)} accessibilityRole="button" accessibilityLabel={showNewTabInput ? 'Cancel new tab' : 'Start a new tab'}>
                                <Text style={s.tabsNewLink}>{showNewTabInput ? t(language, 'cancel') : t(language, 'checkoutNewTabBtn')}</Text>
                            </TouchableOpacity>
                        </View>
                        {showNewTabInput && (
                            <View style={s.newTabRow}>
                                <TextInput
                                    style={[s.input, { flex: 1, marginBottom: 0 }]}
                                    placeholder="e.g. Table 4, Chidi (walk-in)"
                                    placeholderTextColor={Colors.textMuted}
                                    value={newTabLabel}
                                    onChangeText={setNewTabLabel}
                                    autoFocus
                                />
                                <TouchableOpacity style={s.tabsCreateBtn} onPress={openNewTab} accessibilityRole="button" accessibilityLabel="Create tab">
                                    <Text style={s.tabsCreateBtnText}>{t(language, 'checkoutCreateTabBtn')}</Text>
                                </TouchableOpacity>
                            </View>
                        )}
                        {openTabs.length === 0 ? (
                            <Text style={s.emptyHintSmall}>{t(language, 'checkoutNoOpenTabsHint')}</Text>
                        ) : (
                            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                                <View style={s.tabsChipRow}>
                                    {openTabs.map(tb => {
                                        const tabTotal = tb.lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);
                                        const isActive = tb.id === activeTabId;
                                        return (
                                            <TouchableOpacity
                                                key={tb.id}
                                                style={[s.tabChip, isActive && s.tabChipActive]}
                                                onPress={() => switchToTab(tb.id)}
                                                accessibilityRole="tab"
                                                accessibilityState={{ selected: isActive }}
                                                accessibilityLabel={`${tb.label}. ${tb.lines.length} item${tb.lines.length === 1 ? '' : 's'}, ${formatCurrency(tabTotal, currency)}`}
                                            >
                                                <Text style={[s.tabChipLabel, isActive && s.tabChipLabelActive]} numberOfLines={1}>{tb.label}</Text>
                                                <Text style={[s.tabChipMeta, isActive && s.tabChipLabelActive]}>
                                                    {tb.lines.length} item{tb.lines.length === 1 ? '' : 's'} · {currency}{tabTotal.toLocaleString()}
                                                </Text>
                                            </TouchableOpacity>
                                        );
                                    })}
                                </View>
                            </ScrollView>
                        )}
                        {activeTab && (
                            <View style={s.activeTabBanner}>
                                <Text style={s.activeTabBannerText}>{t(language, 'checkoutEditingPrefix')}{activeTab.label}</Text>
                                <TouchableOpacity onPress={exitTabEditing} accessibilityRole="button" accessibilityLabel="Start a new sale instead of this tab">
                                    <Text style={s.activeTabBannerLink}>{t(language, 'checkoutNewSaleInsteadLink')}</Text>
                                </TouchableOpacity>
                            </View>
                        )}
                    </View>
                )}

                {tab === 'returns' ? (
                    <>
                        <Text style={s.sectionLabel}>{t(language, 'checkoutRecentSalesLabel')}</Text>
                        {recentSales.length === 0 ? (
                            <View style={s.emptyCard}><Text style={s.emptyText}>{t(language, 'checkoutNoProductSalesText')}</Text></View>
                        ) : recentSales.map((tx: Transaction) => (
                            <View key={tx.id} style={s.cartCard}>
                                <TouchableOpacity
                                    style={s.returnRow}
                                    onPress={() => returningTxId === tx.id ? setReturningTxId(null) : openReturn(tx)}
                                    accessibilityRole="button"
                                    accessibilityState={{ expanded: returningTxId === tx.id }}
                                    accessibilityLabel={`${tx.description}, ${formatCurrency(tx.amount, currency)}. ${returningTxId === tx.id ? 'Collapse return form' : 'Record a return for this sale'}`}
                                >
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.cartLineName}>{tx.description}</Text>
                                        <Text style={s.cartLineUnit}>
                                            {tx.date}{tx.vendorCustomer ? ` · ${tx.vendorCustomer}` : ''}
                                            {tx.unitsSold ? ` · ${tx.unitsSold} sold` : ''}
                                        </Text>
                                    </View>
                                    <Text style={s.cartLineTotal}>{currency}{tx.amount.toLocaleString()}</Text>
                                    <Icon name={returningTxId === tx.id ? 'chevron-up' : 'chevron-down'} size={16} color={Colors.textMuted} />
                                </TouchableOpacity>

                                {returningTxId === tx.id && (
                                    <View style={s.returnForm}>
                                        <Text style={s.formLabel}>{t(language, 'checkoutUnitsReturnedLabel')}</Text>
                                        <TextInput
                                            style={s.input}
                                            value={returnQty}
                                            onChangeText={setReturnQty}
                                            keyboardType="numeric"
                                        />
                                        <TouchableOpacity style={s.refundToggle} onPress={() => setReturnRefund(!returnRefund)} accessibilityRole="checkbox" accessibilityState={{ checked: returnRefund }} accessibilityLabel="Issue a refund, logged as an expense">
                                            <Icon name={returnRefund ? 'check-square' : 'square'} size={16} color={Colors.primary} />
                                            <Text style={s.refundToggleText}>{t(language, 'checkoutIssueRefundLabel')}</Text>
                                        </TouchableOpacity>
                                        <TextInput
                                            style={s.input}
                                            placeholder="Note (optional)"
                                            placeholderTextColor={Colors.textMuted}
                                            value={returnNote}
                                            onChangeText={setReturnNote}
                                        />
                                        <TouchableOpacity style={s.submitBtn} onPress={() => confirmReturn(tx)} accessibilityRole="button" accessibilityLabel="Record return">
                                            <Text style={s.submitBtnText}>{t(language, 'checkoutRecordReturnBtn')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                )}
                            </View>
                        ))}
                    </>
                ) : (
                <>
                <View style={s.grid}>
                    {tab === 'products' ? (
                        inventory.length === 0 ? (
                            <Text style={s.emptyText}>{t(language, 'checkoutNoProductsText')}</Text>
                        ) : inventory.map(item => (
                            <TouchableOpacity
                                key={item.id}
                                style={[s.gridItem, item.quantity <= 0 && s.gridItemDisabled]}
                                onPress={() => item.quantity > 0 && addToCart('product', item.id, item.name, item.sellingPrice ?? 0, 'Sales')}
                                disabled={item.quantity <= 0}
                                accessibilityRole="button"
                                accessibilityState={{ disabled: item.quantity <= 0 }}
                                accessibilityLabel={`${item.name}, ${formatCurrency(item.sellingPrice, currency)}. ${item.quantity <= 0 ? 'Out of stock' : `${item.quantity} ${item.unit} left. Add to cart`}`}
                            >
                                {itemPhotoUrls[item.id] && (
                                    <Image source={{ uri: itemPhotoUrls[item.id] }} style={s.gridItemImage} />
                                )}
                                <Text style={s.gridItemName}>{item.name}</Text>
                                <Text style={s.gridItemPrice}>{currency}{(item.sellingPrice ?? 0).toLocaleString()}</Text>
                                <Text style={s.gridItemMeta}>{item.quantity <= 0 ? t(language, 'checkoutOutOfStockLabel') : `${item.quantity} ${item.unit} left`}</Text>
                            </TouchableOpacity>
                        ))
                    ) : (
                        services.length === 0 ? (
                            <Text style={s.emptyText}>{t(language, 'checkoutNoServicesText')}</Text>
                        ) : services.map(svc => (
                            <TouchableOpacity
                                key={svc.id}
                                style={s.gridItem}
                                onPress={() => addToCart('service', svc.id, svc.name, svc.price, svc.category)}
                                accessibilityRole="button"
                                accessibilityLabel={`${svc.name}, ${formatCurrency(svc.price, currency)}. Add to cart`}
                            >
                                <Text style={s.gridItemName}>{svc.name}</Text>
                                <Text style={s.gridItemPrice}>{currency}{svc.price.toLocaleString()}</Text>
                                <Text style={s.gridItemMeta}>{svc.category}</Text>
                            </TouchableOpacity>
                        ))
                    )}
                </View>

                <Text style={s.sectionLabel}>{activeTab ? `${t(language, 'checkoutTabPrefix')}${activeTab.label.toUpperCase()}` : t(language, 'checkoutCartLabel')}</Text>
                {cart.length === 0 ? (
                    <View style={s.emptyCard}><Text style={s.emptyText}>{t(language, 'checkoutTapToAddText')}</Text></View>
                ) : (
                    <View style={s.cartCard}>
                        {cart.map(line => (
                            <View key={`${line.kind}-${line.id}`} style={s.cartRow}>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.cartLineName}>{line.name}</Text>
                                    <Text style={s.cartLineUnit}>{currency}{line.unitPrice.toLocaleString()} {t(language, 'checkoutEachSuffix')}</Text>
                                </View>
                                <View style={s.qtyStepper}>
                                    <TouchableOpacity style={s.qtyBtn} onPress={() => setQty(line.kind, line.id, line.quantity - 1)} accessibilityRole="button" accessibilityLabel={`Decrease quantity of ${line.name}`}>
                                        <Icon name="minus" size={14} color={Colors.textPrimary} />
                                    </TouchableOpacity>
                                    <Text style={s.qtyText}>{line.quantity}</Text>
                                    <TouchableOpacity style={s.qtyBtn} onPress={() => setQty(line.kind, line.id, line.quantity + 1)} accessibilityRole="button" accessibilityLabel={`Increase quantity of ${line.name}`}>
                                        <Icon name="plus" size={14} color={Colors.textPrimary} />
                                    </TouchableOpacity>
                                </View>
                                <Text style={s.cartLineTotal}>{currency}{(line.quantity * line.unitPrice).toLocaleString()}</Text>
                                <TouchableOpacity onPress={() => removeLine(line.kind, line.id)} accessibilityRole="button" accessibilityLabel={`Remove ${line.name} from cart`}>
                                    <Icon name="x" size={16} color={Colors.textMuted} />
                                </TouchableOpacity>
                            </View>
                        ))}

                        <View style={s.discountRow}>
                            <TouchableOpacity
                                style={s.discountTypeBtn}
                                onPress={() => setDiscountType(discountType === 'fixed' ? 'percentage' : 'fixed')}
                                accessibilityRole="button"
                                accessibilityLabel={`Discount type: ${discountType === 'fixed' ? 'fixed amount' : 'percentage'}. Tap to switch`}
                            >
                                <Text style={s.discountTypeBtnText}>{discountType === 'fixed' ? currency : '%'}</Text>
                            </TouchableOpacity>
                            <TextInput
                                style={s.discountInput}
                                placeholder="Discount"
                                placeholderTextColor={Colors.textMuted}
                                value={discountValue}
                                onChangeText={setDiscountValue}
                                keyboardType="numeric"
                            />
                        </View>

                        <View style={s.totalsRow}>
                            <Text style={s.totalsLabel}>{t(language, 'subtotalLabel')}</Text>
                            <Text style={s.totalsValue}>{currency}{subtotal.toLocaleString()}</Text>
                        </View>
                        <View style={s.totalsRow}>
                            <Text style={[s.totalsLabel, s.grandTotalLabel]}>{t(language, 'totalWord')}</Text>
                            <Text style={s.grandTotalValue}>
                                {currency}{Math.max(0, subtotal - (discountType === 'percentage' ? subtotal * discountValueNum / 100 : discountValueNum)).toLocaleString()}
                            </Text>
                        </View>
                    </View>
                )}

                {cart.length > 0 && (
                    <>
                        <Text style={s.sectionLabel}>{t(language, 'checkoutPaymentLabel')}</Text>
                        <View style={s.chipRow}>
                            {PAYMENT_METHOD_OPTIONS.map(pm => (
                                <TouchableOpacity
                                    key={pm.value}
                                    style={[s.chip, paymentMethod === pm.value && s.chipActive]}
                                    onPress={() => setPaymentMethod(pm.value)}
                                    accessibilityRole="radio"
                                    accessibilityState={{ selected: paymentMethod === pm.value }}
                                    accessibilityLabel={`Payment method: ${pm.label}`}
                                >
                                    <Text style={[s.chipText, paymentMethod === pm.value && s.chipTextActive]}>{pm.label}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>
                        <View style={s.chipRow}>
                            {SALE_TYPES.map(st => (
                                <TouchableOpacity
                                    key={st.value}
                                    style={[s.chip, saleType === st.value && s.chipActive]}
                                    onPress={() => setSaleType(st.value)}
                                    accessibilityRole="radio"
                                    accessibilityState={{ selected: saleType === st.value }}
                                    accessibilityLabel={`Sale type: ${t(language, st.labelKey)}`}
                                >
                                    <Text style={[s.chipText, saleType === st.value && s.chipTextActive]}>{t(language, st.labelKey)}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>

                        {activeStaff.length > 0 && (
                            <>
                                <Text style={s.formLabel}>{t(language, 'checkoutCashierLabel')}</Text>
                                <View style={s.chipRow}>
                                    {activeStaff.map(member => (
                                        <TouchableOpacity
                                            key={member.id}
                                            style={[s.chip, staffId === member.id && s.chipActive]}
                                            onPress={() => setStaffId(staffId === member.id ? null : member.id)}
                                            accessibilityRole="radio"
                                            accessibilityState={{ selected: staffId === member.id }}
                                            accessibilityLabel={`Cashier: ${member.name}`}
                                        >
                                            <Text style={[s.chipText, staffId === member.id && s.chipTextActive]}>{member.name}</Text>
                                        </TouchableOpacity>
                                    ))}
                                </View>
                            </>
                        )}

                        {(saleType === 'credit' || saleType === 'deposit') && (
                            <TextInput
                                style={s.input}
                                placeholder="Customer name"
                                placeholderTextColor={Colors.textMuted}
                                value={customerName}
                                onChangeText={setCustomerName}
                            />
                        )}
                        {saleType === 'deposit' && (
                            <TextInput
                                style={s.input}
                                placeholder="Amount being paid now"
                                placeholderTextColor={Colors.textMuted}
                                value={depositAmount}
                                onChangeText={setDepositAmount}
                                keyboardType="numeric"
                            />
                        )}

                        <TouchableOpacity
                            style={[s.submitBtn, submitting && { opacity: 0.6 }]}
                            onPress={completeSale}
                            disabled={submitting}
                            accessibilityRole="button"
                            accessibilityState={{ disabled: submitting, busy: submitting }}
                            accessibilityLabel={submitting ? 'Recording sale' : activeTab ? 'Close tab and charge' : 'Complete sale'}
                        >
                            <Text style={s.submitBtnText}>{submitting ? t(language, 'checkoutRecordingLabel') : activeTab ? t(language, 'checkoutCloseTabChargeBtn') : t(language, 'checkoutCompleteSaleBtn')}</Text>
                        </TouchableOpacity>

                        {(connectedGateways.paystack || connectedGateways.flutterwave) && (
                            <TouchableOpacity
                                style={[s.payOnlineBtn, payingOnline && { opacity: 0.6 }]}
                                onPress={payOnline}
                                disabled={payingOnline}
                                accessibilityRole="button"
                                accessibilityState={{ disabled: payingOnline, busy: payingOnline }}
                                accessibilityLabel={payingOnline ? 'Generating payment link' : 'Pay online by card or transfer'}
                            >
                                <Icon name={payingOnline ? 'clock' : 'credit-card'} size={15} color={Colors.primary} />
                                <Text style={s.payOnlineBtnText}>{payingOnline ? t(language, 'checkoutGeneratingLinkLabel') : t(language, 'checkoutPayOnlineBtn')}</Text>
                            </TouchableOpacity>
                        )}
                    </>
                )}
                </>
                )}

                {/* Rendered unconditionally, regardless of which tab is
                    selected -- a pending online payment (and the sale it
                    already recorded) stays live even if the cashier switches
                    to Products/Services/Returns, so this must never be
                    nested inside the tab switch above or it silently
                    disappears from view the moment they tap another tab. */}
                {onlinePayment && (
                    <View style={s.cartCard}>
                        <Text style={s.sectionLabel}>{t(language, 'checkoutScanToPayLabel')}</Text>
                        <Text style={s.emptyText}>
                            The sale is recorded, pending payment. Have the customer scan this with their own phone to pay by card, bank transfer, USSD, or mobile money.
                        </Text>
                        <View style={s.qrWrap}>
                            <QRCode value={onlinePayment.link} size={176} backgroundColor="#ffffff" color="#000000" />
                        </View>
                        <TouchableOpacity
                            style={[s.submitBtn, checkingPayment && { opacity: 0.6 }]}
                            onPress={checkForOnlinePayment}
                            disabled={checkingPayment}
                            accessibilityRole="button"
                            accessibilityState={{ disabled: checkingPayment, busy: checkingPayment }}
                            accessibilityLabel={checkingPayment ? 'Checking for payment' : 'Check for payment'}
                        >
                            <Text style={s.submitBtnText}>{checkingPayment ? t(language, 'checkoutCheckingLabel') : t(language, 'checkoutCheckForPaymentBtn')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={s.cancelOnlineBtn} onPress={() => setOnlinePayment(null)} accessibilityRole="button" accessibilityLabel="Dismiss. The sale stays recorded as pending">
                            <Text style={s.cancelOnlineBtnText}>{t(language, 'checkoutDismissPendingBtn')}</Text>
                        </TouchableOpacity>
                    </View>
                )}
            </ScrollView>
            <FooterNav />

            <BarcodeScannerModal
                visible={scannerOpen}
                onClose={() => setScannerOpen(false)}
                onScanned={handleScanned}
                title={t(language, 'checkoutScanBarcodeModalTitle')}
                hint="Adds the matching product to the cart."
            />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.md, paddingBottom: 100 },
    backLink: { color: Colors.primary, fontSize: 14, marginBottom: 12 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 },
    title: { fontSize: 22, fontWeight: 'bold', color: Colors.textPrimary },
    tabRow: { flexDirection: 'row', gap: 8, marginBottom: 12, alignItems: 'center' },
    tabBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: Radius.sm, backgroundColor: Colors.surfaceVariant, borderWidth: 1, borderColor: Colors.border },
    tabBtnActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    tabBtnText: { fontSize: 13, fontWeight: '700', color: Colors.textSecondary },
    tabBtnTextActive: { color: '#fff' },
    scanBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 8, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.primary, marginLeft: 'auto' },
    scanBtnText: { fontSize: 12, fontWeight: '700', color: Colors.primary },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 18 },
    gridItem: { width: '47%', backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 12, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    gridItemDisabled: { opacity: 0.45 },
    gridItemImage: { width: '100%', height: 70, borderRadius: Radius.sm, marginBottom: 6, backgroundColor: Colors.surfaceVariant },
    gridItemName: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    gridItemPrice: { fontSize: 15, fontWeight: '800', color: Colors.primary, marginTop: 4 },
    gridItemMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 4 },
    emptyText: { fontSize: 13, color: Colors.textMuted },
    emptyCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 16, borderWidth: 1, borderColor: Colors.border, marginBottom: 16 },
    sectionLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 },

    tabsBar: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: 18, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    tabsBarHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
    tabsNewLink: { fontSize: 12.5, fontWeight: '700', color: Colors.primary },
    newTabRow: { flexDirection: 'row', gap: 8, marginBottom: 10, alignItems: 'center' },
    tabsCreateBtn: { backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingHorizontal: 14, paddingVertical: 10 },
    tabsCreateBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
    emptyHintSmall: { fontSize: 12, color: Colors.textMuted, fontStyle: 'italic' },
    tabsChipRow: { flexDirection: 'row', gap: 8 },
    tabChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: Radius.sm, backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, minWidth: 110 },
    tabChipActive: { backgroundColor: Colors.primary + '18', borderColor: Colors.primary },
    tabChipLabel: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary },
    tabChipLabelActive: { color: Colors.primary },
    tabChipMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    activeTabBanner: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: Colors.border },
    activeTabBannerText: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    activeTabBannerLink: { fontSize: 12.5, fontWeight: '700', color: Colors.primary },

    photoPromptCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: 16, borderWidth: 1, borderColor: Colors.primary + '40', ...Shadow.sm },
    photoPromptTitle: { fontSize: 13.5, fontWeight: '800', color: Colors.textPrimary, marginBottom: 4 },
    photoPromptHint: { fontSize: 12, color: Colors.textMuted, marginBottom: 10, lineHeight: 17 },
    photoPromptUploading: { fontSize: 12.5, color: Colors.primary, fontWeight: '600' },
    photoPromptActions: { flexDirection: 'row', gap: 8, alignItems: 'center' },
    photoPromptBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingHorizontal: 12, paddingVertical: 8 },
    photoPromptBtnText: { color: '#fff', fontWeight: '700', fontSize: 12.5 },
    photoPromptSkip: { paddingHorizontal: 10, paddingVertical: 8 },
    photoPromptSkipText: { color: Colors.textMuted, fontWeight: '600', fontSize: 12.5 },
    cartCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: 18, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cartRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.border },
    cartLineName: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    cartLineUnit: { fontSize: 11, color: Colors.textMuted },
    qtyStepper: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    qtyBtn: { width: 24, height: 24, borderRadius: 6, backgroundColor: Colors.surfaceVariant, alignItems: 'center', justifyContent: 'center' },
    qtyText: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, minWidth: 20, textAlign: 'center' },
    cartLineTotal: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, minWidth: 60, textAlign: 'right' },
    discountRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
    discountTypeBtn: { paddingHorizontal: 12, justifyContent: 'center', borderRadius: 8, backgroundColor: Colors.surfaceVariant, borderWidth: 1, borderColor: Colors.border },
    discountTypeBtnText: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    discountInput: { flex: 1, borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary, backgroundColor: Colors.bg },
    totalsRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 },
    totalsLabel: { fontSize: 13, color: Colors.textMuted },
    totalsValue: { fontSize: 13, color: Colors.textPrimary, fontWeight: '600' },
    grandTotalLabel: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary },
    grandTotalValue: { fontSize: 18, fontWeight: '800', color: Colors.primary },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
    chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: Colors.surfaceVariant, borderWidth: 1, borderColor: Colors.border },
    chipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    chipText: { fontSize: 12, fontWeight: '700', color: Colors.textSecondary },
    chipTextActive: { color: '#fff' },
    input: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary, backgroundColor: Colors.surface, marginBottom: 10 },
    submitBtn: { backgroundColor: Colors.income, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center', marginTop: 8 },
    submitBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },
    returnRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    returnForm: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: Colors.border, gap: 4 },
    formLabel: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginBottom: 4 },
    refundToggle: { flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 8 },
    refundToggleText: { fontSize: 12, color: Colors.textPrimary, flex: 1 },
    payOnlineBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.primary, marginTop: 10 },
    payOnlineBtnText: { fontSize: 14, fontWeight: '700', color: Colors.primary },
    qrWrap: { alignSelf: 'center', backgroundColor: '#ffffff', padding: 14, borderRadius: Radius.md, marginVertical: 14, ...Shadow.sm },
    cancelOnlineBtn: { alignItems: 'center', paddingVertical: 10, marginTop: 4 },
    cancelOnlineBtnText: { fontSize: 12, color: Colors.textMuted },
});
