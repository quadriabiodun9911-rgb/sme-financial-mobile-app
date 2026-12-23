import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { useApp } from '../contexts/AppContext';
import { Colors } from '../theme/colors';
import { Radius, Shadow, Spacing } from '../theme/tokens';
import Icon from '../components/ui/Icon';
import { getWorkspaceOwnerId, loadTransactions } from '../utils/storage';
import { claimIncomingPayments } from '../utils/incomingPayments';
import { loadPendingPayment, clearPendingPayment, PendingPayment } from '../utils/pendingPayment';
import { localDateStr } from '../utils/localDate';
import { t } from '../utils/i18n';

const POLL_INTERVAL_MS = 5000;
const POLL_MAX_ATTEMPTS = 18; // ~90s total before offering the manual fallback

// Where Flutterwave/Paystack/Korapay send the browser once a payment
// finishes -- see payment-init's redirect_url. PaymentLinkScreen now
// navigates the whole tab here to check out (a real page redirect, not a
// second tab -- see its goToCheckout), so this screen is the one and only
// place that finds out how the payment actually went and, if payment-
// webhook hasn't recorded it yet, keeps checking rather than leaving the
// user to wonder or duplicate it themselves.
export default function PaymentCompleteScreen() {
    const { navParams, navigate, addTransaction, updateTransaction, markInvoiceStatus, transactions, invoices, language } = useApp() as any;
    const status = (navParams?.status || '').toLowerCase();
    const txRef = navParams?.txRef as string | undefined;
    const failed = status === 'cancelled' || status === 'failed';

    const [phase, setPhase] = useState<'checking' | 'waiting' | 'recorded' | 'failed' | 'manual'>('checking');
    const [pending, setPending] = useState<PendingPayment | null>(null);
    const pollAttempts = useRef(0);
    const recordingManuallyRef = useRef(false);
    // Always the latest `transactions` -- tryClaim below is defined once per
    // effect run but called repeatedly over the ~90s poll, and reading
    // `transactions` directly (fixed at whatever it was on that first,
    // near-certainly-still-hydrating render) would keep using that same
    // stale snapshot on every later poll too.
    const transactionsRef = useRef(transactions);
    useEffect(() => { transactionsRef.current = transactions; }, [transactions]);
    // Same reasoning, for claimIncomingPayments' short-payment check.
    const invoicesRef = useRef(invoices);
    useEffect(() => { invoicesRef.current = invoices; }, [invoices]);

    useEffect(() => {
        let cancelled = false;
        let pollTimer: ReturnType<typeof setTimeout> | null = null;

        const tryClaim = async (): Promise<boolean> => {
            const ownerUserId = await getWorkspaceOwnerId();
            if (!ownerUserId) return false;
            // Only PAID references go in existingRefs -- see
            // incomingPayments.ts's own doc comment on claimIncomingPayments
            // for why a still-pending one (e.g. a Checkout Pay Online sale
            // already tagged with this same gateway reference) must be
            // passed as pendingTransactions instead, to be settled rather
            // than skipped as "already recorded".
            const liveTransactions = transactionsRef.current || [];
            const existingRefs = new Set<string>(
                liveTransactions.filter((t: any) => t.status === 'paid').map((t: any) => t.reference).filter(Boolean)
            );
            const liveInvoiceTotals = (invoicesRef.current || []).map((inv: any) => ({ id: inv.id, total: inv.total }));
            const count = await claimIncomingPayments(ownerUserId, existingRefs, addTransaction, markInvoiceStatus, liveTransactions, updateTransaction, liveInvoiceTotals);
            return count > 0;
        };

        const poll = async () => {
            if (cancelled) return;
            pollAttempts.current += 1;
            const claimed = await tryClaim();
            if (cancelled) return;
            if (claimed) {
                await clearPendingPayment();
                setPhase('recorded');
                return;
            }
            if (pollAttempts.current >= POLL_MAX_ATTEMPTS) {
                setPhase('manual');
                return;
            }
            pollTimer = setTimeout(poll, POLL_INTERVAL_MS);
        };

        (async () => {
            if (failed) {
                await clearPendingPayment();
                if (!cancelled) setPhase('failed');
                return;
            }
            // Reloading (or re-visiting) this exact URL re-mounts this
            // screen from scratch, and by then the payment may already
            // have been claimed and removed from the incoming_payments
            // staging table on a prior mount -- with nothing left there to
            // claim, tryClaim() below would return false forever and this
            // would poll for the full ~90s despite the payment already
            // sitting in Transactions. Checking the actual transaction
            // list directly first catches that case immediately instead.
            //
            // Deliberately calls storage.ts's loadTransactions() (a real,
            // awaited fetch) rather than trusting the `transactions` app-
            // context value: on a fresh page load, this effect's very
            // first run captures whatever that context held at mount --
            // almost always still the empty array, since the app's own
            // boot sequence hasn't finished loading it yet. Checking that
            // stale empty snapshot always says "not found" and defeats the
            // whole point of this check, exactly reproducing the bug it
            // exists to fix.
            if (txRef) {
                const currentTxs = await loadTransactions();
                if (!cancelled && (currentTxs || []).some((t: any) => t.reference === txRef)) {
                    await clearPendingPayment();
                    setPhase('recorded');
                    return;
                }
            }
            setPending(await loadPendingPayment());
            const claimed = await tryClaim();
            if (cancelled) return;
            if (claimed) {
                await clearPendingPayment();
                setPhase('recorded');
                return;
            }
            setPhase('waiting');
            pollTimer = setTimeout(poll, POLL_INTERVAL_MS);
        })();

        return () => { cancelled = true; if (pollTimer) clearTimeout(pollTimer); };
    }, []);

    // Once the payment is confirmed recorded, go straight to Transactions
    // instead of waiting for a tap -- having to tap "Go to Dashboard" and
    // then tap into Transactions again just to see the payment that's
    // already sitting there is the exact two-clicks-for-one-answer
    // friction this replaces. Reading it as the intended, expected
    // destination rather than an accident.
    useEffect(() => {
        if (phase !== 'recorded') return;
        const t = setTimeout(() => navigate('transactions'), 1400);
        return () => clearTimeout(t);
    }, [phase]);

    // Only reachable once polling has given up (see POLL_MAX_ATTEMPTS) --
    // recreates exactly what the old "Mark as Paid" fallback did, using
    // what PaymentLinkScreen persisted before redirecting here (see
    // pendingPayment.ts), since this is a fresh page load with none of
    // that screen's own component state left to fall back on.
    const recordManually = async () => {
        if (recordingManuallyRef.current) return;
        if (!pending) return;
        recordingManuallyRef.current = true;
        // Invoice payment: settle the invoice's own linked transaction via
        // markInvoiceStatus instead of ALSO recording a brand-new "paid"
        // income transaction here -- same double-booking fix as
        // claimIncomingPayments (see incomingPayments.ts's own comment).
        // The invoice-linked transaction already carries reference ===
        // the invoice's invoiceNumber, a different string than
        // pending.reference (the gateway's own tx_ref), so recording a
        // second transaction under that reference would double-count the
        // same payment as revenue on top of markInvoiceStatus flipping the
        // real invoice transaction to paid.
        // Same short-payment guard as claimIncomingPayments (see its own
        // comment): don't silently mark an invoice fully 'paid' for less
        // than its real total -- there's no partial-payment status/tracking
        // to fall back on, so a shortfall would otherwise vanish.
        const invoice = pending.invoiceId
            ? (invoicesRef.current || []).find((inv: any) => inv.id === pending.invoiceId)
            : undefined;
        const isShortPayment = !!invoice && pending.amount < invoice.total - 0.01;
        if (pending.invoiceId && markInvoiceStatus && !isShortPayment) {
            markInvoiceStatus(pending.invoiceId, 'paid');
        } else {
            if (isShortPayment) {
                console.warn(`[Quad360] Manually-recorded payment of ${pending.amount} for invoice ${pending.invoiceId} is short of its total ${invoice!.total} -- recording the amount received, but NOT marking the invoice paid.`);
            }
            addTransaction({
                type: 'income', amount: pending.amount,
                description: isShortPayment ? `${pending.description} (partial)` : pending.description,
                category: 'Sales', date: localDateStr(),
                vendorCustomer: pending.customerName,
                status: 'paid',
                reference: pending.reference,
                paidAt: new Date().toISOString(),
            });
        }
        await clearPendingPayment();
        setPhase('recorded');
    };

    return (
        <View style={styles.container}>
            <View style={styles.card}>
                {(phase === 'checking' || phase === 'waiting') && (
                    <>
                        <ActivityIndicator size="large" color={Colors.primary} />
                        <Text style={styles.title}>{t(language, 'confirmingPaymentTitle')}</Text>
                        <Text style={styles.subtitle}>
                            {phase === 'waiting'
                                ? t(language, 'verifyingWithProviderText')
                                : t(language, 'onlyTakesAMomentText')}
                        </Text>
                    </>
                )}
                {phase === 'failed' && (
                    <>
                        <Icon name="x-circle" size={40} color={Colors.expense} />
                        <Text style={styles.title}>{t(language, 'paymentNotCompletedTitle')}</Text>
                        <Text style={styles.subtitle}>{t(language, 'paymentFailedText')}</Text>
                    </>
                )}
                {phase === 'recorded' && (
                    <>
                        <Icon name="check-circle" size={40} color={Colors.income} />
                        <Text style={styles.title}>{t(language, 'paymentSuccessfulTitle')}</Text>
                        <Text style={styles.subtitle}>{t(language, 'paymentRecordedRedirectText')}</Text>
                    </>
                )}
                {phase === 'manual' && (
                    <>
                        <Icon name="clock" size={40} color={Colors.warning} />
                        <Text style={styles.title}>{t(language, 'stillConfirmingPaymentTitle')}</Text>
                        <Text style={styles.subtitle}>
                            {pending
                                ? 'It’s taking longer than usual to confirm automatically — this isn’t a confirmed payment yet. You can record it yourself now; it won’t be double-counted if the automatic confirmation arrives afterward.'
                                : 'It’s taking longer than usual to confirm automatically. Check Transactions in a minute, or log it yourself if it doesn’t show up.'}
                        </Text>
                        {pending && (
                            <TouchableOpacity style={styles.button} onPress={recordManually}>
                                <Text style={styles.buttonText}>{t(language, 'recordItMyselfBtn')}</Text>
                            </TouchableOpacity>
                        )}
                    </>
                )}
                <TouchableOpacity
                    style={[styles.button, phase === 'manual' && pending ? styles.buttonSecondary : null]}
                    onPress={() => navigate(phase === 'recorded' ? 'transactions' : 'dashboard')}
                >
                    <Text style={[styles.buttonText, phase === 'manual' && pending ? styles.buttonTextSecondary : null]}>
                        {phase === 'recorded' ? t(language, 'viewTransactionsNowBtn') : t(language, 'goToDashboardBtn')}
                    </Text>
                </TouchableOpacity>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: Colors.bg, alignItems: 'center', justifyContent: 'center', padding: Spacing.lg },
    card: {
        width: '100%', maxWidth: 360, backgroundColor: Colors.card, borderRadius: Radius.lg,
        padding: Spacing.xl, alignItems: 'center', gap: 8, ...Shadow.md,
    },
    title: { fontSize: 18, fontWeight: '700', color: Colors.textPrimary, textAlign: 'center' },
    subtitle: { fontSize: 14, color: Colors.textMuted, textAlign: 'center', marginBottom: 8 },
    button: { marginTop: 12, backgroundColor: Colors.primary, borderRadius: Radius.md, paddingVertical: 12, paddingHorizontal: 24 },
    buttonSecondary: { marginTop: 8, backgroundColor: 'transparent' },
    buttonText: { color: '#fff', fontWeight: '700', fontSize: 15 },
    buttonTextSecondary: { color: Colors.primary },
});
