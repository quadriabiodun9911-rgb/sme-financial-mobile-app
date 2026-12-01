-- Locations -- a business's physical stores/branches (src/types/index.ts's
-- Location). Deliberately NOT the multi-business switcher's `team_members`
-- rows (createBusiness/switchBusiness, Header.tsx) -- those are several
-- entirely separate, siloed businesses under one login. A Location is one
-- of several branches WITHIN a single business: Transaction/Invoice/
-- InventoryItem can optionally carry a locationId, but the business's one
-- Business Health Score, credit score, and lender export stay computed
-- across ALL locations combined, never scored per-location.
--
-- Same JSONB-blob-per-row shape as cash_pockets (005_cash_pockets_table.sql)
-- / currency_accounts (039_currency_accounts.sql), and ships directly with
-- the current "owner OR active team member" RLS shape
-- 017_workspace_rls_for_team_members.sql retrofitted onto the older tables,
-- rather than the owner-only shape 005 originally shipped with.

CREATE TABLE IF NOT EXISTS locations (
    id TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    data JSONB NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS locations_user_id_idx ON locations(user_id);

ALTER TABLE locations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "workspace_select" ON locations FOR SELECT
    USING (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = locations.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_insert" ON locations FOR INSERT
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = locations.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_update" ON locations FOR UPDATE
    USING (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = locations.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    )
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = locations.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_delete" ON locations FOR DELETE
    USING (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = locations.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );
