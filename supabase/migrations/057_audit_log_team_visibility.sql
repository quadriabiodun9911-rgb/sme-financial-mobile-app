-- audit_logs was deliberately left out of 017_workspace_rls_for_team_members.sql
-- as "per-account, not shared business data" -- true for LOGIN/PIN_CHANGE, but
-- not for the business-data-change actions this same table also records
-- (TRANSACTION_DELETE, INVOICE_DELETE, INVENTORY_DELETE, BILL_DELETE, ...).
-- Those are exactly what a business owner needs visibility into when an
-- invited team member (e.g. a sales rep running the store while the owner
-- is away) might be covering a shortfall by deleting the record of it --
-- and today they can't: every row is keyed only by the acting user's own
-- id, with RLS restricting SELECT to `user_id = auth.uid()`, so the
-- screen's own copy has to admit "a teammate's actions appear only in
-- their own log." The owner querying their own log never sees a
-- teammate's deletes at all.
--
-- Fix: add owner_user_id (which workspace this entry belongs to -- see
-- storage.ts's getWorkspaceOwnerId, same column name/meaning used
-- elsewhere, e.g. incoming_payments) and actor_email (denormalized at
-- write time, not joined at read time, so the record of who did something
-- survives that person later being removed from the team). Existing rows
-- backfill owner_user_id to their own user_id -- the best available
-- default, and already correct for every row logged by an owner acting on
-- their own workspace; only pre-existing rows logged by a team member
-- can't be retroactively attributed to the right workspace without data
-- this table never captured, and are left as owner-private, same as today.
--
-- New SELECT policy: the workspace owner, or an ACTIVE 'admin' team member
-- of that workspace, can read every row tagged with that owner_user_id --
-- additive, not a replacement, so every individual (including 'staff')
-- keeps being able to see their own full history via the existing
-- "own user_id" policy. New INSERT check: owner_user_id must be either the
-- caller's own id or a workspace they're an active team member of -- so no
-- caller can tag a fabricated entry onto a workspace they don't belong to.

ALTER TABLE audit_logs
    ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS actor_email TEXT;

UPDATE audit_logs SET owner_user_id = user_id WHERE owner_user_id IS NULL;

DO $$
DECLARE
    pol RECORD;
BEGIN
    FOR pol IN SELECT policyname FROM pg_policies WHERE tablename = 'audit_logs' LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON audit_logs', pol.policyname);
    END LOOP;
END $$;

CREATE POLICY "audit_logs_select_own_or_workspace"
    ON audit_logs FOR SELECT
    USING (
        user_id = auth.uid()
        OR owner_user_id = auth.uid()
        OR EXISTS (
            SELECT 1 FROM team_members tm
            WHERE tm.owner_user_id = audit_logs.owner_user_id
              AND tm.member_user_id = auth.uid()
              AND tm.status = 'active'
              AND tm.role = 'admin'
        )
    );

CREATE POLICY "audit_logs_insert_own"
    ON audit_logs FOR INSERT
    WITH CHECK (
        user_id = auth.uid()
        AND (
            owner_user_id = auth.uid()
            OR EXISTS (
                SELECT 1 FROM team_members tm
                WHERE tm.owner_user_id = audit_logs.owner_user_id
                  AND tm.member_user_id = auth.uid()
                  AND tm.status = 'active'
            )
        )
    );

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
