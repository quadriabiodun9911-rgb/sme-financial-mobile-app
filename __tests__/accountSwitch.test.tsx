// Regression test for the Header in-app account switcher silently leaving
// the browser's live Supabase session on the OUTGOING account while the UI
// moved on as if the switch had succeeded (both accounts then showing the
// OLD account's financial data). The fix lives in `finishAccountSwitch`
// inside src/contexts/OptimizedContexts.tsx -- right after
// supabase.auth.signInWithPassword(...), it now re-reads the live session
// with supabase.auth.getSession() and returns 'not-found' unless that
// session's own email actually matches the account being switched to.
//
// Mocks must be declared before the module under test is imported --
// same convention as __tests__/nativeMfa.test.ts.
const mockSignInWithPassword = jest.fn();
const mockGetSession = jest.fn();
const mockOnAuthStateChange = jest.fn((..._args: any[]) => ({ data: { subscription: { unsubscribe: jest.fn() } } }));

jest.mock('../src/utils/supabase', () => ({
    supabase: {
        auth: {
            signInWithPassword: (...args: any[]) => mockSignInWithPassword(...args),
            getSession: (...args: any[]) => mockGetSession(...args),
            onAuthStateChange: (...args: any[]) => mockOnAuthStateChange(...args),
            signOut: jest.fn(async () => ({ error: null })),
            signUp: jest.fn(),
            updateUser: jest.fn(),
            mfa: { listFactors: jest.fn() },
        },
    },
}));

// AuthProvider's boot effect and finishAccountSwitch only ever touch this
// subset of storage.ts's ~80 exports -- everything else belongs to the
// other providers defined in the same file (Finance/Goal/Invoice/...),
// which this test never mounts, so leaving them out of the mock factory is
// safe: they're simply never referenced at runtime.
const mockLoadProfile = jest.fn();
const mockLoadAuthSecret = jest.fn();
const mockListLocalAccounts = jest.fn();
const mockEnsureActiveAccountRegistered = jest.fn();
const mockClearWorkspaceOwner = jest.fn();
const mockClearLocalFinancialCache = jest.fn();
const mockResolveWorkspaceRole = jest.fn();
const mockSyncFieldEncryptionKey = jest.fn();
const mockSwitchLocalAccountDirect = jest.fn();
const mockSwitchLocalAccount = jest.fn();

jest.mock('../src/utils/storage', () => ({
    loadProfile: (...args: any[]) => mockLoadProfile(...args),
    loadAuthSecret: (...args: any[]) => mockLoadAuthSecret(...args),
    listLocalAccounts: (...args: any[]) => mockListLocalAccounts(...args),
    ensureActiveAccountRegistered: (...args: any[]) => mockEnsureActiveAccountRegistered(...args),
    clearWorkspaceOwner: (...args: any[]) => mockClearWorkspaceOwner(...args),
    clearLocalFinancialCache: (...args: any[]) => mockClearLocalFinancialCache(...args),
    resolveWorkspaceRole: (...args: any[]) => mockResolveWorkspaceRole(...args),
    syncFieldEncryptionKey: (...args: any[]) => mockSyncFieldEncryptionKey(...args),
    // These two ARE the "two local accounts in the registry" -- rather than
    // re-implementing loadLocalAccountRecords/mirrorAccountIntoActiveSlots'
    // own internals, we mock switchLocalAccountDirect/switchLocalAccount
    // directly: the function AuthContext's switchAccountDirect/switchAccount
    // call first. Returning 'ok' stands in for "this email is a registered
    // local account and the on-device registry switch to it succeeded" --
    // exactly the precondition finishAccountSwitch assumes before it ever
    // touches Supabase, and the real-storage.ts behavior being orthogonal
    // to the live-session bug this test targets.
    switchLocalAccountDirect: (...args: any[]) => mockSwitchLocalAccountDirect(...args),
    switchLocalAccount: (...args: any[]) => mockSwitchLocalAccount(...args),
}));

jest.mock('../src/utils/nativeMfa', () => ({
    getCombinedTwoFactorState: jest.fn(async () => ({ kind: 'none' })),
    verifyTotpFactor: jest.fn(),
}));

jest.mock('../src/utils/lenderAuth', () => ({
    getMyLenderMembership: jest.fn(async () => null),
    joinLenderWithCode: jest.fn(),
}));

import React from 'react';
import { render, waitFor, act } from '@testing-library/react-native';
import { AuthProvider, useAuth } from '../src/contexts/OptimizedContexts';

const OLD_EMAIL = 'old-account@example.com';
const TARGET_EMAIL = 'target-account@example.com';

// Exposes the live useAuth() value to the test body -- re-captured on every
// render of the harness, so `authRef.current` always reflects AuthProvider's
// latest context value (switchAccountDirect's identity is stable across
// renders here, but this avoids relying on that).
function makeHarness() {
    const authRef: { current: ReturnType<typeof useAuth> | null } = { current: null };
    function Harness() {
        authRef.current = useAuth();
        return null;
    }
    return { Harness, authRef };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockEnsureActiveAccountRegistered.mockResolvedValue(undefined);
    mockListLocalAccounts.mockResolvedValue([]);
    // Boot effect's own loadProfile call -- no saved local profile, so
    // AuthProvider just lands on first-launch/login with nothing further
    // to mock (no boot-time supabase.auth.getSession() call happens when
    // there's no profile to check a session against).
    mockLoadProfile.mockResolvedValueOnce(null);
    mockClearWorkspaceOwner.mockResolvedValue(undefined);
    mockClearLocalFinancialCache.mockResolvedValue(undefined);
    mockLoadAuthSecret.mockResolvedValue('device-auth-secret');
    // "Succeeds" from the caller's point of view -- resolves with no
    // thrown error and no `error` field, exactly the silent-failure shape
    // finishAccountSwitch's old code trusted unconditionally.
    mockSignInWithPassword.mockResolvedValue({ data: {}, error: null });
    mockSwitchLocalAccountDirect.mockResolvedValue('ok');
});

async function renderAndWaitForBoot() {
    const { Harness, authRef } = makeHarness();
    render(
        <AuthProvider>
            <Harness />
        </AuthProvider>
    );
    await waitFor(() => expect(authRef.current?.isLoading).toBe(false));
    return authRef;
}

describe('finishAccountSwitch (via switchAccountDirect)', () => {
    // Both tests here render a full AuthProvider tree through a real boot
    // effect, an act()-wrapped async switchAccountDirect call, and (on the
    // happy path) a second loadProfile/resolveWorkspaceRole round trip --
    // consistently well under a second locally, but prone to tripping
    // Jest's default 5000ms timeout on a loaded/throttled CI runner (seen
    // repeatedly in GitHub Actions, never locally). A timeout here doesn't
    // just fail this test -- the orphaned async work it leaves in flight
    // can still resolve after Jest has moved to the next test and consume
    // that test's queued mock values, which is exactly what previously
    // cascaded this test's own timeout into the second test's failure.
    // 15s gives real CI load a wide enough margin without masking an actual
    // hang (a genuine regression would still fail this, just later).
    it('REGRESSION: returns "not-found", not "ok", when signInWithPassword silently fails to move the live session', async () => {
        // The exact bug this fix targets: signInWithPassword resolves
        // successfully (asserted below), but the live session getSession()
        // reports afterward is still the OUTGOING account's -- the kind of
        // silent failure a stale/rotated authSecret, a dropped request, or
        // Supabase's own auth rate limit can produce.
        mockGetSession.mockResolvedValue({ data: { session: { user: { email: OLD_EMAIL } } } });

        const authRef = await renderAndWaitForBoot();

        let result: string | undefined;
        await act(async () => {
            result = await authRef.current!.switchAccountDirect(TARGET_EMAIL);
        });

        // Prove signInWithPassword really was called and really did resolve
        // without an error -- i.e. this is genuinely the "succeeded but the
        // session never moved" case, not a rejected/erroring call.
        expect(mockSignInWithPassword).toHaveBeenCalledWith({ email: TARGET_EMAIL, password: 'device-auth-secret' });
        await expect(mockSignInWithPassword.mock.results[0].value).resolves.toEqual({ data: {}, error: null });

        // The actual fix: caught before the switch is allowed to complete.
        expect(result).toBe('not-found');
        // And it must have been caught BEFORE the local-profile read that
        // used to be the only check here -- loadProfile must never be
        // reached once getSession() has already disagreed with the target
        // email, since that profile read can't detect a cloud session that
        // silently stayed on the old account.
        expect(mockLoadProfile).toHaveBeenCalledTimes(1); // boot only, not finishAccountSwitch
    }, 15000);

    it('HAPPY PATH: returns "ok" when the live session genuinely moves to the target account', async () => {
        // Same mocks as above, except this time getSession() correctly
        // reports the TARGET account's session -- proving the fix doesn't
        // break the normal, working switch.
        mockGetSession.mockResolvedValue({ data: { session: { user: { email: TARGET_EMAIL } } } });
        mockSyncFieldEncryptionKey.mockResolvedValue(undefined);
        // beforeEach already queued the boot call's `null` response above --
        // this queues the NEXT resolution, consumed by finishAccountSwitch's
        // own loadProfile() call.
        mockLoadProfile.mockResolvedValueOnce({
            email: TARGET_EMAIL,
            businessName: 'Target Business',
            createdAt: '2026-01-01T00:00:00.000Z',
        });
        mockResolveWorkspaceRole.mockResolvedValue('owner');

        const authRef = await renderAndWaitForBoot();

        let result: string | undefined;
        await act(async () => {
            result = await authRef.current!.switchAccountDirect(TARGET_EMAIL);
        });

        expect(mockSignInWithPassword).toHaveBeenCalledWith({ email: TARGET_EMAIL, password: 'device-auth-secret' });
        expect(result).toBe('ok');
        expect(authRef.current?.user?.email).toBe(TARGET_EMAIL);
    }, 15000);
});
