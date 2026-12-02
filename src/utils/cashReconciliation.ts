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

export interface CashReconciliationByStaff {
    staffId: string;
    name: string;
    cashIn: number;
    cashOut: number;
    expectedNetChange: number;
}

export interface CashReconciliation {
    cashIn: number; // paid income received in cash today
    cashOut: number; // paid expenses (full amount, principal repayments included -- real cash leaving) paid in cash today
    expectedNetChange: number; // cashIn - cashOut
    anyCashActivity: boolean; // whether there's anything to reconcile at all
    // Only populated from transactions a cashier was actually picked for
    // (Checkout's staffId) -- a shop where every till shares one login, or
    // where cash movement is logged without picking anyone, just won't have
    // this breakdown, same gating as every other "only tagged" split in
    // this app (revenueByPaymentMethod.ts, salesMix.ts, salesByStaff.ts).
    byStaff: CashReconciliationByStaff[]; // sorted by |expectedNetChange| descending
}

export function computeCashReconciliation(transactions: Transaction[], dateStr: string): CashReconciliation {
    let cashIn = 0, cashOut = 0;
    const byStaffId = new Map<string, CashReconciliationByStaff>();

    for (const t of transactions) {
        if (t.date !== dateStr || t.paymentMethod !== 'cash') continue;
        if ((t.status ?? 'paid') !== 'paid') continue;
        const amt = t.amount ?? 0;
        if (t.type === 'income') cashIn += amt;
        else if (t.type === 'expense') cashOut += amt;
        else continue;

        if (!t.staffId) continue;
        const entry = byStaffId.get(t.staffId) ?? {
            staffId: t.staffId, name: t.staffNameLabel || 'Unknown', cashIn: 0, cashOut: 0, expectedNetChange: 0,
        };
        if (t.type === 'income') entry.cashIn += amt;
        else entry.cashOut += amt;
        entry.expectedNetChange = entry.cashIn - entry.cashOut;
        byStaffId.set(t.staffId, entry);
    }

    const byStaff = Array.from(byStaffId.values()).sort((a, b) => Math.abs(b.expectedNetChange) - Math.abs(a.expectedNetChange));

    return { cashIn, cashOut, expectedNetChange: cashIn - cashOut, anyCashActivity: cashIn > 0 || cashOut > 0, byStaff };
}
