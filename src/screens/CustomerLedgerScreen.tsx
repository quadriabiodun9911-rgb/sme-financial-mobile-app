import React, { useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, StyleSheet, Linking } from 'react-native';
import { useApp } from '../contexts/OptimizedContexts';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon from '../components/ui/Icon';
import { computeCustomerLedger, CustomerLedgerEntry } from '../utils/customerLedger';
import { localDateStr } from '../utils/localDate';

function SummaryCard({ label, value, color }: { label: string; value: string; color: string }) {
    return (
        <View style={s.summaryCard}>
            <Text style={s.summaryLabel}>{label}</Text>
            <Text style={[s.summaryValue, { color }]}>{value}</Text>
        </View>
    );
}

function CustomerCard({ entry, currency, expanded, onToggle }: {
    entry: CustomerLedgerEntry;
    currency: string;
    expanded: boolean;
    onToggle: () => void;
}) {
    const hasOverdue = entry.overdueTotal > 0;
    return (
        <View style={[s.card, hasOverdue && s.cardOverdue]}>
            <TouchableOpacity style={s.cardHeader} onPress={onToggle}>
                <View style={{ flex: 1 }}>
                    <Text style={s.customerName}>{entry.displayName}</Text>
                    <View style={s.metaRow}>
                        {hasOverdue ? (
                            <Text style={s.overdueText}>
                                {currency}{entry.overdueTotal.toLocaleString()} overdue
                                {entry.oldestDaysOutstanding > 0 ? ` · ${entry.oldestDaysOutstanding}d` : ''}
                            </Text>
                        ) : (
                            <Text style={s.currentText}>Not yet due</Text>
                        )}
                        <Text style={s.itemCount}>· {entry.items.length} item{entry.items.length === 1 ? '' : 's'}</Text>
                    </View>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                    <Text style={s.owedAmount}>{currency}{entry.totalOwed.toLocaleString()}</Text>
                    <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={Colors.textMuted} />
                </View>
            </TouchableOpacity>

            {entry.phone && (
                <TouchableOpacity style={s.callBtn} onPress={() => Linking.openURL('tel:' + entry.phone)}>
                    <Icon name="phone" size={11} color="#fff" />
                    <Text style={s.callBtnText}>Call</Text>
                </TouchableOpacity>
            )}

            {expanded && (
                <View style={s.itemList}>
                    {entry.items
                        .slice()
                        .sort((a, b) => (b.isOverdue ? 1 : 0) - (a.isOverdue ? 1 : 0) || b.amount - a.amount)
                        .map(item => (
                            <View key={item.id} style={s.itemRow}>
                                <View style={{ flex: 1 }}>
                                    <Text style={s.itemLabel} numberOfLines={1}>{item.label}</Text>
                                    <Text style={s.itemMeta}>
                                        {item.source === 'invoice' ? 'Invoice' : 'Sale on credit'} · since {item.sinceDate}
                                        {item.dueDate ? ` · due ${item.dueDate}` : ''}
                                    </Text>
                                </View>
                                <View style={{ alignItems: 'flex-end' }}>
                                    <Text style={s.itemAmount}>{currency}{item.amount.toLocaleString()}</Text>
                                    {item.isOverdue && <Text style={s.itemOverdueTag}>{item.daysOverdue}d overdue</Text>}
                                </View>
                            </View>
                        ))}
                </View>
            )}
        </View>
    );
}

export default function CustomerLedgerScreen() {
    const { transactions, invoices, settings, navigate, canViewFinancials } = useApp();
    const { currency } = settings;
    const [expandedKey, setExpandedKey] = useState<string | null>(null);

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
                    <Text style={s.backLink}>← Invoices</Text>
                </TouchableOpacity>

                <View style={s.titleRow}>
                    <Icon name="users" size={22} color={Colors.textPrimary} />
                    <Text style={s.title}>Customer Ledger</Text>
                </View>
                <Text style={s.subtitle}>
                    Everyone who owes you money right now — unpaid invoices and credit sales logged without one, in one place.
                </Text>

                {canViewFinancials && (
                    <View style={s.summaryRow}>
                        <SummaryCard label="Owed to you" value={`${currency}${ledger.totalOutstanding.toLocaleString()}`} color={Colors.primary} />
                        <SummaryCard label="Overdue" value={`${currency}${ledger.totalOverdue.toLocaleString()}`} color={Colors.expense} />
                        <SummaryCard label="Customers" value={String(ledger.customerCount)} color={Colors.textPrimary} />
                    </View>
                )}

                {ledger.entries.length === 0 && (
                    <View style={s.emptyCard}>
                        <Text style={s.emptyTitle}>All clear</Text>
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
});
