-- Proof-of-goods photos -- a cashier can photograph what was handed over
-- right after a Checkout product sale (src/utils/salePhotos.ts,
-- Transaction.photoUrl). PRIVATE bucket, deliberately -- these photos show
-- real customers' purchases and (via the folder name) which business they
-- belong to, so unlike a typical "public assets" bucket this is read only
-- via a short-lived signed URL (createSignedUrl), never a public one.
--
-- Object path shape: "{owner_user_id}/{filename}" -- the first path
-- segment is checked against auth.uid()/team membership below, the exact
-- same "owner or active team member" RLS shape every table in this app
-- already uses (see e.g. 054_locations_table.sql), just expressed against
-- storage.objects' own columns instead of a owner_user_id column.

INSERT INTO storage.buckets (id, name, public)
VALUES ('sale-photos', 'sale-photos', false)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "sale_photos_workspace_insert" ON storage.objects FOR INSERT
    WITH CHECK (
        bucket_id = 'sale-photos'
        AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR EXISTS (
                SELECT 1 FROM team_members tm
                WHERE tm.owner_user_id::text = (storage.foldername(name))[1]
                  AND tm.member_user_id::text = auth.uid()::text
                  AND tm.status = 'active'
            )
        )
    );

CREATE POLICY "sale_photos_workspace_select" ON storage.objects FOR SELECT
    USING (
        bucket_id = 'sale-photos'
        AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR EXISTS (
                SELECT 1 FROM team_members tm
                WHERE tm.owner_user_id::text = (storage.foldername(name))[1]
                  AND tm.member_user_id::text = auth.uid()::text
                  AND tm.status = 'active'
            )
        )
    );

CREATE POLICY "sale_photos_workspace_delete" ON storage.objects FOR DELETE
    USING (
        bucket_id = 'sale-photos'
        AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR EXISTS (
                SELECT 1 FROM team_members tm
                WHERE tm.owner_user_id::text = (storage.foldername(name))[1]
                  AND tm.member_user_id::text = auth.uid()::text
                  AND tm.status = 'active'
            )
        )
    );
