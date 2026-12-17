import React, { useEffect, useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, TextInput, StyleSheet, ActivityIndicator } from 'react-native';
import { useApp } from '../contexts/OptimizedContexts';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Icon from '../components/ui/Icon';
import { showAlert } from '../utils/webAlert';
import { fetchStorefrontSettings, submitStorefrontOrder, StorefrontSettings } from '../utils/storefront';
import { StorefrontCatalogItem, StorefrontOrderItem } from '../types';
import { formatCurrency } from '../utils/finance';
import { t } from '../utils/i18n';

interface CartEntry extends StorefrontOrderItem {}

// The PUBLIC page a business's customer opens with no login and no app
// install -- reached via /store/:ownerId (see getInitialScreenFromUrl/
// getInitialNavParamsFromUrl in OptimizedContexts.tsx). Reads/writes go
// straight through storefront.ts to the two narrowly-scoped tables that
// back this (see migration 059_storefront.sql) rather than through
// useApp()'s authenticated business data, which this anonymous visitor
// has no session for at all.
//
// Deliberately NOT a payment checkout -- an order submitted here is a
// request the business confirms and settles however they normally take
// payment (cash on delivery, a bank transfer, a Pay Online link sent
// afterward). Wiring a real card/transfer checkout into a page with no
// logged-in merchant session is a materially bigger, separate feature
// (hosted payment pages, webhook-verified confirmation) -- see
// PaymentLinkScreen for how that already works for an identified,
// logged-in merchant.
export default function StorefrontScreen() {
    const { navParams, language } = useApp() as ReturnType<typeof useApp>;
    const ownerUserId = (navParams as any)?.ownerId as string | undefined;

    const [loading, setLoading] = useState(true);
    const [store, setStore] = useState<StorefrontSettings | null>(null);
    const [cart, setCart] = useState<CartEntry[]>([]);
    const [customerName, setCustomerName] = useState('');
    const [customerPhone, setCustomerPhone] = useState('');
    const [customerAddress, setCustomerAddress] = useState('');
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [submitted, setSubmitted] = useState(false);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            if (!ownerUserId) { setLoading(false); return; }
            const result = await fetchStorefrontSettings(ownerUserId);
            if (!cancelled) { setStore(result); setLoading(false); }
        })();
        return () => { cancelled = true; };
    }, [ownerUserId]);

    const addToCart = (item: StorefrontCatalogItem) => {
        setCart(prev => {
            const existing = prev.find(l => l.id === item.id);
            if (existing) return prev.map(l => (l.id === item.id ? { ...l, quantity: l.quantity + 1 } : l));
            return [...prev, { id: item.id, kind: item.kind, name: item.name, price: item.price, quantity: 1 }];
        });
    };

    const setQty = (id: string, quantity: number) => {
        setCart(prev => (quantity <= 0 ? prev.filter(l => l.id !== id) : prev.map(l => (l.id === id ? { ...l, quantity } : l))));
    };

    const total = useMemo(() => cart.reduce((sum, l) => sum + l.price * l.quantity, 0), [cart]);
    // store.currency is already the real display symbol (StorefrontSettingsScreen
    // publishes settings.currency, not the ISO code) -- no code-to-symbol mapping
    // needed, or to drift out of sync with Settings' own currency list as more
    // currencies are added there.
    const currency = store?.currency || '₦';

    const placeOrder = async () => {
        if (submitting || !ownerUserId) return;
        if (cart.length === 0) { showAlert(t(language, 'cartEmptyTitle'), 'Add at least one item first.'); return; }
        if (!customerName.trim()) { showAlert(t(language, 'nameNeededTitle'), 'Enter your name so the business knows who placed this order.'); return; }
        setSubmitting(true);
        try {
            const result = await submitStorefrontOrder({
                ownerUserId,
                customerName: customerName.trim(),
                customerPhone: customerPhone.trim() || undefined,
                customerAddress: customerAddress.trim() || undefined,
                items: cart,
                notes: notes.trim() || undefined,
            });
            if (!result.ok) {
                showAlert(t(language, 'couldNotPlaceOrderTitle'), result.error || 'Please try again.');
                return;
            }
            setSubmitted(true);
        } finally {
            setSubmitting(false);
        }
    };

    if (loading) {
        return (
            <SafeAreaView style={s.safe}>
                <View style={s.center}><ActivityIndicator size="large" color={Colors.primary} /></View>
            </SafeAreaView>
        );
    }

    if (!ownerUserId || !store || !store.enabled) {
        return (
            <SafeAreaView style={s.safe}>
                <View style={s.center}>
                    <Icon name="frown" size={28} color={Colors.textMuted} />
                    <Text style={s.unavailableText}>{t(language, 'storefrontUnavailableText')}</Text>
                </View>
            </SafeAreaView>
        );
    }

    if (submitted) {
        return (
            <SafeAreaView style={s.safe}>
                <View style={s.center}>
                    <Icon name="check-circle" size={40} color={Colors.income} />
                    <Text style={s.successTitle}>{t(language, 'orderPlacedTitle')}</Text>
                    <Text style={s.successBody}>{store.businessName} {t(language, 'willReachOutToConfirmSuffix')}</Text>
                </View>
            </SafeAreaView>
        );
    }

    return (
        <SafeAreaView style={s.safe}>
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <View style={s.header}>
                    <Text style={s.storeName}>{store.businessName || t(language, 'onlineStoreFallback')}</Text>
                    <Text style={s.storeSubtitle}>{t(language, 'browseCatalogSubtitle')}</Text>
                </View>

                <View style={s.grid}>
                    {store.catalog.map(item => {
                        const inCart = cart.find(l => l.id === item.id);
                        return (
                            <TouchableOpacity key={item.id} style={s.gridItem} onPress={() => addToCart(item)}>
                                <Text style={s.gridItemName}>{item.name}</Text>
                                <Text style={s.gridItemPrice}>{formatCurrency(item.price, currency)}</Text>
                                <Text style={s.gridItemCategory}>{item.category}</Text>
                                {!!inCart && <View style={s.inCartBadge}><Text style={s.inCartBadgeText}>{inCart.quantity} {t(language, 'inCartSuffix')}</Text></View>}
                            </TouchableOpacity>
                        );
                    })}
                </View>

                <Text style={s.sectionLabel}>{t(language, 'yourOrderSectionLabel')}</Text>
                {cart.length === 0 ? (
                    <View style={s.emptyCard}><Text style={s.emptyText}>{t(language, 'tapItemToAddText')}</Text></View>
                ) : (
                    <View style={s.cartCard}>
                        {cart.map(line => (
                            <View key={line.id} style={s.cartRow}>
                                <Text style={s.cartLineName}>{line.name}</Text>
                                <View style={s.qtyStepper}>
                                    <TouchableOpacity style={s.qtyBtn} onPress={() => setQty(line.id, line.quantity - 1)}>
                                        <Icon name="minus" size={14} color={Colors.textPrimary} />
                                    </TouchableOpacity>
                                    <Text style={s.qtyText}>{line.quantity}</Text>
                                    <TouchableOpacity style={s.qtyBtn} onPress={() => setQty(line.id, line.quantity + 1)}>
                                        <Icon name="plus" size={14} color={Colors.textPrimary} />
                                    </TouchableOpacity>
                                </View>
                                <Text style={s.cartLineTotal}>{formatCurrency(line.price * line.quantity, currency)}</Text>
                            </View>
                        ))}
                        <View style={s.totalRow}>
                            <Text style={s.totalLabel}>{t(language, 'totalWord')}</Text>
                            <Text style={s.totalValue}>{formatCurrency(total, currency)}</Text>
                        </View>
                    </View>
                )}

                {cart.length > 0 && (
                    <>
                        <Text style={s.sectionLabel}>{t(language, 'yourDetailsSectionLabel')}</Text>
                        <TextInput style={s.input} placeholder="Your name *" placeholderTextColor={Colors.textMuted} value={customerName} onChangeText={setCustomerName} />
                        <TextInput style={s.input} placeholder="Phone number" placeholderTextColor={Colors.textMuted} value={customerPhone} onChangeText={setCustomerPhone} keyboardType="phone-pad" />
                        <TextInput style={s.input} placeholder="Delivery address (optional)" placeholderTextColor={Colors.textMuted} value={customerAddress} onChangeText={setCustomerAddress} />
                        <TextInput style={s.input} placeholder="Note (optional)" placeholderTextColor={Colors.textMuted} value={notes} onChangeText={setNotes} />

                        <TouchableOpacity style={[s.placeOrderBtn, submitting && { opacity: 0.6 }]} onPress={placeOrder} disabled={submitting}>
                            <Text style={s.placeOrderBtnText}>{submitting ? t(language, 'placingOrderEllipsis') : `${t(language, 'placeOrderBtn')} · ${formatCurrency(total, currency)}`}</Text>
                        </TouchableOpacity>
                        <Text style={s.paymentNote}>{t(language, 'paymentArrangedPrefix')} {store.businessName} {t(language, 'paymentArrangedSuffix')}</Text>
                    </>
                )}
            </ScrollView>
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg, paddingBottom: 60 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: Spacing.lg },
    unavailableText: { fontSize: 14, color: Colors.textMuted, textAlign: 'center' },
    successTitle: { fontSize: 18, fontWeight: '800', color: Colors.textPrimary, marginTop: 4 },
    successBody: { fontSize: 13, color: Colors.textMuted, textAlign: 'center', lineHeight: 19 },

    header: { marginBottom: Spacing.lg },
    storeName: { fontSize: 20, fontWeight: '900', color: Colors.textPrimary },
    storeSubtitle: { fontSize: 12.5, color: Colors.textMuted, marginTop: 4 },

    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: Spacing.lg },
    gridItem: { width: '47%', backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 12, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    gridItemName: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    gridItemPrice: { fontSize: 14, fontWeight: '800', color: Colors.primary, marginTop: 4 },
    gridItemCategory: { fontSize: 10.5, color: Colors.textMuted, marginTop: 2 },
    inCartBadge: { marginTop: 6, backgroundColor: Colors.primary + '18', borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2, alignSelf: 'flex-start' },
    inCartBadgeText: { fontSize: 10, fontWeight: '700', color: Colors.primary },

    sectionLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 },
    emptyCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 16, borderWidth: 1, borderColor: Colors.border, marginBottom: 16 },
    emptyText: { fontSize: 13, color: Colors.textMuted },

    cartCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cartRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: Colors.border },
    cartLineName: { flex: 1, fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    qtyStepper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    qtyBtn: { width: 26, height: 26, borderRadius: 13, backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, alignItems: 'center', justifyContent: 'center' },
    qtyText: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, minWidth: 18, textAlign: 'center' },
    cartLineTotal: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, width: 70, textAlign: 'right' },
    totalRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10, paddingTop: 10 },
    totalLabel: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
    totalValue: { fontSize: 16, fontWeight: '900', color: Colors.textPrimary },

    input: { backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: Spacing.md, paddingVertical: 10, color: Colors.textPrimary, fontSize: 14, marginBottom: 10 },
    placeOrderBtn: { backgroundColor: Colors.primary, borderRadius: Radius.md, paddingVertical: 15, alignItems: 'center', marginTop: 6 },
    placeOrderBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },
    paymentNote: { fontSize: 11, color: Colors.textMuted, textAlign: 'center', marginTop: 8 },
});
