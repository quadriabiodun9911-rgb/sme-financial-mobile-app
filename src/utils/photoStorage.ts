/**
 * Shared core behind every photo-upload feature in this app (see
 * salePhotos.ts's proof-of-goods photos and itemPhotos.ts's inventory
 * item photos) -- base64 decoding and the generic Supabase Storage
 * upload/signed-URL calls, with no bucket-specific knowledge of its own.
 */
import { supabase } from './supabase';

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Pure and platform-independent (no atob/Buffer -- neither is guaranteed
// to exist in a Hermes/React Native runtime). Ignores whitespace/newlines
// defensively; expo-image-picker's own base64 output never has any, but a
// hand-typed or copy-pasted string in a test might.
export function decodeBase64(base64: string): Uint8Array {
    const clean = base64.replace(/[^A-Za-z0-9+/=]/g, '');
    const withoutPadding = clean.replace(/=+$/, '');
    const byteLength = Math.floor((withoutPadding.length * 6) / 8);
    const bytes = new Uint8Array(byteLength);

    let bitBuffer = 0;
    let bitCount = 0;
    let byteIndex = 0;
    for (let i = 0; i < withoutPadding.length; i++) {
        const value = BASE64_CHARS.indexOf(withoutPadding[i]);
        if (value === -1) continue;
        bitBuffer = (bitBuffer << 6) | value;
        bitCount += 6;
        if (bitCount >= 8) {
            bitCount -= 8;
            bytes[byteIndex++] = (bitBuffer >> bitCount) & 0xff;
        }
    }
    return bytes;
}

export function photoFileExt(contentType: string): string {
    return contentType === 'image/png' ? 'png' : 'jpg';
}

export interface UploadPhotoResult {
    ok: boolean;
    path?: string;
    error?: string;
}

// Every function here is called from a screen that has to keep working --
// gracefully falling back, never hanging -- when the network drops or
// Supabase isn't reachable, so every call is wrapped to always resolve to
// a clean ok/error result, never a rejected promise.
export async function uploadPhoto(bucket: string, path: string, base64: string, contentType: string, upsert: boolean = false): Promise<UploadPhotoResult> {
    try {
        const bytes = decodeBase64(base64);
        if (bytes.length === 0) return { ok: false, error: 'No photo data to upload.' };
        const { error } = await supabase.storage.from(bucket).upload(path, bytes, { contentType, upsert });
        if (error) return { ok: false, error: error.message };
        return { ok: true, path };
    } catch (e: any) {
        return { ok: false, error: e?.message || 'Could not upload the photo. Please try again.' };
    }
}

// Signed, time-limited read access -- every bucket this app uses is
// private, so every view of a photo requests a fresh URL rather than
// persisting one that would eventually expire while still referenced.
export async function getPhotoSignedUrl(bucket: string, path: string, expiresInSeconds: number = 3600): Promise<string | null> {
    try {
        const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, expiresInSeconds);
        if (error || !data?.signedUrl) return null;
        return data.signedUrl;
    } catch {
        return null;
    }
}
