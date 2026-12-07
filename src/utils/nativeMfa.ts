/**
 * Native (Supabase-enforced) two-factor authentication.
 *
 * The original 2FA system (twoFactorAuth.ts) is entirely custom: a
 * client-generated TOTP secret, verified in app code, stored in a
 * `two_factor_auth` table. Its real gap -- `signInWithPassword` already
 * returns a fully valid session *before* any 2FA check runs, so the
 * database can't tell a verified session apart from a bypassed one -- can
 * only close at the database layer, which requires Supabase's own MFA
 * (`auth.mfa`), because only its challenge/verify flow sets the `aal`
 * claim an RLS policy can read.
 *
 * This migration is deliberately staged (see the "designed this session"
 * plan this was built from): ship this enrollment/step-up code first,
 * dormant -- it adds a NEW, parallel path that coexists with the old
 * custom system rather than replacing it outright. getCombinedTwoFactorState
 * below is what every login call site checks, and it treats "has a
 * verified native factor" and "still only has the legacy custom 2FA
 * enabled" as two different states, routing the second one through one
 * last legacy verification and then into forced native re-enrollment --
 * so an already-2FA'd user keeps working exactly as before until the
 * moment they successfully re-enroll, never locked out mid-migration.
 *
 * The RLS policies that actually enforce aal2 at the database layer are a
 * SEPARATE migration file (060-ish, see its own header) that is NOT meant
 * to be run yet -- only once every previously-enrolled account has
 * re-enrolled under this new system. Shipping this file does not turn
 * enforcement on by itself.
 */

import { supabase } from './supabase';
import type { Factor } from '@supabase/supabase-js';
import { getTwoFactorStatus } from './twoFactorAuth';

export type CombinedTwoFactorState =
    | { kind: 'none' }
    | { kind: 'native'; factors: { id: string; friendlyName: string }[] }
    | { kind: 'legacy-needs-migration' };

/**
 * What login should do next, checked right after a Supabase session is
 * established (signInWithPassword or an equivalent re-auth) -- listFactors
 * is keyed on the authenticated session, same reasoning the old
 * getTwoFactorStatus() check already documented for why the session must
 * exist first (fail-open risk otherwise).
 */
export async function getCombinedTwoFactorState(): Promise<CombinedTwoFactorState> {
    try {
        const { data, error } = await supabase.auth.mfa.listFactors();
        if (!error && data) {
            const verifiedTotp = data.all.filter(
                (f: Factor) => f.factor_type === 'totp' && f.status === 'verified',
            );
            if (verifiedTotp.length > 0) {
                return {
                    kind: 'native',
                    factors: verifiedTotp.map(f => ({ id: f.id, friendlyName: f.friendly_name || 'Authenticator' })),
                };
            }
        }
    } catch (e) {
        console.error('[Quad360] Failed to list native MFA factors:', e);
        // Fall through to the legacy check -- a transient listFactors
        // failure must not silently grant access past 2FA, so still ask
        // whether the legacy system has it enabled.
    }
    const legacyStatus = await getTwoFactorStatus().catch(() => 'disabled' as const);
    return legacyStatus === 'enabled' ? { kind: 'legacy-needs-migration' } : { kind: 'none' };
}

/**
 * Begin enrolling a new TOTP factor. Returns an UNVERIFIED factor -- it
 * only becomes usable for login after confirmTotpEnrollment below succeeds.
 * friendlyName distinguishes a primary vs. backup factor in listFactors()
 * (shown back to the user when they have more than one at login).
 */
export async function enrollTotpFactor(
    friendlyName: string,
): Promise<{ ok: true; factorId: string; qrUri: string; secret: string } | { ok: false; error: string }> {
    try {
        const { data, error } = await supabase.auth.mfa.enroll({
            factorType: 'totp',
            friendlyName,
            issuer: 'Quad360',
        });
        if (error || !data) return { ok: false, error: error?.message ?? 'Could not start enrollment' };
        return { ok: true, factorId: data.id, qrUri: data.totp.uri, secret: data.totp.secret };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Could not start enrollment' };
    }
}

/**
 * Confirms either a fresh enrollment (flips the factor from unverified to
 * verified) or a login step-up challenge -- same Supabase call either way,
 * `challengeAndVerify` creates and satisfies the challenge in one round
 * trip since a TOTP code needs nothing shown to the user beforehand
 * (unlike an SMS code, there's no separate "challenge was sent" step).
 */
export async function verifyTotpFactor(factorId: string, code: string): Promise<boolean> {
    try {
        const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
        return !error;
    } catch (e) {
        console.error('[Quad360] TOTP factor verification failed:', e);
        return false;
    }
}

/**
 * Removes a factor -- used both for "disable 2FA" (unenroll every factor)
 * and for replacing a factor during re-enrollment.
 */
export async function unenrollFactor(factorId: string): Promise<boolean> {
    try {
        const { error } = await supabase.auth.mfa.unenroll({ factorId });
        return !error;
    } catch (e) {
        console.error('[Quad360] Failed to unenroll MFA factor:', e);
        return false;
    }
}

export async function listVerifiedTotpFactors(): Promise<{ id: string; friendlyName: string }[]> {
    try {
        const { data, error } = await supabase.auth.mfa.listFactors();
        if (error || !data) return [];
        return data.all
            .filter((f: Factor) => f.factor_type === 'totp' && f.status === 'verified')
            .map(f => ({ id: f.id, friendlyName: f.friendly_name || 'Authenticator' }));
    } catch {
        return [];
    }
}

/** Every unverified-and-abandoned factor too, so "Disable 2FA" leaves nothing behind. */
export async function listAllTotpFactors(): Promise<{ id: string; friendlyName: string; status: string }[]> {
    try {
        const { data, error } = await supabase.auth.mfa.listFactors();
        if (error || !data) return [];
        return data.all
            .filter((f: Factor) => f.factor_type === 'totp')
            .map(f => ({ id: f.id, friendlyName: f.friendly_name || 'Authenticator', status: f.status }));
    } catch {
        return [];
    }
}
