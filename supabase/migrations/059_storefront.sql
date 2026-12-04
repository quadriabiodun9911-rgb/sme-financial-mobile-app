-- Customer-facing storefront for online sellers (src/utils/storefront.ts,
-- src/types/index.ts's StorefrontCatalogItem/StorefrontOrder). Two tables,
-- each with its own narrow RLS shape -- deliberately NOT the usual
-- "owner or active team member, JSONB blob" pattern every other entity
-- table in this app uses, because an ANONYMOUS customer (no auth.uid() at
-- all) needs to read the catalog and insert an order here, which no other
-- table in this app allows.
--
-- storefront_settings: one row per business, holding ONLY the curated,
-- public-safe fields a storefront page needs (business name, currency, a
-- name/price/category snapshot per catalog item) -- never the real
-- inventory/services rows, which carry cost price, batches and supplier
-- data that must never be exposed to a public, unauthenticated read.
CREATE TABLE IF NOT EXISTS storefront_settings (
    owner_user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT false,
    business_name TEXT,
    currency TEXT,
    catalog JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMP DEFAULT NOW()
);

ALTER TABLE storefront_settings ENABLE ROW LEVEL SECURITY;

-- Public can read an ENABLED storefront's catalog with no auth at all;
-- the owner (or an active team member) can always read their own row,
-- including while it's disabled/still being set up.
CREATE POLICY "public_or_workspace_select" ON storefront_settings FOR SELECT
    USING (
        enabled = true
        OR owner_user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = storefront_settings.owner_user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_insert" ON storefront_settings FOR INSERT
    WITH CHECK (
        owner_user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = storefront_settings.owner_user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_update" ON storefront_settings FOR UPDATE
    USING (
        owner_user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = storefront_settings.owner_user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    )
    WITH CHECK (
        owner_user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = storefront_settings.owner_user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

-- storefront_orders: what a customer submits from the public page. INSERT
-- is open to anyone (no auth.uid() check -- there is no session to check),
-- gated only by the target storefront actually existing and being
-- enabled, so this can't be used to spam an arbitrary/disabled/nonexistent
-- account. SELECT/UPDATE/DELETE stay owner-workspace-only, same as every
-- other business table -- a customer can create an order but never read
-- it, or any other business's orders, back.
CREATE TABLE IF NOT EXISTS storefront_orders (
    id TEXT PRIMARY KEY,
    owner_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    customer_name TEXT NOT NULL,
    customer_phone TEXT,
    customer_address TEXT,
    items JSONB NOT NULL,
    total NUMERIC NOT NULL,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS storefront_orders_owner_user_id_idx ON storefront_orders(owner_user_id);

ALTER TABLE storefront_orders ENABLE ROW LEVEL SECURITY;

CREATE POLICY "public_insert_to_enabled_storefront" ON storefront_orders FOR INSERT
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM storefront_settings ss
            WHERE ss.owner_user_id = storefront_orders.owner_user_id
              AND ss.enabled = true
        )
    );

CREATE POLICY "workspace_select" ON storefront_orders FOR SELECT
    USING (
        owner_user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = storefront_orders.owner_user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_update" ON storefront_orders FOR UPDATE
    USING (
        owner_user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = storefront_orders.owner_user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    )
    WITH CHECK (
        owner_user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = storefront_orders.owner_user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_delete" ON storefront_orders FOR DELETE
    USING (
        owner_user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = storefront_orders.owner_user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );
