-- Quad360 POS's service catalog (src/types/index.ts's ServiceItem) -- the
-- service-business counterpart to inventory, deliberately a separate table
-- rather than reusing `inventory` with its stock/batch/cost columns left
-- unused. Same JSONB-blob-per-row shape as cash_pockets
-- (005_cash_pockets_table.sql) / locations (054_locations_table.sql), with
-- the current "owner OR active team member" RLS shape from the start.

CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    data JSONB NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS services_user_id_idx ON services(user_id);

ALTER TABLE services ENABLE ROW LEVEL SECURITY;

CREATE POLICY "workspace_select" ON services FOR SELECT
    USING (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = services.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_insert" ON services FOR INSERT
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = services.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_update" ON services FOR UPDATE
    USING (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = services.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    )
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = services.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_delete" ON services FOR DELETE
    USING (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = services.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );
