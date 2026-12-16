import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { computeAgingBuckets } from '../utils/finance';
import { localDateStr } from '../utils/localDate';
import { Colors } from '../theme/colors';
import { Radius, Shadow } from '../theme/tokens';
import { Transaction } from '../types';
import { isOverdueTransaction } from '../utils/overdueTransactions';
import BarList from './BarList';
import ReceivablesReport from './ReceivablesReport';
import ReceivableActionModal, { ReceivableActionMode } from './ReceivableActionModal';

export default function AgingReport() {
    const {
        transactions, settings, updateTransaction, invoices, markInvoiceStatus,
        badDebtProvisions, addBadDebtProvision, reverseBadDebtProvision,
        receivableWriteOffs, writeOffReceivable,
    } = useApp();
    const { currency } = settings;
    const [activeTab, setActiveTab] = useState<'ar' | 'ap'>('ar');
    const [actionModal, setActionModal] = useState<{ mode: ReceivableActionMode; tx: Transaction } | null>(null);

    // The one active (not reversed) provision against a transaction id, if
    // any -- shown as a "Doubtful" tag and offered a Reverse action instead
    // of a fresh Mark Doubtful one.
    const activeProvisionByTxId = useMemo(() => {
        const map = new Map<string, typeof badDebtProvisions[number]>();
        for (const p of badDebtProvisions) {
            if (!p.reversedAt) map.set(p.transactionId, p);
        }
        return map;
    }, [badDebtProvisions]);

    // Never offered against a synthesized unlinked-invoice placeholder (see
    // unlinkedInvoiceReceivables in finance.ts) -- there's no real
    // Transaction id yet to link a provision or write-off against.
    const openAction = (mode: ReceivableActionMode, tx: Transaction) => {
        if (tx.id.startsWith('unlinked-invoice-')) return;
        setActionModal({ mode, tx });
    };

    // A synthesized invoice receivable's "pending" vs "overdue" label and
    // aging bucket both come from effectiveInvoiceStatus/today at the moment
    // this memo last ran, not a live clock -- todayKey forces a recompute
    // once the calendar date advances, on whatever next render happens to
    // touch this screen (the same day-boundary staleness already existed for
    // computeAgingBuckets's own `today` capture; this just gives it a
    // dependency to invalidate on instead of only reacting to transactions/
    // invoices actually changing).
    const todayKey = localDateStr();
    const arBuckets = useMemo(
        () => computeAgingBuckets(transactions, 'income', invoices, receivableWriteOffs),
        [transactions, invoices, receivableWriteOffs, todayKey]
    );
    const apBuckets = useMemo(() => computeAgingBuckets(transactions, 'expense'), [transactions]);

    const buckets = activeTab === 'ar' ? arBuckets : apBuckets;
    const totalOutstanding = buckets.reduce((s, b) => s + b.total, 0);
    const hasAny = buckets.some(b => b.transactions.length > 0);

    // If this transaction is linked to an invoice (via reference =
    // invoiceNumber), mark the invoice paid too — otherwise this button
    // would silently desync the two: the transaction shows paid here while
    // the Invoices screen keeps showing it as outstanding forever.
    const markPaid = (tx: Transaction) => {
        const linkedInvoice = tx.reference ? invoices.find(i => i.invoiceNumber === tx.reference) : undefined;
        if (linkedInvoice) {
            markInvoiceStatus(linkedInvoice.id, 'paid');
        } else {
            updateTransaction(tx.id, { status: 'paid' });
        }
    };

    return (
        <View style={styles.container}>
            {/* AR / AP Toggle */}
            <View style={styles.tabRow}>
                <TouchableOpacity
                    style={[styles.tab, activeTab === 'ar' && styles.tabActive]}
                    onPress={() => setActiveTab('ar')}
                >
                    <Text style={[styles.tabText, activeTab === 'ar' && styles.tabTextActive]}>
                        Accounts Receivable (AR)
                    </Text>
                </TouchableOpacity>
                <TouchableOpacity
                    style={[styles.tab, activeTab === 'ap' && styles.tabActive]}
                    onPress={() => setActiveTab('ap')}
                >
                    <Text style={[styles.tabText, activeTab === 'ap' && styles.tabTextActive]}>
                        Accounts Payable (AP)
                    </Text>
                </TouchableOpacity>
            </View>

            {activeTab === 'ar' && <ReceivablesReport />}

            {/* Summary */}
            <View style={styles.summaryCard}>
                <Text style={styles.summaryTitle}>
                    {activeTab === 'ar' ? 'Total Outstanding Receivables' : 'Total Outstanding Payables'}
                </Text>
                <Text style={[styles.summaryAmount, { color: activeTab === 'ar' ? Colors.income : Colors.expense }]}>
                    {currency}{totalOutstanding.toLocaleString()}
                </Text>
                <Text style={styles.summaryHint}>
                    {activeTab === 'ar'
                        ? 'Income invoices with pending/overdue status'
                        : 'Expense invoices with pending/overdue status'}
                </Text>
            </View>

            {!hasAny && (
                <View style={styles.emptyCard}>
                    <Text style={styles.emptyTitle}>All Clear</Text>
                    <Text style={styles.emptyText}>
                        No outstanding {activeTab === 'ar' ? 'receivables' : 'payables'}.{'\n'}
                        Set a transaction status to "Pending" or "Overdue" with a due date to track it here.
                    </Text>
                </View>
            )}

            {/* Aging Buckets */}
            {buckets.map((bucket, i) => {
                if (bucket.transactions.length === 0) return null;
                const bucketColor = i === 0 ? Colors.income : i === 1 ? Colors.warning : Colors.expense;
                return (
                    <View key={bucket.label} style={[styles.bucketCard, { borderLeftColor: bucketColor }]}>
                        <View style={styles.bucketHeader}>
                            <Text style={[styles.bucketLabel, { color: bucketColor }]}>{bucket.label}</Text>
                            <Text style={[styles.bucketTotal, { color: bucketColor }]}>
                                {currency}{bucket.total.toLocaleString()}
                            </Text>
                        </View>

                        {bucket.transactions.map((tx: Transaction) => {
                            const provision = activeTab === 'ar' ? activeProvisionByTxId.get(tx.id) : undefined;
                            const arActionable = activeTab === 'ar' && !tx.id.startsWith('unlinked-invoice-');
                            // isOverdueTransaction, not tx.status directly --
                            // nothing ever writes status: 'overdue' onto a
                            // real transaction, so a row could sit in this
                            // report's own "60+ Days" bucket (derived from
                            // dueDate, so that part was always correct) while
                            // still showing a "pending"/warning-colored
                            // status badge right next to it.
                            const displayStatus = isOverdueTransaction(tx) ? 'overdue' : (tx.status ?? 'pending');
                            return (
                            <View key={tx.id} style={styles.txRow}>
                                <View style={styles.txInfo}>
                                    <Text style={styles.txDesc} numberOfLines={1}>{tx.description}</Text>
                                    <View style={styles.txMeta}>
                                        {tx.vendorCustomer ? <Text style={styles.metaText}>{tx.vendorCustomer}</Text> : null}
                                        {tx.dueDate ? <Text style={styles.metaText}>Due: {tx.dueDate}</Text> : null}
                                        {tx.reference ? <Text style={styles.metaText}>#{tx.reference}</Text> : null}
                                        <View style={[styles.statusDot, { backgroundColor: displayStatus === 'overdue' ? Colors.expense : Colors.warning }]} />
                                        <Text style={[styles.statusText, { color: displayStatus === 'overdue' ? Colors.expense : Colors.warning }]}>
                                            {displayStatus}
                                        </Text>
                                        {provision ? (
                                            <Text style={[styles.statusText, { color: Colors.expense }]}>· Doubtful</Text>
                                        ) : null}
                                    </View>
                                </View>
                                <View style={styles.txRight}>
                                    <Text style={[styles.txAmount, { color: activeTab === 'ar' ? Colors.income : Colors.expense }]}>
                                        {currency}{(tx.amount ?? 0).toLocaleString()}
                                    </Text>
                                    <TouchableOpacity style={styles.markPaidBtn} onPress={() => markPaid(tx)}>
                                        <Text style={styles.markPaidText}>Mark Paid</Text>
                                    </TouchableOpacity>
                                    {provision ? (
                                        <TouchableOpacity style={styles.doubtfulBtn} onPress={() => reverseBadDebtProvision(provision.id)}>
                                            <Text style={styles.doubtfulBtnText}>Reverse Doubtful</Text>
                                        </TouchableOpacity>
                                    ) : arActionable ? (
                                        <TouchableOpacity style={styles.doubtfulBtn} onPress={() => openAction('doubtful', tx)}>
                                            <Text style={styles.doubtfulBtnText}>Mark Doubtful</Text>
                                        </TouchableOpacity>
                                    ) : null}
                                    {arActionable && (
                                        <TouchableOpacity style={styles.writeOffBtn} onPress={() => openAction('writeoff', tx)}>
                                            <Text style={styles.writeOffBtnText}>Write Off</Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            </View>
                            );
                        })}
                    </View>
                );
            })}

            {/* Aging Summary Bar */}
            {hasAny && (
                <View style={styles.summaryBar}>
                    <Text style={styles.summaryBarTitle}>Aging Breakdown</Text>
                    <BarList
                        items={buckets.map((b, i) => {
                            const pct = totalOutstanding > 0 ? (b.total / totalOutstanding) * 100 : 0;
                            // Aging severity is a fixed, reserved status scale
                            // (current -> overdue), not a rank -- each bucket
                            // keeps its own status color rather than the
                            // sequential rank ramp.
                            const barColor = i === 0 ? Colors.income : i === 1 ? Colors.warning : Colors.expense;
                            return { label: b.label, value: pct, displayValue: `${pct.toFixed(0)}%`, color: barColor };
                        })}
                        maxValue={100}
                    />
                </View>
            )}

            <ReceivableActionModal
                visible={!!actionModal}
                mode={actionModal?.mode ?? 'doubtful'}
                tx={actionModal?.tx ?? null}
                currency={currency}
                onClose={() => setActionModal(null)}
                onConfirmDoubtful={(amount, note) => {
                    if (!actionModal) return;
                    addBadDebtProvision(actionModal.tx.id, amount, localDateStr(), actionModal.tx.vendorCustomer, note || actionModal.tx.description);
                }}
                onConfirmWriteOff={(note) => {
                    if (!actionModal) return;
                    writeOffReceivable(actionModal.tx.id, actionModal.tx.amount ?? 0, localDateStr(), actionModal.tx.vendorCustomer, note || actionModal.tx.description);
                }}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    tabRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
    tab: { flex: 1, paddingVertical: 10, alignItems: 'center', backgroundColor: Colors.surface, borderRadius: 8, borderWidth: 1, borderColor: Colors.border },
    tabActive: { backgroundColor: Colors.primary, borderColor: Colors.primary },
    tabText: { color: Colors.textMuted, fontSize: 12, fontWeight: '500', textAlign: 'center' },
    tabTextActive: { color: Colors.textPrimary, fontWeight: 'bold' },
    summaryCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 16, marginBottom: 12, alignItems: 'center', borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    summaryTitle: { fontSize: 13, color: Colors.textMuted, marginBottom: 6 },
    summaryAmount: { fontSize: 28, fontWeight: 'bold', marginBottom: 4 },
    summaryHint: { fontSize: 11, color: Colors.textMuted, textAlign: 'center' },
    emptyCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 24, alignItems: 'center', marginBottom: 12, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    emptyTitle: { fontSize: 16, fontWeight: 'bold', color: Colors.income, marginBottom: 8 },
    emptyText: { fontSize: 13, color: Colors.textMuted, textAlign: 'center', lineHeight: 20 },
    bucketCard: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 14, marginBottom: 12, borderLeftWidth: 4, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    bucketHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
    bucketLabel: { fontSize: 13, fontWeight: 'bold' },
    bucketTotal: { fontSize: 15, fontWeight: 'bold' },
    txRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 8, borderTopWidth: 1, borderTopColor: Colors.border },
    txInfo: { flex: 1, marginRight: 8 },
    txDesc: { fontSize: 13, color: Colors.textPrimary, fontWeight: '500', marginBottom: 4 },
    txMeta: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
    metaText: { fontSize: 11, color: Colors.textMuted },
    statusDot: { width: 6, height: 6, borderRadius: 3 },
    statusText: { fontSize: 11, fontWeight: '600' },
    txRight: { alignItems: 'flex-end', gap: 6 },
    txAmount: { fontSize: 14, fontWeight: 'bold' },
    markPaidBtn: { paddingHorizontal: 8, paddingVertical: 3, backgroundColor: 'rgba(16,185,129,0.15)', borderRadius: 6 },
    markPaidText: { fontSize: 11, color: Colors.income, fontWeight: '600' },
    doubtfulBtn: { paddingHorizontal: 8, paddingVertical: 3, backgroundColor: 'rgba(239,68,68,0.12)', borderRadius: 6 },
    doubtfulBtnText: { fontSize: 11, color: Colors.expense, fontWeight: '600' },
    writeOffBtn: { paddingHorizontal: 8, paddingVertical: 3, backgroundColor: Colors.surfaceVariant, borderRadius: 6, borderWidth: 1, borderColor: Colors.border },
    writeOffBtnText: { fontSize: 11, color: Colors.textSecondary, fontWeight: '600' },
    summaryBar: { backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
    summaryBarTitle: { fontSize: 14, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 12 },
});
