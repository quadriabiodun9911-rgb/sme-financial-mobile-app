import React, { useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import { Radius, Spacing, Shadow } from '../theme/tokens';
import Icon from '../components/ui/Icon';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import { confirmAction, showAlert } from '../utils/webAlert';
import { auditDataIntegrity, ENTITY_LABELS, IntegrityIssue, IntegrityEntityType } from '../utils/dataIntegrity';
import { canDeleteRecords } from '../utils/rolePermissions';
import { auditEvents } from '../utils/auditLog';
import { t } from '../utils/i18n';

export default function DataIntegrityScreen() {
    const {
        transactions, invoices, bills, assets, inventory, goals, loans, budgets, accounts, journalEntries, staff,
        deleteTransaction, deleteInvoice, deleteBill, deleteAsset, deleteInventoryItem, deleteGoal, deleteLoan, deleteBudget,
        deleteLedgerAccount, deleteJournalEntry, deleteStaff,
        userRole, isDemoMode, language,
    } = useApp() as ReturnType<typeof useApp>;
    // 'viewer'/'external_accountant' can open Data Integrity
    // (rolePermissions.ts) but are documented as never writing anywhere --
    // removing a broken record is still a real, permanent delete and had no
    // role check at all before this. Uses the same narrower canDeleteRecords
    // tier (excludes 'staff') that Transactions/Inventory/Bills/Invoices use
    // for their own delete actions, rather than the broader canWriteBusinessData.
    const canWrite = canDeleteRecords(userRole);

    const [version, setVersion] = useState(0); // bump to force re-audit after a delete

    const issues = useMemo(
        () => auditDataIntegrity({ transactions, invoices, bills, assets, inventory, goals, loans, budgets, accounts, journalEntries, staff }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [transactions, invoices, bills, assets, inventory, goals, loans, budgets, accounts, journalEntries, staff, version]
    );

    const deleters: Record<IntegrityEntityType, (id: string) => void> = {
        transactions: deleteTransaction,
        invoices: deleteInvoice,
        bills: deleteBill,
        assets: deleteAsset,
        inventory: deleteInventoryItem,
        goals: deleteGoal,
        loans: deleteLoan,
        budgets: deleteBudget,
        accounts: deleteLedgerAccount,
        journalEntries: deleteJournalEntry,
        staff: deleteStaff,
    };

    const grouped = useMemo(() => {
        const map = new Map<IntegrityEntityType, IntegrityIssue[]>();
        for (const issue of issues) {
            const list = map.get(issue.entityType) ?? [];
            list.push(issue);
            map.set(issue.entityType, list);
        }
        return map;
    }, [issues]);

    // Only the four entity types that already have an auditEvents.xDelete
    // convenience function (same ones Transactions/Invoices/Bills/Inventory
    // call from their own delete actions) get logged here -- goals/loans/
    // budgets/accounts/journal-entries deleted from this screen stay
    // unaudited for now, same as they are everywhere else in the app.
    const logDelete = (issue: IntegrityIssue) => {
        if (isDemoMode) return;
        switch (issue.entityType) {
            case 'transactions': auditEvents.transactionDelete(issue.id); break;
            case 'invoices': auditEvents.invoiceDelete(issue.id); break;
            case 'bills': auditEvents.billDelete(issue.id, issue.label); break;
            case 'inventory': auditEvents.inventoryDelete(issue.id, issue.label); break;
        }
    };

    const deleteOne = (issue: IntegrityIssue) => {
        confirmAction(
            t(language, 'removeThisRecordTitle'),
            `"${issue.label}" can't be read after a PIN reset broke its encryption key. This can't be repaired — you'll need to re-enter it if you still have the original numbers.`,
            t(language, 'removeBtn'),
            () => { deleters[issue.entityType](issue.id); logDelete(issue); setVersion(v => v + 1); },
        );
    };

    const deleteAll = () => {
        confirmAction(
            `${t(language, 'removeAllBrokenRecordsPrefix')} ${issues.length} ${t(language, 'brokenRecordsQuestionSuffix')}`,
            'None of these can be repaired — their encryption key was lost in a past PIN reset. This removes them from your account; re-enter any you still have records of.',
            `${t(language, 'removeAllBrokenRecordsPrefix')} ${issues.length}`,
            () => {
                for (const issue of issues) { deleters[issue.entityType](issue.id); logDelete(issue); }
                setVersion(v => v + 1);
                showAlert(t(language, 'cleanedUpTitle'), t(language, 'unreadableRecordsRemovedMsg'));
            },
        );
    };

    return (
        <SafeAreaView style={styles.safe}>
            <Header />
            <ScrollView style={styles.scroll} contentContainerStyle={styles.pad}>
                <Text style={styles.title}>{t(language, 'dataIntegrityCheckLabel')}</Text>
                <Text style={styles.subtitle}>
                    A password reset can leave a small number of records permanently unreadable if it happened before
                    this device's encryption key was fixed. This page finds them so you can clean them up — future
                    resets can no longer cause this.
                </Text>

                {issues.length === 0 ? (
                    <View style={styles.emptyCard}>
                        <Icon name="check-circle" size={28} color={Colors.income} />
                        <Text style={styles.emptyTitle}>{t(language, 'nothingBrokenTitle')}</Text>
                        <Text style={styles.emptyText}>Every record in your account decrypts cleanly on this device.</Text>
                    </View>
                ) : (
                    <>
                        <View style={styles.summaryCard}>
                            <Text style={styles.summaryTitle}>
                                {issues.length} {issues.length === 1 ? t(language, 'recordCantBeReadSuffix') : t(language, 'recordsCantBeReadSuffix')}
                            </Text>
                            <Text style={styles.summaryText}>
                                These were encrypted before your last PIN reset and can't be decrypted with this
                                device's current key. The underlying data isn't retrievable — removing them clears
                                the blank/zero entries you'd otherwise see across the app.
                            </Text>
                            {canWrite && (
                                <TouchableOpacity style={styles.deleteAllBtn} onPress={deleteAll}>
                                    <Icon name="trash-2" size={15} color="#fff" />
                                    <Text style={styles.deleteAllBtnText}>{t(language, 'removeAllBrokenRecordsPrefix')} {issues.length}</Text>
                                </TouchableOpacity>
                            )}
                        </View>

                        {[...grouped.entries()].map(([entityType, list]) => (
                            <View key={entityType} style={styles.group}>
                                <Text style={styles.groupTitle}>{ENTITY_LABELS[entityType]} ({list.length})</Text>
                                {list.map(issue => (
                                    <View key={`${issue.entityType}-${issue.id}`} style={styles.row}>
                                        <View style={{ flex: 1 }}>
                                            <Text style={styles.rowLabel} numberOfLines={1}>{issue.label}</Text>
                                            <Text style={styles.rowFields}>
                                                {t(language, 'unreadableLabel')} {issue.brokenFields.join(', ')}
                                            </Text>
                                        </View>
                                        {canWrite && (
                                            <TouchableOpacity style={styles.rowDeleteBtn} onPress={() => deleteOne(issue)}>
                                                <Icon name="trash-2" size={14} color={Colors.expense} />
                                            </TouchableOpacity>
                                        )}
                                    </View>
                                ))}
                            </View>
                        ))}
                    </>
                )}
            </ScrollView>
            <FooterNav />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.bg },
    scroll: { flex: 1 },
    pad: { padding: Spacing.lg, paddingBottom: 100, width: '100%', maxWidth: 560, alignSelf: 'center' },
    title: { fontSize: 20, fontWeight: 'bold', color: Colors.textPrimary, marginBottom: 6 },
    subtitle: { fontSize: 13, color: Colors.textMuted, lineHeight: 19, marginBottom: Spacing.lg },
    emptyCard: {
        alignItems: 'center', backgroundColor: Colors.surface, borderRadius: Radius.lg,
        padding: Spacing.xl, gap: 8, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm,
    },
    emptyTitle: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary },
    emptyText: { fontSize: 13, color: Colors.textMuted, textAlign: 'center' },
    summaryCard: {
        backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: Spacing.lg,
        marginBottom: Spacing.lg, borderWidth: 1, borderColor: Colors.expense + '33', ...Shadow.sm,
    },
    summaryTitle: { fontSize: 16, fontWeight: '700', color: Colors.textPrimary, marginBottom: 6 },
    summaryText: { fontSize: 13, color: Colors.textMuted, lineHeight: 19, marginBottom: Spacing.md },
    deleteAllBtn: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
        backgroundColor: Colors.expense, borderRadius: Radius.md, paddingVertical: 12,
    },
    deleteAllBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
    group: { marginBottom: Spacing.lg },
    groupTitle: { fontSize: 13, fontWeight: '700', color: Colors.textMuted, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.4 },
    row: {
        flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.surface,
        borderRadius: Radius.md, padding: Spacing.md, marginBottom: 8, gap: 10,
        borderWidth: 1, borderColor: Colors.border, ...Shadow.sm,
    },
    rowLabel: { fontSize: 14, color: Colors.textPrimary, fontWeight: '600' },
    rowFields: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    rowDeleteBtn: {
        width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
        backgroundColor: Colors.expense + '15',
    },
});
