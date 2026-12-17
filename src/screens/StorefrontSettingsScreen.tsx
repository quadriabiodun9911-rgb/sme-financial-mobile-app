import React, { useEffect, useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, StyleSheet, Platform, Share } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { useApp } from '../contexts/OptimizedContexts';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import Icon from '../components/ui/Icon';
import { showAlert } from '../utils/webAlert';
import { getWorkspaceOwnerId } from '../utils/storage';
import { buildCatalogFromSelection, fetchStorefrontSettings, publishStorefrontSettings } from '../utils/storefront';
import { t } from '../utils/i18n';

// Lets an owner publish a public, no-login storefront page for their
// business -- a curated catalog a customer picks from and an order form
// that lands in Online Orders to fulfil. Deliberately NOT a payment
// gateway checkout (see StorefrontScreen's own comment) -- this is the
// "customers can browse and order online at all" gap, not a card-payment
// integration, which is its own, much larger feature.
export default function StorefrontSettingsScreen() {
    const { inventory, services, user, settings, navigate, goBack, language } = useApp() as ReturnType<typeof useApp>;
    const currency = settings?.currency || '';
    const businessName = user?.businessName || 'My Business';

    const [ownerUserId, setOwnerUserId] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [enabled, setEnabled] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

    const sellableInventory = useMemo(() => inventory.filter(i => (i.sellingPrice ?? 0) > 0), [inventory]);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const id = await getWorkspaceOwnerId();
            if (cancelled) return;
            setOwnerUserId(id);
            if (!id) { setLoading(false); return; }
            const existing = await fetchStorefrontSettings(id);
            if (cancelled) return;
            if (existing) {
                setEnabled(existing.enabled);
                setSelectedIds(new Set(existing.catalog.map(c => c.id)));
            }
            setLoading(false);
        })();
        return () => { cancelled = true; };
    }, []);

    const toggleItem = (id: string) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    const storeLink = ownerUserId && Platform.OS === 'web' && typeof window !== 'undefined'
        ? `${window.location.origin}/store/${ownerUserId}`
        : ownerUserId ? `https://app.quad360.com/store/${ownerUserId}` : null;

    const handleSave = async (nextEnabled: boolean) => {
        if (!ownerUserId) {
            showAlert(t(language, 'cannotSaveRightNowTitle'), 'Could not verify your account. Please try again in a moment.');
            return;
        }
        if (nextEnabled && selectedIds.size === 0) {
            showAlert(t(language, 'pickAtLeastOneItemTitle'), 'Select at least one product or service to put on your storefront before enabling it.');
            return;
        }
        setSaving(true);
        try {
            const catalog = buildCatalogFromSelection(inventory, services, selectedIds);
            // The real display symbol (e.g. 'R', 'KSh', '₦'), not
            // currencyCode -- StorefrontScreen shows this straight to an
            // anonymous customer with no settings of their own to resolve
            // a code against. currencyCode is the ISO code used elsewhere
            // for code-specific logic (e.g. vatCalculator.ts's NGN check),
            // not what belongs in a user-facing price string.
            const result = await publishStorefrontSettings({
                ownerUserId, enabled: nextEnabled, businessName, currency, catalog,
            });
            if (!result.ok) {
                showAlert(t(language, 'couldNotSaveTitle'), result.error || 'Something went wrong. Please try again.');
                return;
            }
            setEnabled(nextEnabled);
            showAlert(nextEnabled ? t(language, 'storefrontPublishedTitle') : t(language, 'storefrontUpdatedTitle'), nextEnabled ? 'Your storefront is live -- share the link below.' : undefined);
        } finally {
            setSaving(false);
        }
    };

    const handleShare = async () => {
        if (!storeLink) return;
        const msg = `🛍️ Shop ${businessName} online: ${storeLink}`;
        if (Platform.OS === 'web') {
            try {
                if (navigator.share) await navigator.share({ title: `${businessName} — Online Store`, text: msg, url: storeLink });
                else { await navigator.clipboard.writeText(storeLink); window.alert('Link copied to clipboard.'); }
            } catch { /* cancelled */ }
        } else {
            Share.share({ message: msg }).catch(() => {});
        }
    };

    if (loading) {
        return (
            <SafeAreaView style={s.safe}>
                <Header />
                <View style={s.center}><Text style={s.emptyText}>{t(language, 'loading')}</Text></View>
            </SafeAreaView>
        );
    }

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <TouchableOpacity onPress={() => { if (!goBack()) navigate('settings'); }}>
                    <Text style={s.backLink}>← {t(language, 'settings')}</Text>
                </TouchableOpacity>
                <View style={s.titleRow}>
                    <Icon name="globe" size={22} color={Colors.textPrimary} />
                    <Text style={s.title}>{t(language, 'onlineStorefrontLabel')}</Text>
                </View>
                <Text style={s.subtitle}>
                    A public page where customers browse your catalog and place an order -- no login, no app install needed on their end. Orders land in Online Orders for you to fulfil. This doesn't take payments online yet -- settle each order however you normally would (cash, bank transfer, Pay Online link).
                </Text>

                <View style={s.card}>
                    <View style={s.toggleRow}>
                        <View style={{ flex: 1 }}>
                            <Text style={s.cardTitle}>{enabled ? t(language, 'storefrontIsLiveTitle') : t(language, 'storefrontIsOffTitle')}</Text>
                            <Text style={s.cardHint}>{enabled ? t(language, 'customersCanViewCatalogText') : t(language, 'enableOnceYouPickedText')}</Text>
                        </View>
                        <TouchableOpacity
                            style={[s.toggleBtn, enabled && s.toggleBtnOn, saving && { opacity: 0.6 }]}
                            onPress={() => handleSave(!enabled)}
                            disabled={saving}
                        >
                            <Text style={[s.toggleBtnText, enabled && s.toggleBtnTextOn]}>{saving ? '…' : enabled ? t(language, 'onLabel') : t(language, 'offLabel')}</Text>
                        </TouchableOpacity>
                    </View>

                    {enabled && storeLink && (
                        <View style={s.linkBox}>
                            <Text style={s.linkText} numberOfLines={1}>{storeLink}</Text>
                            <TouchableOpacity onPress={handleShare}>
                                <Text style={s.shareLink}>{t(language, 'shareArrow')}</Text>
                            </TouchableOpacity>
                        </View>
                    )}

                    {enabled && storeLink && (
                        <View style={s.qrBox}>
                            <View style={s.qrWrap}>
                                <QRCode value={storeLink} size={140} backgroundColor="#ffffff" color="#000000" />
                            </View>
                            <Text style={s.qrHint}>{t(language, 'qrScanHintText')}</Text>
                        </View>
                    )}
                </View>

                <Text style={s.sectionLabel}>{t(language, 'whatsOnYourStorefrontLabel')} ({selectedIds.size} {t(language, 'selectedSuffix')})</Text>
                <View style={s.card}>
                    {sellableInventory.length === 0 && services.length === 0 ? (
                        <Text style={s.emptyText}>{t(language, 'addProductsOrServicesFirstText')}</Text>
                    ) : (
                        <>
                            {sellableInventory.map(i => (
                                <TouchableOpacity key={i.id} style={s.checkRow} onPress={() => toggleItem(i.id)}>
                                    <Icon name={selectedIds.has(i.id) ? 'check-square' : 'square'} size={18} color={selectedIds.has(i.id) ? Colors.primary : Colors.textMuted} />
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.checkRowName}>{i.name}</Text>
                                        <Text style={s.checkRowMeta}>{currency}{(i.sellingPrice ?? 0).toLocaleString()} · {i.category}</Text>
                                    </View>
                                </TouchableOpacity>
                            ))}
                            {services.map(sv => (
                                <TouchableOpacity key={sv.id} style={s.checkRow} onPress={() => toggleItem(sv.id)}>
                                    <Icon name={selectedIds.has(sv.id) ? 'check-square' : 'square'} size={18} color={selectedIds.has(sv.id) ? Colors.primary : Colors.textMuted} />
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.checkRowName}>{sv.name}</Text>
                                        <Text style={s.checkRowMeta}>{currency}{sv.price.toLocaleString()} · {sv.category}</Text>
                                    </View>
                                </TouchableOpacity>
                            ))}
                        </>
                    )}
                </View>

                <TouchableOpacity style={[s.saveBtn, saving && { opacity: 0.6 }]} onPress={() => handleSave(enabled)} disabled={saving}>
                    <Text style={s.saveBtnText}>{saving ? t(language, 'savingText') : t(language, 'saveCatalogBtn')}</Text>
                </TouchableOpacity>

                <TouchableOpacity onPress={() => navigate('online-orders')}>
                    <Text style={s.ordersLink}>{t(language, 'viewOnlineOrdersArrow')}</Text>
                </TouchableOpacity>
            </ScrollView>
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg, paddingBottom: 60 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    backLink: { color: Colors.primary, fontSize: 14, fontWeight: '600', marginBottom: Spacing.lg },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginBottom: 6 },
    title: { fontSize: 18, fontWeight: '800', color: Colors.textPrimary },
    subtitle: { fontSize: 12.5, color: Colors.textMuted, lineHeight: 18, marginBottom: Spacing.lg },

    card: { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    cardTitle: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
    cardHint: { fontSize: 12, color: Colors.textMuted, marginTop: 2 },
    toggleBtn: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: Radius.xl, backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border },
    toggleBtnOn: { backgroundColor: Colors.income + '22', borderColor: Colors.income },
    toggleBtnText: { fontSize: 12.5, fontWeight: '800', color: Colors.textMuted },
    toggleBtnTextOn: { color: Colors.income },

    linkBox: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: Colors.border },
    linkText: { flex: 1, fontSize: 12.5, color: Colors.textSecondary },
    shareLink: { fontSize: 12.5, fontWeight: '700', color: Colors.primary },
    qrBox: { alignItems: 'center', marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: Colors.border },
    qrWrap: { backgroundColor: '#fff', padding: 10, borderRadius: Radius.md, ...Shadow.sm },
    qrHint: { fontSize: 11, color: Colors.textMuted, marginTop: 8, textAlign: 'center' },

    sectionLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 },
    checkRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: Colors.border },
    checkRowName: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
    checkRowMeta: { fontSize: 11.5, color: Colors.textMuted, marginTop: 1 },
    emptyText: { fontSize: 13, color: Colors.textMuted },

    saveBtn: { backgroundColor: Colors.primary, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center', marginBottom: Spacing.md },
    saveBtnText: { color: '#fff', fontWeight: '800', fontSize: 15 },
    ordersLink: { fontSize: 13, fontWeight: '700', color: Colors.primary, textAlign: 'center' },
});
