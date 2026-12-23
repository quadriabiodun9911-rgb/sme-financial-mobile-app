import React, { useEffect, useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TextInput, TouchableOpacity, StyleSheet, Modal, Platform, useWindowDimensions } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon, { IconName } from '../components/ui/Icon';
import { ChipGroup } from '../components/ui/ChipGroup';
import { ExpandableCard } from '../components/ui/ExpandableCard';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { showAlert, confirmAction } from '../utils/webAlert';
import { generateId } from '../utils/uuid';
import {
    isFinancingAdmin, loadAllFinancingProductsForAdmin, saveFinancingProduct, deleteFinancingProduct,
} from '../utils/financingAdmin';
import {
    createLenderOrganization, loadLenderOrganizations, inviteLenderMember, loadLenderMembersForOrg,
} from '../utils/lenderAuth';
import { FinancingProduct, LenderOrganization, LenderMember, LenderOrgType, LenderType } from '../types';
import { FinancingProductForm, emptyFinancingProduct, LENDER_TYPES, Field } from '../components/FinancingProductForm';
import { t } from '../utils/i18n';

export default function FinancingAdminScreen() {
    const { user, navigate, language } = useApp() as ReturnType<typeof useApp>;
    const admin = isFinancingAdmin(user?.email);

    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom
    // sheet so it doesn't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    const [tab, setTab] = useState<'listings' | 'lenders'>('listings');

    const [products, setProducts] = useState<FinancingProduct[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [showForm, setShowForm] = useState(false);
    const [form, setForm] = useState<FinancingProduct>(emptyFinancingProduct());
    const [saving, setSaving] = useState(false);
    // Tracks which listing's Deactivate/Delete is currently in flight, so a
    // fast double-tap on either action can't fire twice -- same reasoning as
    // handleSave's own `saving` guard, just per-row instead of per-form.
    const [busyId, setBusyId] = useState<string | null>(null);

    // ─── Lender Accounts (Phase 2 of the Lender Auth & Financing-Visibility
    // Flow) — admin-only onboarding, mirroring how listings above are
    // admin-managed: create an organization, invite its first member,
    // they join with the code on their own device.
    const [lenderOrgs, setLenderOrgs] = useState<LenderOrganization[]>([]);
    const [lenderOrgsLoading, setLenderOrgsLoading] = useState(false);
    const [expandedOrgId, setExpandedOrgId] = useState<string | null>(null);
    const [orgMembers, setOrgMembers] = useState<Record<string, LenderMember[]>>({});
    const [newOrgName, setNewOrgName] = useState('');
    const [newOrgType, setNewOrgType] = useState<LenderOrgType>('bank');
    const [creatingOrg, setCreatingOrg] = useState(false);
    const [inviteEmailByOrg, setInviteEmailByOrg] = useState<Record<string, string>>({});
    const [invitingOrgId, setInvitingOrgId] = useState<string | null>(null);
    const [lastInviteCode, setLastInviteCode] = useState<{ orgId: string; code: string } | null>(null);

    const reloadLenderOrgs = async () => {
        setLenderOrgsLoading(true);
        setLenderOrgs(await loadLenderOrganizations());
        setLenderOrgsLoading(false);
    };

    useEffect(() => {
        if (admin && tab === 'lenders') reloadLenderOrgs();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [admin, tab]);

    const toggleOrgExpanded = async (orgId: string) => {
        if (expandedOrgId === orgId) { setExpandedOrgId(null); return; }
        setExpandedOrgId(orgId);
        if (!orgMembers[orgId]) {
            const members = await loadLenderMembersForOrg(orgId);
            setOrgMembers(prev => ({ ...prev, [orgId]: members }));
        }
    };

    const handleCreateOrg = async () => {
        if (!newOrgName.trim()) { showAlert(t(language, 'missingNameAlertTitle'), t(language, 'giveOrgNameAlertMsg')); return; }
        setCreatingOrg(true);
        const res = await createLenderOrganization(newOrgName, newOrgType);
        setCreatingOrg(false);
        if (!res.ok) { showAlert(t(language, 'couldNotCreateOrgAlertTitle'), res.error || 'Unknown error'); return; }
        setNewOrgName('');
        await reloadLenderOrgs();
    };

    const handleInvite = async (orgId: string) => {
        const email = (inviteEmailByOrg[orgId] || '').trim();
        if (!email) { showAlert(t(language, 'missingEmailAlertTitle'), t(language, 'enterLenderEmailAlertMsg')); return; }
        setInvitingOrgId(orgId);
        const res = await inviteLenderMember(orgId, email, 'admin');
        setInvitingOrgId(null);
        if (!res.ok) { showAlert(t(language, 'inviteFailedAlertTitle'), res.error || 'Unknown error'); return; }
        setInviteEmailByOrg(prev => ({ ...prev, [orgId]: '' }));
        setLastInviteCode({ orgId, code: res.inviteCode! });
        const members = await loadLenderMembersForOrg(orgId);
        setOrgMembers(prev => ({ ...prev, [orgId]: members }));
    };

    const reload = async () => {
        setLoading(true);
        const rows = await loadAllFinancingProductsForAdmin();
        if (rows === null) {
            setLoadError("Couldn't reach the financing_products table — check it exists (see supabase/migrations/006_financing_products_table.sql) and that this device is online.");
            setProducts([]);
        } else {
            setLoadError(null);
            setProducts(rows);
        }
        setLoading(false);
    };

    useEffect(() => {
        if (admin) reload();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [admin]);

    if (!admin) {
        return (
            <SafeAreaView style={s.safe}>
                <Header />
                <View style={s.restricted}>
                    <Icon name="lock" size={40} color={Colors.textMuted} />
                    <Text style={s.restrictedTitle}>{t(language, 'accessRestrictedTitle')}</Text>
                    <Text style={s.restrictedText}>{t(language, 'accessRestrictedText')}</Text>
                    <TouchableOpacity onPress={() => navigate('dashboard')} style={s.restrictedBtn}>
                        <Text style={s.restrictedBtnText}>{t(language, 'backToDashboardBtn')}</Text>
                    </TouchableOpacity>
                </View>
                <FooterNav />
            </SafeAreaView>
        );
    }

    const openNew = () => { setForm(emptyFinancingProduct()); setShowForm(true); };
    const openEdit = (p: FinancingProduct) => { setForm(p); setShowForm(true); };

    const handleSave = async () => {
        if (!form.lenderName.trim() || !form.productName.trim()) {
            showAlert(t(language, 'missingFields'), t(language, 'lenderProductNameRequiredMsg'));
            return;
        }
        setSaving(true);
        const toSave: FinancingProduct = { ...form, id: form.id || generateId() };
        const { error } = await saveFinancingProduct(toSave, user?.email || 'unknown');
        setSaving(false);
        if (error) {
            showAlert(t(language, 'saveFailedAlertTitle'), error);
            return;
        }
        setShowForm(false);
        await reload();
    };

    const handleToggleStatus = async (p: FinancingProduct) => {
        if (busyId) return;
        setBusyId(p.id);
        try {
            const { error } = await saveFinancingProduct({ ...p, status: p.status === 'active' ? 'inactive' : 'active' }, user?.email || 'unknown');
            if (error) { showAlert(t(language, 'updateFailedAlertTitle'), error); return; }
            await reload();
        } finally {
            setBusyId(null);
        }
    };

    const handleDelete = (p: FinancingProduct) => {
        if (busyId) return;
        confirmAction(
            t(language, 'deleteListingConfirmTitle'),
            `This permanently removes "${p.productName}" (${p.lenderName}). This can't be undone.`,
            t(language, 'delete'),
            async () => {
                setBusyId(p.id);
                try {
                    const { error } = await deleteFinancingProduct(p.id);
                    if (error) { showAlert(t(language, 'deleteFailedAlertTitle'), error); return; }
                    await reload();
                } finally {
                    setBusyId(null);
                }
            },
        );
    };

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <TouchableOpacity onPress={() => navigate('dashboard')}>
                    <Text style={{ color: Colors.primary, fontSize: 14, marginBottom: 12 }}>← {t(language, 'dashboard')}</Text>
                </TouchableOpacity>

                <Text style={s.title}>🏦 {t(language, 'financingAdminTitle')}</Text>
                <Text style={s.subtitle}>
                    {t(language, 'financingAdminSubtitle')}
                </Text>

                <View style={s.tabRow}>
                    <TouchableOpacity onPress={() => setTab('listings')} style={[s.tabBtn, tab === 'listings' && s.tabBtnActive]}>
                        <Text style={[s.tabBtnText, tab === 'listings' && s.tabBtnTextActive]}>{t(language, 'listingsTabLabel')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => setTab('lenders')} style={[s.tabBtn, tab === 'lenders' && s.tabBtnActive]}>
                        <Text style={[s.tabBtnText, tab === 'lenders' && s.tabBtnTextActive]}>{t(language, 'lenderAccountsTabLabel')}</Text>
                    </TouchableOpacity>
                </View>

                {tab === 'listings' && (
                    <>
                        <TouchableOpacity onPress={openNew} style={s.addBtn}>
                            <Text style={s.addBtnText}>+ {t(language, 'addListingBtn')}</Text>
                        </TouchableOpacity>

                        {loading && <Text style={s.stateText}>{t(language, 'loadingListingsText')}</Text>}
                        {!loading && loadError && <Text style={[s.stateText, { color: Colors.expense }]}>{loadError}</Text>}
                        {!loading && !loadError && products.length === 0 && (
                            <Text style={s.stateText}>{t(language, 'noListingsYetText')}</Text>
                        )}

                        {products.map(p => (
                            <View key={p.id} style={s.card}>
                                <View style={s.cardHeader}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.cardTitle}>{p.productName}</Text>
                                        <Text style={s.cardSub}>{p.lenderName} · {p.lenderType} · {p.productType}</Text>
                                    </View>
                                    <View style={[s.statusBadge, { backgroundColor: (p.status === 'active' ? Colors.income : Colors.textMuted) + '22' }]}>
                                        <Text style={[s.statusBadgeText, { color: p.status === 'active' ? Colors.income : Colors.textMuted }]}>{p.status}</Text>
                                    </View>
                                </View>
                                <Text style={s.cardMeta}>
                                    {p.minAmount.toLocaleString()}–{p.maxAmount.toLocaleString()} · {p.minTermMonths}–{p.maxTermMonths}mo · {p.interestRateMinPct}–{p.interestRateMaxPct}%
                                    {p.arrangementFeePct !== undefined ? ` · ${p.arrangementFeePct}% fee` : ' · no fee entered'}
                                </Text>
                                <View style={s.cardActions}>
                                    <TouchableOpacity onPress={() => openEdit(p)} style={s.cardActionBtn}>
                                        <Text style={s.cardActionText}>{t(language, 'edit')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity onPress={() => handleToggleStatus(p)} disabled={busyId === p.id} style={[s.cardActionBtn, busyId === p.id && { opacity: 0.6 }]}>
                                        <Text style={s.cardActionText}>{p.status === 'active' ? t(language, 'deactivateBtn') : t(language, 'activateBtn')}</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity onPress={() => handleDelete(p)} disabled={busyId === p.id} style={[s.cardActionBtn, busyId === p.id && { opacity: 0.6 }]}>
                                        <Text style={[s.cardActionText, { color: Colors.expense }]}>{t(language, 'delete')}</Text>
                                    </TouchableOpacity>
                                </View>
                            </View>
                        ))}
                    </>
                )}

                {tab === 'lenders' && (
                    <>
                        <Text style={s.stateText}>
                            A lender organization can see only the opted-in, active pipeline listings (financing_pipeline_listings) — never raw transactions, invoices, or exact revenue. Invite codes are shown once here for you to relay out of band (email/call); they aren't emailed automatically.
                        </Text>

                        <View style={s.card}>
                            <Text style={s.sectionTitle}>{t(language, 'newOrganizationTitle')}</Text>
                            <Field label={t(language, 'organizationNameLabel')}>
                                <TextInput style={s.input} value={newOrgName} onChangeText={setNewOrgName} placeholder="e.g. First City Bank" placeholderTextColor={Colors.textMuted} />
                            </Field>
                            <ChipGroup
                                label={t(language, 'typeFieldLabel')}
                                style={s.fieldSpacing}
                                options={LENDER_TYPES}
                                value={newOrgType as LenderType}
                                onChange={v => setNewOrgType((v ?? newOrgType) as LenderOrgType)}
                                allowDeselect={false}
                            />
                            <TouchableOpacity onPress={handleCreateOrg} disabled={creatingOrg} style={[s.addBtn, creatingOrg && { opacity: 0.6 }]}>
                                <Text style={s.addBtnText}>{creatingOrg ? t(language, 'creatingText') : '+ ' + t(language, 'createOrganizationBtn')}</Text>
                            </TouchableOpacity>
                        </View>

                        {lenderOrgsLoading && <Text style={s.stateText}>{t(language, 'loadingLenderOrgsText')}</Text>}
                        {!lenderOrgsLoading && lenderOrgs.length === 0 && (
                            <Text style={s.stateText}>{t(language, 'noLenderOrgsYetText')}</Text>
                        )}

                        {lenderOrgs.map(org => {
                            const expanded = expandedOrgId === org.id;
                            const members = orgMembers[org.id] ?? [];
                            return (
                                <ExpandableCard
                                    key={org.id}
                                    expanded={expanded}
                                    onToggle={() => toggleOrgExpanded(org.id)}
                                    showToggleHint={false}
                                    header={
                                        <View style={s.cardHeader}>
                                            <View style={{ flex: 1 }}>
                                                <Text style={s.cardTitle}>{org.name}</Text>
                                                <Text style={s.cardSub}>{org.orgType} · {members.length ? `${members.length} member${members.length === 1 ? '' : 's'}` : (expanded ? t(language, 'noMembersYetText') : t(language, 'tapToViewMembersText'))}</Text>
                                            </View>
                                            <View style={[s.statusBadge, { backgroundColor: (org.status === 'active' ? Colors.income : Colors.textMuted) + '22' }]}>
                                                <Text style={[s.statusBadgeText, { color: org.status === 'active' ? Colors.income : Colors.textMuted }]}>{org.status}</Text>
                                            </View>
                                        </View>
                                    }
                                >
                                    {members.map(m => (
                                        <View key={m.id} style={s.memberRow}>
                                            <Text style={s.memberEmail}>{m.memberEmail}</Text>
                                            <Text style={s.memberMeta}>{m.role} · {m.status}</Text>
                                        </View>
                                    ))}

                                    {lastInviteCode?.orgId === org.id && (
                                        <View style={s.inviteCodeBox}>
                                            <Text style={s.inviteCodeLabel}>{t(language, 'inviteCodeShareLabel')} "{t(language, 'joinAsLenderTitle')}":</Text>
                                            <Text style={s.inviteCodeText}>{lastInviteCode.code}</Text>
                                        </View>
                                    )}

                                    <Text style={s.numFieldLabel}>{t(language, 'inviteMemberByEmailLabel')}</Text>
                                    <View style={s.row}>
                                        <TextInput
                                            style={[s.input, { flex: 1 }]}
                                            value={inviteEmailByOrg[org.id] ?? ''}
                                            onChangeText={val => setInviteEmailByOrg(prev => ({ ...prev, [org.id]: val }))}
                                            placeholder="name@lender.com"
                                            placeholderTextColor={Colors.textMuted}
                                            keyboardType="email-address"
                                            autoCapitalize="none"
                                        />
                                        <TouchableOpacity
                                            onPress={() => handleInvite(org.id)}
                                            disabled={invitingOrgId === org.id}
                                            style={[s.cardActionBtn, { flex: 0, paddingHorizontal: 16 }, invitingOrgId === org.id && { opacity: 0.6 }]}
                                        >
                                            <Text style={s.cardActionText}>{invitingOrgId === org.id ? t(language, 'invitingText') : t(language, 'inviteBtn')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                </ExpandableCard>
                            );
                        })}
                    </>
                )}
            </ScrollView>
            <FooterNav />

            <Modal visible={showForm} animationType="slide" transparent>
                <View style={s.overlay}>
                    <View style={[s.sheet, constrainSheetWidth && s.sheetWide]}>
                        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: Spacing.xl, paddingBottom: 60 }}>
                            <TouchableOpacity onPress={() => setShowForm(false)}>
                                <Text style={{ color: Colors.primary, fontSize: 14, marginBottom: 12 }}>✕ {t(language, 'close')}</Text>
                            </TouchableOpacity>
                            <Text style={s.formTitle}>{form.id ? t(language, 'editListingModalTitle') : t(language, 'newListingModalTitle')}</Text>

                            <FinancingProductForm form={form} setForm={setForm} />

                            <TouchableOpacity onPress={handleSave} disabled={saving} style={[s.saveBtn, saving && { opacity: 0.6 }]}>
                                <Text style={s.saveBtnText}>{saving ? t(language, 'savingText') : (form.id ? t(language, 'saveChanges') : t(language, 'createListingBtn'))}</Text>
                            </TouchableOpacity>
                        </ScrollView>
                    </View>
                </View>
            </Modal>
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: 16, paddingBottom: 80 },
    title: { fontSize: 24, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    subtitle: { fontSize: 13, color: Colors.textSecondary, marginBottom: 16, lineHeight: 18 },

    restricted: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
    restrictedTitle: { fontSize: 18, fontWeight: '700', color: Colors.textPrimary, marginTop: 12, marginBottom: 6 },
    restrictedText: { fontSize: 13, color: Colors.textSecondary, textAlign: 'center', lineHeight: 18, marginBottom: 20 },
    restrictedBtn: { backgroundColor: Colors.surface, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10, borderWidth: 1, borderColor: Colors.border },
    restrictedBtnText: { color: Colors.primary, fontWeight: '700', fontSize: 13 },

    addBtn: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 13, alignItems: 'center', marginBottom: 18 },
    addBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
    stateText: { fontSize: 13, color: Colors.textMuted, lineHeight: 18, marginBottom: 12 },

    tabRow: { flexDirection: 'row', gap: 8, marginBottom: 18 },
    tabBtn: { flex: 1, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, alignItems: 'center', backgroundColor: Colors.surface },
    tabBtnActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    tabBtnText: { fontSize: 13, fontWeight: '700', color: Colors.textSecondary },
    tabBtnTextActive: { color: '#fff' },

    memberRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: Colors.border },
    memberEmail: { fontSize: 12.5, color: Colors.textPrimary, fontWeight: '600' },
    memberMeta: { fontSize: 11, color: Colors.textMuted },
    inviteCodeBox: { backgroundColor: Colors.bg, borderRadius: 8, borderWidth: 1, borderColor: Colors.primary, padding: 10, marginVertical: 10 },
    inviteCodeLabel: { fontSize: 11, color: Colors.textSecondary, marginBottom: 4 },
    inviteCodeText: { fontSize: 16, fontWeight: '700', color: Colors.primary, letterSpacing: 1 },

    card: { backgroundColor: Colors.surface, borderRadius: 12, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 },
    cardTitle: { fontSize: 14.5, fontWeight: '700', color: Colors.textPrimary },
    cardSub: { fontSize: 11.5, color: Colors.textMuted, marginTop: 2 },
    statusBadge: { borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
    statusBadgeText: { fontSize: 10, fontWeight: '700' },
    cardMeta: { fontSize: 11.5, color: Colors.textSecondary, marginBottom: 10 },
    cardActions: { flexDirection: 'row', gap: 8 },
    cardActionBtn: { flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, alignItems: 'center' },
    cardActionText: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary },

    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
    sheet: { backgroundColor: Colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '92%', ...Shadow.md },
    sheetWide: { maxWidth: 640, width: '100%', alignSelf: 'center' },
    formTitle: { fontSize: 18, fontWeight: '700', color: Colors.textPrimary, marginBottom: 16 },
    fieldLabel: { fontSize: 12.5, fontWeight: '700', color: Colors.textPrimary, marginBottom: 6 },
    numFieldLabel: { fontSize: 11, color: Colors.textMuted, marginBottom: 4 },
    input: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary, backgroundColor: Colors.bg },
    row: { flexDirection: 'row', gap: 10, marginBottom: 14 },
    sectionLabel: { fontSize: 12, fontWeight: '700', color: Colors.textMuted, marginBottom: 6 },
    sectionTitle: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginTop: 6, marginBottom: 12 },
    fieldSpacing: { marginBottom: 14 },
    saveBtn: { backgroundColor: Colors.primary, borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginTop: 8 },
    saveBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});
