/**
 * Proof-of-goods photos -- a cashier can photograph what was actually
 * handed over right after completing a Checkout PRODUCT sale (see
 * CheckoutScreen's post-sale capture prompt), for disputes ("the item was
 * damaged/wrong"). Stored in a private Supabase Storage bucket
 * (`sale-photos`, see migration 060_sale_photos_bucket.sql) rather than as
 * a base64 blob inside the transactions table -- that table is already
 * synced via a full-row upsert on every save (see storage.ts's
 * saveTransactions), and a multi-hundred-KB image living inside one row
 * would make every single save of the WHOLE transactions list that much
 * heavier, for every device, every time, forever.
 *
 * Thin wrapper over photoStorage.ts's generic upload/signed-URL core --
 * see itemPhotos.ts for the other bucket this app uses the same core for.
 */
import { uploadPhoto, getPhotoSignedUrl, photoFileExt, UploadPhotoResult } from './photoStorage';

export { decodeBase64 } from './photoStorage';

function genPhotoFileName(contentType: string): string {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${photoFileExt(contentType)}`;
}

// ownerUserId is the first path segment deliberately -- sale-photos'
// own storage.objects RLS policies (migration 060) check exactly this
// segment against auth.uid()/team membership, the same "owner or active
// team member" shape every table in this app already uses. Every upload
// is a distinct path (no upsert) -- unlike an item photo, each is its own
// standalone dispute record, never meant to replace an earlier one.
export async function uploadSalePhoto(ownerUserId: string, base64: string, contentType: string = 'image/jpeg'): Promise<UploadPhotoResult> {
    const path = `${ownerUserId}/${genPhotoFileName(contentType)}`;
    return uploadPhoto('sale-photos', path, base64, contentType, false);
}

export async function getSalePhotoSignedUrl(path: string, expiresInSeconds: number = 3600): Promise<string | null> {
    return getPhotoSignedUrl('sale-photos', path, expiresInSeconds);
}
