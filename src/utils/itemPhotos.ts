/**
 * Inventory item photos -- a picture attached to the InventoryItem itself
 * (set from InventoryScreen's edit form), so a cashier can spot the right
 * product by sight in Checkout's product grid instead of reading through a
 * list of similar-sounding names. A separate, purely visual aid from
 * salePhotos.ts's proof-of-goods photos: this is one photo per CATALOG
 * ITEM, replaced in place whenever it's changed; that one is a fresh,
 * never-overwritten record per SALE. Stored in its own private bucket
 * (`item-photos`, see migration 061_item_photos_bucket.sql) rather than
 * sale-photos', since mixing "what this product generally looks like"
 * with "what got handed over in this specific dispute" under one bucket
 * would make neither easy to reason about or clean up independently.
 */
import { uploadPhoto, getPhotoSignedUrl, photoFileExt, UploadPhotoResult } from './photoStorage';

// Deterministic, one-per-item path (not a per-upload random name like
// sale-photos) -- `upsert: true` below means re-uploading a new photo for
// the same item REPLACES it in place, so there's never an orphaned old
// photo left behind in Storage after a cashier retakes it.
export async function uploadInventoryItemPhoto(ownerUserId: string, itemId: string, base64: string, contentType: string = 'image/jpeg'): Promise<UploadPhotoResult> {
    const path = `${ownerUserId}/${itemId}.${photoFileExt(contentType)}`;
    return uploadPhoto('item-photos', path, base64, contentType, true);
}

export async function getInventoryItemPhotoSignedUrl(path: string, expiresInSeconds: number = 3600): Promise<string | null> {
    return getPhotoSignedUrl('item-photos', path, expiresInSeconds);
}
