import React, { useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, TextInput, StyleSheet } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon from '../components/ui/Icon';
import { ServiceItem } from '../types';
import { canWriteBusinessData } from '../utils/rolePermissions';
import { t } from '../utils/i18n';

function AddEditForm({ initial, onSave, onCancel }: {
    initial?: ServiceItem;
    onSave: (name: string, description: string, price: number, category: string) => void;
    onCancel: () => void;
}) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    const [name, setName] = useState(initial?.name ?? '');
    const [description, setDescription] = useState(initial?.description ?? '');
    const [price, setPrice] = useState(initial ? String(initial.price) : '');
    const [category, setCategory] = useState(initial?.category ?? '');
    const priceValue = parseFloat(price);
    const canSave = name.trim().length > 0 && !isNaN(priceValue) && priceValue >= 0;
    return (
        <View style={s.form}>
            <Text style={s.formLabel}>{t(language, 'serviceNameLabel')}</Text>
            <TextInput
                style={s.input}
                placeholder="e.g. Haircut"
                placeholderTextColor={Colors.textMuted}
                value={name}
                onChangeText={setName}
                autoFocus
            />
            <Text style={s.formLabel}>{t(language, 'priceLabel')}</Text>
            <TextInput
                style={s.input}
                placeholder="e.g. 5000"
                placeholderTextColor={Colors.textMuted}
                value={price}
                onChangeText={setPrice}
                keyboardType="numeric"
            />
            <Text style={s.formLabel}>{t(language, 'categoryLabel')}</Text>
            <TextInput
                style={s.input}
                placeholder="e.g. Grooming"
                placeholderTextColor={Colors.textMuted}
                value={category}
                onChangeText={setCategory}
            />
            <Text style={s.formLabel}>{t(language, 'descriptionOptionalLabel')}</Text>
            <TextInput
                style={s.input}
                placeholder="e.g. Wash, cut, and style"
                placeholderTextColor={Colors.textMuted}
                value={description}
                onChangeText={setDescription}
            />
            <View style={s.formActions}>
                <TouchableOpacity style={s.cancelBtn} onPress={onCancel}>
                    <Text style={s.cancelBtnText}>{t(language, 'cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                    style={[s.saveBtn, !canSave && { opacity: 0.5 }]}
                    onPress={() => canSave && onSave(name.trim(), description.trim(), priceValue, category.trim() || 'General')}
                    disabled={!canSave}
                >
                    <Text style={s.saveBtnText}>{t(language, 'save')}</Text>
                </TouchableOpacity>
            </View>
        </View>
    );
}

export default function ServicesScreen() {
    const { services, addService, updateService, deleteService, navigate, userRole, settings, language } = useApp() as ReturnType<typeof useApp>;
    const [adding, setAdding] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    // Same bar as Locations -- adding/editing/removing a service is an
    // owner/manager decision, not a daily staff action (staff sell FROM the
    // catalog at checkout, they don't curate it).
    const canManage = canWriteBusinessData(userRole);
    const currency = settings?.currency || '₦';

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <TouchableOpacity onPress={() => navigate('settings')}>
                    <Text style={s.backLink}>{t(language, 'backToSettingsArrow')}</Text>
                </TouchableOpacity>

                <View style={s.titleRow}>
                    <Icon name="scissors" size={22} color={Colors.textPrimary} />
                    <Text style={s.title}>{t(language, 'servicesTitle')}</Text>
                </View>
                <Text style={s.subtitle}>
                    Your service catalog. Add what you offer and its price so you can sell it from Checkout —
                    services have no stock to track, just a price and a name.
                </Text>

                {services.length === 0 && !adding && (
                    <View style={s.emptyCard}>
                        <Text style={s.emptyTitle}>{t(language, 'noServicesYetTitle')}</Text>
                        <Text style={s.emptyText}>
                            Add a service — like a haircut, a repair job, or a consultation — and it'll show up
                            in Checkout ready to sell.
                        </Text>
                    </View>
                )}

                {services.map(svc => (
                    <View key={svc.id} style={s.card}>
                        {editingId === svc.id ? (
                            <AddEditForm
                                initial={svc}
                                onCancel={() => setEditingId(null)}
                                onSave={(name, description, price, category) => {
                                    updateService(svc.id, { name, description: description || undefined, price, category });
                                    setEditingId(null);
                                }}
                            />
                        ) : (
                            <>
                                <View style={s.cardRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.svcName}>{svc.name}</Text>
                                        {!!svc.description && <Text style={s.svcDescription}>{svc.description}</Text>}
                                        <Text style={s.svcCategory}>{svc.category}</Text>
                                    </View>
                                    <Text style={s.svcPrice}>{currency}{svc.price.toLocaleString()}</Text>
                                </View>
                                {canManage && (
                                    <View style={s.cardActions}>
                                        <TouchableOpacity style={s.smallBtn} onPress={() => setEditingId(svc.id)}>
                                            <Text style={s.smallBtnText}>{t(language, 'edit')}</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity
                                            style={[s.smallBtn, s.deleteBtn]}
                                            onPress={() => deleteService(svc.id)}
                                        >
                                            <Text style={[s.smallBtnText, s.deleteBtnText]}>{t(language, 'delete')}</Text>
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
                                onSave={(name, description, price, category) => {
                                    addService({ name, description: description || undefined, price, category });
                                    setAdding(false);
                                }}
                            />
                        </View>
                    ) : (
                        <TouchableOpacity style={s.addBtn} onPress={() => setAdding(true)}>
                            <Icon name="plus" size={16} color={Colors.primary} />
                            <Text style={s.addBtnText}>{t(language, 'addServiceBtn')}</Text>
                        </TouchableOpacity>
                    )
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
    cardRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
    svcName: { fontSize: 15, fontWeight: 'bold', color: Colors.textPrimary },
    svcDescription: { fontSize: 12, color: Colors.textMuted, marginTop: 2 },
    svcCategory: { fontSize: 11, color: Colors.textMuted, marginTop: 4, textTransform: 'uppercase', letterSpacing: 0.4, fontWeight: '600' },
    svcPrice: { fontSize: 15, fontWeight: '800', color: Colors.primary, marginLeft: 10 },
    cardActions: { flexDirection: 'row', gap: 8, marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
    smallBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: Colors.surfaceVariant, borderWidth: 1, borderColor: Colors.border },
    smallBtnText: { fontSize: 11, fontWeight: '600', color: Colors.textSecondary },
    deleteBtn: { backgroundColor: 'rgba(239,68,68,0.08)', borderColor: 'rgba(239,68,68,0.25)' },
    deleteBtnText: { color: Colors.expense },
    addBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.primary, borderStyle: 'dashed', marginBottom: 10 },
    addBtnText: { fontSize: 13, fontWeight: '700', color: Colors.primary },
    form: { gap: 4 },
    formLabel: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginTop: 8, marginBottom: 4 },
    input: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary, backgroundColor: Colors.bg },
    formActions: { flexDirection: 'row', gap: 8, marginTop: 14, justifyContent: 'flex-end' },
    cancelBtn: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8 },
    cancelBtnText: { fontSize: 13, color: Colors.textSecondary, fontWeight: '600' },
    saveBtn: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 8, backgroundColor: Colors.primary },
    saveBtnText: { fontSize: 13, color: '#fff', fontWeight: '700' },
});
