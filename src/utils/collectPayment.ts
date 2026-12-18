import { Transaction } from '../types';
import { CheckoutPaymentMethod, genTransactionReference } from './checkoutCart';

export class CollectPaymentError extends Error {}

export interface CollectPaymentResult {
    // Applied via updateTransaction(tx.id, updatedOriginal) -- never touches
    // the fields that describe what was actually sold (costOfGoodsSold,
    // unitsSold, inventoryItemId, discountAmount), only how much of it is
    // still outstanding.
    updatedOriginal: Pick<Transaction, 'amount' | 'status'> & { reference?: string };
    // Present only on a partial collection -- absent when the full balance
    // was collected, since there's nothing left to record separately.
    newPaidTransaction?: Omit<Transaction, 'id'>;
}

// Settles some or all of an existing pending/overdue income transaction --
// the Customer Ledger's "Collect Payment" action. A full settlement just
// flips `status` on the same record; a partial one reuses exactly the split
// checkoutCart.ts already does for a Checkout deposit (shrink the
// receivable, record a separate paid transaction for what actually came
// in), generalized to any later moment a customer pays down what they owe,
// not only at the point of sale.
export function splitTransactionPayment(
    tx: Transaction,
    amountCollected: number,
    paymentMethod: CheckoutPaymentMethod,
    date: string,
): CollectPaymentResult {
    if (!(amountCollected > 0)) throw new CollectPaymentError('Enter an amount greater than zero.');
    if (tx.type !== 'income') throw new CollectPaymentError('Only money owed to you can be collected here.');

    const collected = Math.min(amountCollected, tx.amount);

    if (collected >= tx.amount) {
        return { updatedOriginal: { amount: tx.amount, status: 'paid', reference: tx.reference } };
    }

    const reference = tx.reference || genTransactionReference('pay');
    return {
        updatedOriginal: {
            amount: Math.round((tx.amount - collected) * 100) / 100,
            status: tx.status,
            reference,
        },
        newPaidTransaction: {
            type: 'income',
            amount: collected,
            description: `Payment received — ${tx.description}`,
            category: tx.category,
            date,
            status: 'paid',
            transactionCategory: tx.transactionCategory,
            paymentMethod,
            vendorCustomer: tx.vendorCustomer,
            reference,
            locationId: tx.locationId,
            // staffId/staffNameLabel only -- matches checkoutCart.ts's own
            // "Deposit received" split transaction exactly. inventoryItemId/
            // costOfGoodsSold/unitsSold/serviceId stay on updatedOriginal
            // (never touched above), which is where they already live for
            // the full sale -- copying them here too would double-count
            // COGS/units across both halves of the split. Without staffId,
            // though, this half of a split cash payment silently dropped out
            // of salesByStaff.ts's attribution and cashReconciliation.ts's
            // per-staff cash total.
            ...(tx.staffId ? { staffId: tx.staffId, staffNameLabel: tx.staffNameLabel } : {}),
        },
    };
}
