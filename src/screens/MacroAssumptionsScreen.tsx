import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, StyleSheet, TextInput, Modal, Platform, useWindowDimensions } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import { generateId } from '../utils/uuid';
import { MacroAssumption, MacroDriver, MacroAssumptionConfidence } from '../types';
import { showAlert, confirmAction } from '../utils/webAlert';
import Icon, { IconName } from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { canWriteBusinessData } from '../utils/rolePermissions';
import { t, TranslationKey } from '../utils/i18n';

const DRIVER_OPTIONS: { value: MacroDriver; labelKey: TranslationKey; icon: IconName }[] = [
    { value: 'energy', labelKey: 'driverEnergyLabel', icon: 'zap' },
    { value: 'fx', labelKey: 'driverFxLabel', icon: 'repeat' },
    { value: 'interestRate', labelKey: 'driverInterestRateLabel', icon: 'percent' },
    { value: 'inflation', labelKey: 'driverInflationLabel', icon: 'trending-up' },
    { value: 'commodity', labelKey: 'driverCommodityLabel', icon: 'package' },
    { value: 'regulation', labelKey: 'driverRegulationLabel', icon: 'file-text' },
    { value: 'supplyChain', labelKey: 'driverSupplyChainLabel', icon: 'truck' },
    { value: 'demand', labelKey: 'driverDemandLabel', icon: 'activity' },
];

const CONFIDENCE_OPTIONS: { value: MacroAssumptionConfidence; labelKey: TranslationKey; color: string }[] = [
    { value: 'low', labelKey: 'confidenceLowOption', color: Colors.expense },
    { value: 'medium', labelKey: 'confidenceMediumOption', color: Colors.warning },
    { value: 'high', labelKey: 'confidenceHighOption', color: Colors.income },
];

function confidenceMeta(confidence: MacroAssumptionConfidence | undefined) {
    return CONFIDENCE_OPTIONS.find(c => c.value === confidence) ?? null;
}

const DEFAULT_CATEGORIES = [
    'Utilities', 'Fuel', 'Rent', 'Salaries', 'Transport', 'Supplies',
    'Equipment', 'Software', 'Insurance', 'Professional Fees', 'Maintenance', 'Other',
];

function driverMeta(driver: MacroDriver) {
    return DRIVER_OPTIONS.find(d => d.value === driver) ?? DRIVER_OPTIONS[0];
}

export default function MacroAssumptionsScreen() {
    const { transactions, settings, updateSettings, navigate, navParams, userRole } = useApp();
    const { language } = useApp() as ReturnType<typeof useApp>;
    const assumptions = settings.macroAssumptions ?? [];
    // 'viewer'/'external_accountant' can open this screen (it's on both
    // EXTERNAL_ACCOUNTANT_ALLOWED_SCREENS and VIEWER_ALLOWED_SCREENS in
    // rolePermissions.ts) but are documented as never writing anywhere --
    // adding, editing, and deleting an assumption had no role check at all.
    const canWrite = canWriteBusinessData(userRole);

    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. Applied here to the bottom
    // sheet so it doesn't stretch full-bleed on desktop.
    const { width: windowWidth } = useWindowDimensions();
    const constrainSheetWidth = Platform.OS === 'web' && windowWidth >= 720;

    const knownCategories = useMemo(() => {
        const fromTxs = Array.from(new Set(transactions.filter(tx => tx.type === 'expense').map(tx => tx.category)));
        return Array.from(new Set([...fromTxs, ...DEFAULT_CATEGORIES])).sort();
    }, [transactions]);

    const [showForm, setShowForm] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [driver, setDriver] = useState<MacroDriver>('energy');
    const [label, setLabel] = useState('');
    const [changePct, setChangePct] = useState('');
    const [periodMonths, setPeriodMonths] = useState('3');
    const [linkedCategories, setLinkedCategories] = useState<string[]>([]);
    const [note, setNote] = useState('');
    const [source, setSource] = useState('');
    const [confidence, setConfidence] = useState<MacroAssumptionConfidence | undefined>(undefined);

    function openAdd() {
        setEditingId(null);
        setDriver('energy');
        setLabel('');
        setChangePct('');
        setPeriodMonths('3');
        setLinkedCategories([]);
        setNote('');
        setSource('');
        setConfidence(undefined);
        setShowForm(true);
    }

    function openEdit(a: MacroAssumption) {
        setEditingId(a.id);
        setDriver(a.driver);
        setLabel(a.label);
        setChangePct(String(a.changePct));
        setPeriodMonths(String(a.periodMonths));
        setLinkedCategories(a.linkedCategories);
        setNote(a.note ?? '');
        setSource(a.source ?? '');
        setConfidence(a.confidence);
        setShowForm(true);
    }

    // Opens a fresh Add form pre-filled from a real, computed suggestion
    // (currently just the live FX-rate card on Risk Management's Economic
    // tab) -- the owner still reviews, links a category, and taps Save
    // themselves; nothing here writes an assumption on its own.
    function openAddPrefilled(p: { driver: MacroDriver; label: string; changePct?: number; periodMonths?: number; source?: string; confidence?: MacroAssumptionConfidence }) {
        setEditingId(null);
        setDriver(p.driver);
        setLabel(p.label);
        setChangePct(p.changePct !== undefined ? String(Math.round(p.changePct * 10) / 10) : '');
        setPeriodMonths(p.periodMonths !== undefined ? String(p.periodMonths) : '3');
        setLinkedCategories([]);
        setNote('');
        setSource(p.source ?? '');
        setConfidence(p.confidence);
        setShowForm(true);
    }

    // Runs once per navigation into this screen with a prefill payload --
    // a ref (not state) tracks whether it's already been consumed so
    // re-renders from typing in the form don't keep re-opening it.
    const consumedPrefill = useRef(false);
    useEffect(() => {
        if (navParams?.prefill && !consumedPrefill.current) {
            consumedPrefill.current = true;
            openAddPrefilled(navParams.prefill);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [navParams]);

    function toggleCategory(cat: string) {
        setLinkedCategories(prev => prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat]);
    }

    function handleSave() {
        const trimmedLabel = label.trim();
        const pct = parseFloat(changePct);
        const months = parseInt(periodMonths, 10);

        if (!trimmedLabel) { showAlert(t(language, 'error'), t(language, 'giveAssumptionLabelError')); return; }
        if (isNaN(pct)) { showAlert(t(language, 'error'), t(language, 'enterPctChangeError')); return; }
        if (!months || months <= 0) { showAlert(t(language, 'error'), t(language, 'enterMonthsError')); return; }
        // Market Demand isn't corroborated against a specific expense
        // category the way a cost driver is (there's nothing in the books
        // to match a demand belief against), so it doesn't require one.
        // Interest Rate doesn't require one either -- its primary consumer
        // (an existing loan's rate repricing in futureFinancialStatements.ts)
        // acts on the loan directly, not through a linked expense category.
        // The picker still shows for this driver (left optional, not hidden):
        // a business that also wants the generic Cost Exposure correlation
        // (e.g. linking to "Bank Charges") can still opt into that.
        if (driver !== 'demand' && driver !== 'interestRate' && linkedCategories.length === 0) { showAlert(t(language, 'error'), t(language, 'linkCategoryError')); return; }

        const next: MacroAssumption = {
            id: editingId ?? generateId(),
            driver,
            label: trimmedLabel,
            changePct: pct,
            periodMonths: months,
            linkedCategories,
            note: note.trim() || undefined,
            source: source.trim() || undefined,
            confidence,
            updatedAt: new Date().toISOString(),
        };

        const updated = editingId
            ? assumptions.map(a => a.id === editingId ? next : a)
            : [...assumptions, next];
        updateSettings({ macroAssumptions: updated });
        setShowForm(false);
    }

    function handleDelete(id: string, lbl: string) {
        confirmAction(t(language, 'deleteAssumptionBtn'), `Remove "${lbl}"?`, t(language, 'delete'), () => {
            updateSettings({ macroAssumptions: assumptions.filter(a => a.id !== id) });
        });
    }

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <View style={s.headerRow}>
                <TouchableOpacity onPress={() => navigate('settings')}>
                    <Text style={s.backBtn}>{t(language, 'backToSettingsArrow')}</Text>
                </TouchableOpacity>
                <Text style={s.screenTitle}>{t(language, 'macroAssumptionsLabel')}</Text>
                {canWrite && (
                    <TouchableOpacity style={s.addBtn} onPress={openAdd}>
                        <Text style={s.addBtnText}>{t(language, 'addBtnPlus')}</Text>
                    </TouchableOpacity>
                )}
            </View>

            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <Text style={s.subtitle}>
                    Quad360 has no live feed for energy prices, FX, interest rates or inflation — so tell it what
                    you're seeing. Link an assumption to the expense categories it affects, and when that category
                    is also rising in your own transactions, the Cost Exposure tab (Transactions screen) turns the
                    two into a specific, actionable warning instead of a generic headline.
                </Text>

                {assumptions.length === 0 ? (
                    <View style={s.emptyState}>
                        <Text style={s.emptyTitle}>{t(language, 'noAssumptionsYetTitle')}</Text>
                        <Text style={s.emptySub}>
                            e.g. "Diesel price up 20% this quarter" linked to your Fuel/Utilities category
                        </Text>
                        {canWrite && (
                            <TouchableOpacity style={s.emptyBtn} onPress={openAdd}>
                                <Text style={s.emptyBtnText}>{t(language, 'addFirstAssumptionBtn')}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                ) : (
                    assumptions.map(a => {
                        const meta = driverMeta(a.driver);
                        return (
                            <TouchableOpacity key={a.id} style={s.card} onPress={canWrite ? () => openEdit(a) : undefined} activeOpacity={canWrite ? 0.7 : 1}>
                                <View style={s.cardHeaderRow}>
                                    <Icon name={meta.icon} size={20} color={Colors.textSecondary} />
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.cardLabel}>{a.label}</Text>
                                        <Text style={s.cardDriver}>{t(language, meta.labelKey)}</Text>
                                    </View>
                                    <Text style={[s.cardChange, { color: (a.changePct >= 0) === (a.driver === 'demand') ? Colors.income : Colors.expense }]}>
                                        {a.changePct >= 0 ? '+' : ''}{a.changePct}% / {a.periodMonths}mo
                                    </Text>
                                </View>
                                <View style={s.chipRow}>
                                    {a.driver === 'demand'
                                        ? <View style={s.catChip}><Text style={s.catChipText}>{t(language, 'appliesBusinessWideLabel')}</Text></View>
                                        : a.linkedCategories.map(c => (
                                            <View key={c} style={s.catChip}><Text style={s.catChipText}>{c}</Text></View>
                                        ))}
                                </View>
                                {a.note ? <Text style={s.cardNote}>{a.note}</Text> : null}
                                <View style={s.metaRow}>
                                    <Text style={s.cardUpdated}>
                                        {a.source ? `${t(language, 'sourceColonLabel')} ${a.source} · ` : `${t(language, 'sourceNotRecordedLabel')} · `}
                                        {t(language, 'updatedLabel')} {new Date(a.updatedAt).toLocaleDateString()}
                                    </Text>
                                    {confidenceMeta(a.confidence) && (
                                        <View style={[s.confidenceBadge, { backgroundColor: confidenceMeta(a.confidence)!.color + '22' }]}>
                                            <Text style={[s.confidenceBadgeText, { color: confidenceMeta(a.confidence)!.color }]}>
                                                {a.confidence} {t(language, 'confidenceSuffixLabel')}
                                            </Text>
                                        </View>
                                    )}
                                </View>
                            </TouchableOpacity>
                        );
                    })
                )}
            </ScrollView>

            <Modal visible={showForm} transparent animationType="slide" onRequestClose={() => setShowForm(false)}>
                <TouchableOpacity style={s.overlay} activeOpacity={1} onPress={() => setShowForm(false)} />
                <View style={[s.sheet, constrainSheetWidth && s.sheetWide]}>
                    <ScrollView contentContainerStyle={{ paddingBottom: 8 }}>
                        <View style={s.sheetHandle} />
                        <Text style={s.sheetTitle}>{editingId ? t(language, 'editAssumptionTitle') : t(language, 'addAssumptionTitle')}</Text>

                        <Text style={s.fieldLabel}>{t(language, 'whatKindOfFactorLabel')}</Text>
                        <View style={s.driverGrid}>
                            {DRIVER_OPTIONS.map(opt => (
                                <TouchableOpacity
                                    key={opt.value}
                                    style={[s.driverChip, driver === opt.value && s.driverChipActive]}
                                    onPress={() => setDriver(opt.value)}
                                >
                                    <View style={s.driverChipInner}>
                                        <Icon name={opt.icon} size={14} color={driver === opt.value ? Colors.primary : Colors.textSecondary} />
                                        <Text style={[s.driverChipText, driver === opt.value && s.driverChipTextActive]}>{t(language, opt.labelKey)}</Text>
                                    </View>
                                </TouchableOpacity>
                            ))}
                        </View>

                        <TextInput
                            style={s.input}
                            placeholder='Label, e.g. "Diesel price"'
                            placeholderTextColor={Colors.textMuted}
                            value={label}
                            onChangeText={setLabel}
                        />
                        {driver === 'demand' && (
                            <Text style={s.demandHint}>For Market Demand, a positive % means demand is strengthening — the opposite of a cost driver, where positive means costs are rising.</Text>
                        )}
                        {driver === 'interestRate' && (
                            <Text style={s.demandHint}>For Interest Rate, enter percentage points of movement (e.g. "6" for rates rising 6 points), not a relative % change — this reprices your existing loans' rates directly in Future Financial Statements.</Text>
                        )}
                        <View style={s.row2}>
                            <TextInput
                                style={[s.input, { flex: 1 }]}
                                placeholder="% change"
                                placeholderTextColor={Colors.textMuted}
                                keyboardType="numbers-and-punctuation"
                                value={changePct}
                                onChangeText={setChangePct}
                            />
                            <TextInput
                                style={[s.input, { flex: 1 }]}
                                placeholder="Over how many months"
                                placeholderTextColor={Colors.textMuted}
                                keyboardType="number-pad"
                                value={periodMonths}
                                onChangeText={setPeriodMonths}
                            />
                        </View>

                        {driver !== 'demand' && (
                            <>
                                <Text style={s.fieldLabel}>
                                    {t(language, 'whichCategoriesAffectLabel')}
                                    {driver === 'interestRate' ? ' (optional)' : ''}
                                </Text>
                                {driver === 'interestRate' && (
                                    <Text style={s.demandHint}>Not required for Interest Rate — only link a category (e.g. "Bank Charges") if you also want it matched against your Cost Exposure trend.</Text>
                                )}
                                <View style={s.chipRow}>
                                    {knownCategories.map(cat => (
                                        <TouchableOpacity
                                            key={cat}
                                            style={[s.catChip, linkedCategories.includes(cat) && s.catChipActive]}
                                            onPress={() => toggleCategory(cat)}
                                        >
                                            <Text style={[s.catChipText, linkedCategories.includes(cat) && s.catChipTextActive]}>{cat}</Text>
                                        </TouchableOpacity>
                                    ))}
                                </View>
                            </>
                        )}

                        <Text style={s.fieldLabel}>{t(language, 'whereFromLabel')}</Text>
                        <TextInput
                            style={s.input}
                            placeholder='e.g. "NNPC pump price bulletin" or "Heard from my supplier"'
                            placeholderTextColor={Colors.textMuted}
                            value={source}
                            onChangeText={setSource}
                        />

                        <Text style={s.fieldLabel}>{t(language, 'howSureLabel')}</Text>
                        <View style={s.chipRow}>
                            {CONFIDENCE_OPTIONS.map(opt => (
                                <TouchableOpacity
                                    key={opt.value}
                                    style={[s.catChip, confidence === opt.value && { backgroundColor: opt.color + '20', borderColor: opt.color }]}
                                    onPress={() => setConfidence(confidence === opt.value ? undefined : opt.value)}
                                >
                                    <Text style={[s.catChipText, confidence === opt.value && { color: opt.color, fontWeight: '700' }]}>{t(language, opt.labelKey)}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>

                        <TextInput
                            style={[s.input, s.noteInput]}
                            placeholder="Note (optional)"
                            placeholderTextColor={Colors.textMuted}
                            value={note}
                            onChangeText={setNote}
                            multiline
                        />

                        <TouchableOpacity style={s.saveBtn} onPress={handleSave}>
                            <Text style={s.saveBtnText}>{editingId ? t(language, 'saveChanges') : t(language, 'addAssumptionTitle')}</Text>
                        </TouchableOpacity>

                        {editingId && (
                            <TouchableOpacity style={s.deleteBtn} onPress={() => {
                                const a = assumptions.find(a => a.id === editingId);
                                if (a) { setShowForm(false); setTimeout(() => handleDelete(a.id, a.label), 300); }
                            }}>
                                <Text style={s.deleteBtnText}>{t(language, 'deleteAssumptionBtn')}</Text>
                            </TouchableOpacity>
                        )}
                    </ScrollView>
                </View>
            </Modal>

            <FooterNav />
        </SafeAreaView>
    );
}

const s = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1, backgroundColor: Colors.bg },
    pad: { padding: Spacing.lg, paddingBottom: 100 },

    headerRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm, gap: Spacing.md },
    backBtn: { color: Colors.primary, fontSize: 14 },
    screenTitle: { flex: 1, fontSize: 18, fontWeight: 'bold', color: Colors.textPrimary },
    addBtn: { backgroundColor: Colors.primary, borderRadius: Radius.sm, paddingHorizontal: 14, paddingVertical: 7 },
    addBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },

    subtitle: { fontSize: 12, color: Colors.textMuted, marginBottom: Spacing.lg, lineHeight: 17 },

    emptyState: { alignItems: 'center', padding: Spacing.xxxl, backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    emptyTitle: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary, marginBottom: 6 },
    emptySub: { fontSize: 12, color: Colors.textMuted, textAlign: 'center', marginBottom: Spacing.lg },
    emptyBtn: { backgroundColor: Colors.primary, borderRadius: 10, paddingHorizontal: Spacing.xl, paddingVertical: Spacing.md },
    emptyBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },

    card: {
        backgroundColor: Colors.surface, borderRadius: 14, padding: Spacing.lg, marginBottom: Spacing.md,
        borderWidth: 1, borderColor: Colors.border, ...Shadow.sm,
    },
    cardHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: Spacing.sm },
    cardIcon: { fontSize: 20 },
    cardLabel: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary },
    cardDriver: { fontSize: 11, color: Colors.textMuted },
    cardChange: { fontSize: 13, fontWeight: '700' },
    cardNote: { fontSize: 12, color: Colors.textSecondary, marginTop: 6, lineHeight: 17 },
    cardUpdated: { fontSize: 10, color: Colors.textMuted, marginTop: Spacing.sm },
    metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: Spacing.sm, flexWrap: 'wrap', gap: 6 },
    confidenceBadge: { borderRadius: Radius.sm, paddingHorizontal: 8, paddingVertical: 3 },
    confidenceBadgeText: { fontSize: 10, fontWeight: '700', textTransform: 'capitalize' },

    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    catChip: { backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: 10, paddingVertical: 6 },
    catChipActive: { backgroundColor: Colors.primary + '20', borderColor: Colors.primary },
    catChipText: { fontSize: 11, color: Colors.textSecondary },
    catChipTextActive: { color: Colors.primary, fontWeight: '700' },

    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' },
    sheet: { backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.xxl, paddingBottom: 30, maxHeight: '85%' },
    sheetWide: { maxWidth: 560, width: '100%', alignSelf: 'center' },
    sheetHandle: { width: 40, height: 4, backgroundColor: Colors.border, borderRadius: 2, alignSelf: 'center', marginBottom: Spacing.lg },
    sheetTitle: { fontSize: 18, fontWeight: '700', color: Colors.textPrimary, marginBottom: Spacing.lg },

    fieldLabel: { fontSize: 12, fontWeight: '700', color: Colors.textSecondary, marginBottom: Spacing.sm, marginTop: Spacing.xs },
    demandHint: { fontSize: 11.5, color: Colors.textMuted, lineHeight: 16, marginBottom: Spacing.sm },
    driverGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: 14 },
    driverChip: { backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: 10, paddingVertical: Spacing.sm },
    driverChipActive: { backgroundColor: Colors.primary + '20', borderColor: Colors.primary },
    driverChipInner: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
    driverChipText: { fontSize: 12, color: Colors.textSecondary },
    driverChipTextActive: { color: Colors.primary, fontWeight: '700' },

    row2: { flexDirection: 'row', gap: 10 },
    input: { backgroundColor: Colors.bg, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, color: Colors.textPrimary, marginBottom: Spacing.md, fontSize: 14 },
    noteInput: { minHeight: 60, textAlignVertical: 'top', marginTop: 14 },

    saveBtn: { backgroundColor: Colors.primary, borderRadius: 10, padding: 14, alignItems: 'center', marginBottom: 10, marginTop: 6 },
    saveBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
    deleteBtn: { borderRadius: 10, padding: Spacing.md, alignItems: 'center' },
    deleteBtnText: { color: Colors.expense, fontWeight: '600', fontSize: 14 },
});
