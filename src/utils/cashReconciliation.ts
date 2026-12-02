/**
 * What a cashier should expect to find in the physical cash drawer today,
 * from recorded transactions alone -- the "close the till" check nothing in
 * this app does today (ReconciliationScreen.tsx is bank-statement-to-ledger
 * reconciliation, a different thing entirely: it never looks at a physical
 * drawer). Deliberately status-gated, unlike DailyReportModal's own
 * "today's revenue/expenses" figures just above it: a credit or deposit
 * sale can carry paymentMethod: 'cash' while still being `status: 'pending'`
 * (how the remaining balance is EXPECTED to be paid, not cash that actually
 * moved today) -- counting it here would overstate what's really in the
 * drawer.
 */

import { Transaction } from '../types';

export interface CashReconciliation {
    cashIn: number; // paid income received in cash today
    cashOut: number; // paid expenses (full amount, principal repayments included -- real cash leaving) paid in cash today
    expectedNetChange: number; // cashIn - cashOut
    anyCashActivity: boolean; // whether there's anything to reconcile at all
}

export function computeCashReconciliation(transactions: Transaction[], dateStr: string): CashReconciliation {
    let cashIn = 0, cashOut = 0;

    for (const t of transactions) {
        if (t.date !== dateStr || t.paymentMethod !== 'cash') continue;
        if ((t.status ?? 'paid') !== 'paid') continue;
        const amt = t.amount ?? 0;
        if (t.type === 'income') cashIn += amt;
        else if (t.type === 'expense') cashOut += amt;
    }

    return { cashIn, cashOut, expectedNetChange: cashIn - cashOut, anyCashActivity: cashIn > 0 || cashOut > 0 };
}
