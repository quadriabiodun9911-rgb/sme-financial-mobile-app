import { supabase } from './supabase';
import { localDateStr } from './localDate';
import { Transaction } from '../types';

const PROVIDER_LABEL: Record<string, string> = {
    paystack: 'Paystack',
    korapay: 'Korapay',
    flutterwave: 'Flutterwave',
};

interface IncomingPaymentRow {
    id: string;
    provider: 'paystack' | 'korapay' | 'flutterwave';
    tx_ref: string;
    amount: number;
    currency: string | null;
    customer_name: string | null;
    description: string | null;
    invoice_id: string | null;
    created_at: string;
}

// Pulls down payments payment-webhook has already verified as successful
// (see supabase/functions/payment-webhook) and turns each into a real
// transaction via the app's normal addTransaction path -- deliberately not
// read directly into the shared `transactions` table server-side, since
// storage.ts's saveTransactions() deletes any remote transaction row not
// present in the caller's current local array, and a row written there
// straight from the webhook would get wiped out by the very next ordinary
// save from any device. Routing it through addTransaction() instead means
// it enters local state first, exactly like a transaction the user typed in
// by hand, and gets synced up normally from there.
//
// existingReferences guards against a double-record: recordManualPayment in
// PaymentLinkScreen.tsx stores this same provider-generated reference on
// the transaction it creates, so if the merchant already tapped "Mark as
// Paid" for a checkout the webhook also confirmed, this skips it instead of
// creating a second transaction for the same payment. Callers MUST build
// this from only PAID transactions' references, never every transaction
// regardless of status -- Checkout's "Pay Online" option tags its PENDING
// sale with the gateway reference the moment the QR is generated (see
// CheckoutScreen.tsx), so if a caller included pending references here too,
// this check would always see that reference as "already recorded" the
// instant the webhook actually confirms it, skip straight past the
// pendingTransactions settle logic below, and delete the one-shot staging
// row for good with the sale never settled.
export async function claimIncomingPayments(
    ownerUserId: string,
    existingReferences: Set<string>,
    addTransaction: (tx: Record<string, unknown>) => void,
    markInvoiceStatus?: (id: string, status: string) => void,
    // Checkout's "Pay Online" option records a sale's transactions as
    // pending UP FRONT, at the same moment stock is decremented, tagged
    // with the gateway reference it's about to request -- it doesn't wait
    // for confirmation to exist at all, the way a PaymentLinkScreen
    // checkout does. So confirming one of THOSE here must settle the
    // transactions already recorded, never create a second, duplicate one
    // for the same sale. Optional and both-or-neither: omitted entirely,
    // this behaves exactly as it always has.
    pendingTransactions?: Transaction[],
    updateTransaction?: (id: string, patch: Partial<Transaction>) => void,
    // Guards against silently marking an invoice fully 'paid' for LESS than
    // its real total -- there's no 'partially_paid' InvoiceStatus and no
    // running-balance tracking anywhere in this codebase, so without this
    // check, any payment short of the full amount (a gateway that lets the
    // payer edit the amount, a manually-adjusted payment link, a future
    // integration) would still flip the invoice to 'paid' via
    // markInvoiceStatus below, with the shortfall never recorded anywhere
    // and the business owner having no way to know they were underpaid.
    // Optional and additive: omitted entirely, this behaves exactly as it
    // always has (no live caller today can actually produce a short
    // payment, since Collect Payment always pre-fills the full total).
    invoices?: { id: string; total: number }[],
): Promise<number> {
    const { data, error } = await supabase
        .from('incoming_payments')
        .select('id, provider, tx_ref, amount, currency, customer_name, description, invoice_id, created_at')
        .eq('owner_user_id', ownerUserId);
    if (error || !data || data.length === 0) return 0;

    let claimed = 0;
    for (const p of data as IncomingPaymentRow[]) {
        // Claim (delete the staging row) before adding, not after -- a
        // second concurrent claim call (e.g. Dashboard and the payment-
        // complete tab both mounting around the same time) must not also
        // see this row and double-record it.
        await supabase.from('incoming_payments').delete().eq('id', p.id);
        if (existingReferences.has(p.tx_ref)) continue;
        // The moment payment-webhook actually confirmed this (server-
        // stamped), not whenever this claim happens to run -- the app
        // might not be reopened until well after the payment cleared.
        // Local Y-M-D (see localDate.ts), not toISOString(), which shifts
        // to the previous calendar day for part of the morning in any
        // timezone ahead of UTC.
        const paidAt = p.created_at ? new Date(p.created_at) : new Date();

        // An invoice payment (p.invoice_id set) is settled below via
        // markInvoiceStatus, against the invoice's OWN linked transaction
        // (reference === the invoice's invoiceNumber -- see addInvoice/
        // updateInvoice in OptimizedContexts.tsx), which is a DIFFERENT
        // string than this gateway's own p.tx_ref. So matchingPending below
        // (keyed on p.tx_ref) can never find that transaction for an
        // invoice payment -- it would always fall into the addTransaction
        // branch and create a brand-new "paid" income transaction for the
        // same payment, on top of markInvoiceStatus separately flipping the
        // real invoice-linked transaction to "paid" too, double-booking
        // revenue by the payment amount. Skipping this whole tx_ref-based
        // branch for an invoice payment is what stops that: markInvoiceStatus
        // already updates (or, for an invoice that predates transaction-
        // linking, backfills) that one real transaction by itself.
        const isInvoicePayment = !!(p.invoice_id && markInvoiceStatus);
        if (!isInvoicePayment) {
            const matchingPending = (pendingTransactions ?? []).filter(
                t => t.type === 'income' && t.reference === p.tx_ref && t.status !== 'paid'
            );
            if (matchingPending.length > 0 && updateTransaction) {
                for (const tx of matchingPending) {
                    updateTransaction(tx.id, { status: 'paid', paidAt: paidAt.toISOString() });
                }
            } else {
                addTransaction({
                    type: 'income',
                    amount: p.amount,
                    description: p.description || `Payment via ${PROVIDER_LABEL[p.provider] || p.provider}`,
                    category: 'Sales',
                    date: localDateStr(paidAt),
                    vendorCustomer: p.customer_name || undefined,
                    status: 'paid',
                    reference: p.tx_ref,
                    paidAt: paidAt.toISOString(),
                });
            }
        }
        if (p.invoice_id && markInvoiceStatus) {
            const invoice = invoices?.find(inv => inv.id === p.invoice_id);
            // A cent or two of float slop is normal (currency math isn't
            // exact); only a REAL shortfall should block this.
            const isShortPayment = !!invoice && p.amount < invoice.total - 0.01;
            if (isShortPayment) {
                console.warn(`[Quad360] Payment of ${p.amount} for invoice ${p.invoice_id} is short of its total ${invoice!.total} -- recording the amount received, but NOT marking the invoice paid (no partial-payment tracking exists yet; the remaining balance needs manual follow-up).`);
                addTransaction({
                    type: 'income',
                    amount: p.amount,
                    description: (p.description || `Payment via ${PROVIDER_LABEL[p.provider] || p.provider}`) + ' (partial)',
                    category: 'Sales',
                    date: localDateStr(paidAt),
                    vendorCustomer: p.customer_name || undefined,
                    status: 'paid',
                    reference: p.tx_ref,
                    paidAt: paidAt.toISOString(),
                });
            } else {
                markInvoiceStatus(p.invoice_id, 'paid');
            }
        }
        existingReferences.add(p.tx_ref);
        claimed++;
    }
    return claimed;
}
