import { buildCatalogFromSelection } from '../utils/storefront';
import { InventoryItem, ServiceItem } from '../types';

function item(overrides: Partial<InventoryItem> = {}): InventoryItem {
    return {
        id: 'i1', name: 'Ankara Fabric', category: 'Fabric', quantity: 10, unit: 'yards',
        costPrice: 500, sellingPrice: 1400, lowStockThreshold: 2,
        createdAt: '2026-01-01', updatedAt: '2026-01-01', ...overrides,
    };
}

function service(overrides: Partial<ServiceItem> = {}): ServiceItem {
    return {
        id: 's1', name: 'Haircut', price: 3000, category: 'Grooming',
        createdAt: '2026-01-01', updatedAt: '2026-01-01', ...overrides,
    };
}

describe('buildCatalogFromSelection', () => {
    it('includes only selected, sellable products and all selected services', () => {
        const inventory = [item({ id: 'i1' }), item({ id: 'i2', name: 'Lace', sellingPrice: 5000 })];
        const services = [service({ id: 's1' })];
        const catalog = buildCatalogFromSelection(inventory, services, new Set(['i1', 's1']));
        expect(catalog).toHaveLength(2);
        expect(catalog.find(c => c.id === 'i1')).toMatchObject({ kind: 'product', name: 'Ankara Fabric', price: 1400 });
        expect(catalog.find(c => c.id === 's1')).toMatchObject({ kind: 'service', name: 'Haircut', price: 3000 });
        expect(catalog.find(c => c.id === 'i2')).toBeUndefined();
    });

    it('excludes a selected product with no selling price set', () => {
        const inventory = [item({ id: 'i1', sellingPrice: 0 })];
        const catalog = buildCatalogFromSelection(inventory, [], new Set(['i1']));
        expect(catalog).toHaveLength(0);
    });

    it('returns an empty catalog when nothing is selected', () => {
        const catalog = buildCatalogFromSelection([item()], [service()], new Set());
        expect(catalog).toHaveLength(0);
    });
});
