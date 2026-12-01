// Side-by-side revenue/profit/stock comparison across a business's
// Locations -- the payoff of Location being a real field on
// Transaction/Invoice/InventoryItem rather than just a filter. Reuses the
// same primitives the rest of the app already trusts (computeWorkingCapitalMetrics,
// computeInventoryValue) instead of a second, divergent set of formulas.
import { Transaction, Invoice, InventoryItem, Location, ReceivableWriteOff } from '../types';
import { computeWorkingCapitalMetrics } from './finance';
import { computeInventoryValue } from './stockVelocity';

export interface LocationComparisonRow {
    // null identifies the "Unassigned" bucket -- transactions/invoices/stock
    // recorded before this feature shipped, or never given a Location.
    id: string | null;
    name: string;
    revenue: number;
    expense: number;
    profit: number;
    marginPct: number;
    transactionCount: number;
    accountsReceivable: number;
    inventoryValue: number;
    inventoryItemCount: number;
}

export interface LocationComparison {
    rows: LocationComparisonRow[];
    // True only when something -- a transaction, invoice, or stock item --
    // actually has no Location. A business that's fully tagged everything
    // (or never had an Unassigned item to begin with) gets a clean
    // location-only table, not a confusing always-there empty row.
    hasUnassigned: boolean;
}

export function computeLocationComparison(
    locations: Location[],
    transactions: Transaction[],
    invoices: Invoice[],
    inventory: InventoryItem[],
    receivableWriteOffs: ReceivableWriteOff[] = [],
): LocationComparison {
    const buildRow = (id: string | null, name: string): LocationComparisonRow => {
        const tx = transactions.filter(t => (t.locationId ?? null) === id);
        const inv = invoices.filter(i => (i.locationId ?? null) === id);
        const items = inventory.filter(i => (i.locationId ?? null) === id);

        // Same P&L treatment as computeFinance/computeEnhancedPnL: an
        // equityMovement is the owner's own capital in or out, never
        // revenue/expense, and only a loan repayment's interest portion is
        // a real expense -- principalPortion is a balance-sheet movement,
        // not a cost of doing business. Without this, a location's figures
        // here would disagree with the same location's own P&L.
        const revenue = tx.filter(t => t.type === 'income' && !t.equityMovement && (t.status ?? 'paid') === 'paid').reduce((s, t) => s + (t.amount ?? 0), 0);
        const expense = tx.filter(t => t.type === 'expense' && !t.equityMovement && (t.status ?? 'paid') === 'paid').reduce((s, t) => s + (t.amount ?? 0) - (t.principalPortion || 0), 0);
        const profit = revenue - expense;
        const wc = computeWorkingCapitalMetrics(tx, inv, receivableWriteOffs);

        return {
            id,
            name,
            revenue,
            expense,
            profit,
            marginPct: revenue > 0 ? (profit / revenue) * 100 : 0,
            transactionCount: tx.length,
            accountsReceivable: wc.accountsReceivable,
            inventoryValue: computeInventoryValue(items),
            inventoryItemCount: items.length,
        };
    };

    // A deactivated location isn't offered as a choice any more (see
    // Header.tsx/LocationsScreen.tsx), but its past revenue, receivables and
    // stock are real recorded history -- dropping it here would make a
    // business's own numbers silently disappear from a report the moment
    // someone closes a branch. Included whenever it actually has tagged
    // records in this view; an inactive location with nothing tagged to it
    // (never used, or already fully reassigned) stays off the table.
    const hasAnyData = (id: string) =>
        transactions.some(t => t.locationId === id) ||
        invoices.some(i => i.locationId === id) ||
        inventory.some(i => i.locationId === id);

    const rows = locations
        .filter(l => l.isActive || hasAnyData(l.id))
        .map(l => buildRow(l.id, l.name));

    const unassignedTouched =
        transactions.some(t => !t.locationId) ||
        invoices.some(i => !i.locationId) ||
        inventory.some(i => !i.locationId);

    if (unassignedTouched) {
        rows.push(buildRow(null, 'Unassigned'));
    }

    return { rows, hasUnassigned: unassignedTouched };
}
