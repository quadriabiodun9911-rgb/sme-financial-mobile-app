import { Transaction, InventoryItem, InventoryBatch, SavedRecipe } from '../types';
import { computeDiscountAmount, DiscountType } from './saleDiscount';
import { consumeFifo, getEffectiveBatches, recomputeCostPrice } from './inventoryCosting';
import { ReceiptLine } from './receiptBuilder';

export type CartLineKind = 'product' | 'service';

export interface CartLine {
    kind: CartLineKind;
    id: string; // InventoryItem.id or ServiceItem.id
    name: string;
    quantity: number;
    unitPrice: number;
    category: string;
}

export type CheckoutPaymentMethod = 'cash' | 'bank' | 'pos' | 'transfer' | 'other';
export type CheckoutSaleType = 'full' | 'credit' | 'deposit';

// Shared with collectPayment.ts (and any other screen that records how a
// payment was received) so the label set stays in exactly one place.
export const PAYMENT_METHOD_OPTIONS: { value: CheckoutPaymentMethod; label: string }[] = [
    { value: 'cash', label: 'Cash' },
    { value: 'bank', label: 'Bank' },
    { value: 'pos', label: 'POS' },
    { value: 'transfer', label: 'Transfer' },
    { value: 'other', label: 'Other' },
];

export interface CheckoutInput {
    cart: CartLine[];
    discountType: DiscountType;
    discountValue: number;
    paymentMethod: CheckoutPaymentMethod;
    saleType: CheckoutSaleType;
    // Only meaningful (and required to be > 0 and < total) when saleType is
    // 'deposit'.
    depositAmount?: number;
    customerName?: string;
    locationId?: string;
    date: string;
    inventory: InventoryItem[];
    // Who rang this sale up, if a cashier was picked -- see Transaction.staffId's
    // own comment for why this is never auto-derived from the logged-in session.
    staffId?: string;
    staffNameLabel?: string;
    // Inventory's saved menu-item costings (RecipeCostCalculator) -- when a
    // sold product line's id matches a recipe's linkedInventoryItemId, that
    // recipe's ingredients are depleted below too, scaled by how many were
    // sold. Optional and additive: a product with no matching recipe behaves
    // exactly as before (only its own stock moves).
    savedRecipes?: SavedRecipe[];
}

export interface CheckoutInventoryUpdate {
    id: string;
    quantity: number;
    batches: InventoryBatch[];
    costPrice: number;
}

export interface CheckoutResult {
    transactions: Array<Omit<Transaction, 'id'>>;
    inventoryUpdates: CheckoutInventoryUpdate[];
    subtotal: number;
    discountAmount: number;
    total: number;
    receiptLines: ReceiptLine[];
}

export class CheckoutValidationError extends Error {}

// Also used by collectPayment.ts, when settling a credit/deposit balance
// later splits off a second transaction -- same "group these together"
// purpose, just generated at a different moment than a checkout sale.
export function genTransactionReference(prefix: string): string {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// Splits `target` across `shares` (each line's proportion of the whole)
// so the parts sum to EXACTLY target to the cent -- plain proportional
// rounding (Math.round on every part independently) can land a cent or two
// short of or over target, which would make a receipt's own line items not
// add up to the total printed on it. The last line absorbs the rounding
// remainder.
function allocateProportionally(target: number, weights: number[]): number[] {
    const weightTotal = weights.reduce((s, w) => s + w, 0);
    if (weightTotal <= 0) return weights.map(() => 0);
    const parts = weights.map(w => Math.round((target * w / weightTotal) * 100) / 100);
    const allocated = parts.reduce((s, p) => s + p, 0);
    const remainder = Math.round((target - allocated) * 100) / 100;
    if (parts.length > 0) parts[parts.length - 1] = Math.round((parts[parts.length - 1] + remainder) * 100) / 100;
    return parts;
}

// Turns a completed Checkout cart into the exact Transaction records (and
// inventory FIFO deltas) this app already knows how to read everywhere else
// -- just InventoryScreen.confirmSell's per-item pattern run once per cart
// line, plus one deliberate extension for deposits (see below) and one for
// tagging a service line with its ServiceItem id (serviceId), the exact
// symmetric counterpart to a retail line's inventoryItemId -- needed so
// salesMix.ts can tell a service sale apart from a plain income entry at
// all. Pure and side-effect free: the caller applies `inventoryUpdates` and
// persists `transactions` itself.
export function buildCheckoutResult(input: CheckoutInput): CheckoutResult {
    const { cart, discountType, discountValue, paymentMethod, saleType, customerName, locationId, date, staffId, staffNameLabel } = input;
    if (cart.length === 0) throw new CheckoutValidationError('Cart is empty.');

    const inventoryUpdates: CheckoutInventoryUpdate[] = [];
    const lineCosts: Array<{ totalCost: number; inventoryItemId?: string; serviceId?: string }> = [];

    for (const line of cart) {
        if (line.kind === 'product') {
            const item = input.inventory.find(i => i.id === line.id);
            if (!item) throw new CheckoutValidationError(`"${line.name}" is no longer in inventory.`);
            if (line.quantity > item.quantity) {
                throw new CheckoutValidationError(`Only ${item.quantity} ${item.unit} of ${item.name} in stock.`);
            }
            const { batches: newBatches, totalCost } = consumeFifo(getEffectiveBatches(item), line.quantity);
            inventoryUpdates.push({
                id: item.id,
                quantity: item.quantity - line.quantity,
                batches: newBatches,
                costPrice: recomputeCostPrice(newBatches, item.costPrice),
            });
            lineCosts.push({ totalCost, inventoryItemId: item.id });
        } else {
            lineCosts.push({ totalCost: 0, serviceId: line.id });
        }
    }

    // Ingredient-level stock depletion -- a sold dish's OWN stock (handled
    // above, same as any other product) is tracked separately from the raw
    // ingredients that actually went into it; until now, selling "Jollof
    // Rice & Chicken" never touched the rice, chicken, or oil stock behind
    // it at all. For every sold line that matches a saved recipe's
    // linkedInventoryItemId, deplete each ingredient by recipe quantity ×
    // units sold. Aggregated by ingredient ACROSS THE WHOLE CART first
    // (not dish-by-dish) so two different dishes sharing an ingredient, or
    // the same ingredient also being sold directly as its own retail line,
    // are each consumed via exactly one FIFO pass -- not independently
    // computed passes that would each start from the same stale pre-sale
    // batches and silently overwrite one another's `inventoryUpdates` entry.
    if (input.savedRecipes && input.savedRecipes.length > 0) {
        const neededByIngredient = new Map<string, number>();
        for (const line of cart) {
            if (line.kind !== 'product') continue;
            const recipe = input.savedRecipes.find(r => r.linkedInventoryItemId === line.id);
            if (!recipe) continue;
            for (const ing of recipe.ingredients) {
                if (!ing.inventoryItemId || ing.quantity <= 0) continue;
                const needed = ing.quantity * line.quantity;
                neededByIngredient.set(ing.inventoryItemId, (neededByIngredient.get(ing.inventoryItemId) ?? 0) + needed);
            }
        }

        for (const [ingredientId, neededQty] of neededByIngredient) {
            const baseItem = input.inventory.find(i => i.id === ingredientId);
            if (!baseItem) {
                throw new CheckoutValidationError('A recipe ingredient is no longer in Inventory -- fix the recipe in Inventory before completing this sale.');
            }
            // Start from this ingredient's state AFTER any direct-sale
            // deduction already queued above -- not the original `input.
            // inventory` snapshot, which would ignore that deduction and
            // double-allow stock that's already spoken for.
            const existingUpdateIdx = inventoryUpdates.findIndex(u => u.id === ingredientId);
            const effectiveItem = existingUpdateIdx >= 0
                ? { ...baseItem, quantity: inventoryUpdates[existingUpdateIdx].quantity, batches: inventoryUpdates[existingUpdateIdx].batches, costPrice: inventoryUpdates[existingUpdateIdx].costPrice }
                : baseItem;
            if (neededQty > effectiveItem.quantity) {
                throw new CheckoutValidationError(`Only ${effectiveItem.quantity} ${effectiveItem.unit} of ${effectiveItem.name} in stock -- not enough to prepare this order.`);
            }
            const { batches: newBatches } = consumeFifo(getEffectiveBatches(effectiveItem), neededQty);
            const updated: CheckoutInventoryUpdate = {
                id: ingredientId,
                quantity: effectiveItem.quantity - neededQty,
                batches: newBatches,
                costPrice: recomputeCostPrice(newBatches, effectiveItem.costPrice),
            };
            if (existingUpdateIdx >= 0) inventoryUpdates[existingUpdateIdx] = updated;
            else inventoryUpdates.push(updated);
        }
    }

    const lineSubtotals = cart.map(l => l.quantity * l.unitPrice);
    const subtotal = lineSubtotals.reduce((s, v) => s + v, 0);
    const discountAmount = computeDiscountAmount(subtotal, discountType, discountValue);
    const total = subtotal - discountAmount;
    const lineDiscounts = allocateProportionally(discountAmount, lineSubtotals);
    const lineAmounts = lineSubtotals.map((sub, i) => Math.round((sub - lineDiscounts[i]) * 100) / 100);

    const depositAmount = saleType === 'deposit'
        ? Math.min(Math.max(input.depositAmount ?? 0, 0), total)
        : 0;
    // The deposit is collected now (status 'paid', its own transaction
    // below); what's left of each line's value is still owed. Scaling every
    // line's recognized amount down by the same remainder factor -- rather
    // than, say, two aggregate transactions for the whole cart -- is what
    // keeps per-line COGS/unitsSold/margin reporting intact even on a
    // deposit sale, exactly as it already is for a full or credit sale.
    const remainderFactor = saleType === 'deposit' && total > 0 ? (total - depositAmount) / total : 1;
    const reference = saleType === 'deposit' ? genTransactionReference('sale') : undefined;

    const status: Transaction['status'] = saleType === 'full' ? 'paid' : 'pending';

    const transactions: Array<Omit<Transaction, 'id'>> = cart.map((line, i) => {
        const recognizedAmount = saleType === 'deposit'
            ? Math.round(lineAmounts[i] * remainderFactor * 100) / 100
            : lineAmounts[i];
        const { totalCost, inventoryItemId, serviceId } = lineCosts[i];
        return {
            type: 'income',
            amount: recognizedAmount,
            description: `Sale: ${line.name}`,
            category: line.category,
            date,
            status,
            transactionCategory: 'sale',
            paymentMethod,
            vendorCustomer: customerName || undefined,
            reference,
            locationId,
            ...(inventoryItemId ? { inventoryItemId, costOfGoodsSold: totalCost, unitsSold: line.quantity } : {}),
            ...(serviceId ? { serviceId } : {}),
            ...(lineDiscounts[i] > 0 ? { discountAmount: lineDiscounts[i] } : {}),
            ...(staffId ? { staffId, staffNameLabel } : {}),
        };
    });

    if (saleType === 'deposit' && depositAmount > 0) {
        transactions.push({
            type: 'income',
            amount: depositAmount,
            description: 'Deposit received',
            category: 'Sales',
            date,
            status: 'paid',
            transactionCategory: 'sale',
            paymentMethod,
            vendorCustomer: customerName || undefined,
            reference,
            locationId,
            ...(staffId ? { staffId, staffNameLabel } : {}),
        });
    }

    const receiptLines: ReceiptLine[] = cart.map((line, i) => ({
        name: line.name,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineTotal: lineAmounts[i],
    }));

    return { transactions, inventoryUpdates, subtotal, discountAmount, total, receiptLines };
}
