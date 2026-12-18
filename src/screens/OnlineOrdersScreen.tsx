import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, StyleSheet, RefreshControl } from 'react-native';
import { useApp } from '../contexts/OptimizedContexts';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import Icon from '../components/ui/Icon';
import { showAlert, confirmAction } from '../utils/webAlert';
import { localDateStr } from '../utils/localDate';
import { getWorkspaceOwnerId } from '../utils/storage';
import { auditEvents } from '../utils/auditLog';
import { loadStorefrontOrders, updateStorefrontOrderStatus } from '../utils/storefront';
import { formatCurrency } from '../utils/finance';
import { StorefrontOrder, StorefrontOrderStatus } from '../types';
import { t, TranslationKey } from '../utils/i18n';

const STATUS_LABEL_KEY: Record<StorefrontOrderStatus, TranslationKey> = {
    new: 'orderStatusNew', accepted: 'orderStatusAccepted', fulfilled: 'orderStatusFulfilled', cancelled: 'orderStatusCancelled',
};
const STATUS_COLOR: Record<StorefrontOrderStatus, string> = {
    new: Colors.primary, accepted: Colors.warning, fulfilled: Colors.income, cancelled: Colors.textMuted,
};

// The owner-side inbox for orders a customer placed on the public
// Storefront. Fulfilling an order records ONE aggregate sale transaction
// for its total -- deliberately not a line-by-line Checkout-style sale
// with per-item inventory/COGS linkage: a storefront order can sit for
// any length of time before being fulfilled, by which point the catalog
// snapshot it was placed against (prices, even whether the item still
// exists) may no longer match live Inventory, so silently re-deriving
// stock deductions from a now-stale snapshot would risk quietly
// corrupting real stock levels. Known limitation, stated plainly rather
// than guessed around: fulfilling an online order does NOT deduct
// inventory on its own -- adjust stock manually in Inventory if needed.
export default function OnlineOrdersScreen() {
    const { navigate, goBack, settings, addTransaction, language } = useApp() as ReturnType<typeof useApp>;
    const currency = settings?.currency || '';
    const [orders, setOrders] = useState<StorefrontOrder[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [filter, setFilter] = useState<StorefrontOrderStatus | 'all'>('all');
    const actingRef = useRef(false);

    const reload = useCallback(async () => {
        const ownerId = await getWorkspaceOwnerId();
        if (!ownerId) { setOrders([]); return; }
        const result = await loadStorefrontOrders(ownerId);
        setOrders(result);
    }, []);

    useEffect(() => {
        (async () => { setLoading(true); await reload(); setLoading(false); })();
    }, [reload]);

    const onRefresh = async () => {
        setRefreshing(true);
        await reload();
        setRefreshing(false);
    };

    const setStatus = async (order: StorefrontOrder, status: StorefrontOrderStatus) => {
        if (actingRef.current) return;
        actingRef.current = true;
        try {
            const result = await updateStorefrontOrderStatus(order.id, status);
            if (!result.ok) {
                showAlert(t(language, 'couldNotUpdateOrderTitle'), result.error || 'Please try again.');
                return;
            }
            setOrders(prev => prev.map(o => (o.id === order.id ? { ...o, status } : o)));
        } finally {
            actingRef.current = false;
        }
    };

    const fulfillAndRecordSale = (order: StorefrontOrder) => {
        confirmAction(
            t(language, 'markFulfilledRecordSaleTitle'),
            `This records a ${formatCurrency(order.total, currency)} sale transaction for ${order.customerName}'s order. It does NOT adjust Inventory stock -- do that manually if these items need deducting.`,
            t(language, 'markFulfilledBtn'),
            async () => {
                addTransaction({
                    type: 'income',
                    amount: order.total,
                    description: `Online order — ${order.customerName}`,
                    category: 'Sales',
                    date: localDateStr(),
                    status: 'paid',
                    transactionCategory: 'sale',
                    vendorCustomer: order.customerName,
                });
                auditEvents.saleCompleted(order.total, order.items.length, 'other', 'full');
                await setStatus(order, 'fulfilled');
            },
            false,
        );
    };

    const visibleOrders = filter === 'all' ? orders : orders.filter(o => o.status === filter);

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView
                style={s.scroll}
                contentContainerStyle={s.pad}
                refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            >
                <TouchableOpacity onPress={() => { if (!goBack()) navigate('dashboard'); }}>
                    <Text style={s.backLink}>← {t(language, 'back')}</Text>
                </TouchableOpacity>
                <View style={s.titleRow}>
                    <Icon name="shopping-bag" size={22} color={Colors.textPrimary} />
                    <Text style={s.title}>{t(language, 'onlineOrdersTitle')}</Text>
                </View>
                <TouchableOpacity onPress={() => navigate('storefront-settings')}>
                    <Text style={s.settingsLink}>{t(language, 'storefrontSettingsArrow')}</Text>
                </TouchableOpacity>

                <View style={s.chipRow}>
                    {(['all', 'new', 'accepted', 'fulfilled', 'cancelled'] as const).map(f => (
                        <TouchableOpacity key={f} style={[s.chip, filter === f && s.chipActive]} onPress={() => setFilter(f)}>
                            <Text style={[s.chipText, filter === f && s.chipTextActive]}>{f === 'all' ? t(language, 'all') : t(language, STATUS_LABEL_KEY[f])}</Text>
                        </TouchableOpacity>
                    ))}
                </View>

                {loading ? (
                    <Text style={s.emptyText}>{t(language, 'loading')}</Text>
                ) : visibleOrders.length === 0 ? (
                    <View style={s.emptyCard}>
                        <Text style={s.emptyText}>{t(language, 'noOrdersHereYetText')}</Text>
                    </View>
                ) : (
                    visibleOrders.map(order => (
                        <View key={order.id} style={s.orderCard}>
                            <View style={s.orderHeaderRow}>
                                <Text style={s.orderCustomer}>{order.customerName}</Text>
                                <View style={[s.statusBadge, { backgroundColor: STATUS_COLOR[order.status] + '22' }]}>
                                    <Text style={[s.statusBadgeText, { color: STATUS_COLOR[order.status] }]}>{t(language, STATUS_LABEL_KEY[order.status])}</Text>
                                </View>
                            </View>
                            {!!order.customerPhone && <Text style={s.orderMeta}>📞 {order.customerPhone}</Text>}
                            {!!order.customerAddress && <Text style={s.orderMeta}>📍 {order.customerAddress}</Text>}
                            <Text style={s.orderMeta}>{new Date(order.createdAt).toLocaleString()}</Text>

                            <View style={s.itemsBox}>
                                {order.items.map((item, idx) => (
                                    <View key={idx} style={s.itemRow}>
                                        <Text style={s.itemName}>{item.quantity}× {item.name}</Text>
                                        <Text style={s.itemAmount}>{formatCurrency(item.price * item.quantity, currency)}</Text>
                                    </View>
                                ))}
                            </View>
                            {!!order.notes && <Text style={s.orderNotes}>"{order.notes}"</Text>}
                            <View style={s.totalRow}>
                                <Text style={s.totalLabel}>{t(language, 'totalWord')}</Text>
                                <Text style={s.totalValue}>{formatCurrency(order.total, currency)}</Text>
                            </View>

                            {order.status === 'new' && (
                                <View style={s.actionsRow}>
                                    <TouchableOpacity style={s.acceptBtn} onPress={() => setStatus(order, 'accepted')}>
                                        <Text style={s.acceptBtnText}>{t(language, 'acceptBtn')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={s.cancelBtn} onPress={() => setStatus(order, 'cancelled')}>
                                        <Text style={s.cancelBtnText}>{t(language, 'declineBtn')}</Text>
                                    </TouchableOpacity>
                                </View>
                            )}
                            {order.status === 'accepted' && (
                                <TouchableOpacity style={s.fulfillBtn} onPress={() => fulfillAndRecordSale(order)}>
                                    <Text style={s.fulfillBtnText}>{t(language, 'markFulfilledRecordSaleBtn')}</Text>
                                </TouchableOpacity>
                            )}
                        </View>
                    ))
                )}
            </ScrollView>
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg, paddingBottom: 60 },
    backLink: { color: Colors.primary, fontSize: 14, fontWeight: '600', marginBottom: Spacing.lg },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginBottom: 4 },
    title: { fontSize: 18, fontWeight: '800', color: Colors.textPrimary },
    settingsLink: { fontSize: 12.5, fontWeight: '700', color: Colors.primary, marginBottom: Spacing.md },

    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: Spacing.lg },
    chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: Colors.surfaceVariant, borderWidth: 1, borderColor: Colors.border },
    chipActive: { backgroundColor: Colors.primary + '20', borderColor: Colors.primary },
    chipText: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary },
    chipTextActive: { color: Colors.primary },

    emptyCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 16, borderWidth: 1, borderColor: Colors.border },
    emptyText: { fontSize: 13, color: Colors.textMuted },

    orderCard: { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    orderHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
    orderCustomer: { fontSize: 14.5, fontWeight: '800', color: Colors.textPrimary },
    statusBadge: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 10 },
    statusBadgeText: { fontSize: 10.5, fontWeight: '700' },
    orderMeta: { fontSize: 12, color: Colors.textMuted, marginTop: 2 },

    itemsBox: { marginTop: 10, borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: 10 },
    itemRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 },
    itemName: { fontSize: 12.5, color: Colors.textSecondary, flex: 1 },
    itemAmount: { fontSize: 12.5, color: Colors.textPrimary, fontWeight: '600' },
    orderNotes: { fontSize: 12, color: Colors.textMuted, fontStyle: 'italic', marginTop: 8 },

    totalRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    totalLabel: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    totalValue: { fontSize: 15, fontWeight: '800', color: Colors.textPrimary },

    actionsRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
    acceptBtn: { flex: 1, backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingVertical: 10, alignItems: 'center' },
    acceptBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
    cancelBtn: { flex: 1, backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingVertical: 10, alignItems: 'center' },
    cancelBtnText: { color: Colors.textSecondary, fontWeight: '700', fontSize: 13 },
    fulfillBtn: { marginTop: 12, backgroundColor: Colors.income, borderRadius: Radius.sm, paddingVertical: 11, alignItems: 'center' },
    fulfillBtnText: { color: '#fff', fontWeight: '800', fontSize: 13 },
});
