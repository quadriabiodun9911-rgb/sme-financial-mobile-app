import { buildCheckoutResult, CartLine, CheckoutValidationError } from '../utils/checkoutCart';
import { InventoryItem, SavedRecipe } from '../types';

function item(overrides: Partial<InventoryItem> = {}): InventoryItem {
    return {
        id: 'dish-1',
        name: 'Jollof Rice & Chicken',
        category: 'Food',
        quantity: 50,
        unit: 'plate',
        costPrice: 0,
        sellingPrice: 2500,
        lowStockThreshold: 5,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        ...overrides,
    };
}

function recipe(overrides: Partial<SavedRecipe> = {}): SavedRecipe {
    return {
        id: 'r1',
        name: 'Jollof Rice & Chicken',
        sellingPrice: 2500,
        ingredients: [
            { name: 'Rice', quantity: 2, costPerUnit: 300, inventoryItemId: 'rice' },
            { name: 'Chicken', quantity: 1, costPerUnit: 800, inventoryItemId: 'chicken' },
        ],
        foodCostPct: 56,
        verdict: 'caution',
        createdAt: '2026-01-01T00:00:00.000Z',
        linkedInventoryItemId: 'dish-1',
        ...overrides,
    };
}

const baseInput = (cart: CartLine[], inventory: InventoryItem[], savedRecipes?: SavedRecipe[]) => ({
    cart,
    discountType: 'fixed' as const,
    discountValue: 0,
    paymentMethod: 'cash' as const,
    saleType: 'full' as const,
    date: '2026-01-05',
    inventory,
    savedRecipes,
});

describe('buildCheckoutResult ingredient-level stock depletion', () => {
    it('deducts recipe ingredients scaled by units sold, on top of the dish\'s own stock', () => {
        const inventory = [
            item({ id: 'dish-1', quantity: 50 }),
            item({ id: 'rice', name: 'Rice', quantity: 100, unit: 'cup', costPrice: 300 }),
            item({ id: 'chicken', name: 'Chicken', quantity: 20, unit: 'piece', costPrice: 800 }),
        ];
        const cart: CartLine[] = [{ kind: 'product', id: 'dish-1', name: 'Jollof Rice & Chicken', quantity: 3, unitPrice: 2500, category: 'Food' }];
        const result = buildCheckoutResult(baseInput(cart, inventory, [recipe()]));

        const dishUpdate = result.inventoryUpdates.find(u => u.id === 'dish-1');
        const riceUpdate = result.inventoryUpdates.find(u => u.id === 'rice');
        const chickenUpdate = result.inventoryUpdates.find(u => u.id === 'chicken');
        expect(dishUpdate?.quantity).toBe(47); // 50 - 3 sold
        expect(riceUpdate?.quantity).toBe(94); // 100 - (2 * 3)
        expect(chickenUpdate?.quantity).toBe(17); // 20 - (1 * 3)
    });

    it('aggregates ingredient need across two different dishes sharing an ingredient', () => {
        const inventory = [
            item({ id: 'dish-1', quantity: 50 }),
            item({ id: 'dish-2', name: 'Fried Rice & Chicken', quantity: 50 }),
            item({ id: 'rice', name: 'Rice', quantity: 100, unit: 'cup', costPrice: 300 }),
            item({ id: 'chicken', name: 'Chicken', quantity: 20, unit: 'piece', costPrice: 800 }),
        ];
        const cart: CartLine[] = [
            { kind: 'product', id: 'dish-1', name: 'Jollof Rice & Chicken', quantity: 2, unitPrice: 2500, category: 'Food' },
            { kind: 'product', id: 'dish-2', name: 'Fried Rice & Chicken', quantity: 1, unitPrice: 2500, category: 'Food' },
        ];
        const recipes = [recipe(), recipe({ id: 'r2', linkedInventoryItemId: 'dish-2', ingredients: [
            { name: 'Rice', quantity: 2, costPerUnit: 300, inventoryItemId: 'rice' },
            { name: 'Chicken', quantity: 1, costPerUnit: 800, inventoryItemId: 'chicken' },
        ] })];
        const result = buildCheckoutResult(baseInput(cart, inventory, recipes));

        const riceUpdate = result.inventoryUpdates.find(u => u.id === 'rice');
        // (2 cups * 2 dish-1) + (2 cups * 1 dish-2) = 6 cups total
        expect(riceUpdate?.quantity).toBe(94);
    });

    it('combines correctly when the ingredient is ALSO sold directly as its own retail line', () => {
        const inventory = [
            item({ id: 'dish-1', quantity: 50 }),
            item({ id: 'rice', name: 'Rice', quantity: 100, unit: 'cup', costPrice: 300, sellingPrice: 350 }),
            item({ id: 'chicken', name: 'Chicken', quantity: 20, unit: 'piece', costPrice: 800 }),
        ];
        const cart: CartLine[] = [
            { kind: 'product', id: 'dish-1', name: 'Jollof Rice & Chicken', quantity: 1, unitPrice: 2500, category: 'Food' },
            { kind: 'product', id: 'rice', name: 'Rice', quantity: 10, unitPrice: 350, category: 'Food' }, // sold as raw rice too
        ];
        const result = buildCheckoutResult(baseInput(cart, inventory, [recipe()]));

        const riceUpdate = result.inventoryUpdates.find(u => u.id === 'rice');
        // 10 sold directly + 2 via the recipe = 12 total consumed, one merged update
        expect(result.inventoryUpdates.filter(u => u.id === 'rice')).toHaveLength(1);
        expect(riceUpdate?.quantity).toBe(88);
    });

    it('throws when an ingredient does not have enough stock to prepare the order', () => {
        const inventory = [
            item({ id: 'dish-1', quantity: 50 }),
            item({ id: 'rice', name: 'Rice', quantity: 100, unit: 'cup', costPrice: 300 }),
            item({ id: 'chicken', name: 'Chicken', quantity: 2, unit: 'piece', costPrice: 800 }), // only 2 left
        ];
        const cart: CartLine[] = [{ kind: 'product', id: 'dish-1', name: 'Jollof Rice & Chicken', quantity: 5, unitPrice: 2500, category: 'Food' }];
        expect(() => buildCheckoutResult(baseInput(cart, inventory, [recipe()])))
            .toThrow(CheckoutValidationError);
    });

    it('does nothing extra for a product with no matching recipe (backward compatible)', () => {
        const inventory = [item({ id: 'dish-1', quantity: 50 })];
        const cart: CartLine[] = [{ kind: 'product', id: 'dish-1', name: 'Jollof Rice & Chicken', quantity: 1, unitPrice: 2500, category: 'Food' }];
        const result = buildCheckoutResult(baseInput(cart, inventory, [recipe({ linkedInventoryItemId: 'some-other-dish' })]));
        expect(result.inventoryUpdates).toHaveLength(1);
        expect(result.inventoryUpdates[0].id).toBe('dish-1');
    });

    it('does nothing when savedRecipes is omitted entirely', () => {
        const inventory = [item({ id: 'dish-1', quantity: 50 })];
        const cart: CartLine[] = [{ kind: 'product', id: 'dish-1', name: 'Jollof Rice & Chicken', quantity: 1, unitPrice: 2500, category: 'Food' }];
        const result = buildCheckoutResult(baseInput(cart, inventory, undefined));
        expect(result.inventoryUpdates).toHaveLength(1);
    });

    it('ignores a legacy ingredient with no inventoryItemId rather than crashing', () => {
        const inventory = [
            item({ id: 'dish-1', quantity: 50 }),
            item({ id: 'chicken', name: 'Chicken', quantity: 20, unit: 'piece', costPrice: 800 }),
        ];
        const cart: CartLine[] = [{ kind: 'product', id: 'dish-1', name: 'Jollof Rice & Chicken', quantity: 1, unitPrice: 2500, category: 'Food' }];
        const legacyRecipe = recipe({ ingredients: [
            { name: 'Rice', quantity: 2, costPerUnit: 300 }, // no inventoryItemId -- pre-existing recipe
            { name: 'Chicken', quantity: 1, costPerUnit: 800, inventoryItemId: 'chicken' },
        ] });
        const result = buildCheckoutResult(baseInput(cart, inventory, [legacyRecipe]));
        const chickenUpdate = result.inventoryUpdates.find(u => u.id === 'chicken');
        expect(chickenUpdate?.quantity).toBe(19);
        expect(result.inventoryUpdates.find(u => u.id === 'rice')).toBeUndefined();
    });
});
