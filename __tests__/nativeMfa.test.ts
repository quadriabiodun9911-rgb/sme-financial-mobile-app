// Mocks must be declared before the module under test is imported.
const mockEnroll = jest.fn();
const mockChallengeAndVerify = jest.fn();
const mockUnenroll = jest.fn();
const mockListFactors = jest.fn();

jest.mock('../src/utils/supabase', () => ({
    supabase: {
        auth: {
            mfa: {
                enroll: (...args: any[]) => mockEnroll(...args),
                challengeAndVerify: (...args: any[]) => mockChallengeAndVerify(...args),
                unenroll: (...args: any[]) => mockUnenroll(...args),
                listFactors: (...args: any[]) => mockListFactors(...args),
            },
        },
    },
}));

jest.mock('../src/utils/twoFactorAuth', () => ({
    getTwoFactorStatus: jest.fn(async () => 'disabled'),
}));

import {
    getCombinedTwoFactorState,
    enrollTotpFactor,
    verifyTotpFactor,
    unenrollFactor,
    listVerifiedTotpFactors,
    listAllTotpFactors,
} from '../src/utils/nativeMfa';
import { getTwoFactorStatus } from '../src/utils/twoFactorAuth';

const verifiedFactor = (id: string, name: string) => ({
    id, friendly_name: name, factor_type: 'totp' as const, status: 'verified' as const,
    created_at: '2026-01-01', updated_at: '2026-01-01',
});
const unverifiedFactor = (id: string, name: string) => ({
    id, friendly_name: name, factor_type: 'totp' as const, status: 'unverified' as const,
    created_at: '2026-01-01', updated_at: '2026-01-01',
});

beforeEach(() => {
    jest.clearAllMocks();
});

describe('getCombinedTwoFactorState', () => {
    it('returns "none" when there is no native factor and the legacy system is disabled', async () => {
        mockListFactors.mockResolvedValue({ data: { all: [] }, error: null });
        (getTwoFactorStatus as jest.Mock).mockResolvedValue('disabled');

        expect(await getCombinedTwoFactorState()).toEqual({ kind: 'none' });
    });

    it('returns "native" with every verified TOTP factor when one or more exist', async () => {
        mockListFactors.mockResolvedValue({
            data: { all: [verifiedFactor('f1', 'Primary authenticator'), unverifiedFactor('f2', 'Abandoned enrollment')] },
            error: null,
        });

        const state = await getCombinedTwoFactorState();
        expect(state).toEqual({ kind: 'native', factors: [{ id: 'f1', friendlyName: 'Primary authenticator' }] });
    });

    it('includes every verified factor, not just the first, when a backup factor exists', async () => {
        mockListFactors.mockResolvedValue({
            data: { all: [verifiedFactor('f1', 'Primary authenticator'), verifiedFactor('f2', 'Backup authenticator')] },
            error: null,
        });

        const state = await getCombinedTwoFactorState();
        expect(state.kind).toBe('native');
        expect((state as any).factors).toHaveLength(2);
    });

    it('falls back to "legacy-needs-migration" when no native factor exists but the old system is enabled', async () => {
        mockListFactors.mockResolvedValue({ data: { all: [] }, error: null });
        (getTwoFactorStatus as jest.Mock).mockResolvedValue('enabled');

        expect(await getCombinedTwoFactorState()).toEqual({ kind: 'legacy-needs-migration' });
    });

    it('still checks the legacy system if listFactors itself fails, rather than silently granting access', async () => {
        mockListFactors.mockRejectedValue(new Error('network error'));
        (getTwoFactorStatus as jest.Mock).mockResolvedValue('enabled');

        expect(await getCombinedTwoFactorState()).toEqual({ kind: 'legacy-needs-migration' });
    });
});

describe('enrollTotpFactor', () => {
    it('returns the factor id, QR URI, and secret on success', async () => {
        mockEnroll.mockResolvedValue({
            data: { id: 'new-factor', type: 'totp', totp: { qr_code: '<svg/>', secret: 'ABC123', uri: 'otpauth://totp/...' } },
            error: null,
        });

        const result = await enrollTotpFactor('Primary authenticator');
        expect(result).toEqual({ ok: true, factorId: 'new-factor', qrUri: 'otpauth://totp/...', secret: 'ABC123' });
        expect(mockEnroll).toHaveBeenCalledWith({ factorType: 'totp', friendlyName: 'Primary authenticator', issuer: 'Quad360' });
    });

    it('returns ok:false with the server error message on failure', async () => {
        mockEnroll.mockResolvedValue({ data: null, error: { message: 'too many factors' } });

        const result = await enrollTotpFactor('Backup authenticator');
        expect(result).toEqual({ ok: false, error: 'too many factors' });
    });

    it('returns ok:false instead of throwing when the call itself rejects', async () => {
        mockEnroll.mockRejectedValue(new Error('network down'));

        const result = await enrollTotpFactor('Primary authenticator');
        expect(result.ok).toBe(false);
    });
});

describe('verifyTotpFactor', () => {
    it('returns true when challengeAndVerify succeeds', async () => {
        mockChallengeAndVerify.mockResolvedValue({ data: {}, error: null });
        expect(await verifyTotpFactor('f1', '123456')).toBe(true);
        expect(mockChallengeAndVerify).toHaveBeenCalledWith({ factorId: 'f1', code: '123456' });
    });

    it('returns false on a wrong code', async () => {
        mockChallengeAndVerify.mockResolvedValue({ data: null, error: { message: 'invalid code' } });
        expect(await verifyTotpFactor('f1', '000000')).toBe(false);
    });

    it('returns false instead of throwing on a network error', async () => {
        mockChallengeAndVerify.mockRejectedValue(new Error('timeout'));
        expect(await verifyTotpFactor('f1', '123456')).toBe(false);
    });
});

describe('unenrollFactor', () => {
    it('returns true on success and false on failure', async () => {
        mockUnenroll.mockResolvedValueOnce({ data: { id: 'f1' }, error: null });
        expect(await unenrollFactor('f1')).toBe(true);

        mockUnenroll.mockResolvedValueOnce({ data: null, error: { message: 'not found' } });
        expect(await unenrollFactor('f1')).toBe(false);
    });
});

describe('listVerifiedTotpFactors / listAllTotpFactors', () => {
    it('listVerifiedTotpFactors excludes unverified and non-totp factors', async () => {
        mockListFactors.mockResolvedValue({
            data: { all: [verifiedFactor('f1', 'Primary'), unverifiedFactor('f2', 'Abandoned')] },
            error: null,
        });
        expect(await listVerifiedTotpFactors()).toEqual([{ id: 'f1', friendlyName: 'Primary' }]);
    });

    it('listAllTotpFactors includes unverified ones too, with their status', async () => {
        mockListFactors.mockResolvedValue({
            data: { all: [verifiedFactor('f1', 'Primary'), unverifiedFactor('f2', 'Abandoned')] },
            error: null,
        });
        expect(await listAllTotpFactors()).toEqual([
            { id: 'f1', friendlyName: 'Primary', status: 'verified' },
            { id: 'f2', friendlyName: 'Abandoned', status: 'unverified' },
        ]);
    });

    it('both return an empty array rather than throwing when listFactors fails', async () => {
        mockListFactors.mockRejectedValue(new Error('down'));
        expect(await listVerifiedTotpFactors()).toEqual([]);
        expect(await listAllTotpFactors()).toEqual([]);
    });
});
