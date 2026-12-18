import React, { useRef, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, TextInput, StyleSheet } from 'react-native';
import { useApp } from '../contexts/OptimizedContexts';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon from '../components/ui/Icon';
import { Location } from '../types';
import { canWriteBusinessData } from '../utils/rolePermissions';
import { t } from '../utils/i18n';

function AddEditForm({ initial, onSave, onCancel }: {
    initial?: Location;
    onSave: (name: string, address: string) => void;
    onCancel: () => void;
}) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    const [name, setName] = useState(initial?.name ?? '');
    const [address, setAddress] = useState(initial?.address ?? '');
    // A fresh instance (and a fresh ref) mounts each time the form is
    // opened, so this needs no separate reset on open the way a guard
    // living in the parent screen would -- a fast double-tap on Save
    // before onSave unmounts this form would otherwise call onSave twice,
    // creating two duplicate locations from one tap.
    const savingRef = useRef(false);
    return (
        <View style={s.form}>
            <Text style={s.formLabel}>{t(language, 'nameLabel')}</Text>
            <TextInput
                style={s.input}
                placeholder="e.g. Lagos Store"
                placeholderTextColor={Colors.textMuted}
                value={name}
                onChangeText={setName}
                autoFocus
            />
            <Text style={s.formLabel}>{t(language, 'addressOptionalLabel')}</Text>
            <TextInput
                style={s.input}
                placeholder="e.g. 14 Allen Avenue, Ikeja"
                placeholderTextColor={Colors.textMuted}
                value={address}
                onChangeText={setAddress}
            />
            <View style={s.formActions}>
                <TouchableOpacity style={s.cancelBtn} onPress={onCancel}>
                    <Text style={s.cancelBtnText}>{t(language, 'cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                    style={[s.saveBtn, !name.trim() && { opacity: 0.5 }]}
                    onPress={() => {
                        if (savingRef.current || !name.trim()) return;
                        savingRef.current = true;
                        onSave(name.trim(), address.trim());
                    }}
                    disabled={!name.trim()}
                >
                    <Text style={s.saveBtnText}>{t(language, 'save')}</Text>
                </TouchableOpacity>
            </View>
        </View>
    );
}

export default function LocationsScreen() {
    const { locations, addLocation, updateLocation, selectedLocationId, setSelectedLocationId, navigate, userRole, language } = useApp() as ReturnType<typeof useApp>;
    const [adding, setAdding] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    // Opening a new branch (or editing/deactivating one) is a write action,
    // same bar as every other business-data write -- viewer and
    // external_accountant are documented as never writing anywhere, not
    // just "not staff" (see canWriteBusinessData's own comment).
    const canManage = canWriteBusinessData(userRole);

    const activeLocations = locations.filter(l => l.isActive);
    const inactiveLocations = locations.filter(l => !l.isActive);

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <TouchableOpacity onPress={() => navigate('settings')}>
                    <Text style={s.backLink}>← {t(language, 'settings')}</Text>
                </TouchableOpacity>

                <View style={s.titleRow}>
                    <Icon name="map-pin" size={22} color={Colors.textPrimary} />
                    <Text style={s.title}>{t(language, 'locationsLabel')}</Text>
                </View>
                <Text style={s.subtitle}>
                    Your business's stores or branches. Tag transactions, invoices, and inventory with one to
                    see how each location is doing on its own — your overall Business Health Score and credit
                    profile always combine every location, never just one.
                </Text>

                {locations.length === 0 && !adding && (
                    <View style={s.emptyCard}>
                        <Text style={s.emptyTitle}>{t(language, 'stillOneLocationTitle')}</Text>
                        <Text style={s.emptyText}>
                            Nothing changes until you add a second one. Add your stores here, then tag new
                            transactions/invoices/inventory with the right one as you go.
                        </Text>
                    </View>
                )}

                {activeLocations.map(loc => (
                    <View key={loc.id} style={s.card}>
                        {editingId === loc.id ? (
                            <AddEditForm
                                initial={loc}
                                onCancel={() => setEditingId(null)}
                                onSave={(name, address) => { updateLocation(loc.id, { name, address }); setEditingId(null); }}
                            />
                        ) : (
                            <>
                                <TouchableOpacity
                                    style={s.cardRow}
                                    onPress={() => setSelectedLocationId(selectedLocationId === loc.id ? null : loc.id)}
                                >
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.locName}>{loc.name}</Text>
                                        {!!loc.address && <Text style={s.locAddress}>{loc.address}</Text>}
                                    </View>
                                    {selectedLocationId === loc.id && (
                                        <View style={s.activeBadge}><Text style={s.activeBadgeText}>{t(language, 'viewingBadge')}</Text></View>
                                    )}
                                </TouchableOpacity>
                                {canManage && (
                                    <View style={s.cardActions}>
                                        <TouchableOpacity style={s.smallBtn} onPress={() => setEditingId(loc.id)}>
                                            <Text style={s.smallBtnText}>{t(language, 'edit')}</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity
                                            style={[s.smallBtn, s.deactivateBtn]}
                                            onPress={() => {
                                                updateLocation(loc.id, { isActive: false });
                                                // Deactivated locations drop off this list, so leaving
                                                // this selected would keep Dashboard/Reports/Inventory/
                                                // Checkout silently filtered to a location the owner can
                                                // no longer see or pick again from here.
                                                if (selectedLocationId === loc.id) setSelectedLocationId(null);
                                            }}
                                        >
                                            <Text style={[s.smallBtnText, s.deactivateBtnText]}>{t(language, 'deactivateBtn')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                )}
                            </>
                        )}
                    </View>
                ))}

                {canManage && (
                    adding ? (
                        <View style={s.card}>
                            <AddEditForm
                                onCancel={() => setAdding(false)}
                                onSave={(name, address) => { addLocation(name, address || undefined); setAdding(false); }}
                            />
                        </View>
                    ) : (
                        <TouchableOpacity style={s.addBtn} onPress={() => setAdding(true)}>
                            <Icon name="plus" size={16} color={Colors.primary} />
                            <Text style={s.addBtnText}>{t(language, 'addLocationBtn')}</Text>
                        </TouchableOpacity>
                    )
                )}

                {inactiveLocations.length > 0 && (
                    <>
                        <Text style={s.sectionLabel}>{t(language, 'deactivatedSectionLabel')}</Text>
                        {inactiveLocations.map(loc => (
                            <View key={loc.id} style={[s.card, s.cardInactive]}>
                                <View style={s.cardRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={[s.locName, s.locNameInactive]}>{loc.name}</Text>
                                        <Text style={s.locAddress}>{t(language, 'pastTransactionsStillShowText')}</Text>
                                    </View>
                                    {canManage && (
                                        <TouchableOpacity style={s.smallBtn} onPress={() => updateLocation(loc.id, { isActive: true })}>
                                            <Text style={s.smallBtnText}>{t(language, 'reactivateBtn')}</Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            </View>
                        ))}
                    </>
                )}
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.md, paddingBottom: 100 },
    backLink: { color: Colors.primary, fontSize: 14, marginBottom: 12 },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
    title: { fontSize: 22, fontWeight: 'bold', color: Colors.textPrimary },
    subtitle: { fontSize: 13, color: Colors.textMuted, marginBottom: 18, lineHeight: 18 },
    emptyCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 20, borderWidth: 1, borderColor: Colors.border, marginBottom: 16, ...Shadow.sm },
    emptyTitle: { fontSize: 15, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 6 },
    emptyText: { fontSize: 13, color: Colors.textMuted, lineHeight: 19 },
    card: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardInactive: { opacity: 0.7 },
    cardRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    locName: { fontSize: 15, fontWeight: 'bold', color: Colors.textPrimary },
    locNameInactive: { color: Colors.textMuted },
    locAddress: { fontSize: 12, color: Colors.textMuted, marginTop: 2 },
    activeBadge: { backgroundColor: 'rgba(37,99,235,0.12)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
    activeBadgeText: { fontSize: 11, color: Colors.primary, fontWeight: '700' },
    cardActions: { flexDirection: 'row', gap: 8, marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    smallBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: Colors.surfaceVariant, borderWidth: 1, borderColor: Colors.border },
    smallBtnText: { fontSize: 11, fontWeight: '600', color: Colors.textSecondary },
    deactivateBtn: { backgroundColor: 'rgba(239,68,68,0.08)', borderColor: 'rgba(239,68,68,0.25)' },
    deactivateBtnText: { color: Colors.expense },
    addBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.primary, borderStyle: 'dashed', marginBottom: 10 },
    addBtnText: { fontSize: 13, fontWeight: '700', color: Colors.primary },
    sectionLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 10, marginBottom: 8 },
    form: { gap: 4 },
    formLabel: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginTop: 8, marginBottom: 4 },
    input: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary, backgroundColor: Colors.bg },
    formActions: { flexDirection: 'row', gap: 8, marginTop: 14, justifyContent: 'flex-end' },
    cancelBtn: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8 },
    cancelBtnText: { fontSize: 13, color: Colors.textSecondary, fontWeight: '600' },
    saveBtn: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 8, backgroundColor: Colors.primary },
    saveBtnText: { fontSize: 13, color: '#fff', fontWeight: '700' },
});
