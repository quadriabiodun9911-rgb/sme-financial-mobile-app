import React, { useState, useMemo, useEffect } from 'react';
import {
    ScrollView, View, Text, TouchableOpacity,
    StyleSheet, TextInput, Modal, Platform, useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import Header from '../components/Header';
import FooterNav from '../components/FooterNav';
import Icon from '../components/ui/Icon';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import { Transaction } from '../types';
import { autoDetectColumns, parseCSVWithMapping, parseCSVRow, extractVendorCustomer, ColumnMapping } from '../utils/flexibleBankStatementParser';
import { isDuplicateTransaction } from '../utils/transactionDedup';
import { showAlert, confirmAction } from '../utils/webAlert';
import { classifyByDescription, loadLearnedRules } from '../utils/transactionCategorization';
import { findMatchingProfile, saveBankProfile, updateProfileLastUsed } from '../utils/bankProfileManager';
import { localDateStr } from '../utils/localDate';
import { canWriteBusinessData } from '../utils/rolePermissions';
import { t } from '../utils/i18n';

// Bank transaction as imported from a statement or manual entry
interface BankTx {
    id: string;
    date: string;
    description: string;
    amount: number;
    type: 'credit' | 'debit';
}

type Tab = 'import' | 'matched' | 'unmatched';

// Normalize date strings to YYYY-MM-DD so new Date() is reliable.
// Nigerian bank CSVs often use DD/MM/YYYY or DD-MM-YYYY or DD MMM YYYY.
function normalizeDate(raw: string): string {
    const s = raw.trim();
    // Already ISO: YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    // DD/MM/YYYY or DD-MM-YYYY
    const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    // MM/DD/YYYY (US format — only if day > 12 can we distinguish; default DD/MM above)
    // DD MMM YYYY e.g. "20 Jan 2024"
    const dMonthY = s.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
    if (dMonthY) {
        const months: Record<string, string> = { jan:'01', feb:'02', mar:'03', apr:'04', may:'05', jun:'06', jul:'07', aug:'08', sep:'09', oct:'10', nov:'11', dec:'12' };
        const m = months[dMonthY[2].toLowerCase()];
        if (m) return `${dMonthY[3]}-${m}-${dMonthY[1].padStart(2, '0')}`;
    }
    return s; // fallback — let Date() try
}

// Match: bank tx to app tx if amount within 2% AND date within 5 days
function matchTransactions(bankTxs: BankTx[], appTxs: Transaction[]) {
    const matched: { bank: BankTx; app: Transaction }[] = [];
    const unmatchedBank: BankTx[] = [];
    const usedAppIds = new Set<string>();

    for (const b of bankTxs) {
        const bDate = new Date(normalizeDate(b.date)).getTime();
        const bAmt = b.amount;
        const bType = b.type === 'credit' ? 'income' : 'expense';

        const candidate = appTxs.find(a => {
            if (usedAppIds.has(a.id)) return false;
            if (a.type !== bType) return false;
            const diff = Math.abs((a.amount ?? 0) - bAmt) / Math.max(bAmt, 1);
            if (diff > 0.02) return false;
            const daysDiff = Math.abs(new Date(a.date).getTime() - bDate) / 86400000;
            return daysDiff <= 5;
        });

        if (candidate) {
            matched.push({ bank: b, app: candidate });
            usedAppIds.add(candidate.id);
        } else {
            unmatchedBank.push(b);
        }
    }

    // "App Only" is meant to answer "what's in my books that this
    // statement doesn't show" -- but without scoping to the period the
    // statement actually covers, it flagged every real transaction outside
    // that window too (the overwhelming majority whenever the imported
    // statement is narrower than the app's full history, which is the
    // normal case). Bounding it to the bank data's own date range -- with
    // the same ±5-day tolerance the match loop above already allows --
    // keeps this to genuine gaps: app transactions that should have shown
    // up in this statement's period but didn't.
    // Dropping unparseable rows before Math.min/max, not after -- a single
    // bad date (normalizeDate's own fallback just hands the raw string to
    // Date(), which can come back NaN) would otherwise poison the whole
    // range: NaN propagates through Math.min/max, and every aDate >=
    // minDate comparison below is then false, silently hiding every real
    // "in app, not in bank" gap for this import instead of just the one
    // malformed row.
    const bankDates = bankTxs.map(b => new Date(normalizeDate(b.date)).getTime()).filter(d => !isNaN(d));
    const unmatchedApp = bankDates.length === 0 ? [] : appTxs.filter(a => {
        if (usedAppIds.has(a.id)) return false;
        const aDate = new Date(a.date).getTime();
        const minDate = Math.min(...bankDates) - 5 * 86400000;
        const maxDate = Math.max(...bankDates) + 5 * 86400000;
        return aDate >= minDate && aDate <= maxDate;
    });
    return { matched, unmatchedBank, unmatchedApp };
}

const SAMPLE_CSV = `date,description,amount,type
2024-01-15,CUSTOMER PAYMENT - ACME CORP,150000,credit
2024-01-16,SUPPLIER PAYMENT - QUICK GOODS,45000,debit
2024-01-18,BANK CHARGES,1500,debit
2024-01-20,TRANSFER FROM CLIENT,75000,credit`;

// One chip per CSV column, used by the manual column-mapping modal below --
// shown only when auto-detection can't recognize a statement's headers.
function ColumnPicker({ label, required, headers, sample, selected, onSelect, language }: {
    label: string;
    required?: boolean;
    headers: string[];
    sample: string[];
    selected: number | undefined;
    onSelect: (index: number) => void;
    language: Parameters<typeof t>[0];
}) {
    return (
        <View style={{ marginTop: 14 }}>
            <Text style={styles.fieldLabel}>{label}{required ? ' *' : ' (optional)'}</Text>
            <View style={styles.chipWrap}>
                {headers.map((h, i) => (
                    <TouchableOpacity
                        key={i}
                        style={[styles.chip, selected === i && styles.chipActive]}
                        onPress={() => onSelect(i)}
                        activeOpacity={0.75}
                    >
                        <Text style={[styles.chipText, selected === i && styles.chipTextActive]} numberOfLines={1}>
                            {h || `${t(language, 'columnLabel')} ${i + 1}`}{sample[i] ? ` · ${sample[i]}` : ''}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>
        </View>
    );
}

export default function ReconciliationScreen() {
    const { transactions, addTransaction, settings, updateSettings, setCurrentScreen, userRole, language } = useApp() as ReturnType<typeof useApp>;
    // external_accountant is allowed onto this screen to see reconciliation
    // status (canViewFinancials), but is documented as read-only everywhere
    // (canWriteBusinessData excludes it) -- same pattern GeneralLedgerScreen
    // already uses for its own write action.
    const canWrite = canWriteBusinessData(userRole);

    useEffect(() => { loadLearnedRules(); }, []);

    // Modal renders via a portal on web, outside App.tsx's width constraint --
    // see FooterNav.tsx for the reference fix. presentationStyle="pageSheet"
    // has no effect on web, so this still needs the constraint applied.
    const { width: windowWidth } = useWindowDimensions();
    const constrainModalWidth = Platform.OS === 'web' && windowWidth >= 720;

    const [tab, setTab] = useState<Tab>('import');
    const [bankTxs, setBankTxs] = useState<BankTx[]>([]);
    const [csvText, setCsvText] = useState('');
    const [manualForm, setManualForm] = useState({ date: localDateStr(), description: '', amount: '', type: 'credit' as 'credit' | 'debit' });
    const [addManualModal, setAddManualModal] = useState(false);

    // Manual column-mapping -- opens only when a pasted statement's headers
    // don't match any saved bank profile and autoDetectColumns can't guess them.
    const [manualMapModal, setManualMapModal] = useState(false);
    const [pendingCsvText, setPendingCsvText] = useState('');
    const [pendingHeaders, setPendingHeaders] = useState<string[]>([]);
    const [pendingSample, setPendingSample] = useState<string[]>([]);
    const [manualMapping, setManualMapping] = useState<Partial<ColumnMapping>>({});
    const [manualAmountMode, setManualAmountMode] = useState<'single' | 'creditDebit'>('single');
    const [manualBankName, setManualBankName] = useState('');

    const sym = settings.currency || '₦';
    const fmt = (n: number) => `${sym}${(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

    const { matched, unmatchedBank, unmatchedApp } = useMemo(() => {
        if (bankTxs.length === 0) return { matched: [], unmatchedBank: [], unmatchedApp: [] };
        return matchTransactions(bankTxs, transactions);
    }, [bankTxs, transactions]);

    // Shared completion path for all three ways a mapping can be obtained
    // (a saved bank profile, auto-detection, or the manual-mapping modal) so
    // the dedupe/state-update/success-alert logic exists in exactly one place.
    const finishImport = (mapping: ColumnMapping, sourceCsvText: string) => {
        if (!canWrite) {
            showAlert(t(language, 'readOnlyAccessTitle'), 'Importing or reconciling bank transactions is not available for this role.');
            return;
        }
        const result = parseCSVWithMapping(sourceCsvText, mapping);
        const parsed: BankTx[] = result.transactions.map((tx, i) => ({
            id: `bank-${Date.now()}-${i}`,
            date: normalizeDate(tx.date),
            description: tx.description || 'Bank Transaction',
            amount: tx.amount,
            type: tx.type === 'income' ? 'credit' : 'debit',
        }));

        if (parsed.length === 0) { showAlert(t(language, 'noValidRowsFoundTitle')); return; }

        // How many pasted rows already match a recorded app transaction.
        // We do NOT drop these — reconciliation needs them to show as "Matched" —
        // but we tell the user so overlap with the Dashboard import is visible.
        const alreadyRecorded = parsed.filter(p =>
            isDuplicateTransaction(
                { date: p.date, description: p.description, amount: p.amount, type: p.type === 'credit' ? 'income' : 'expense' },
                transactions as any
            )
        ).length;

        let addedCount = 0;
        let fullBankTxs: BankTx[] = [];
        setBankTxs(prev => {
            const existingIds = new Set(prev.map(b => `${b.date}-${b.amount}-${b.description}`));
            const newOnes = parsed.filter(p => !existingIds.has(`${p.date}-${p.amount}-${p.description}`));
            addedCount = newOnes.length;
            fullBankTxs = [...prev, ...newOnes];
            return fullBankTxs;
        });
        setCsvText('');
        setTab('matched');

        // Records that a reconciliation actually happened -- the data-quality
        // confidence tier (dataQuality.ts) and the lender-facing exports can
        // then show a real "last reconciled" fact instead of having no
        // reconciliation signal at all. A fresh match against the FINAL
        // combined bank-tx list (not the stale pre-update one) so the
        // persisted percentage reflects what the owner is about to see on
        // the Matched/Unmatched tabs.
        const { matched: m, unmatchedBank: ub } = matchTransactions(fullBankTxs, transactions);
        const matchedPct = (m.length + ub.length) > 0 ? Math.round((m.length / (m.length + ub.length)) * 100) : 0;
        updateSettings({ lastReconciledAt: localDateStr(), lastReconciliationMatchedPct: matchedPct });
        const recordedNote = alreadyRecorded > 0
            ? `\n\n${alreadyRecorded} of these are already in your recorded transactions and will appear under "Matched".`
            : '';
        showAlert(t(language, 'importedTitle'), `${parsed.length} rows parsed, ${addedCount} new bank transactions added.${recordedNote}`);
    };

    const parseCSV = async () => {
        if (!canWrite) {
            showAlert(t(language, 'readOnlyAccessTitle'), 'Importing or reconciling bank transactions is not available for this role.');
            return;
        }
        if (!csvText.trim()) { showAlert(t(language, 'pasteYourCsvFirstTitle')); return; }
        try {
            const rows = csvText.trim().split('\n').filter(l => l.trim());
            if (rows.length < 2) {
                showAlert(t(language, 'csvErrorTitle'), 'Need a header row and at least one data row.');
                return;
            }

            const headers = parseCSVRow(rows[0]);

            // A previously-saved bank profile (see bankProfileManager.ts) wins
            // over auto-detection -- it's a mapping the user already confirmed
            // once for this exact header layout, so reusing it means repeat
            // imports from the same bank never need remapping.
            const savedProfile = await findMatchingProfile(headers);
            if (savedProfile) {
                updateProfileLastUsed(savedProfile.id);
                finishImport(savedProfile.columnMapping, csvText);
                return;
            }

            // Use the shared flexible parser so Reconciliation understands the same
            // bank formats as the Dashboard import (auto-detects columns, credit/debit
            // variants, multiple date formats, etc.)
            const mapping = autoDetectColumns(rows);
            if (mapping) {
                finishImport(mapping, csvText);
                return;
            }

            // Couldn't recognize the columns automatically -- ask the user to map
            // them by hand instead of just failing the import outright.
            setPendingCsvText(csvText);
            setPendingHeaders(headers);
            setPendingSample(parseCSVRow(rows[1]));
            setManualMapping({});
            setManualAmountMode('single');
            setManualBankName('');
            setManualMapModal(true);
        } catch {
            showAlert(t(language, 'parseErrorTitle'), 'Could not parse the CSV. Check format.');
        }
    };

    const confirmManualMapping = () => {
        if (manualMapping.dateColumn === undefined || manualMapping.descriptionColumn === undefined) {
            showAlert(t(language, 'missingColumnsTitle'), 'Pick a column for both Date and Description.');
            return;
        }
        if (manualAmountMode === 'single' && manualMapping.amountColumn === undefined) {
            showAlert(t(language, 'missingColumnTitle'), 'Pick a column for Amount.');
            return;
        }
        if (manualAmountMode === 'creditDebit' && (manualMapping.creditColumn === undefined || manualMapping.debitColumn === undefined)) {
            showAlert(t(language, 'missingColumnsTitle'), 'Pick a column for both Credit and Debit.');
            return;
        }

        const mapping: ColumnMapping = manualAmountMode === 'single'
            ? {
                dateColumn: manualMapping.dateColumn,
                descriptionColumn: manualMapping.descriptionColumn,
                amountColumn: manualMapping.amountColumn!,
                typeColumn: manualMapping.typeColumn,
            }
            : {
                dateColumn: manualMapping.dateColumn,
                descriptionColumn: manualMapping.descriptionColumn,
                amountColumn: -1, // unused by parseCSVWithMapping when credit/debit columns are set
                creditColumn: manualMapping.creditColumn,
                debitColumn: manualMapping.debitColumn,
            };

        // Remembering this mapping is optional -- only saved when the user
        // names the bank, since an unnamed profile would be useless to pick
        // out later from the saved-profiles list.
        if (manualBankName.trim()) {
            saveBankProfile(manualBankName.trim(), mapping, pendingHeaders).catch(() => {});
        }

        setManualMapModal(false);
        finishImport(mapping, pendingCsvText);
    };

    const addManualBankTx = () => {
        if (!canWrite) {
            showAlert(t(language, 'readOnlyAccessTitle'), 'Adding bank transactions is not available for this role.');
            return;
        }
        if (!manualForm.description.trim()) { showAlert(t(language, 'descriptionRequiredTitle')); return; }
        const amt = parseFloat(manualForm.amount);
        if (!amt || amt <= 0) { showAlert(t(language, 'validAmountRequiredTitle')); return; }
        const tx: BankTx = {
            id: `bank-manual-${Date.now()}`,
            date: manualForm.date,
            description: manualForm.description,
            amount: amt,
            type: manualForm.type,
        };
        setBankTxs(prev => [...prev, tx]);
        setManualForm({ date: localDateStr(), description: '', amount: '', type: 'credit' });
        setAddManualModal(false);
    };

    const importUnmatchedBankTx = (b: BankTx) => {
        if (!canWrite) return;
        const txType: 'income' | 'expense' = b.type === 'credit' ? 'income' : 'expense';

        // Shared duplicate guard — don't re-add a transaction that already exists
        // (e.g. the same statement was already imported via the Dashboard flow).
        if (isDuplicateTransaction({ date: b.date, description: b.description, amount: b.amount, type: txType }, transactions as any)) {
            showAlert(t(language, 'alreadyRecordedTitle'), `"${b.description}" (${fmt(b.amount)}) already exists in your transactions, so it was not added again.`);
            return;
        }

        confirmAction(t(language, 'importAsTransactionTitle'), `Add "${b.description}" (${fmt(b.amount)}) to your app transactions?`, t(language, 'importBtn'), () => {
            // Same keyword-based categorization the main Import screen uses
            // (see transactionCategorization.ts) -- this used to hardcode
            // every credit as 'Sales' and every debit as 'Operating Expense'
            // regardless of description, so the same real transaction could
            // land in a different category depending on which screen it was
            // imported from.
            const { category, subCategory } = classifyByDescription(b.description, txType, settings.industry);
            addTransaction({
                date: b.date,
                description: b.description,
                type: txType,
                category: subCategory,
                amount: b.amount,
                status: 'paid',
                // Same extraction flexibleBankStatementParser uses for its
                // own transactions -- without it, a payment imported here
                // could never auto-match an outstanding invoice (see
                // computeUnlinkedInvoicePayments) and was invisible to
                // Customer Concentration/Profitability and Supplier
                // Intelligence, which all key off vendorCustomer.
                vendorCustomer: extractVendorCustomer(b.description),
                // Same transactionCategory mapping and Internal Transfer ->
                // principalPortion special case as ImportTransactionsScreen's
                // importRows -- without these, the same statement row
                // imported here vs there was accounted differently (a
                // transfer to the owner's own savings account would
                // incorrectly hit P&L as a real expense).
                transactionCategory: category === 'cost'  ? 'cost'
                                   : category === 'asset' ? 'purchase'
                                   : category === 'income' ? 'sale'
                                   : txType === 'income'   ? 'sale'
                                   : 'expense',
                ...(subCategory === 'Internal Transfer' ? { principalPortion: b.amount } : {}),
            });
        }, false);
    };

    const clearBankData = () => {
        confirmAction(t(language, 'clearBankDataTitle'), 'Remove all imported bank transactions?', t(language, 'clearBtn'), () => setBankTxs([]));
    };

    return (
        <SafeAreaView style={styles.safe}>
            <Header />

            {/* Summary banner */}
            {bankTxs.length > 0 && (
                <View style={styles.banner}>
                    <View style={styles.bannerStat}>
                        <Text style={[styles.bannerValue, { color: Colors.income }]}>{matched.length}</Text>
                        <Text style={styles.bannerLabel}>{t(language, 'matchedLabel')}</Text>
                    </View>
                    <View style={styles.bannerStat}>
                        <Text style={[styles.bannerValue, { color: Colors.warning }]}>{unmatchedBank.length}</Text>
                        <Text style={styles.bannerLabel}>{t(language, 'bankOnlyLabel')}</Text>
                    </View>
                    <View style={styles.bannerStat}>
                        <Text style={[styles.bannerValue, { color: Colors.expense }]}>{unmatchedApp.length}</Text>
                        <Text style={styles.bannerLabel}>{t(language, 'appOnlyLabel')}</Text>
                    </View>
                    <TouchableOpacity onPress={clearBankData} style={styles.clearBtn} activeOpacity={0.7}>
                        <Text style={styles.clearBtnText}>{t(language, 'clearBtn')}</Text>
                    </TouchableOpacity>
                </View>
            )}

            {/* Tab bar */}
            <View style={styles.tabs}>
                {(['import', 'matched', 'unmatched'] as Tab[]).map(tb => (
                    <TouchableOpacity key={tb} style={[styles.tab, tab === tb && styles.tabActive]} onPress={() => setTab(tb)} activeOpacity={0.75}>
                        <Text style={[styles.tabText, tab === tb && styles.tabTextActive]}>
                            {tb === 'import' ? t(language, 'importBtn') : tb === 'matched' ? `${t(language, 'matchedLabel')} (${matched.length})` : `${t(language, 'unmatchedLabel')} (${unmatchedBank.length + unmatchedApp.length})`}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>

            <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">

                {/* ── Import Tab ──────────────────────────────────────────── */}
                {tab === 'import' && (
                    <>
                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>{t(language, 'pasteBankStatementCsvTitle')}</Text>
                            <Text style={styles.cardSubtitle}>Export from your bank and paste here. Columns are auto-detected — works with most bank formats (date, description/narration, amount or separate credit/debit columns).</Text>
                            <TextInput
                                style={styles.csvInput}
                                value={csvText}
                                onChangeText={setCsvText}
                                placeholder={SAMPLE_CSV}
                                placeholderTextColor={Colors.textMuted}
                                multiline
                                numberOfLines={6}
                            />
                            <TouchableOpacity style={styles.primaryBtn} onPress={parseCSV} activeOpacity={0.8}>
                                <Text style={styles.primaryBtnText}>{t(language, 'parseAndImportCsvBtn')}</Text>
                            </TouchableOpacity>
                        </View>

                        <View style={styles.dividerRow}>
                            <View style={styles.dividerLine} />
                            <Text style={styles.dividerText}>{t(language, 'orWord')}</Text>
                            <View style={styles.dividerLine} />
                        </View>

                        <TouchableOpacity style={styles.secondaryBtn} onPress={() => setAddManualModal(true)} activeOpacity={0.8}>
                            <Text style={styles.secondaryBtnText}>+ {t(language, 'addBankTransactionManuallyBtn')}</Text>
                        </TouchableOpacity>

                        {bankTxs.length > 0 && (
                            <View style={[styles.card, { marginTop: 16 }]}>
                                <Text style={styles.cardTitle}>{bankTxs.length} {t(language, 'bankTransactionsLoadedSuffix')}</Text>
                                {bankTxs.slice(0, 5).map(b => {
                                    const recorded = isDuplicateTransaction(
                                        { date: b.date, description: b.description, amount: b.amount, type: b.type === 'credit' ? 'income' : 'expense' },
                                        transactions as any
                                    );
                                    return (
                                        <View key={b.id} style={styles.miniRow}>
                                            <Text style={styles.miniDate}>{b.date}</Text>
                                            <Text style={styles.miniDesc} numberOfLines={1}>
                                                {b.description}{recorded ? ' ✓' : ''}
                                            </Text>
                                            {recorded && <Text style={styles.recordedTag}>{t(language, 'recordedTagLabel')}</Text>}
                                            <Text style={[styles.miniAmt, { color: b.type === 'credit' ? Colors.income : Colors.expense }]}>
                                                {b.type === 'credit' ? '+' : '-'}{fmt(b.amount)}
                                            </Text>
                                        </View>
                                    );
                                })}
                                {bankTxs.length > 5 && <Text style={styles.moreNote}>+{bankTxs.length - 5} {t(language, 'moreSwitchTabsSuffix')}</Text>}
                            </View>
                        )}
                    </>
                )}

                {/* ── Matched Tab ─────────────────────────────────────────── */}
                {tab === 'matched' && (
                    <>
                        {matched.length === 0 && (
                            <View style={styles.empty}>
                                <View style={styles.emptyIcon}>
                                    <Icon name="link" size={40} color={Colors.textMuted} />
                                </View>
                                <Text style={styles.emptyText}>{t(language, 'noMatchedTransactionsYetText')}</Text>
                                <Text style={styles.emptySubtext}>{t(language, 'matchedEmptyHint')}</Text>
                            </View>
                        )}
                        {matched.map(({ bank, app }) => (
                            <View key={bank.id} style={styles.matchCard}>
                                <View style={styles.matchSide}>
                                    <Text style={styles.matchLabel}>{t(language, 'bankUppercaseLabel')}</Text>
                                    <Text style={styles.matchDate}>{bank.date}</Text>
                                    <Text style={styles.matchDesc} numberOfLines={2}>{bank.description}</Text>
                                    <Text style={[styles.matchAmt, { color: bank.type === 'credit' ? Colors.income : Colors.expense }]}>
                                        {bank.type === 'credit' ? '+' : '-'}{fmt(bank.amount)}
                                    </Text>
                                </View>
                                <View style={styles.matchDivider}>
                                    <Icon name="link" size={16} color={Colors.income} />
                                </View>
                                <View style={styles.matchSide}>
                                    <Text style={styles.matchLabel}>{t(language, 'appUppercaseLabel')}</Text>
                                    <Text style={styles.matchDate}>{app.date}</Text>
                                    <Text style={styles.matchDesc} numberOfLines={2}>{app.description}</Text>
                                    <Text style={[styles.matchAmt, { color: app.type === 'income' ? Colors.income : Colors.expense }]}>
                                        {app.type === 'income' ? '+' : '-'}{fmt(app.amount)}
                                    </Text>
                                </View>
                            </View>
                        ))}
                    </>
                )}

                {/* ── Unmatched Tab ─────────────────────────────────────── */}
                {tab === 'unmatched' && (
                    <>
                        {unmatchedBank.length === 0 && unmatchedApp.length === 0 && (
                            <View style={styles.empty}>
                                <View style={styles.emptyIcon}>
                                    <Icon name="check-circle" size={40} color={Colors.income} />
                                </View>
                                <Text style={styles.emptyText}>{t(language, 'allTransactionsMatchedText')}</Text>
                                <Text style={styles.emptySubtext}>{t(language, 'booksReconciledText')}</Text>
                            </View>
                        )}

                        {unmatchedBank.length > 0 && (
                            <>
                                <Text style={styles.sectionTitle}>{t(language, 'inBankNotInAppLabel')} ({unmatchedBank.length})</Text>
                                {unmatchedBank.map(b => (
                                    <View key={b.id} style={styles.unmatchCard}>
                                        <View style={styles.unmatchInfo}>
                                            <Text style={styles.unmatchDate}>{b.date}</Text>
                                            <Text style={styles.unmatchDesc} numberOfLines={2}>{b.description}</Text>
                                            <Text style={[styles.unmatchAmt, { color: b.type === 'credit' ? Colors.income : Colors.expense }]}>
                                                {b.type === 'credit' ? '+' : '-'}{fmt(b.amount)}
                                            </Text>
                                        </View>
                                        {canWrite && (
                                            <TouchableOpacity style={styles.importBtn} onPress={() => importUnmatchedBankTx(b)} activeOpacity={0.8}>
                                                <Text style={styles.importBtnText}>{t(language, 'importBtn')}</Text>
                                            </TouchableOpacity>
                                        )}
                                    </View>
                                ))}
                            </>
                        )}

                        {unmatchedApp.length > 0 && (
                            <>
                                <Text style={[styles.sectionTitle, { marginTop: 20 }]}>{t(language, 'inAppNotInBankLabel')} ({unmatchedApp.length})</Text>
                                <Text style={styles.sectionNote}>These may be cash transactions, pending clearances, or entry errors</Text>
                                {unmatchedApp.map(a => (
                                    <View key={a.id} style={[styles.unmatchCard, { borderLeftColor: Colors.warning }]}>
                                        <View style={styles.unmatchInfo}>
                                            <Text style={styles.unmatchDate}>{a.date}</Text>
                                            <Text style={styles.unmatchDesc} numberOfLines={2}>{a.description}</Text>
                                            <Text style={[styles.unmatchAmt, { color: a.type === 'income' ? Colors.income : Colors.expense }]}>
                                                {a.type === 'income' ? '+' : '-'}{fmt(a.amount)}
                                            </Text>
                                        </View>
                                        <TouchableOpacity
                                            style={[styles.importBtn, { backgroundColor: Colors.warning + '22' }]}
                                            onPress={() => confirmAction(
                                                t(language, 'appOnlyTransactionTitle'),
                                                `"${a.description || 'This transaction'}" exists in your app but not in the bank statement.\n\nPossible reasons:\n• Cash payment not via bank\n• Pending bank clearance\n• Entry error — check Transactions screen`,
                                                t(language, 'reviewInTransactionsArrow'),
                                                () => setCurrentScreen('transactions'),
                                                false,
                                            )}
                                            activeOpacity={0.7}
                                        >
                                            <Text style={[styles.importBtnText, { color: Colors.warning }]}>{t(language, 'reviewBtn')}</Text>
                                        </TouchableOpacity>
                                    </View>
                                ))}
                            </>
                        )}
                    </>
                )}

            </ScrollView>

            {/* ── Manual Bank TX Modal ───────────────────────────────────── */}
            <Modal visible={addManualModal} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setAddManualModal(false)}>
                <SafeAreaView style={styles.modalSafe}>
                    <View style={[{ flex: 1, width: '100%' }, constrainModalWidth && styles.modalConstrainedColumn]}>
                        <View style={styles.modalHeader}>
                            <Text style={styles.modalTitle}>{t(language, 'addBankTransactionModalTitle')}</Text>
                            <TouchableOpacity onPress={() => setAddManualModal(false)} activeOpacity={0.7}>
                                <Icon name="x" size={20} color={Colors.textMuted} />
                            </TouchableOpacity>
                        </View>
                        <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
                            <Text style={styles.fieldLabel}>{t(language, 'dateLabel')}</Text>
                            <TextInput style={styles.input} value={manualForm.date} onChangeText={v => setManualForm(p => ({ ...p, date: v }))} placeholder="YYYY-MM-DD" placeholderTextColor={Colors.textMuted} />

                            <Text style={[styles.fieldLabel, { marginTop: 14 }]}>{t(language, 'descriptionFieldLabel')}</Text>
                            <TextInput style={styles.input} value={manualForm.description} onChangeText={v => setManualForm(p => ({ ...p, description: v }))} placeholder="e.g. Customer payment" placeholderTextColor={Colors.textMuted} />

                            <Text style={[styles.fieldLabel, { marginTop: 14 }]}>{t(language, 'amountLabel')}</Text>
                            <TextInput style={styles.input} value={manualForm.amount} onChangeText={v => setManualForm(p => ({ ...p, amount: v }))} placeholder="e.g. 50000" placeholderTextColor={Colors.textMuted} keyboardType="decimal-pad" />

                            <Text style={[styles.fieldLabel, { marginTop: 14 }]}>{t(language, 'typeFieldLabel')}</Text>
                            <View style={styles.segmentRow}>
                                {(['credit', 'debit'] as const).map(tp => (
                                    <TouchableOpacity key={tp} style={[styles.segment, manualForm.type === tp && styles.segmentActive]} onPress={() => setManualForm(p => ({ ...p, type: tp }))} activeOpacity={0.75}>
                                        <Text style={[styles.segmentText, manualForm.type === tp && styles.segmentTextActive]}>{tp === 'credit' ? t(language, 'creditMoneyInSegmentLabel') : t(language, 'debitMoneyOutSegmentLabel')}</Text>
                                    </TouchableOpacity>
                                ))}
                            </View>

                            <TouchableOpacity style={[styles.primaryBtn, { marginTop: 24 }]} onPress={addManualBankTx} activeOpacity={0.8}>
                                <Text style={styles.primaryBtnText}>{t(language, 'addTransactionBtn')}</Text>
                            </TouchableOpacity>
                        </ScrollView>
                    </View>
                </SafeAreaView>
            </Modal>

            {/* ── Manual Column Mapping Modal ─────────────────────────────── */}
            <Modal visible={manualMapModal} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setManualMapModal(false)}>
                <SafeAreaView style={styles.modalSafe}>
                    <View style={[{ flex: 1, width: '100%' }, constrainModalWidth && styles.modalConstrainedColumn]}>
                        <View style={styles.modalHeader}>
                            <Text style={styles.modalTitle}>{t(language, 'mapYourColumnsTitle')}</Text>
                            <TouchableOpacity onPress={() => setManualMapModal(false)} activeOpacity={0.7}>
                                <Icon name="x" size={20} color={Colors.textMuted} />
                            </TouchableOpacity>
                        </View>
                        <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
                            <Text style={styles.cardSubtitle}>
                                We couldn't recognize this statement's columns automatically. Tap the column that matches each field below — each chip shows the header name and a sample value.
                            </Text>

                            <ColumnPicker
                                label={t(language, 'dateLabel')}
                                required
                                headers={pendingHeaders}
                                sample={pendingSample}
                                selected={manualMapping.dateColumn}
                                onSelect={i => setManualMapping(p => ({ ...p, dateColumn: i }))}
                                language={language}
                            />
                            <ColumnPicker
                                label={t(language, 'descriptionFieldLabel')}
                                required
                                headers={pendingHeaders}
                                sample={pendingSample}
                                selected={manualMapping.descriptionColumn}
                                onSelect={i => setManualMapping(p => ({ ...p, descriptionColumn: i }))}
                                language={language}
                            />

                            <Text style={[styles.fieldLabel, { marginTop: 14 }]}>{t(language, 'amountFormatLabel')}</Text>
                            <View style={styles.segmentRow}>
                                <TouchableOpacity style={[styles.segment, manualAmountMode === 'single' && styles.segmentActive]} onPress={() => setManualAmountMode('single')} activeOpacity={0.75}>
                                    <Text style={[styles.segmentText, manualAmountMode === 'single' && styles.segmentTextActive]}>{t(language, 'singleAmountColumnLabel')}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={[styles.segment, manualAmountMode === 'creditDebit' && styles.segmentActive]} onPress={() => setManualAmountMode('creditDebit')} activeOpacity={0.75}>
                                    <Text style={[styles.segmentText, manualAmountMode === 'creditDebit' && styles.segmentTextActive]}>{t(language, 'separateCreditDebitColumnsLabel')}</Text>
                                </TouchableOpacity>
                            </View>

                            {manualAmountMode === 'single' ? (
                                <>
                                    <ColumnPicker
                                        label={t(language, 'amountLabel')}
                                        required
                                        headers={pendingHeaders}
                                        sample={pendingSample}
                                        selected={manualMapping.amountColumn}
                                        onSelect={i => setManualMapping(p => ({ ...p, amountColumn: i }))}
                                language={language}
                                    />
                                    <ColumnPicker
                                        label={t(language, 'typeColumnGuessHintLabel')}
                                        headers={pendingHeaders}
                                        sample={pendingSample}
                                        selected={manualMapping.typeColumn}
                                        onSelect={i => setManualMapping(p => ({ ...p, typeColumn: i }))}
                                language={language}
                                    />
                                </>
                            ) : (
                                <>
                                    <ColumnPicker
                                        label={t(language, 'creditMoneyInColumnLabel')}
                                        required
                                        headers={pendingHeaders}
                                        sample={pendingSample}
                                        selected={manualMapping.creditColumn}
                                        onSelect={i => setManualMapping(p => ({ ...p, creditColumn: i }))}
                                language={language}
                                    />
                                    <ColumnPicker
                                        label={t(language, 'debitMoneyOutColumnLabel')}
                                        required
                                        headers={pendingHeaders}
                                        sample={pendingSample}
                                        selected={manualMapping.debitColumn}
                                        onSelect={i => setManualMapping(p => ({ ...p, debitColumn: i }))}
                                language={language}
                                    />
                                </>
                            )}

                            <Text style={[styles.fieldLabel, { marginTop: 14 }]}>{t(language, 'bankNameOptionalLabel')}</Text>
                            <Text style={styles.cardSubtitle}>Name it to remember this mapping — next time you paste a statement from this bank, it's applied automatically.</Text>
                            <TextInput style={styles.input} value={manualBankName} onChangeText={setManualBankName} placeholder="e.g. GTBank, Access Bank" placeholderTextColor={Colors.textMuted} />

                            <TouchableOpacity style={[styles.primaryBtn, { marginTop: 24 }]} onPress={confirmManualMapping} activeOpacity={0.8}>
                                <Text style={styles.primaryBtnText}>{t(language, 'importWithThisMappingBtn')}</Text>
                            </TouchableOpacity>
                        </ScrollView>
                    </View>
                </SafeAreaView>
            </Modal>

            <FooterNav />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safe:    { flex: 1, backgroundColor: Colors.bg },
    scroll:  { flex: 1 },
    content: { padding: Spacing.lg, paddingBottom: Spacing.xxl },

    banner: { flexDirection: 'row', backgroundColor: Colors.surface, padding: Spacing.md, borderBottomWidth: 1, borderBottomColor: Colors.border, alignItems: 'center' },
    bannerStat: { flex: 1, alignItems: 'center' },
    bannerValue: { fontSize: 20, fontWeight: '800' },
    bannerLabel: { fontSize: 10, color: Colors.textMuted, marginTop: 2 },
    clearBtn: { paddingHorizontal: Spacing.md, paddingVertical: 6, borderRadius: Radius.sm, backgroundColor: Colors.expense + '22' },
    clearBtnText: { fontSize: 12, color: Colors.expense, fontWeight: '700' },

    tabs: { flexDirection: 'row', backgroundColor: Colors.surface, borderBottomWidth: 1, borderBottomColor: Colors.border },
    tab:  { flex: 1, paddingVertical: 12, alignItems: 'center' },
    tabActive: { borderBottomWidth: 2, borderBottomColor: Colors.primary },
    tabText:   { fontSize: 12, color: Colors.textMuted, fontWeight: '600' },
    tabTextActive: { color: Colors.primary, fontWeight: '800' },

    card: { backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: Colors.border, padding: Spacing.lg, marginBottom: 14, ...Shadow.sm },
    cardTitle: { fontSize: 14, fontWeight: '700', color: Colors.textPrimary, marginBottom: Spacing.xs },
    cardSubtitle: { fontSize: 12, color: Colors.textMuted, marginBottom: Spacing.md, lineHeight: 17 },

    csvInput: { backgroundColor: Colors.bg, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, paddingTop: 10, fontSize: 12, color: Colors.textPrimary, height: 140, textAlignVertical: 'top', fontFamily: Platform.OS === 'ios' ? 'Courier New' : 'monospace', marginBottom: Spacing.md },
    input: { backgroundColor: Colors.bg, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, paddingHorizontal: Spacing.md, paddingVertical: 10, fontSize: 14, color: Colors.textPrimary },
    primaryBtn: { backgroundColor: Colors.primary, borderRadius: Radius.md, paddingVertical: 12, alignItems: 'center', ...Shadow.sm },
    primaryBtnText: { color: '#fff', fontWeight: '800', fontSize: 14 },
    secondaryBtn: { borderWidth: 1.5, borderColor: Colors.primary, borderRadius: Radius.md, paddingVertical: 12, alignItems: 'center' },
    secondaryBtnText: { color: Colors.primary, fontWeight: '700', fontSize: 14 },

    dividerRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 14, gap: 10 },
    dividerLine: { flex: 1, height: 1, backgroundColor: Colors.border },
    dividerText: { fontSize: 12, color: Colors.textMuted },

    miniRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, borderTopWidth: 1, borderTopColor: Colors.border, gap: Spacing.sm },
    miniDate: { fontSize: 11, color: Colors.textMuted, width: 72 },
    miniDesc: { flex: 1, fontSize: 12, color: Colors.textSecondary },
    miniAmt:  { fontSize: 12, fontWeight: '700', minWidth: 70, textAlign: 'right' },
    recordedTag: { fontSize: 9, fontWeight: '700', color: Colors.income, backgroundColor: Colors.income + '22', paddingHorizontal: 6, paddingVertical: 2, borderRadius: Radius.pill, overflow: 'hidden' },
    moreNote: { fontSize: 11, color: Colors.textMuted, marginTop: Spacing.sm, textAlign: 'center' },

    empty: { alignItems: 'center', paddingVertical: 48 },
    emptyIcon: { marginBottom: Spacing.md },
    emptyText: { fontSize: 16, fontWeight: '700', color: Colors.textSecondary },
    emptySubtext: { fontSize: 13, color: Colors.textMuted, marginTop: 4 },

    matchCard: { flexDirection: 'row', backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: Colors.income + '44', marginBottom: 10, overflow: 'hidden', ...Shadow.sm },
    matchSide: { flex: 1, padding: Spacing.md },
    matchLabel: { fontSize: 10, fontWeight: '800', color: Colors.textMuted, letterSpacing: 1, marginBottom: Spacing.xs },
    matchDate:  { fontSize: 11, color: Colors.textMuted, marginBottom: 3 },
    matchDesc:  { fontSize: 12, color: Colors.textSecondary, marginBottom: 5 },
    matchAmt:   { fontSize: 14, fontWeight: '800' },
    matchDivider: { width: 30, justifyContent: 'center', alignItems: 'center', backgroundColor: Colors.income + '22' },

    sectionTitle: { fontSize: 13, fontWeight: '700', color: Colors.textSecondary, marginBottom: Spacing.sm },
    sectionNote: { fontSize: 12, color: Colors.textMuted, marginBottom: 10 },

    unmatchCard: { flexDirection: 'row', backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: Colors.border, borderLeftWidth: 3, borderLeftColor: Colors.expense, padding: 14, marginBottom: 10, alignItems: 'center', gap: Spacing.md, ...Shadow.sm },
    unmatchInfo: { flex: 1 },
    unmatchDate: { fontSize: 11, color: Colors.textMuted, marginBottom: 3 },
    unmatchDesc: { fontSize: 13, color: Colors.textSecondary, fontWeight: '600', marginBottom: 5 },
    unmatchAmt:  { fontSize: 15, fontWeight: '800' },
    importBtn: { backgroundColor: Colors.primary + '22', paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, borderRadius: 10 },
    importBtnText: { color: Colors.primary, fontWeight: '700', fontSize: 12 },

    modalSafe:    { flex: 1, backgroundColor: Colors.bg },
    // Matches App.tsx's centeredAppColumn width.
    modalConstrainedColumn: { maxWidth: 1040, alignSelf: 'center' },
    modalHeader:  { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: Spacing.lg, borderBottomWidth: 1, borderBottomColor: Colors.border },
    modalTitle:   { fontSize: 18, fontWeight: '800', color: Colors.textPrimary },
    fieldLabel:   { fontSize: 13, fontWeight: '600', color: Colors.textSecondary, marginBottom: 6 },
    segmentRow:   { flexDirection: 'row', gap: Spacing.sm },
    segment:      { flex: 1, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, alignItems: 'center', backgroundColor: Colors.surface },
    segmentActive: { borderColor: Colors.primary, backgroundColor: Colors.primary + '15' },
    segmentText:   { fontSize: 12, color: Colors.textMuted, fontWeight: '600', textAlign: 'center' },
    segmentTextActive: { color: Colors.primary, fontWeight: '800' },

    chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: 6 },
    chip: { paddingHorizontal: Spacing.md, paddingVertical: 8, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.surface, maxWidth: 220 },
    chipActive: { borderColor: Colors.primary, backgroundColor: Colors.primary + '15' },
    chipText: { fontSize: 11, color: Colors.textMuted, fontWeight: '600' },
    chipTextActive: { color: Colors.primary, fontWeight: '800' },

});
