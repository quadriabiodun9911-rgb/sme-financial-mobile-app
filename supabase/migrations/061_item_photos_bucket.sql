-- Inventory item photos -- a picture attached to the product itself (set
-- from InventoryScreen), so a cashier can find the right item by sight in
-- Checkout's product grid (src/utils/itemPhotos.ts, InventoryItem.photoUrl).
-- PRIVATE bucket, same reasoning as sale-photos (060_sale_photos_bucket.sql):
-- read only via a short-lived signed URL, never a public one.
--
-- Object path shape: "{owner_user_id}/{item_id}.{ext}" -- one path per
-- item, upserted in place when the photo is replaced, which is why this
-- (unlike sale-photos) also needs an UPDATE policy on storage.objects.

INSERT INTO storage.buckets (id, name, public)
VALUES ('item-photos', 'item-photos', false)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "item_photos_workspace_insert" ON storage.objects FOR INSERT
    WITH CHECK (
        bucket_id = 'item-photos'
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

CREATE POLICY "item_photos_workspace_select" ON storage.objects FOR SELECT
    USING (
        bucket_id = 'item-photos'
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

CREATE POLICY "item_photos_workspace_update" ON storage.objects FOR UPDATE
    USING (
        bucket_id = 'item-photos'
        AND (
            (storage.foldername(name))[1] = auth.uid()::text
            OR EXISTS (
                SELECT 1 FROM team_members tm
                WHERE tm.owner_user_id::text = (storage.foldername(name))[1]
                  AND tm.member_user_id::text = auth.uid()::text
                  AND tm.status = 'active'
            )
        )
    )
    WITH CHECK (
        bucket_id = 'item-photos'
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

CREATE POLICY "item_photos_workspace_delete" ON storage.objects FOR DELETE
    USING (
        bucket_id = 'item-photos'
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
