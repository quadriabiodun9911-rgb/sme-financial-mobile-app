import { computeLocationComparison } from '../src/utils/locationComparison';
import { Transaction, Invoice, InventoryItem, Location } from '../src/types';

const makeLocation = (overrides: Partial<Location> = {}): Location => ({
    id: 'loc-1',
    name: 'Lagos Store',
    isActive: true,
    createdAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
});

const makeTx = (overrides: Partial<Transaction> = {}): Transaction => ({
    id: `tx-${Math.random()}`,
    date: '2026-08-01',
    description: 'Sale',
    type: 'income',
    category: 'Sales',
    amount: 10000,
    status: 'paid',
    ...overrides,
});

const makeInvoice = (overrides: Partial<Invoice> = {}): Invoice => ({
    id: `inv-${Math.random()}`,
    invoiceNumber: 'INV-0001',
    clientName: 'Acme Corp',
    clientEmail: '',
    clientAddress: '',
    issueDate: '2026-08-01',
    dueDate: '2026-08-31',
    lineItems: [],
    notes: '',
    status: 'sent',
    subtotal: 0,
    taxTotal: 0,
    total: 50000,
    createdAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
});

const makeItem = (overrides: Partial<InventoryItem> = {}): InventoryItem => ({
    id: `item-${Math.random()}`,
    name: 'Ankara fabric',
    category: 'Fabric',
    quantity: 10,
    unit: 'yards',
    costPrice: 500,
    sellingPrice: 900,
    lowStockThreshold: 2,
    createdAt: '2024-01-01',
    updatedAt: '2024-01-01',
    ...overrides,
});

describe('computeLocationComparison', () => {
    it('splits revenue, expense and profit per location', () => {
        const lagos = makeLocation({ id: 'loc-lagos', name: 'Lagos' });
        const abuja = makeLocation({ id: 'loc-abuja', name: 'Abuja' });
        const result = computeLocationComparison(
            [lagos, abuja],
            [
                makeTx({ type: 'income', amount: 100000, locationId: 'loc-lagos' }),
                makeTx({ type: 'expense', amount: 40000, locationId: 'loc-lagos' }),
                makeTx({ type: 'income', amount: 60000, locationId: 'loc-abuja' }),
            ],
            [],
            [],
        );

        const lagosRow = result.rows.find(r => r.id === 'loc-lagos')!;
        const abujaRow = result.rows.find(r => r.id === 'loc-abuja')!;
        expect(lagosRow.revenue).toBe(100000);
        expect(lagosRow.expense).toBe(40000);
        expect(lagosRow.profit).toBe(60000);
        expect(abujaRow.revenue).toBe(60000);
        expect(abujaRow.profit).toBe(60000);
    });

    it('only includes active locations as rows', () => {
        const active = makeLocation({ id: 'active', isActive: true });
        const inactive = makeLocation({ id: 'inactive', isActive: false });
        const result = computeLocationComparison([active, inactive], [], [], []);
        expect(result.rows.map(r => r.id)).toEqual(['active']);
    });

    it('does not add an Unassigned row when every record has a location', () => {
        const loc = makeLocation();
        const result = computeLocationComparison(
            [loc],
            [makeTx({ locationId: 'loc-1' })],
            [],
            [],
        );
        expect(result.hasUnassigned).toBe(false);
        expect(result.rows.some(r => r.id === null)).toBe(false);
    });

    it('adds an Unassigned row when a transaction has no location', () => {
        const loc = makeLocation();
        const result = computeLocationComparison(
            [loc],
            [makeTx({ locationId: 'loc-1', amount: 1000 }), makeTx({ amount: 500 })],
            [],
            [],
        );
        expect(result.hasUnassigned).toBe(true);
        const unassigned = result.rows.find(r => r.id === null)!;
        expect(unassigned.name).toBe('Unassigned');
        expect(unassigned.revenue).toBe(500);
    });

    it('computes inventory value per location independently', () => {
        const lagos = makeLocation({ id: 'loc-lagos', name: 'Lagos' });
        const abuja = makeLocation({ id: 'loc-abuja', name: 'Abuja' });
        const result = computeLocationComparison(
            [lagos, abuja],
            [],
            [],
            [
                makeItem({ locationId: 'loc-lagos', quantity: 10, costPrice: 500 }),
                makeItem({ locationId: 'loc-abuja', quantity: 4, costPrice: 1000 }),
            ],
        );
        const lagosRow = result.rows.find(r => r.id === 'loc-lagos')!;
        const abujaRow = result.rows.find(r => r.id === 'loc-abuja')!;
        expect(lagosRow.inventoryValue).toBe(5000);
        expect(lagosRow.inventoryItemCount).toBe(1);
        expect(abujaRow.inventoryValue).toBe(4000);
    });

    it('computes accounts receivable per location from unpaid invoices', () => {
        const loc = makeLocation();
        const result = computeLocationComparison(
            [loc],
            [],
            [makeInvoice({ locationId: 'loc-1', status: 'sent', total: 75000 })],
            [],
        );
        expect(result.rows[0].accountsReceivable).toBeGreaterThan(0);
    });

    it('computes margin percentage from profit over revenue', () => {
        const loc = makeLocation();
        const result = computeLocationComparison(
            [loc],
            [
                makeTx({ type: 'income', amount: 100000, locationId: 'loc-1' }),
                makeTx({ type: 'expense', amount: 25000, locationId: 'loc-1' }),
            ],
            [],
            [],
        );
        expect(result.rows[0].marginPct).toBe(75);
    });

    it('returns 0 margin when a location has no revenue', () => {
        const loc = makeLocation();
        const result = computeLocationComparison([loc], [], [], []);
        expect(result.rows[0].marginPct).toBe(0);
        expect(result.rows[0].revenue).toBe(0);
    });

    it('only counts paid transactions toward revenue and expense', () => {
        const loc = makeLocation();
        const result = computeLocationComparison(
            [loc],
            [
                makeTx({ type: 'income', amount: 100000, locationId: 'loc-1', status: 'paid' }),
                makeTx({ type: 'income', amount: 50000, locationId: 'loc-1', status: 'pending' }),
            ],
            [],
            [],
        );
        expect(result.rows[0].revenue).toBe(100000);
    });
});
