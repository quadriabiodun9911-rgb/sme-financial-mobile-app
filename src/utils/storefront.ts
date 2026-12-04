/**
 * Customer-facing storefront for online sellers -- a public page (no login,
 * no app install) where a business's customer picks from a curated catalog
 * and submits an order, which lands in this business's Online Orders inbox
 * to fulfil. Deliberately NOT a payment gateway integration (see
 * OnlineOrdersScreen/StorefrontScreen's own comments) -- this closes the
 * "a business has no public storefront at all" gap, not the separate,
 * much larger "take a card payment from an anonymous web visitor" one.
 *
 * Two tables back this (see migration 059_storefront.sql):
 *  - storefront_settings: one row per business, holding ONLY a curated,
 *    public-safe name/price/category snapshot (never the real Inventory/
 *    ServiceItem rows, which carry cost price and supplier data).
 *  - storefront_orders: what a customer submits. Insertable by anyone (no
 *    session), readable/updatable only by the business's own workspace.
 *
 * No AsyncStorage mirror, no offline queue, unlike every entity in
 * storage.ts -- managing a public storefront is a deliberate, occasional
 * owner action taken while online, not routine data entry a cashier needs
 * to keep working through a dropped connection for.
 */
import { supabase } from './supabase';
import { InventoryItem, ServiceItem, StorefrontCatalogItem, StorefrontOrder, StorefrontOrderItem, StorefrontOrderStatus } from '../types';

export interface StorefrontSettings {
    ownerUserId: string;
    enabled: boolean;
    businessName: string;
    currency: string;
    catalog: StorefrontCatalogItem[];
}

// Pure and side-effect free -- builds the public-safe catalog snapshot from
// whichever real inventory/service ids the owner picked in
// StorefrontSettingsScreen's checklist. Only carries sellable items
// (sellingPrice > 0 for a product) since a public customer can't usefully
// order something with no price.
export function buildCatalogFromSelection(
    inventory: InventoryItem[],
    services: ServiceItem[],
    selectedIds: Set<string>,
): StorefrontCatalogItem[] {
    const fromInventory: StorefrontCatalogItem[] = inventory
        .filter(i => selectedIds.has(i.id) && (i.sellingPrice ?? 0) > 0)
        .map(i => ({ id: i.id, kind: 'product' as const, name: i.name, price: i.sellingPrice ?? 0, category: i.category }));
    const fromServices: StorefrontCatalogItem[] = services
        .filter(s => selectedIds.has(s.id))
        .map(s => ({ id: s.id, kind: 'service' as const, name: s.name, price: s.price, category: s.category }));
    return [...fromInventory, ...fromServices];
}

function genOrderId(): string {
    return `sfo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// Every function below is called from a screen (including the PUBLIC,
// unauthenticated StorefrontScreen) that has to keep working -- gracefully
// falling back, never hanging -- when the network drops, Supabase isn't
// reachable, or the client throws outright rather than returning a clean
// {error}. Every call is wrapped so a failure here always resolves to a
// clear "no/empty/failed" result, never a rejected promise a caller's
// `await` would need its own try/catch for.
export async function fetchStorefrontSettings(ownerUserId: string): Promise<StorefrontSettings | null> {
    try {
        const { data, error } = await supabase
            .from('storefront_settings')
            .select('owner_user_id, enabled, business_name, currency, catalog')
            .eq('owner_user_id', ownerUserId)
            .maybeSingle();
        if (error || !data) return null;
        return {
            ownerUserId: data.owner_user_id,
            enabled: data.enabled,
            businessName: data.business_name ?? '',
            currency: data.currency ?? '',
            catalog: (data.catalog as StorefrontCatalogItem[]) ?? [],
        };
    } catch {
        return null;
    }
}

export async function publishStorefrontSettings(settings: StorefrontSettings): Promise<{ ok: boolean; error?: string }> {
    try {
        const { error } = await supabase.from('storefront_settings').upsert({
            owner_user_id: settings.ownerUserId,
            enabled: settings.enabled,
            business_name: settings.businessName,
            currency: settings.currency,
            catalog: settings.catalog,
            updated_at: new Date().toISOString(),
        }, { onConflict: 'owner_user_id' });
        if (error) return { ok: false, error: error.message };
        return { ok: true };
    } catch (e: any) {
        return { ok: false, error: e?.message || 'Could not reach the server. Please try again.' };
    }
}

export interface SubmitStorefrontOrderInput {
    ownerUserId: string;
    customerName: string;
    customerPhone?: string;
    customerAddress?: string;
    items: StorefrontOrderItem[];
    notes?: string;
}

// Called from the PUBLIC StorefrontScreen -- no authenticated session, so
// this relies entirely on storefront_orders' own RLS INSERT policy (which
// itself checks the target storefront exists and is enabled) rather than
// any check performed here.
export async function submitStorefrontOrder(input: SubmitStorefrontOrderInput): Promise<{ ok: boolean; error?: string }> {
    try {
        const total = input.items.reduce((sum, i) => sum + i.price * i.quantity, 0);
        const { error } = await supabase.from('storefront_orders').insert({
            id: genOrderId(),
            owner_user_id: input.ownerUserId,
            customer_name: input.customerName,
            customer_phone: input.customerPhone || null,
            customer_address: input.customerAddress || null,
            items: input.items,
            total,
            notes: input.notes || null,
            status: 'new',
        });
        if (error) return { ok: false, error: error.message };
        return { ok: true };
    } catch (e: any) {
        return { ok: false, error: e?.message || 'Could not reach the server. Please try again.' };
    }
}

function rowToOrder(row: any): StorefrontOrder {
    return {
        id: row.id,
        ownerUserId: row.owner_user_id,
        customerName: row.customer_name,
        customerPhone: row.customer_phone ?? undefined,
        customerAddress: row.customer_address ?? undefined,
        items: row.items as StorefrontOrderItem[],
        total: row.total,
        notes: row.notes ?? undefined,
        status: row.status as StorefrontOrderStatus,
        createdAt: row.created_at,
    };
}

// Owner-side (authenticated) -- lists this workspace's incoming orders,
// newest first.
export async function loadStorefrontOrders(ownerUserId: string): Promise<StorefrontOrder[]> {
    try {
        const { data, error } = await supabase
            .from('storefront_orders')
            .select('id, owner_user_id, customer_name, customer_phone, customer_address, items, total, notes, status, created_at')
            .eq('owner_user_id', ownerUserId)
            .order('created_at', { ascending: false });
        if (error || !data) return [];
        return data.map(rowToOrder);
    } catch {
        return [];
    }
}

export async function updateStorefrontOrderStatus(orderId: string, status: StorefrontOrderStatus): Promise<{ ok: boolean; error?: string }> {
    try {
        const { error } = await supabase.from('storefront_orders').update({ status }).eq('id', orderId);
        if (error) return { ok: false, error: error.message };
        return { ok: true };
    } catch (e: any) {
        return { ok: false, error: e?.message || 'Could not reach the server. Please try again.' };
    }
}
