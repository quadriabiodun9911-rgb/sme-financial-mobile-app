import React, { useMemo, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, TextInput, StyleSheet, Linking } from 'react-native';
import { useApp } from '../contexts/OptimizedContexts';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon from '../components/ui/Icon';
import { computeCustomerLedger, CustomerLedgerEntry, CustomerLedgerItem } from '../utils/customerLedger';
import { formatCurrency } from '../utils/finance';
import { localDateStr } from '../utils/localDate';
import { showAlert } from '../utils/webAlert';
import { Transaction } from '../types';
import { CheckoutPaymentMethod, PAYMENT_METHOD_OPTIONS } from '../utils/checkoutCart';
import { splitTransactionPayment, CollectPaymentError } from '../utils/collectPayment';
import { canWriteBusinessData } from '../utils/rolePermissions';
import { t } from '../utils/i18n';

function SummaryCard({ label, value, color }: { label: string; value: string; color: string }) {
    return (
        <View style={s.summaryCard}>
            <Text style={s.summaryLabel}>{label}</Text>
            <Text style={[s.summaryValue, { color }]}>{value}</Text>
        </View>
    );
}

function CollectPaymentForm({ item, currency, onConfirm, onCancel }: {
    item: CustomerLedgerItem;
    currency: string;
    onConfirm: (amount: number, paymentMethod: CheckoutPaymentMethod) => void;
    onCancel: () => void;
}) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    const [amount, setAmount] = useState(String(item.amount));
    const [paymentMethod, setPaymentMethod] = useState<CheckoutPaymentMethod>('cash');
    const amountNum = parseFloat(amount);
    const canConfirm = !isNaN(amountNum) && amountNum > 0;
    return (
        <View style={s.collectForm}>
            <Text style={s.collectLabel}>{t(language, 'amountReceivedLabel')}</Text>
            <TextInput
                style={s.collectInput}
                value={amount}
                onChangeText={setAmount}
                keyboardType="numeric"
                placeholder={formatCurrency(item.amount, currency)}
                placeholderTextColor={Colors.textMuted}
                autoFocus
            />
            <View style={s.collectChipRow}>
                {PAYMENT_METHOD_OPTIONS.map(pm => (
                    <TouchableOpacity
                        key={pm.value}
                        style={[s.collectChip, paymentMethod === pm.value && s.collectChipActive]}
                        onPress={() => setPaymentMethod(pm.value)}
                    >
                        <Text style={[s.collectChipText, paymentMethod === pm.value && s.collectChipTextActive]}>{pm.label}</Text>
                    </TouchableOpacity>
                ))}
            </View>
            <View style={s.collectActions}>
                <TouchableOpacity style={s.collectCancelBtn} onPress={onCancel}>
                    <Text style={s.collectCancelBtnText}>{t(language, 'cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                    style={[s.collectConfirmBtn, !canConfirm && { opacity: 0.5 }]}
                    onPress={() => canConfirm && onConfirm(amountNum, paymentMethod)}
                    disabled={!canConfirm}
                >
                    <Text style={s.collectConfirmBtnText}>{t(language, 'confirm')}</Text>
                </TouchableOpacity>
            </View>
        </View>
    );
}

function CustomerCard({ entry, currency, expanded, onToggle, collectingId, onStartCollect, onCancelCollect, onConfirmCollect, canCollect, canViewFinancials }: {
    entry: CustomerLedgerEntry;
    currency: string;
    expanded: boolean;
    onToggle: () => void;
    collectingId: string | null;
    onStartCollect: (item: CustomerLedgerItem) => void;
    onCancelCollect: () => void;
    onConfirmCollect: (item: CustomerLedgerItem, amount: number, paymentMethod: CheckoutPaymentMethod) => void;
    canCollect: boolean;
    // 'staff' has no P&L/financial visibility (rolePermissions.ts's
    // canViewFinancials) -- the three summary cards above already gate on
    // this, but this card's own amounts/due dates/overdue counts rendered
    // unconditionally regardless, so a staff account could still expand
    // every customer here and read exact amounts owed, due dates and days
    // overdue per invoice. Same per-field gating pattern InventoryScreen's
    // canSeeMargins already uses (hide the figure, not the row it's in) --
    // the customer's name and contact info stay visible either way, since
    // staff legitimately needs those to do the job (e.g. "call this
    // customer"), just never the money figures.
    canViewFinancials: boolean;
}) {
    const { language } = useApp() as ReturnType<typeof useApp>;
    const hasOverdue = entry.overdueTotal > 0;
    return (
        <View style={[s.card, hasOverdue && s.cardOverdue]}>
            <TouchableOpacity style={s.cardHeader} onPress={onToggle}>
                <View style={{ flex: 1 }}>
                    <Text style={s.customerName}>{entry.displayName}</Text>
                    <View style={s.metaRow}>
                        {canViewFinancials && (
                            hasOverdue ? (
                                <Text style={s.overdueText}>
                                    {currency}{entry.overdueTotal.toLocaleString()} overdue
                                    {entry.oldestDaysOutstanding > 0 ? ` · ${entry.oldestDaysOutstanding}d` : ''}
                                </Text>
                            ) : (
                                <Text style={s.currentText}>{t(language, 'notYetDueLabel')}</Text>
                            )
                        )}
                        <Text style={s.itemCount}>{canViewFinancials ? '· ' : ''}{entry.items.length} item{entry.items.length === 1 ? '' : 's'}</Text>
                    </View>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                    {canViewFinancials && <Text style={s.owedAmount}>{currency}{entry.totalOwed.toLocaleString()}</Text>}
                    <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={Colors.textMuted} />
                </View>
            </TouchableOpacity>

            {entry.phone && (
                <TouchableOpacity style={s.callBtn} onPress={() => Linking.openURL('tel:' + entry.phone)}>
                    <Icon name="phone" size={11} color="#fff" />
                    <Text style={s.callBtnText}>{t(language, 'callBtnLabel')}</Text>
                </TouchableOpacity>
            )}

            {expanded && (
                <View style={s.itemList}>
                    {entry.items
                        .slice()
                        .sort((a, b) => (b.isOverdue ? 1 : 0) - (a.isOverdue ? 1 : 0) || b.amount - a.amount)
                        .map(item => (
                            <View key={item.id}>
                                <View style={s.itemRow}>
                                    <View style={{ flex: 1 }}>
                                        <Text style={s.itemLabel} numberOfLines={1}>{item.label}</Text>
                                        <Text style={s.itemMeta}>
                                            {item.source === 'invoice' ? t(language, 'invoiceSourceLabel') : t(language, 'saleOnCreditLabel')} · since {item.sinceDate}
                                            {canViewFinancials && item.dueDate ? ` · due ${item.dueDate}` : ''}
                                        </Text>
                                    </View>
                                    <View style={{ alignItems: 'flex-end' }}>
                                        {canViewFinancials && <Text style={s.itemAmount}>{currency}{item.amount.toLocaleString()}</Text>}
                                        {canViewFinancials && item.isOverdue && <Text style={s.itemOverdueTag}>{item.daysOverdue}d overdue</Text>}
                                        {canCollect && item.source === 'sale' && collectingId !== item.id && (
                                            <TouchableOpacity style={s.collectBtn} onPress={() => onStartCollect(item)}>
                                                <Text style={s.collectBtnText}>{t(language, 'collectPayment')}</Text>
                                            </TouchableOpacity>
                                        )}
                                    </View>
                                </View>
                                {canCollect && item.source === 'sale' && collectingId === item.id && (
                                    <CollectPaymentForm
                                        item={item}
                                        currency={currency}
                                        onCancel={onCancelCollect}
                                        onConfirm={(amount, pm) => onConfirmCollect(item, amount, pm)}
                                    />
                                )}
                            </View>
                        ))}
                </View>
            )}
        </View>
    );
}

export default function CustomerLedgerScreen() {
    const { transactions, invoices, settings, navigate, canViewFinancials, userRole, updateTransaction, addTransaction, language } = useApp() as ReturnType<typeof useApp>;
    const { currency } = settings;
    const [expandedKey, setExpandedKey] = useState<string | null>(null);
    const [collectingId, setCollectingId] = useState<string | null>(null);
    // "Collect Payment" is a real write (splits/closes a transaction) --
    // viewer/external_accountant are documented app-wide as read-only, but
    // this screen is on both of their allowlists, so without this gate they
    // could record a payment despite never being able to touch anything
    // else.
    const canCollect = canWriteBusinessData(userRole);
    // A ref, not state -- read/written synchronously so it actually blocks
    // a second tap fired before React re-renders the form, same reasoning
    // as CheckoutScreen's completingRef.
    const collectingRef = useRef(false);

    const handleConfirmCollect = (item: CustomerLedgerItem, amount: number, paymentMethod: CheckoutPaymentMethod) => {
        if (collectingRef.current) return;
        collectingRef.current = true;
        try {
            const tx = transactions.find((tr: Transaction) => tr.id === item.id);
            if (!tx) { showAlert(t(language, 'notFoundTitle'), t(language, 'saleNoLongerExistsText')); setCollectingId(null); return; }
            let result;
            try {
                result = splitTransactionPayment(tx, amount, paymentMethod, localDateStr());
            } catch (e) {
                showAlert(t(language, 'cannotRecordPaymentTitle'), e instanceof CollectPaymentError ? e.message : t(language, 'somethingWentWrongText'));
                return;
            }
            updateTransaction(tx.id, result.updatedOriginal);
            if (result.newPaidTransaction) addTransaction(result.newPaidTransaction);
            setCollectingId(null);
            // splitTransactionPayment clamps to what was actually still owed
            // (Math.min(amount, tx.amount)), so a cashier typing more than the
            // balance (nothing here stops them) must not be told THAT typed
            // figure was "collected" -- it overstates the recorded payment with
            // no trace of the difference anywhere.
            const actuallyCollected = result.newPaidTransaction ? result.newPaidTransaction.amount : tx.amount;
            showAlert(t(language, 'paymentRecordedTitle'), result.newPaidTransaction
                ? `${formatCurrency(actuallyCollected, currency)} collected — ${formatCurrency(result.updatedOriginal.amount, currency)} still owed.`
                : `${formatCurrency(actuallyCollected, currency)} collected in full.`);
        } finally {
            collectingRef.current = false;
        }
    };

    // "overdue" depends on today's date, not just on transactions/invoices --
    // without todayKey in the dependency list, an item that crosses its due
    // date while this screen sits open (no data change at all) would keep
    // reading as "Not yet due" until something unrelated forces a recompute.
    // Same day-boundary staleness fix as AgingReport.tsx's own todayKey.
    const todayKey = localDateStr();
    const ledger = useMemo(() => computeCustomerLedger(transactions, invoices), [transactions, invoices, todayKey]);

    return (
        <SafeAreaView style={s.safe}>
            <Header />
            <ScrollView style={s.scroll} contentContainerStyle={s.pad}>
                <TouchableOpacity onPress={() => navigate('invoices')}>
                    <Text style={s.backLink}>{t(language, 'backToInvoicesLink')}</Text>
                </TouchableOpacity>

                <View style={s.titleRow}>
                    <Icon name="users" size={22} color={Colors.textPrimary} />
                    <Text style={s.title}>{t(language, 'customerLedgerTitle')}</Text>
                </View>
                <Text style={s.subtitle}>
                    {t(language, 'customerLedgerSubtitle')}
                </Text>

                {canViewFinancials && (
                    <View style={s.summaryRow}>
                        <SummaryCard label={t(language, 'owedToYouLabel')} value={formatCurrency(ledger.totalOutstanding, currency)} color={Colors.primary} />
                        <SummaryCard label={t(language, 'overdue')} value={formatCurrency(ledger.totalOverdue, currency)} color={Colors.expense} />
                        <SummaryCard label={t(language, 'customersLabel')} value={String(ledger.customerCount)} color={Colors.textPrimary} />
                    </View>
                )}

                {ledger.entries.length === 0 && (
                    <View style={s.emptyCard}>
                        <Text style={s.emptyTitle}>{t(language, 'allClearLabel')}</Text>
                        <Text style={s.emptyText}>
                            No one currently owes you money. A sale logged as "Pending" or "Overdue" with a customer
                            name, or an unpaid invoice, will show up here.
                        </Text>
                    </View>
                )}

                {ledger.entries.map(entry => (
                    <CustomerCard
                        key={entry.key}
                        entry={entry}
                        currency={currency}
                        expanded={expandedKey === entry.key}
                        onToggle={() => setExpandedKey(expandedKey === entry.key ? null : entry.key)}
                        collectingId={collectingId}
                        onStartCollect={(item) => setCollectingId(item.id)}
                        onCancelCollect={() => setCollectingId(null)}
                        onConfirmCollect={handleConfirmCollect}
                        canCollect={canCollect}
                        canViewFinancials={canViewFinancials}
                    />
                ))}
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
    subtitle: { fontSize: 13, color: Colors.textMuted, marginBottom: 16, lineHeight: 18 },
    summaryRow: { flexDirection: 'row', gap: 10, marginBottom: 16 },
    summaryCard: { flex: 1, backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 12, alignItems: 'center', borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    summaryLabel: { fontSize: 11, color: Colors.textMuted, marginBottom: 4, textAlign: 'center' },
    summaryValue: { fontSize: 16, fontWeight: 'bold' },
    emptyCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 24, alignItems: 'center', borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    emptyTitle: { fontSize: 16, fontWeight: 'bold', color: Colors.income, marginBottom: 8 },
    emptyText: { fontSize: 13, color: Colors.textMuted, textAlign: 'center', lineHeight: 20 },
    card: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    cardOverdue: { borderLeftWidth: 4, borderLeftColor: Colors.expense },
    cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
    customerName: { fontSize: 15, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
    overdueText: { fontSize: 12, color: Colors.expense, fontWeight: '600' },
    currentText: { fontSize: 12, color: Colors.textMuted },
    itemCount: { fontSize: 12, color: Colors.textMuted },
    owedAmount: { fontSize: 16, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 4 },
    callBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', marginTop: 10, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: Colors.primary, borderRadius: 6 },
    callBtnText: { fontSize: 11, color: '#fff', fontWeight: '600' },
    itemList: { marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border, gap: 10 },
    itemRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
    itemLabel: { fontSize: 12, color: Colors.textPrimary, fontWeight: '500' },
    itemMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    itemAmount: { fontSize: 13, fontWeight: 'bold', color: Colors.textPrimary },
    itemOverdueTag: { fontSize: 10, color: Colors.expense, fontWeight: '600', marginTop: 2 },
    collectBtn: { marginTop: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: Colors.income },
    collectBtnText: { fontSize: 11, color: '#fff', fontWeight: '700' },
    collectForm: { marginTop: 8, marginBottom: 4, padding: 10, borderRadius: Radius.sm, backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, gap: 8 },
    collectLabel: { fontSize: 11, fontWeight: '600', color: Colors.textSecondary },
    collectInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, color: Colors.textPrimary, backgroundColor: Colors.surface },
    collectChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    collectChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: Colors.surfaceVariant, borderWidth: 1, borderColor: Colors.border },
    collectChipActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    collectChipText: { fontSize: 11, fontWeight: '700', color: Colors.textSecondary },
    collectChipTextActive: { color: '#fff' },
    collectActions: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end' },
    collectCancelBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
    collectCancelBtnText: { fontSize: 12, color: Colors.textSecondary, fontWeight: '600' },
    collectConfirmBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: Colors.income },
    collectConfirmBtnText: { fontSize: 12, color: '#fff', fontWeight: '700' },
});
