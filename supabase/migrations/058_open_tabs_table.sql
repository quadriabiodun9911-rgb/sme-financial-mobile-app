-- Open Tabs -- Checkout's running tabs/table management (src/types/index.ts's
-- OpenTab). A tab holds items added over the course of a visit (a restaurant
-- table ordering more rounds, a bar customer adding a round) until the
-- cashier closes it out through the normal checkout flow; this table only
-- ever holds CURRENTLY open tabs -- closing one deletes its row here, since
-- the Transaction rows checkout produces are the permanent record from that
-- point on.
--
-- Same JSONB-blob-per-row shape as locations (054_locations_table.sql) /
-- services (056_services_table.sql), and ships directly with the current
-- "owner OR active team member" RLS shape those two already use, so any
-- team member ringing up sales sees and can add to the same open tabs.

CREATE TABLE IF NOT EXISTS open_tabs (
    id TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    data JSONB NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS open_tabs_user_id_idx ON open_tabs(user_id);

ALTER TABLE open_tabs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "workspace_select" ON open_tabs FOR SELECT
    USING (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = open_tabs.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_insert" ON open_tabs FOR INSERT
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = open_tabs.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_update" ON open_tabs FOR UPDATE
    USING (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = open_tabs.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    )
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = open_tabs.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );

CREATE POLICY "workspace_delete" ON open_tabs FOR DELETE
    USING (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = open_tabs.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
        )
    );
