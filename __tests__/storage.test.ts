import AsyncStorage from '@react-native-async-storage/async-storage';
import CryptoJS from 'crypto-js';
import { Transaction, FinancialGoal, BusinessSettings } from '../src/types';

// ─── Mock AsyncStorage ────────────────────────────────────────────────────────
jest.mock('@react-native-async-storage/async-storage', () => {
    let store: Record<string, string> = {};
    return {
        getItem: jest.fn(async (key: string) => store[key] ?? null),
        setItem: jest.fn(async (key: string, value: string) => { store[key] = value; }),
        removeItem: jest.fn(async (key: string) => { delete store[key]; }),
        multiRemove: jest.fn(async (keys: string[]) => { keys.forEach(k => delete store[k]); }),
        clear: jest.fn(async () => { store = {}; }),
    };
});

// ─── Mock supabase ────────────────────────────────────────────────────────────
// auth.getSession returns null so getWorkspaceOwnerId returns null,
// meaning save/load functions skip the remote path and use AsyncStorage only.
jest.mock('../src/utils/supabase', () => ({
    supabase: {
        auth: {
            getSession: jest.fn(async () => ({ data: { session: null } })),
        },
        from: () => ({
            upsert: jest.fn(async () => ({ error: null })),
            select: () => ({
                eq: () => ({
                    single: jest.fn(async () => ({ data: null, error: null })),
                    maybeSingle: jest.fn(async () => ({ data: null, error: null })),
                    order: () => Promise.resolve({ data: null, error: null }),
                }),
            }),
        }),
    },
}));

// ─── Mock syncQueue ───────────────────────────────────────────────────────────
jest.mock('../src/utils/syncQueue', () => ({
    enqueue: jest.fn(async () => {}),
}));

// ─── Mock secureStorage (used by clearAllData, and — for the account
// registry below — by registerLocalAccount/switchLocalAccount/etc, which
// need actual round-tripping rather than the always-null no-ops the other
// secure values use, since those aren't exercised by any test in this file). ─
jest.mock('../src/utils/secureStorage', () => {
    let secureStore: Record<string, string> = {};
    return {
        savePinSecurely: jest.fn(async (v: string) => { secureStore.pin = v; }),
        loadPinSecurely: jest.fn(async () => secureStore.pin ?? null),
        clearPinSecurely: jest.fn(async () => { delete secureStore.pin; }),
        saveAuthSecretSecurely: jest.fn(async (v: string) => { secureStore.authSecret = v; }),
        loadAuthSecretSecurely: jest.fn(async () => secureStore.authSecret ?? null),
        clearAuthSecretSecurely: jest.fn(async () => { delete secureStore.authSecret; }),
        loadLocalAccountsSecurely: jest.fn(async () => secureStore.localAccounts ?? null),
        saveLocalAccountsSecurely: jest.fn(async (json: string) => { secureStore.localAccounts = json; }),
        clearLocalAccountsSecurely: jest.fn(async () => { delete secureStore.localAccounts; }),
        clearAllSecureData: jest.fn(async () => { secureStore = {}; }),
        // Face ID / fingerprint sign-in -- not exercised by any test in
        // this file, same reasoning as the other always-no-op mocks above;
        // savePin() (storage.ts) now calls isBiometricLoginEnabledFlag()
        // unconditionally, so it needs a mock here regardless.
        saveBiometricPinSecurely: jest.fn(async () => {}),
        loadBiometricPinSecurely: jest.fn(async () => null),
        clearBiometricPinSecurely: jest.fn(async () => {}),
        isBiometricLoginEnabledFlag: jest.fn(async () => false),
        setBiometricLoginEnabledFlag: jest.fn(async () => {}),
        hasAskedAboutBiometricLogin: jest.fn(async () => false),
        setAskedAboutBiometricLogin: jest.fn(async () => {}),
    };
});

// ─── Mock encryption (imports expo-secure-store which is ESM) ─────────────────
jest.mock('../src/utils/encryption', () => ({
    getEncryptionKey: jest.fn(async () => 'mock-key'),
    getFieldEncryptionKey: jest.fn(async () => 'mock-key'),
    encryptGoal: jest.fn((goal: unknown) => goal),
    decryptGoal: jest.fn((goal: unknown) => goal),
    encryptLoan: jest.fn((loan: unknown) => loan),
    decryptLoan: jest.fn((loan: unknown) => loan),
    encryptBudget: jest.fn((budget: unknown) => budget),
    decryptBudget: jest.fn((budget: unknown) => budget),
    encryptStaffMember: jest.fn((staff: unknown) => staff),
    decryptStaffMember: jest.fn((staff: unknown) => staff),
}));

import {
    saveTransactions,
    loadTransactions,
    saveGoals,
    loadGoals,
    saveSettings,
    loadSettings,
    resolveFieldEncryptionKeyForOwner,
    resetSharedEncryptionKeyCache,
    setWorkspaceOwner,
    getWorkspaceOwnerId,
    clearLocalFinancialCache,
    localProfileMatchesEmail,
    registerLocalAccount,
    listLocalAccounts,
    switchLocalAccount,
    switchLocalAccountDirect,
    removeLocalAccount,
    ensureActiveAccountRegistered,
    savePin,
    verifyPin,
    saveAuthSecret,
    saveProfile,
    loadPin,
    loadAuthSecret,
    loadProfile,
    resolveWorkspaceRole,
    SNAPSHOT_HISTORY_KEYS,
} from '../src/utils/storage';
import * as secureStorageMock from '../src/utils/secureStorage';
import { supabase } from '../src/utils/supabase';

// ─── Test data helpers ────────────────────────────────────────────────────────

const makeTx = (overrides: Partial<Transaction> = {}): Transaction => ({
    id: 'tx-1',
    date: '2026-01-15',
    description: 'Test sale',
    type: 'income',
    category: 'Sales',
    amount: 5000,
    status: 'paid',
    ...overrides,
});

const makeSettings = (overrides: Partial<BusinessSettings> = {}): BusinessSettings => ({
    businessName: 'Test Biz',
    businessType: 'both',
    industry: 'general',
    currency: '₦',
    currencyCode: 'NGN',
    minReserve: '0',
    targetMargin: '20',
    ...overrides,
} as BusinessSettings);

const makeGoal = (overrides: Partial<FinancialGoal> = {}): FinancialGoal => ({
    id: 'goal-1',
    type: 'revenue_growth',
    title: 'Grow Revenue',
    description: 'Reach 120k',
    targetValue: 120000,
    baselineValue: 100000,
    currentValue: 110000,
    deadline: '2027-01-01',
    createdAt: '2026-01-01',
    status: 'on_track',
    progress: 50,
    unit: '$',
    ...overrides,
});

// ─── Reset storage between tests ──────────────────────────────────────────────

beforeEach(async () => {
    await AsyncStorage.clear();
    await secureStorageMock.clearPinSecurely();
    await secureStorageMock.clearAuthSecretSecurely();
    await secureStorageMock.clearLocalAccountsSecurely();
    jest.clearAllMocks();
});

// ─── Transactions ─────────────────────────────────────────────────────────────

describe('saveTransactions / loadTransactions', () => {
    it('roundtrip: saved transactions are returned by load', async () => {
        const txs: Transaction[] = [
            makeTx({ id: 'tx-1', amount: 1000 }),
            makeTx({ id: 'tx-2', amount: 2500, type: 'expense', description: 'Office rent' }),
        ];

        await saveTransactions(txs);
        const loaded = await loadTransactions();

        expect(loaded).not.toBeNull();
        expect(loaded).toHaveLength(2);
        expect(loaded![0]).toMatchObject({ id: 'tx-1', amount: 1000 });
        expect(loaded![1]).toMatchObject({ id: 'tx-2', amount: 2500, type: 'expense' });
    });

    it('preserves all transaction fields through roundtrip', async () => {
        const tx = makeTx({
            id: 'tx-full',
            taxRate: 10,
            taxAmount: 100,
            isRecurring: true,
            recurringFrequency: 'monthly',
            dueDate: '2026-02-15',
            status: 'pending',
        });

        await saveTransactions([tx]);
        const loaded = await loadTransactions();

        expect(loaded![0]).toEqual(tx);
    });

    it('saving empty array means loading returns empty array (not null)', async () => {
        // First save some data
        await saveTransactions([makeTx()]);

        // Overwrite with empty array
        await saveTransactions([]);
        const loaded = await loadTransactions();

        // AsyncStorage has the key set to "[]" — so parse returns []
        expect(loaded).toEqual([]);
    });

    it('loading when nothing stored returns null', async () => {
        // AsyncStorage is clear (no key set)
        const loaded = await loadTransactions();
        expect(loaded).toBeNull();
    });

    it('loaded array is independent (mutation does not affect storage)', async () => {
        await saveTransactions([makeTx({ id: 'tx-1' })]);
        const loaded = await loadTransactions();
        loaded!.push(makeTx({ id: 'tx-injected' }));

        const loaded2 = await loadTransactions();
        expect(loaded2).toHaveLength(1);
    });

    it('multiple transactions maintain insertion order', async () => {
        const txs = [
            makeTx({ id: 'a', date: '2026-01-01' }),
            makeTx({ id: 'b', date: '2026-01-02' }),
            makeTx({ id: 'c', date: '2026-01-03' }),
        ];
        await saveTransactions(txs);
        const loaded = await loadTransactions();

        expect(loaded!.map(t => t.id)).toEqual(['a', 'b', 'c']);
    });

    it('overwrites previous save with new set', async () => {
        await saveTransactions([makeTx({ id: 'old-tx', amount: 999 })]);
        await saveTransactions([makeTx({ id: 'new-tx', amount: 123 })]);
        const loaded = await loadTransactions();

        expect(loaded).toHaveLength(1);
        expect(loaded![0].id).toBe('new-tx');
    });

    // Regression: a reload landing while saveTransactions' upsert was still
    // in flight (aborting it before its own catch block could queue a
    // retry) meant the row never reached Supabase, and the very next
    // loadTransactions() then blindly overwrote the local cache with
    // remote's incomplete list -- silently erasing a transaction the user
    // had just entered and could see on screen a moment earlier.
    it('a transaction whose upsert failed is NOT lost on the next load, even though remote never received it', async () => {
        mockSession('me-1');
        const synced = makeTx({ id: 'already-synced', amount: 1000 });
        const unsynced = makeTx({ id: 'never-reached-remote', amount: 500 });

        // Simulate the failed/aborted upload: saveTransactions' upsert
        // errors, so the row is marked pending and never cleared.
        jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
            if (table === 'transactions') {
                return { upsert: jest.fn(async () => ({ error: new Error('simulated network failure') })) } as any;
            }
            return { upsert: jest.fn(async () => ({ error: null })) } as any;
        });
        await saveTransactions([synced, unsynced]);

        // Next load: remote only has the other, already-synced row --
        // exactly what an aborted upload of `unsynced` would look like.
        jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
            if (table === 'transactions') {
                return {
                    select: () => ({
                        eq: () => ({
                            order: () => Promise.resolve({ data: [{ data: synced }], error: null }),
                        }),
                    }),
                } as any;
            }
            return { upsert: jest.fn(async () => ({ error: null })) } as any;
        });
        const loaded = await loadTransactions();

        expect(loaded!.map(t => t.id).sort()).toEqual(['already-synced', 'never-reached-remote']);
    });

    // Companion case: a row missing from remote because it was deleted on
    // ANOTHER device (not because it's pending upload) must NOT be
    // resurrected just for being locally present and absent from remote --
    // only rows this device itself marked pending get merged back.
    it('does NOT resurrect a local-only row that was never marked pending (e.g. deleted elsewhere)', async () => {
        mockSession('me-1');
        const remoteOnly = makeTx({ id: 'remote-row', amount: 1000 });
        const deletedElsewhere = makeTx({ id: 'deleted-on-other-device', amount: 500 });

        await AsyncStorage.setItem('@quad360/transactions', JSON.stringify([remoteOnly, deletedElsewhere]));

        jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
            if (table === 'transactions') {
                return {
                    select: () => ({
                        eq: () => ({
                            order: () => Promise.resolve({ data: [{ data: remoteOnly }], error: null }),
                        }),
                    }),
                } as any;
            }
            return { upsert: jest.fn(async () => ({ error: null })) } as any;
        });
        const loaded = await loadTransactions();

        expect(loaded!.map(t => t.id)).toEqual(['remote-row']);
    });
});

// ─── Goals ────────────────────────────────────────────────────────────────────

describe('saveGoals / loadGoals', () => {
    it('roundtrip: saved goals are returned by load', async () => {
        const goals: FinancialGoal[] = [
            makeGoal({ id: 'g1', type: 'revenue_growth', targetValue: 120000 }),
            makeGoal({ id: 'g2', type: 'cost_reduction', targetValue: 50000 }),
        ];

        await saveGoals(goals);
        const loaded = await loadGoals();

        expect(loaded).not.toBeNull();
        expect(loaded).toHaveLength(2);
        expect(loaded![0]).toMatchObject({ id: 'g1', type: 'revenue_growth' });
        expect(loaded![1]).toMatchObject({ id: 'g2', type: 'cost_reduction' });
    });

    it('preserves all goal fields through roundtrip', async () => {
        const goal = makeGoal({
            id: 'g-full',
            type: 'margin_improvement',
            title: 'Improve Margin',
            description: 'Reach 70% margin',
            targetValue: 70,
            baselineValue: 40,
            currentValue: 55,
            deadline: '2026-12-31',
            createdAt: '2026-01-01',
            status: 'on_track',
            progress: 50,
            unit: '%',
        });

        await saveGoals([goal]);
        const loaded = await loadGoals();

        expect(loaded![0]).toEqual(goal);
    });

    it('saving empty goals array means loading returns empty array', async () => {
        await saveGoals([makeGoal()]);
        await saveGoals([]);
        const loaded = await loadGoals();

        expect(loaded).toEqual([]);
    });

    it('loading when nothing stored returns null', async () => {
        const loaded = await loadGoals();
        expect(loaded).toBeNull();
    });

    it('overwrites previous goals with new set', async () => {
        await saveGoals([makeGoal({ id: 'g-old' })]);
        await saveGoals([makeGoal({ id: 'g-new', type: 'cash_reserve' })]);
        const loaded = await loadGoals();

        expect(loaded).toHaveLength(1);
        expect(loaded![0].id).toBe('g-new');
        expect(loaded![0].type).toBe('cash_reserve');
    });
});

// ─── Workspace-owner cache ─────────────────────────────────────────────────────
// getWorkspaceOwnerId() falls back to this cached pointer before the current
// session's own user id -- every save/load in this file keys off it. If it
// survives an identity change (setup/recover/join), the new account keeps
// reading and writing whichever OTHER account this device last pointed at.
describe('clearLocalFinancialCache', () => {
    it('clears the cached workspace-owner pointer along with the other cached financial data', async () => {
        await setWorkspaceOwner('other-account-owner-id');
        expect(await AsyncStorage.getItem('@quad360/workspaceOwner')).toBe('other-account-owner-id');

        await clearLocalFinancialCache();

        expect(await AsyncStorage.getItem('@quad360/workspaceOwner')).toBeNull();
    });

    // Regression test for a second account (e.g. via the switcher, or a
    // fresh setup/recover on a device that previously had a different
    // account active) rendering the FIRST account's data as its own.
    // These specifically have no Supabase table backing them (see each
    // one's own comment in storage.ts) -- if any isn't cleared here, there
    // is NO other mechanism that will ever overwrite it with the new
    // account's own (empty) history, unlike cloud-backed entities that
    // self-correct once the new session's own data loads.
    it('clears every business-data key a second account on this device must never inherit', async () => {
        const leftoverKeys = [
            'quad360_learned_category_rules_v1',
            '@smeApp_bankProfiles',
            '@quad360/celebrated_goal_ids',
            '@quad360/monthly_mission',
            '@quad360/dismissed_alerts',
            '@quad360/milestones_seen',
            '@quad360/streak_date',
            '@quad360/streak_count',
            '@quad360/retention_last_seen',
            '@quad360/invoice_reminder_state',
        ];
        for (const key of leftoverKeys) {
            await AsyncStorage.setItem(key, JSON.stringify(['leftover-from-account-a']));
        }

        await clearLocalFinancialCache();

        for (const key of leftoverKeys) {
            expect(await AsyncStorage.getItem(key)).toBeNull();
        }
    });

    // Same regression, but asserted against SNAPSHOT_HISTORY_KEYS itself
    // rather than a hand-typed copy of it -- this is what actually closes
    // the loophole that let readinessHistory (once) and then
    // forecastHistory/dataConfidenceHistory (once more) ship without being
    // cleared here: any key added to SNAPSHOT_HISTORY_KEYS in storage.ts is
    // automatically covered by this test with no second list to remember
    // to update, instead of a bug class that could recur a fourth time.
    it('clears every snapshot-history key, driven directly from SNAPSHOT_HISTORY_KEYS', async () => {
        expect(SNAPSHOT_HISTORY_KEYS.length).toBeGreaterThan(0);
        for (const key of SNAPSHOT_HISTORY_KEYS) {
            await AsyncStorage.setItem(key, JSON.stringify(['leftover-from-account-a']));
        }

        await clearLocalFinancialCache();

        for (const key of SNAPSHOT_HISTORY_KEYS) {
            expect(await AsyncStorage.getItem(key)).toBeNull();
        }
    });
});

// ─── Cross-account login guard ─────────────────────────────────────────────────
// The email+PIN sign-in form falls back to a purely local PIN check
// (OptimizedContexts.tsx's login()) whenever the device doesn't hold this
// account's real Supabase secret. That local check has no way to know which
// email the caller intends -- localProfileMatchesEmail is the gate that
// stops it from silently unlocking whichever OTHER account happens to be
// cached on this device, e.g. two test accounts sharing the same PIN.
describe('localProfileMatchesEmail', () => {
    it('matches when the cached profile email equals the typed email', () => {
        expect(localProfileMatchesEmail({ email: 'a@example.com', businessName: 'A' }, 'a@example.com')).toBe(true);
    });

    it('is case-insensitive and trims whitespace on both sides', () => {
        expect(localProfileMatchesEmail({ email: 'A@Example.com', businessName: 'A' }, '  a@example.com  ')).toBe(true);
    });

    it('does not match a different account\'s email, even with matching PIN elsewhere', () => {
        expect(localProfileMatchesEmail({ email: 'account-a@example.com', businessName: 'A' }, 'account-b@example.com')).toBe(false);
    });

    it('does not match when there is no local profile at all', () => {
        expect(localProfileMatchesEmail(null, 'anyone@example.com')).toBe(false);
    });
});

// ─── Multi-account switcher registry ───────────────────────────────────────
// The single pin/authSecret/profile slots hold only whichever ONE account is
// currently active on this device -- this additive registry is what lets a
// second account sharing the same browser survive being temporarily not the
// active one, and be switched back to without a full PIN reset.
describe('registerLocalAccount / listLocalAccounts', () => {
    it('registers a new account and lists it back as a safe summary', async () => {
        await registerLocalAccount('owner@example.com', 'Owner Biz', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');

        const accounts = await listLocalAccounts();
        expect(accounts).toEqual([
            { email: 'owner@example.com', businessName: 'Owner Biz', createdAt: '2026-01-01T00:00:00.000Z' },
        ]);
        // Never leaks the PIN hash or the real Supabase secret into the
        // UI-facing summary.
        expect(accounts[0]).not.toHaveProperty('pinHash');
        expect(accounts[0]).not.toHaveProperty('authSecret');
    });

    it('accumulates multiple distinct accounts', async () => {
        await registerLocalAccount('a@example.com', 'Biz A', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');
        await registerLocalAccount('b@example.com', 'Biz B', '222222', 'secret-b', '2026-01-02T00:00:00.000Z');

        const accounts = await listLocalAccounts();
        expect(accounts.map(a => a.email)).toEqual(['a@example.com', 'b@example.com']);
    });

    it('upserts by email (case-insensitive) instead of duplicating', async () => {
        await registerLocalAccount('owner@example.com', 'Old Name', '111111', 'secret-old', '2026-01-01T00:00:00.000Z');
        await registerLocalAccount('Owner@Example.com', 'New Name', '222222', 'secret-new', '2026-01-01T00:00:00.000Z');

        const accounts = await listLocalAccounts();
        expect(accounts).toHaveLength(1);
        expect(accounts[0].businessName).toBe('New Name');
    });

    it('preserves the existing business name when re-registered with a blank one', async () => {
        await registerLocalAccount('owner@example.com', 'Real Business Name', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');
        // e.g. a recovery flow that only knows the email at this point.
        await registerLocalAccount('owner@example.com', '', '333333', 'secret-rotated', '2026-01-01T00:00:00.000Z');

        const accounts = await listLocalAccounts();
        expect(accounts[0].businessName).toBe('Real Business Name');
    });
});

describe('switchLocalAccount', () => {
    it('mirrors the target account into the active pin/authSecret/profile slots on a correct PIN', async () => {
        await registerLocalAccount('a@example.com', 'Biz A', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');
        await registerLocalAccount('b@example.com', 'Biz B', '222222', 'secret-b', '2026-01-02T00:00:00.000Z');

        const result = await switchLocalAccount('b@example.com', '222222');

        expect(result).toBe('ok');
        expect(await loadAuthSecret()).toBe('secret-b');
        expect(await loadProfile()).toMatchObject({ email: 'b@example.com', businessName: 'Biz B' });
        // The stored PIN is the hash, not raw -- loadPin() returns whatever
        // savePinSecurely was called with, matching what login() re-hashes
        // and compares against.
        expect(await loadPin()).toBeTruthy();
    });

    it('rejects a wrong PIN without touching the active slots', async () => {
        await registerLocalAccount('a@example.com', 'Biz A', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');

        const result = await switchLocalAccount('a@example.com', '000000');

        expect(result).toBe('wrong-pin');
        expect(await loadAuthSecret()).toBeNull();
        expect(await loadProfile()).toBeNull();
    });

    it('reports not-found for an email this device has never registered', async () => {
        const result = await switchLocalAccount('stranger@example.com', '111111');
        expect(result).toBe('not-found');
    });

    it('switching back and forth between two accounts does not corrupt either one', async () => {
        await registerLocalAccount('a@example.com', 'Biz A', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');
        await registerLocalAccount('b@example.com', 'Biz B', '222222', 'secret-b', '2026-01-02T00:00:00.000Z');

        await switchLocalAccount('a@example.com', '111111');
        expect(await loadProfile()).toMatchObject({ email: 'a@example.com' });

        await switchLocalAccount('b@example.com', '222222');
        expect(await loadProfile()).toMatchObject({ email: 'b@example.com' });

        // Both registrations survive the switching -- neither PIN was
        // silently rehashed or dropped along the way.
        expect(await switchLocalAccount('a@example.com', '111111')).toBe('ok');
        expect(await switchLocalAccount('b@example.com', '222222')).toBe('ok');
    });
});

// Regression coverage for this session's security-audit fix: PIN hashing
// moved from a single fast SHA256 pass to a PBKDF2 scheme, but every
// already-installed device still has PINs stored under the old scheme --
// verifyPin/switchLocalAccount must keep accepting those, and silently
// upgrade them to the new scheme on the first correct entry, rather than
// locking anyone out or needing a forced PIN reset.
describe('PIN hash migration (legacy SHA256 -> PBKDF2)', () => {
    const legacyHash = (pin: string) => CryptoJS.SHA256(pin + 'Q360_SME_2025').toString(CryptoJS.enc.Hex) + '_Q360';

    it('hashPinValue produces a versioned, non-legacy hash for a freshly saved PIN', async () => {
        await savePin('654321');
        const stored = await loadPin();
        expect(stored).not.toBeNull();
        expect(stored).not.toBe(legacyHash('654321'));
        expect(stored!.startsWith('pbkdf2v1:')).toBe(true);
    });

    it('verifyPin still accepts a PIN hashed under the old scheme', async () => {
        await secureStorageMock.savePinSecurely(legacyHash('112233'));
        expect(await verifyPin('112233')).toBe(true);
        expect(await verifyPin('999999')).toBe(false);
    });

    it('verifyPin migrates a legacy hash to the new scheme the first time it verifies correctly', async () => {
        await secureStorageMock.savePinSecurely(legacyHash('112233'));
        expect(await verifyPin('112233')).toBe(true);

        const migrated = await loadPin();
        expect(migrated!.startsWith('pbkdf2v1:')).toBe(true);
        // The migrated hash still verifies the same PIN going forward.
        expect(await verifyPin('112233')).toBe(true);
    });

    it('switchLocalAccount accepts a registry entry whose pinHash predates the migration', async () => {
        await registerLocalAccount('legacy@example.com', 'Legacy Biz', '445566', 'secret-legacy', '2026-01-01T00:00:00.000Z');
        // Simulate a registry entry written before this migration existed
        // by overwriting the freshly-registered (new-scheme) hash with a
        // legacy one for the same PIN.
        const raw = await secureStorageMock.loadLocalAccountsSecurely();
        const accounts = JSON.parse(raw as string);
        accounts[0].pinHash = legacyHash('445566');
        await secureStorageMock.saveLocalAccountsSecurely(JSON.stringify(accounts));

        const result = await switchLocalAccount('legacy@example.com', '445566');
        expect(result).toBe('ok');
        expect(await loadProfile()).toMatchObject({ email: 'legacy@example.com' });

        // And the registry entry itself is upgraded in place.
        const after = JSON.parse((await secureStorageMock.loadLocalAccountsSecurely()) as string);
        expect(after[0].pinHash.startsWith('pbkdf2v1:')).toBe(true);
    });
});

// The in-app switcher (Header) -- no PIN, since the device is already
// unlocked and rendering real data for one account by the time this is
// reachable at all. Same mirroring behavior as switchLocalAccount, just
// without the PIN gate.
describe('switchLocalAccountDirect', () => {
    it('mirrors the target account into the active slots without a PIN', async () => {
        await registerLocalAccount('a@example.com', 'Biz A', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');
        await registerLocalAccount('b@example.com', 'Biz B', '222222', 'secret-b', '2026-01-02T00:00:00.000Z');

        const result = await switchLocalAccountDirect('b@example.com');

        expect(result).toBe('ok');
        expect(await loadAuthSecret()).toBe('secret-b');
        expect(await loadProfile()).toMatchObject({ email: 'b@example.com', businessName: 'Biz B' });
    });

    it('reports not-found for an email this device has never registered', async () => {
        const result = await switchLocalAccountDirect('stranger@example.com');
        expect(result).toBe('not-found');
    });
});

// The account registry (registerLocalAccount et al) shipped well after the
// single active pin/profile/authSecret slots it sits on top of -- an
// account whose most recent setup/recovery/reset on a device predates the
// registry has a perfectly working PIN and session, but was never written
// into it. Without this backfill, that account is invisible to Switch
// Account until it happens to go through another reset.
describe('ensureActiveAccountRegistered', () => {
    it('backfills the currently active account when it is missing from the registry', async () => {
        await savePin('444444');
        await saveAuthSecret('secret-legacy');
        await saveProfile({ email: 'legacy@example.com', businessName: 'Legacy Biz', createdAt: '2025-06-01T00:00:00.000Z' });
        expect(await listLocalAccounts()).toEqual([]);

        await ensureActiveAccountRegistered();

        const accounts = await listLocalAccounts();
        expect(accounts).toEqual([
            { email: 'legacy@example.com', businessName: 'Legacy Biz', createdAt: '2025-06-01T00:00:00.000Z' },
        ]);
        // The backfilled record must verify against the SAME PIN this
        // account already unlocks with, not a freshly (re)hashed one.
        expect(await switchLocalAccountDirect('legacy@example.com')).toBe('ok');
    });

    it('does nothing when the active account is already registered', async () => {
        await registerLocalAccount('a@example.com', 'Biz A', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');
        await savePin('111111');
        await saveAuthSecret('secret-a');
        await saveProfile({ email: 'a@example.com', businessName: 'Biz A', createdAt: '2026-01-01T00:00:00.000Z' });

        await ensureActiveAccountRegistered();

        expect(await listLocalAccounts()).toHaveLength(1);
    });

    it('is a no-op when there is no active profile at all', async () => {
        await ensureActiveAccountRegistered();
        expect(await listLocalAccounts()).toEqual([]);
    });
});

describe('removeLocalAccount', () => {
    it('removes only the target account, leaving the others registered', async () => {
        await registerLocalAccount('a@example.com', 'Biz A', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');
        await registerLocalAccount('b@example.com', 'Biz B', '222222', 'secret-b', '2026-01-02T00:00:00.000Z');

        await removeLocalAccount('a@example.com');

        const accounts = await listLocalAccounts();
        expect(accounts.map(a => a.email)).toEqual(['b@example.com']);
    });

    it('is a no-op for an email that was never registered', async () => {
        await registerLocalAccount('a@example.com', 'Biz A', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');

        await removeLocalAccount('nobody@example.com');

        expect(await listLocalAccounts()).toHaveLength(1);
    });

    it('is a no-op for a null/undefined email', async () => {
        await registerLocalAccount('a@example.com', 'Biz A', '111111', 'secret-a', '2026-01-01T00:00:00.000Z');

        await removeLocalAccount(undefined);
        await removeLocalAccount(null);

        expect(await listLocalAccounts()).toHaveLength(1);
    });
});

// ─── Workspace role resolution ─────────────────────────────────────────────
// Regression coverage for a real privilege-escalation bug: switching into
// (or simply reloading while inside) another business's workspace used to
// leave this device's effective role hardcoded/defaulted to full owner
// permissions, regardless of the invited team_members role actually on
// file for that business. resolveWorkspaceRole() is the one place that
// decides this now -- it must never grant an elevated role it hasn't
// verified straight from team_members, and must fail CLOSED (never to
// 'owner') when that verification can't be done.
function mockSession(userId: string | null) {
    (supabase.auth.getSession as jest.Mock).mockResolvedValue({
        data: { session: userId ? { user: { id: userId } } : null },
    });
}

function mockTeamMembersRoleLookup(result: { data: { role: string } | null; error: unknown }) {
    jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
        if (table === 'team_members') {
            return {
                select: () => ({
                    eq: () => ({
                        eq: () => ({
                            eq: () => ({
                                maybeSingle: jest.fn(async () => result),
                            }),
                        }),
                    }),
                }),
            } as any;
        }
        return { upsert: jest.fn(async () => ({ error: null })), select: () => ({ eq: () => ({ single: jest.fn(async () => ({ data: null, error: null })), order: () => Promise.resolve({ data: null, error: null }) }) }) } as any;
    });
}

describe('resolveWorkspaceRole', () => {
    it("returns 'owner' when no workspace pointer is cached (device acting as its own account)", async () => {
        mockSession('me-1');
        expect(await resolveWorkspaceRole()).toBe('owner');
    });

    it("returns 'owner' when the workspace pointer names the signed-in user's own id", async () => {
        mockSession('me-1');
        await setWorkspaceOwner('me-1');
        expect(await resolveWorkspaceRole()).toBe('owner');
    });

    it('returns the real, currently-active team_members role for a workspace the device switched into', async () => {
        mockSession('me-1');
        await setWorkspaceOwner('owner-biz-1');
        mockTeamMembersRoleLookup({ data: { role: 'staff' }, error: null });

        expect(await resolveWorkspaceRole()).toBe('staff');
    });

    it('never upgrades a restricted role to owner just because the workspace switch succeeded', async () => {
        mockSession('me-1');
        await setWorkspaceOwner('owner-biz-1');
        mockTeamMembersRoleLookup({ data: { role: 'admin' }, error: null });

        // 'admin' is real and should pass through verbatim -- but must never
        // silently become 'owner', the exact bug this test guards against.
        expect(await resolveWorkspaceRole()).toBe('admin');
    });

    it('fails CLOSED (reverts to the caller\'s own workspace) when no active membership exists for the named business', async () => {
        mockSession('me-1');
        await setWorkspaceOwner('owner-biz-1');
        mockTeamMembersRoleLookup({ data: null, error: null });

        expect(await resolveWorkspaceRole()).toBe('owner');
        // The stale/invalid pointer must not survive -- otherwise every
        // subsequent screen render keeps re-deriving 'owner' against a
        // workspace this device was never actually granted access to.
        expect(await getWorkspaceOwnerId()).toBe('me-1');
    });

    it('fails CLOSED (never grants owner over the OTHER business) when the membership lookup errors', async () => {
        mockSession('me-1');
        await setWorkspaceOwner('owner-biz-1');
        mockTeamMembersRoleLookup({ data: null, error: new Error('network error') });

        expect(await resolveWorkspaceRole()).toBe('owner');
        expect(await getWorkspaceOwnerId()).toBe('me-1');
    });
});

// ─── Cross-business field-encryption key resolution ────────────────────────
// Regression coverage for a real, pre-existing bug: every encrypted field
// (critically transactions.amount) was always decrypted with the CALLER's
// own authSecret-derived key, even when viewing a client business via
// switchBusiness() as an invited team member -- which was encrypted with
// THAT business owner's own key instead. resolveFieldEncryptionKeyForOwner
// is the fix: the caller's own business still takes the fast local path
// (no behavior change there), but a different owner's business now fetches
// that owner's key from business_encryption_keys (migration 051), whose
// RLS policy only grants read access to the owner themselves or an active
// team member -- never write access to anyone but the owner.
// Shared 'team_members' mock shape for getMyRoleForOwner's own query
// (.select('role').eq().eq().eq().maybeSingle()) -- every test below that
// exercises the cross-owner path hits this first, since
// resolveFieldEncryptionKeyForOwner checks "do I own this business outright"
// before ever falling through to the business_encryption_keys fetch.
function mockNotTeamOwner() {
    return {
        select: () => ({
            eq: () => ({
                eq: () => ({
                    eq: () => ({
                        maybeSingle: jest.fn(async () => ({ data: null, error: null })),
                    }),
                }),
            }),
        }),
    } as any;
}

describe('resolveFieldEncryptionKeyForOwner', () => {
    beforeEach(() => {
        resetSharedEncryptionKeyCache();
    });

    it('takes the fast local path (no remote fetch) when ownerId is the caller\'s own id', async () => {
        mockSession('me-1');
        const fromSpy = jest.spyOn(supabase, 'from');

        await resolveFieldEncryptionKeyForOwner('me-1');

        expect(fromSpy).not.toHaveBeenCalledWith('business_encryption_keys');
    });

    it('takes the fast local path when ownerId is null (no workspace pointer resolved yet)', async () => {
        mockSession('me-1');
        const fromSpy = jest.spyOn(supabase, 'from');

        await resolveFieldEncryptionKeyForOwner(null);

        expect(fromSpy).not.toHaveBeenCalledWith('business_encryption_keys');
    });

    // Regression: a second business the caller owns outright (a shadow
    // identity -- see createBusiness()'s header comment) was wrongly routed
    // through the remote business_encryption_keys fetch, which nobody ever
    // publishes a row for (nobody signs in AS a shadow identity), making
    // every save to that business write its data completely UNENCRYPTED
    // from then on. getMyRoleForOwner returning 'owner' for ownerId must
    // take the same fast local path as the caller's own primary business.
    it('takes the fast local path for a second business the caller owns outright (role \'owner\'), never the remote fetch', async () => {
        mockSession('me-1');
        const businessEncryptionKeysSpy = jest.fn();
        jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
            if (table === 'team_members') {
                return {
                    select: () => ({
                        eq: () => ({
                            eq: () => ({
                                eq: () => ({
                                    maybeSingle: jest.fn(async () => ({ data: { role: 'owner' }, error: null })),
                                }),
                            }),
                        }),
                    }),
                } as any;
            }
            if (table === 'business_encryption_keys') {
                businessEncryptionKeysSpy();
                return { select: () => ({ eq: () => ({ maybeSingle: jest.fn(async () => ({ data: null, error: null })) }) }) } as any;
            }
            return { upsert: jest.fn(async () => ({ error: null })) } as any;
        });

        const key = await resolveFieldEncryptionKeyForOwner('shadow-biz-1');

        expect(key).toBe('mock-key'); // the mocked getFieldEncryptionKey's return value
        expect(businessEncryptionKeysSpy).not.toHaveBeenCalled();
    });

    it('fetches the owner\'s key from business_encryption_keys when viewing a different business', async () => {
        mockSession('me-1');
        jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
            if (table === 'team_members') return mockNotTeamOwner();
            if (table === 'business_encryption_keys') {
                return {
                    select: () => ({
                        eq: () => ({
                            maybeSingle: jest.fn(async () => ({ data: { field_encryption_key: 'owner-biz-1-key' }, error: null })),
                        }),
                    }),
                } as any;
            }
            return { upsert: jest.fn(async () => ({ error: null })) } as any;
        });

        const key = await resolveFieldEncryptionKeyForOwner('owner-biz-1');

        expect(key).toBe('owner-biz-1-key');
    });

    it('caches a resolved remote key, so a second call for the same owner does not re-query', async () => {
        mockSession('me-1');
        const maybeSingle = jest.fn(async () => ({ data: { field_encryption_key: 'owner-biz-1-key' }, error: null }));
        jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
            if (table === 'team_members') return mockNotTeamOwner();
            if (table === 'business_encryption_keys') {
                return { select: () => ({ eq: () => ({ maybeSingle }) }) } as any;
            }
            return { upsert: jest.fn(async () => ({ error: null })) } as any;
        });

        await resolveFieldEncryptionKeyForOwner('owner-biz-1');
        await resolveFieldEncryptionKeyForOwner('owner-biz-1');

        expect(maybeSingle).toHaveBeenCalledTimes(1);
    });

    it('resetSharedEncryptionKeyCache forces a fresh fetch on the next call (e.g. after switching accounts)', async () => {
        mockSession('me-1');
        const maybeSingle = jest.fn(async () => ({ data: { field_encryption_key: 'owner-biz-1-key' }, error: null }));
        jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
            if (table === 'team_members') return mockNotTeamOwner();
            if (table === 'business_encryption_keys') {
                return { select: () => ({ eq: () => ({ maybeSingle }) }) } as any;
            }
            return { upsert: jest.fn(async () => ({ error: null })) } as any;
        });

        await resolveFieldEncryptionKeyForOwner('owner-biz-1');
        resetSharedEncryptionKeyCache();
        await resolveFieldEncryptionKeyForOwner('owner-biz-1');

        expect(maybeSingle).toHaveBeenCalledTimes(2);
    });

    it('returns null (never a stale/wrong key) when the remote fetch errors, and does not cache the failure', async () => {
        mockSession('me-1');
        let calls = 0;
        jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
            if (table === 'team_members') return mockNotTeamOwner();
            if (table === 'business_encryption_keys') {
                calls++;
                return {
                    select: () => ({
                        eq: () => ({
                            maybeSingle: jest.fn(async () => {
                                if (calls === 1) throw new Error('network error');
                                return { data: { field_encryption_key: 'recovered-key' }, error: null };
                            }),
                        }),
                    }),
                } as any;
            }
            return { upsert: jest.fn(async () => ({ error: null })) } as any;
        });

        const first = await resolveFieldEncryptionKeyForOwner('owner-biz-1');
        expect(first).toBeNull();

        const second = await resolveFieldEncryptionKeyForOwner('owner-biz-1');
        expect(second).toBe('recovered-key');
    });
});

// ─── Settings currency-integrity diagnostic ────────────────────────────────
// Regression coverage for the observability added after a user reported
// their displayed currency changing after registering a second, unrelated
// account in a different browser. The settings RLS policy
// (supabase/migrations/001_enable_rls.sql:72-80) scopes every row to
// `user_id = auth.uid()`, so this should be structurally impossible -- these
// tests exist to prove the diagnostic itself fires on the one case that
// would actually be evidence of a real leak, and stays silent on every
// legitimate case, so it doesn't cry wolf if it's ever triggered for real.
function mockSettingsRemoteSequence(responses: Array<{ data: { data: BusinessSettings } | null; error: unknown }>) {
    let call = 0;
    jest.spyOn(supabase, 'from').mockImplementation((table: string) => {
        if (table === 'settings') {
            return {
                upsert: jest.fn(async () => ({ error: null })),
                select: () => ({
                    eq: () => ({
                        single: jest.fn(async () => {
                            const r = responses[Math.min(call, responses.length - 1)];
                            call++;
                            return r;
                        }),
                    }),
                }),
            } as any;
        }
        return { upsert: jest.fn(async () => ({ error: null })), select: () => ({ eq: () => ({ single: jest.fn(async () => ({ data: null, error: null })), order: () => Promise.resolve({ data: null, error: null }) }) }) } as any;
    });
}

describe('settings currency-integrity diagnostic', () => {
    let errorSpy: jest.SpyInstance;

    beforeEach(() => {
        errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        errorSpy.mockRestore();
    });

    function integrityLogged(): boolean {
        return errorSpy.mock.calls.some(call => String(call[0]).includes('[SettingsIntegrity]'));
    }

    it('does not flag a legitimate currency change the user made via saveSettings, then reloaded', async () => {
        mockSession('owner-1');
        mockSettingsRemoteSequence([{ data: null, error: null }]);

        await saveSettings(makeSettings({ currency: '$', currencyCode: 'USD' }));
        errorSpy.mockClear();

        mockSettingsRemoteSequence([{ data: { data: makeSettings({ currency: '$', currencyCode: 'USD' }) }, error: null }]);
        await loadSettings();

        expect(integrityLogged()).toBe(false);
    });

    it('flags a currency change for the SAME ownerId between loads with no local save in between', async () => {
        mockSession('owner-1');

        mockSettingsRemoteSequence([{ data: { data: makeSettings({ currency: '₦', currencyCode: 'NGN' }) }, error: null }]);
        await loadSettings();
        expect(integrityLogged()).toBe(false);

        mockSettingsRemoteSequence([{ data: { data: makeSettings({ currency: '$', currencyCode: 'USD' }) }, error: null }]);
        await loadSettings();

        expect(integrityLogged()).toBe(true);
        const msg = String(errorSpy.mock.calls.find(call => String(call[0]).includes('[SettingsIntegrity]'))![0]);
        expect(msg).toContain('owner-1');
        expect(msg).toContain('₦/NGN');
        expect(msg).toContain('$/USD');
    });

    it('does not flag switching to a different account with a different currency', async () => {
        mockSession('owner-1');
        mockSettingsRemoteSequence([{ data: { data: makeSettings({ currency: '₦', currencyCode: 'NGN' }) }, error: null }]);
        await loadSettings();

        mockSession('owner-2');
        mockSettingsRemoteSequence([{ data: { data: makeSettings({ currency: '$', currencyCode: 'USD' }) }, error: null }]);
        await loadSettings();

        expect(integrityLogged()).toBe(false);
    });

    it('does not flag when the currency is unchanged across loads for the same account', async () => {
        mockSession('owner-1');
        mockSettingsRemoteSequence([{ data: { data: makeSettings({ currency: '₦', currencyCode: 'NGN' }) }, error: null }]);
        await loadSettings();

        mockSettingsRemoteSequence([{ data: { data: makeSettings({ currency: '₦', currencyCode: 'NGN' }) }, error: null }]);
        await loadSettings();

        expect(integrityLogged()).toBe(false);
    });
});
