-- Closes a write-role gap on locations/services/open_tabs found during a
-- security review: every other workspace table's INSERT/UPDATE/DELETE
-- policies were made role-aware by 022_role_aware_workspace_writes.sql (and
-- extended for owner by 041_owner_role_rls_fixes.sql), and the same gap on
-- currency_accounts was closed by 042_currency_accounts_role_aware_writes.sql
-- -- but locations (054_locations_table.sql) and services
-- (056_services_table.sql) landed AFTER 042, and open_tabs
-- (058_open_tabs_table.sql) landed after all three, and none of them were
-- ever folded into a role-aware migration. All three still ship with only
-- 017_workspace_rls_for_team_members.sql's original "owner OR any active
-- team member" check, with no role check at all.
--
-- The result: a 'viewer' (per rolePermissions.ts's canWriteBusinessData,
-- documented as never having write access anywhere) or an
-- 'external_accountant' (canWriteBusinessData limits this role to writing
-- transactions only) can still INSERT/UPDATE/DELETE rows in locations,
-- services or open_tabs for a business they were invited into, via any
-- direct Supabase call that bypasses the app's own UI-level role gating --
-- wiping the service catalog, deleting store locations, or clearing
-- in-progress checkout tabs.
--
-- Fix: the same per-table write_roles shape 022 already uses, picking the
-- tier each table actually belongs to rather than reusing one set for all
-- three:
--
--   locations, services
--       -- accountant, manager, admin (+ the row's own owner via user_id).
--       Deliberately EXCLUDES staff: per the isStaffRole gating in
--       OptimizedContexts.tsx's save effects for locations/services ("staff
--       can SEE/filter by existing locations ... but can't add/edit/delete
--       one -- opening a new branch is an owner/manager decision" / "adding/
--       editing/removing a service is an owner/manager decision"), the app
--       itself already treats writing to these two as an owner/manager-tier
--       action, same tier as 042 used for currency_accounts.
--   open_tabs
--       -- accountant, manager, admin, staff (+ owner). Per the same file's
--       comment on open_tabs' save effect, adding to or closing a tab IS
--       routine staff work (ringing up a sale), the same tier 022 already
--       grants staff on transactions/invoices/inventory -- so this migration
--       does NOT lock staff out of open_tabs while fixing the viewer/
--       external_accountant gap.
--
-- external_accountant and viewer are excluded from all three tables' writes
-- in every case, matching canWriteBusinessData (role !== 'viewer' &&
-- role !== 'external_accountant') and 022's note that external_accountant's
-- only write surface anywhere is transactions.
--
-- SELECT is deliberately left untouched, same rationale as 022/042: read
-- restriction is a separate, higher-risk change.
--
-- Idempotent: drops and recreates by fixed policy name, safe to re-run.

DROP POLICY IF EXISTS "workspace_insert" ON locations;
DROP POLICY IF EXISTS "workspace_update" ON locations;
DROP POLICY IF EXISTS "workspace_delete" ON locations;

CREATE POLICY "workspace_insert" ON locations FOR INSERT
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = locations.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin']::text[])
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
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin']::text[])
        )
    )
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = locations.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin']::text[])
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
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin']::text[])
        )
    );

DROP POLICY IF EXISTS "workspace_insert" ON services;
DROP POLICY IF EXISTS "workspace_update" ON services;
DROP POLICY IF EXISTS "workspace_delete" ON services;

CREATE POLICY "workspace_insert" ON services FOR INSERT
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = services.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin']::text[])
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
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin']::text[])
        )
    )
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = services.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin']::text[])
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
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin']::text[])
        )
    );

DROP POLICY IF EXISTS "workspace_insert" ON open_tabs;
DROP POLICY IF EXISTS "workspace_update" ON open_tabs;
DROP POLICY IF EXISTS "workspace_delete" ON open_tabs;

CREATE POLICY "workspace_insert" ON open_tabs FOR INSERT
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = open_tabs.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin', 'staff']::text[])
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
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin', 'staff']::text[])
        )
    )
    WITH CHECK (
        user_id::text = auth.uid()::text
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id::text = open_tabs.user_id::text
              AND tm.member_user_id::text = auth.uid()::text
              AND tm.status = 'active'
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin', 'staff']::text[])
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
              AND tm.role = ANY(ARRAY['accountant', 'manager', 'admin', 'staff']::text[])
        )
    );
