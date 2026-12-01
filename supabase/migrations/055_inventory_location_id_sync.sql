-- InventoryItem.locationId (added this same feature, see Location in
-- types/index.ts) was added to the app's type but never to this table or
-- to storage.saveInventory/loadInventory's column mapping -- the exact
-- same gap 053_inventory_pending_deliveries_sync.sql already closed once
-- for pending_deliveries. Any reload that hits the Supabase branch (any
-- signed-in device) silently reconstructed inventory items WITHOUT their
-- location, so a per-location stock view would quietly lose items the
-- moment the app restarted or a second device synced. Existing rows get
-- NULL ("Unassigned"); nothing here is destructive.
ALTER TABLE inventory
    ADD COLUMN IF NOT EXISTS location_id TEXT;
