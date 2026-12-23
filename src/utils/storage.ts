import AsyncStorage from '@react-native-async-storage/async-storage';
import CryptoJS from 'crypto-js';
import { Transaction, BusinessSettings, FinancialGoal, Invoice, Bill, TeamMember, Language, Asset, InventoryItem, Loan, Budget, StaffMember, PayrollRun, FinancingContextData, CashPocket, CurrencyAccount, CapitalCommitment, ReadinessSnapshot, ForecastSnapshot, DataConfidenceSnapshot, HealthScoreSnapshot, FxRateSnapshot, Account, JournalEntry, BadDebtProvision, ReceivableWriteOff, InventoryWriteDown, ProductionCycle, StockAdjustment, Location, ServiceItem, OpenTab, SavingsCheckIn } from '../types';
import { supabase } from './supabase';
import {
    savePinSecurely, loadPinSecurely, clearPinSecurely, clearAllSecureData, saveAuthSecretSecurely, loadAuthSecretSecurely, clearAuthSecretSecurely,
    loadLocalAccountsSecurely, saveLocalAccountsSecurely, clearLocalAccountsSecurely,
    saveBiometricPinSecurely, loadBiometricPinSecurely, clearBiometricPinSecurely, isBiometricLoginEnabledFlag, setBiometricLoginEnabledFlag,
    hasAskedAboutBiometricLogin, setAskedAboutBiometricLogin,
} from './secureStorage';
import { enqueue } from './syncQueue';
import {
    getFieldEncryptionKey, encryptGoal, decryptGoal, encryptLoan, decryptLoan, encryptBudget, decryptBudget,
    encryptTransaction, decryptTransaction, encryptInvoice, decryptInvoice, encryptAsset, decryptAsset,
    encryptInventoryItem, decryptInventoryItem, encryptBill, decryptBill, encryptAccount, decryptAccount,
    encryptJournalEntry, decryptJournalEntry, encryptStaffMember, decryptStaffMember, deriveFieldEncryptionKey, generateEncryptionKey, setEncryptionKey,
} from './encryption';

// Corrupt/partial storage must never crash a loader — parse defensively.
function safeParse<T>(raw: string | null): T | null {
    if (!raw) return null;
    try { return JSON.parse(raw) as T; } catch { return null; }
}


const KEYS = {
    transactions:   '@quad360/transactions',
    settings:       '@quad360/settings',
    goals:          '@quad360/goals',
    pin:            '@quad360/pin',
    profile:        '@quad360/profile',
    invoices:       '@quad360/invoices',
    bills:          '@quad360/bills',
    accounts:       '@quad360/accounts',
    journalEntries: '@quad360/journal-entries',
    workspaceOwner: '@quad360/workspaceOwner',
    language:       '@quad360/language',
    assets:         '@quad360/assets',
    loans:          '@quad360/loans',
    staff:          '@quad360/staff',
    payrollRuns:    '@quad360/payroll_runs',
};

function logSyncError(table: string, op: string, error: unknown) {
    console.error(`[Quad360] Supabase ${op} on "${table}" failed:`, error);
}

// ─── Delta-sync cache ─────────────────────────────────────────────────────────
// Per-entity snapshot of "what we last successfully synced to Supabase",
// keyed by entity name. Lets save*() below upload/encrypt only the records
// that actually changed since the last successful sync, instead of
// re-encrypting and re-uploading every record on every single mutation --
// previously, adding one transaction to a business with thousands of
// historical ones re-ran AES-encrypt on all of them and re-sent all of them
// over the network, every time, since the effect that calls saveTransactions
// fires on any change to the array reference (see OptimizedContexts.tsx).
//
// Correctness relies on one property already true of every add*/update*/
// delete* action in OptimizedContexts.tsx: they build new arrays via
// .map()/.filter(), which leaves every UNTOUCHED array entry at its
// original object reference (e.g. updateTransaction's
// `prev.map(t => t.id === id ? {...t, ...tx} : t)`). A plain `!==` check
// against the last-synced snapshot is therefore enough to find exactly
// what changed, with no need to diff field-by-field.
const lastSyncedByEntity = new Map<string, Map<string, unknown>>();

// Exported (in addition to being called internally by every save* function
// below) so the diff/record/reset contract can be unit-tested directly
// without mocking the Supabase client -- see storage.deltaSync.test.ts.
export function diffChangedRows<T extends { id: string }>(entity: string, current: T[]): T[] {
    const prev = lastSyncedByEntity.get(entity);
    if (!prev) return current; // no baseline yet -- everything counts as new
    return current.filter(item => prev.get(item.id) !== item);
}

export function recordSyncedRows<T extends { id: string }>(entity: string, current: T[]): void {
    const snapshot = new Map<string, T>();
    for (const item of current) snapshot.set(item.id, item);
    lastSyncedByEntity.set(entity, snapshot);
}

// Cleared whenever the signed-in identity changes (see
// clearLocalFinancialCache below) so a newly-signed-in account's data is
// never diffed against -- and therefore silently under-synced from -- the
// previous account's snapshot.
export function resetSyncDiffCache(): void {
    lastSyncedByEntity.clear();
}

// ─── Auth helpers ─────────────────────────────────────────────────────────────
export async function getAuthUserId(): Promise<string | null> {
    try {
        const { data } = await supabase.auth.getSession();
        return data.session?.user?.id ?? null;
    } catch (e) {
        logSyncError('auth', 'getSession', e);
        return null;
    }
}

// For data operations — owners use their own ID; team members use their owner's ID
export async function getWorkspaceOwnerId(): Promise<string | null> {
    const userId = await getAuthUserId();
    if (!userId) return null;
    const cached = await AsyncStorage.getItem(KEYS.workspaceOwner);
    return cached ?? userId;
}

export async function setWorkspaceOwner(ownerId: string): Promise<void> {
    await AsyncStorage.setItem(KEYS.workspaceOwner, ownerId);
}

export async function clearWorkspaceOwner(): Promise<void> {
    await AsyncStorage.removeItem(KEYS.workspaceOwner);
}

// ─── Transactions ─────────────────────────────────────────────────────────────
// Deliberately upsert-only -- no longer diffs the local array against every
// remote row for this workspace to infer and delete "orphans". That diff is
// unsafe the moment more than one browser tab or device has this workspace
// open at once: each one boots with its own independent copy of
// `transactions`, and this function runs on every local state change (see
// the useEffect in OptimizedContexts.tsx). A payment recorded by, say, the
// checkout tab PaymentLinkScreen/PaymentCompleteScreen opens (or just a
// second device) would exist on the server but not yet in some OTHER
// already-open tab's stale local array -- and the very next ordinary save
// from that other tab would delete it, mistaking a row it simply hadn't
// loaded yet for one the user had deleted. See deleteTransactionRemote()
// below for how an actual deletion is now synced instead: explicitly, by
// id, at the moment it happens -- never inferred from a diff.
// Persisted (survives a reload, unlike the in-memory delta-sync cache
// above) record of which transaction ids this device has attempted to
// upload but not yet confirmed as synced. Written just before the network
// call below, cleared just after a confirmed success. loadTransactions()
// consults this to tell "this local-only row hasn't synced yet" (keep it)
// apart from "this row was deleted on another device and I just haven't
// heard about it" (don't resurrect it) when remote turns out to be
// missing a row the local cache still has -- see its own comment for why
// that distinction matters and can't be inferred from the rows alone.
const PENDING_TX_SYNC_KEY = '@quad360/pendingTransactionSync';

async function markTransactionsPendingSync(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const raw = await AsyncStorage.getItem(PENDING_TX_SYNC_KEY);
    const pending = new Set(safeParse<string[]>(raw) ?? []);
    ids.forEach(id => pending.add(id));
    await AsyncStorage.setItem(PENDING_TX_SYNC_KEY, JSON.stringify([...pending]));
}

async function clearTransactionsPendingSync(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const raw = await AsyncStorage.getItem(PENDING_TX_SYNC_KEY);
    const pending = new Set(safeParse<string[]>(raw) ?? []);
    ids.forEach(id => pending.delete(id));
    await AsyncStorage.setItem(PENDING_TX_SYNC_KEY, JSON.stringify([...pending]));
}

// ─── Pending-sync markers, generic version ─────────────────────────────────────
// Same mechanism as PENDING_TX_SYNC_KEY/markTransactionsPendingSync above,
// generalized for every other entity below (goals, invoices, bills,
// accounts, journal entries, assets, loans, budgets, cash pockets,
// currency accounts, inventory, staff, payroll runs). Those save*()
// functions previously inferred deletions by diffing the local array
// against what Supabase had and deleting whatever was missing -- unsafe
// the moment a second tab/device has the workspace open (its own stale
// local array, simply not yet caught up on a row added elsewhere, reads
// as "the user deleted this" and actively deletes it remotely; see
// saveTransactions's own header comment, which explains why transactions
// was moved off this exact pattern first). Their load*() functions also
// shared loadTransactions' pre-fix flaw: blindly overwriting the local
// cache with an incomplete remote fetch, silently dropping any row whose
// upload hadn't landed yet. Fixing both needs the same two-part answer
// transactions got: an explicit delete-by-id function (not a diff) for
// removal, and this pending marker so a load can tell "not synced yet"
// apart from "deleted elsewhere" when a local-only row is missing from a
// fresh remote fetch.
function pendingSyncKey(entity: string): string {
    return `@quad360/pendingSync/${entity}`;
}

async function markPendingSync(entity: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const raw = await AsyncStorage.getItem(pendingSyncKey(entity));
    const pending = new Set(safeParse<string[]>(raw) ?? []);
    ids.forEach(id => pending.add(id));
    await AsyncStorage.setItem(pendingSyncKey(entity), JSON.stringify([...pending]));
}

async function clearPendingSync(entity: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const raw = await AsyncStorage.getItem(pendingSyncKey(entity));
    const pending = new Set(safeParse<string[]>(raw) ?? []);
    ids.forEach(id => pending.delete(id));
    await AsyncStorage.setItem(pendingSyncKey(entity), JSON.stringify([...pending]));
}

// Merges any locally-cached row still marked pending (and missing from a
// fresh remote fetch) back into `remote`, and prunes any pending id remote
// now confirms it has. Call right before a load*() would otherwise
// unconditionally overwrite the local cache with `remote`.
async function mergePendingRows<T extends { id: string }>(
    entity: string, remote: T[], localKey: string,
): Promise<T[]> {
    const raw = await AsyncStorage.getItem(pendingSyncKey(entity));
    const pendingIds = new Set(safeParse<string[]>(raw) ?? []);
    if (pendingIds.size === 0) return remote;
    const remoteIds = new Set(remote.map(r => r.id));
    const localRaw = await AsyncStorage.getItem(localKey);
    const local = safeParse<T[]>(localRaw) ?? [];
    const unsynced = local.filter(item => pendingIds.has(item.id) && !remoteIds.has(item.id));
    const stillPending = [...pendingIds].filter(id => !remoteIds.has(id));
    if (stillPending.length !== pendingIds.size) {
        await AsyncStorage.setItem(pendingSyncKey(entity), JSON.stringify(stillPending));
    }
    return unsynced.length > 0 ? [...remote, ...unsynced] : remote;
}

export async function saveTransactions(t: Transaction[]): Promise<void> {
    // Always save locally first — works offline instantly
    await AsyncStorage.setItem(KEYS.transactions, JSON.stringify(t));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    // Only records that changed since the last successful sync get
    // encrypted and sent — see the "Delta-sync cache" note above.
    const changed = diffChangedRows('transactions', t);
    if (changed.length === 0) return;
    const changedIds = changed.map(tx => tx.id);
    // Marked BEFORE the network call so a reload that lands while the
    // upsert below is still in flight -- and therefore aborts it, with no
    // chance for the catch block to run and queue a retry -- doesn't
    // silently lose these rows: loadTransactions() will still know to keep
    // them even though remote never actually received them.
    await markTransactionsPendingSync(changedIds);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        const rows = changed.map(tx => ({
            id: tx.id, user_id: ownerId,
            data: encKey ? encryptTransaction(tx as unknown as Record<string, any>, encKey) : tx,
            updated_at: new Date().toISOString(),
        }));

        const { error } = await supabase.from('transactions').upsert(rows, { onConflict: 'id' });

        if (error) {
            logSyncError('transactions', 'upsert', error);
            // Queue the FULL current array, not just the diffed subset that
            // just failed to upload — the offline queue's enqueue() replaces
            // (rather than merges) a table's previously-queued rows, so a
            // partial payload here could permanently drop an earlier
            // still-unsynced edit. This matches exactly what used to be
            // sent here before delta-sync (the full array, encrypted).
            if (t.length > 0) {
                const fullRows = t.map(tx => ({
                    id: tx.id, user_id: ownerId,
                    data: encKey ? encryptTransaction(tx as unknown as Record<string, any>, encKey) : tx,
                    updated_at: new Date().toISOString(),
                }));
                await enqueue({ table: 'transactions', op: 'upsert', rows: fullRows, userId: ownerId });
            }
            return;
        }

        // Only mark the full current array as "synced" after a confirmed
        // successful upsert — if this ran after a failed/skipped upsert,
        // a genuinely-unsynced record could get recorded as synced and
        // then silently never retried.
        recordSyncedRows('transactions', t);
        await clearTransactionsPendingSync(changedIds);
    } catch (e) {
        // Network error — queue for when internet returns. Pending-sync
        // marker deliberately left in place (not cleared) -- the rows
        // genuinely haven't synced yet.
        logSyncError('transactions', 'sync', e);
        if (t.length > 0) {
            const rows = t.map(tx => ({ id: tx.id, user_id: ownerId, data: tx, updated_at: new Date().toISOString() }));
            await enqueue({ table: 'transactions', op: 'upsert', rows, userId: ownerId });
        }
    }
}

// Deletes exactly one transaction remotely, by id -- see saveTransactions's
// header for why this replaced diffing the local array against every
// remote row. Called directly from deleteTransaction() in
// OptimizedContexts.tsx, alongside (not instead of) the local state update.
export async function deleteTransactionRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('transactions').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('transactions', 'delete', e);
        await enqueue({ table: 'transactions', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadTransactions(): Promise<Transaction[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase
                .from('transactions')
                .select('data')
                .eq('user_id', ownerId)
                .order('updated_at', { ascending: false });
            if (error) { logSyncError('transactions', 'load', error); }
            else if (data && data.length > 0) {
                const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
                const txs = data.map(r => {
                    const raw = r.data as Record<string, any>;
                    return (encKey && raw?.encrypted ? decryptTransaction(raw as any, encKey) : raw) as Transaction;
                });
                // Remote is authoritative for every row it DOES have, but a
                // row that exists only in the local cache isn't necessarily
                // stale -- it can be a write whose upload never reached
                // Supabase (e.g. the page was reloaded while the upsert in
                // saveTransactions was still in flight, aborting it before
                // its own catch block could even queue a retry). Blindly
                // overwriting the local cache with remote here used to
                // silently destroy that write with no recovery path. Only
                // rows saveTransactions itself marked pending are merged
                // back in (not every local-only row) -- a row missing from
                // remote because it was deleted on another device must NOT
                // be resurrected just for being absent here, and the
                // pending-sync marker is exactly what distinguishes the two
                // (see markTransactionsPendingSync's own comment above).
                const remoteIds = new Set(txs.map(t => t.id));
                const pendingRaw = await AsyncStorage.getItem(PENDING_TX_SYNC_KEY);
                const pendingIds = new Set(safeParse<string[]>(pendingRaw) ?? []);
                let merged = txs;
                if (pendingIds.size > 0) {
                    const localRaw = await AsyncStorage.getItem(KEYS.transactions);
                    const local = safeParse<Transaction[]>(localRaw) ?? [];
                    const unsynced = local.filter(t => pendingIds.has(t.id) && !remoteIds.has(t.id));
                    if (unsynced.length > 0) merged = [...txs, ...unsynced];
                    // Prune any pending id remote now confirms it has --
                    // keeps this marker from growing stale/unbounded.
                    const stillPending = [...pendingIds].filter(id => !remoteIds.has(id));
                    if (stillPending.length !== pendingIds.size) {
                        await AsyncStorage.setItem(PENDING_TX_SYNC_KEY, JSON.stringify(stillPending));
                    }
                }
                await AsyncStorage.setItem(KEYS.transactions, JSON.stringify(merged));
                return merged;
            }
        } catch (e) {
            logSyncError('transactions', 'load', e);
        }
    }
    const raw = await AsyncStorage.getItem(KEYS.transactions);
    return safeParse<Transaction[]>(raw);
}

// A direct read for one SPECIFIC owner's transactions, bypassing the
// active-workspace pointer entirely -- for the Portfolio view (see
// portfolio.ts) and the Accountant Workspace (AccountantWorkspaceScreen.tsx),
// which each need every relevant business's data at once, not just
// whichever one is currently active. No AsyncStorage read/write here
// (unlike loadTransactions above): caching under the single shared
// KEYS.transactions key would corrupt whichever business IS the active
// workspace's own local cache. Decryption goes through
// resolveFieldEncryptionKeyForOwner(ownerId) below, which already handles
// both cases this function is called for: a second business the caller
// owns outright (a shadow identity, same real session/key as their
// primary business -- see createBusiness()'s header) takes the fast local
// path, while an actual OTHER party's business the caller merely has
// advisory/team access to fetches that owner's own key from
// business_encryption_keys (migration 051).
export async function loadTransactionsForOwner(ownerId: string): Promise<Transaction[]> {
    try {
        const { data, error } = await supabase
            .from('transactions')
            .select('data')
            .eq('user_id', ownerId)
            .order('updated_at', { ascending: false });
        if (error) { logSyncError('transactions', 'load_for_owner', error); return []; }
        if (!data || data.length === 0) return [];
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        return data.map(r => {
            const raw = r.data as Record<string, any>;
            return (encKey && raw?.encrypted ? decryptTransaction(raw as any, encKey) : raw) as Transaction;
        });
    } catch (e) {
        logSyncError('transactions', 'load_for_owner', e);
        return [];
    }
}

// ─── Settings ─────────────────────────────────────────────────────────────────
// Side-channel, separate from KEYS.settings itself, purely for
// checkSettingsCurrencyConsistency below -- records which ownerId the
// currency/currencyCode we last saw actually belongs to, so a legitimate
// account switch (different ownerId) is never confused with the same
// account's currency changing underneath it between loads.
const SETTINGS_INTEGRITY_KEY = '@quad360/settingsIntegrityCheck';

interface SettingsIntegritySnapshot {
    ownerId: string;
    currency: string;
    currencyCode: string;
}

// Diagnostic only, never throws and never blocks a save/load -- flags the
// one thing a real user reported (currency changing on its own) with hard,
// timestamped evidence instead of relying on a screenshot after the fact.
// This should be structurally impossible: the settings RLS policy
// (supabase/migrations/001_enable_rls.sql:72-80) scopes every row to
// `user_id = auth.uid()`, enforced by Postgres itself regardless of what
// the client queries for. If this ever fires, that assumption has been
// violated somewhere this code can't see (e.g. an auth/session mixup), and
// the logged ownerId + before/after currency is the evidence needed to
// actually chase it down.
async function checkSettingsCurrencyConsistency(ownerId: string, s: Pick<BusinessSettings, 'currency' | 'currencyCode'>): Promise<void> {
    try {
        const raw = await AsyncStorage.getItem(SETTINGS_INTEGRITY_KEY);
        const prev = safeParse<SettingsIntegritySnapshot>(raw);
        if (prev && prev.ownerId === ownerId && (prev.currency !== s.currency || prev.currencyCode !== s.currencyCode)) {
            const msg = `[SettingsIntegrity] Currency changed for the SAME account (ownerId=${ownerId}) between loads: ` +
                `${prev.currency}/${prev.currencyCode} -> ${s.currency}/${s.currencyCode}. This should be impossible under ` +
                `the settings RLS policy -- if you see this, report it with the account email and approximate time.`;
            console.error(msg);
            logSyncError('settings', 'currency_integrity_check', new Error(msg));
        }
        const next: SettingsIntegritySnapshot = { ownerId, currency: s.currency, currencyCode: s.currencyCode };
        await AsyncStorage.setItem(SETTINGS_INTEGRITY_KEY, JSON.stringify(next));
    } catch {
        // Best-effort diagnostic only -- must never break a real save/load.
    }
}

export async function saveSettings(s: BusinessSettings): Promise<void> {
    await AsyncStorage.setItem(KEYS.settings, JSON.stringify(s));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    // A local save reflects the user's own intent (e.g. they just changed
    // currency in Settings) -- record it as the new expected baseline for
    // this ownerId BEFORE any sync attempt, so this genuine change is never
    // mistaken for an unexplained one the next time loadSettings() runs,
    // regardless of whether the upsert below succeeds or gets queued.
    await checkSettingsCurrencyConsistency(ownerId, s);
    try {
        const { error } = await supabase.from('settings').upsert(
            { user_id: ownerId, data: s, updated_at: new Date().toISOString() },
            { onConflict: 'user_id' },
        );
        if (error) { logSyncError('settings', 'upsert', error); throw new Error(error.message); }
    } catch (e) {
        logSyncError('settings', 'sync', e);
        const row = { user_id: ownerId, data: s, updated_at: new Date().toISOString() };
        await enqueue({ table: 'settings', op: 'upsert', rows: [row], userId: ownerId });
    }
}

export async function loadSettings(): Promise<BusinessSettings | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase
                .from('settings')
                .select('data')
                .eq('user_id', ownerId)
                .single();
            if (error) { logSyncError('settings', 'load', error); }
            else if (data) {
                const fetched = data.data as BusinessSettings;
                await checkSettingsCurrencyConsistency(ownerId, fetched);
                await AsyncStorage.setItem(KEYS.settings, JSON.stringify(fetched));
                return fetched;
            }
        } catch (e) {
            logSyncError('settings', 'load', e);
        }
    }
    const raw = await AsyncStorage.getItem(KEYS.settings);
    return safeParse<BusinessSettings>(raw);
}

// Direct read for one specific owner's settings -- see
// loadTransactionsForOwner's comment just above loadTransactions for why
// this bypasses the active-workspace pointer and skips the AsyncStorage
// cache. Settings rows are never field-encrypted (see ENCRYPTED_FIELDS in
// encryption.ts), so there's no decrypt step here.
export async function loadSettingsForOwner(ownerId: string): Promise<BusinessSettings | null> {
    try {
        const { data, error } = await supabase
            .from('settings')
            .select('data')
            .eq('user_id', ownerId)
            .maybeSingle();
        if (error || !data) { if (error) logSyncError('settings', 'load_for_owner', error); return null; }
        return data.data as BusinessSettings;
    } catch (e) {
        logSyncError('settings', 'load_for_owner', e);
        return null;
    }
}

// ─── Goals ────────────────────────────────────────────────────────────────────
export async function saveGoals(g: FinancialGoal[]): Promise<void> {
    await AsyncStorage.setItem(KEYS.goals, JSON.stringify(g));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const changed = diffChangedRows('goals', g);
    if (changed.length === 0) return;
    const changedIds = changed.map(goal => goal.id);
    await markPendingSync('goals', changedIds);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        const rows = changed.map(goal => ({
            id: goal.id,
            user_id: ownerId,
            data: encKey ? encryptGoal(goal as unknown as Record<string, any>, encKey) : goal,
            updated_at: new Date().toISOString(),
        }));

        const { error } = await supabase.from('goals').upsert(rows, { onConflict: 'id' });
        if (error) {
            logSyncError('goals', 'upsert', error);
            const fullRows = g.map(goal => ({
                id: goal.id, user_id: ownerId,
                data: encKey ? encryptGoal(goal as unknown as Record<string, any>, encKey) : goal,
                updated_at: new Date().toISOString(),
            }));
            await enqueue({ table: 'goals', op: 'upsert', rows: fullRows, userId: ownerId });
            return;
        }
        recordSyncedRows('goals', g);
        await clearPendingSync('goals', changedIds);
    } catch (e) {
        logSyncError('goals', 'sync', e);
        const rows = g.map(goal => ({ id: goal.id, user_id: ownerId, data: goal, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'goals', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row (unsafe the moment a second tab/device has the workspace
// open). Called directly from deleteGoal() in OptimizedContexts.tsx,
// alongside (not instead of) the local state update.
export async function deleteGoalRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('goals').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('goals', 'delete', e);
        await enqueue({ table: 'goals', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadGoals(): Promise<FinancialGoal[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase
                .from('goals')
                .select('data')
                .eq('user_id', ownerId);
            if (error) { logSyncError('goals', 'load', error); }
            else if (data && data.length > 0) {
                const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
                const goals = data.map(r => {
                    const raw = r.data as Record<string, any>;
                    return (encKey && raw?.encrypted ? decryptGoal(raw as any, encKey) : raw) as FinancialGoal;
                });
                const merged = await mergePendingRows('goals', goals, KEYS.goals);
                await AsyncStorage.setItem(KEYS.goals, JSON.stringify(merged));
                return merged;
            }
        } catch (e) {
            logSyncError('goals', 'load', e);
        }
    }
    const raw = await AsyncStorage.getItem(KEYS.goals);
    return safeParse<FinancialGoal[]>(raw);
}

// ─── Invoices ─────────────────────────────────────────────────────────────────
export async function saveInvoices(invoices: Invoice[]): Promise<void> {
    await AsyncStorage.setItem(KEYS.invoices, JSON.stringify(invoices));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const changed = diffChangedRows('invoices', invoices);
    if (changed.length === 0) return;
    const changedIds = changed.map(inv => inv.id);
    await markPendingSync('invoices', changedIds);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        const rows = changed.map(inv => ({
            id: inv.id, user_id: ownerId,
            data: encKey ? encryptInvoice(inv as unknown as Record<string, any>, encKey) : inv,
            updated_at: new Date().toISOString(),
        }));

        const { error } = await supabase.from('invoices').upsert(rows, { onConflict: 'id' });
        if (error) {
            logSyncError('invoices', 'upsert', error);
            const fullRows = invoices.map(inv => ({
                id: inv.id, user_id: ownerId,
                data: encKey ? encryptInvoice(inv as unknown as Record<string, any>, encKey) : inv,
                updated_at: new Date().toISOString(),
            }));
            await enqueue({ table: 'invoices', op: 'upsert', rows: fullRows, userId: ownerId });
            return;
        }
        recordSyncedRows('invoices', invoices);
        await clearPendingSync('invoices', changedIds);
    } catch (e) {
        logSyncError('invoices', 'sync', e);
        const rows = invoices.map(inv => ({ id: inv.id, user_id: ownerId, data: inv, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'invoices', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteInvoiceRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('invoices').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('invoices', 'delete', e);
        await enqueue({ table: 'invoices', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadInvoices(): Promise<Invoice[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase
                .from('invoices')
                .select('data')
                .eq('user_id', ownerId)
                .order('updated_at', { ascending: false });
            if (error) { logSyncError('invoices', 'load', error); }
            else if (data && data.length > 0) {
                const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
                const list = data.map(r => {
                    const raw = r.data as Record<string, any>;
                    return (encKey && raw?.encrypted ? decryptInvoice(raw as any, encKey) : raw) as Invoice;
                });
                const merged = await mergePendingRows('invoices', list, KEYS.invoices);
                await AsyncStorage.setItem(KEYS.invoices, JSON.stringify(merged));
                return merged;
            }
        } catch (e) {
            logSyncError('invoices', 'load', e);
        }
    }
    const raw = await AsyncStorage.getItem(KEYS.invoices);
    return safeParse<Invoice[]>(raw);
}

// Direct read for one specific owner's invoices -- see
// loadTransactionsForOwner's comment for why this bypasses the
// active-workspace pointer and the AsyncStorage cache.
export async function loadInvoicesForOwner(ownerId: string): Promise<Invoice[]> {
    try {
        const { data, error } = await supabase
            .from('invoices')
            .select('data')
            .eq('user_id', ownerId)
            .order('updated_at', { ascending: false });
        if (error) { logSyncError('invoices', 'load_for_owner', error); return []; }
        if (!data || data.length === 0) return [];
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        return data.map(r => {
            const raw = r.data as Record<string, any>;
            return (encKey && raw?.encrypted ? decryptInvoice(raw as any, encKey) : raw) as Invoice;
        });
    } catch (e) {
        logSyncError('invoices', 'load_for_owner', e);
        return [];
    }
}

// ─── Vendor Bills ───────────────────────────────────────────────────────────────
export async function saveBills(bills: Bill[]): Promise<void> {
    await AsyncStorage.setItem(KEYS.bills, JSON.stringify(bills));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const changed = diffChangedRows('bills', bills);
    if (changed.length === 0) return;
    const changedIds = changed.map(b => b.id);
    await markPendingSync('bills', changedIds);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        const rows = changed.map(b => ({
            id: b.id, user_id: ownerId,
            data: encKey ? encryptBill(b as unknown as Record<string, any>, encKey) : b,
            updated_at: new Date().toISOString(),
        }));

        const { error } = await supabase.from('bills').upsert(rows, { onConflict: 'id' });
        if (error) {
            logSyncError('bills', 'upsert', error);
            const fullRows = bills.map(b => ({
                id: b.id, user_id: ownerId,
                data: encKey ? encryptBill(b as unknown as Record<string, any>, encKey) : b,
                updated_at: new Date().toISOString(),
            }));
            await enqueue({ table: 'bills', op: 'upsert', rows: fullRows, userId: ownerId });
            return;
        }
        recordSyncedRows('bills', bills);
        await clearPendingSync('bills', changedIds);
    } catch (e) {
        logSyncError('bills', 'sync', e);
        const rows = bills.map(b => ({ id: b.id, user_id: ownerId, data: b, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'bills', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteBillRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('bills').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('bills', 'delete', e);
        await enqueue({ table: 'bills', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadBills(): Promise<Bill[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase
                .from('bills')
                .select('data')
                .eq('user_id', ownerId)
                .order('updated_at', { ascending: false });
            if (error) { logSyncError('bills', 'load', error); }
            else if (data && data.length > 0) {
                const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
                const list = data.map(r => {
                    const raw = r.data as Record<string, any>;
                    return (encKey && raw?.encrypted ? decryptBill(raw as any, encKey) : raw) as Bill;
                });
                const merged = await mergePendingRows('bills', list, KEYS.bills);
                await AsyncStorage.setItem(KEYS.bills, JSON.stringify(merged));
                return merged;
            }
        } catch (e) {
            logSyncError('bills', 'load', e);
        }
    }
    const raw = await AsyncStorage.getItem(KEYS.bills);
    return safeParse<Bill[]>(raw);
}

// ─── General Ledger: Chart of Accounts + Journal Entries ───────────────────────
export async function saveAccounts(accounts: Account[]): Promise<void> {
    await AsyncStorage.setItem(KEYS.accounts, JSON.stringify(accounts));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const changed = diffChangedRows('accounts', accounts);
    if (changed.length === 0) return;
    const changedIds = changed.map(a => a.id);
    await markPendingSync('accounts', changedIds);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        const rows = changed.map(a => ({
            id: a.id, user_id: ownerId,
            data: encKey ? encryptAccount(a as unknown as Record<string, any>, encKey) : a,
            updated_at: new Date().toISOString(),
        }));

        const { error } = await supabase.from('accounts').upsert(rows, { onConflict: 'id' });
        if (error) {
            logSyncError('accounts', 'upsert', error);
            const fullRows = accounts.map(a => ({
                id: a.id, user_id: ownerId,
                data: encKey ? encryptAccount(a as unknown as Record<string, any>, encKey) : a,
                updated_at: new Date().toISOString(),
            }));
            await enqueue({ table: 'accounts', op: 'upsert', rows: fullRows, userId: ownerId });
            return;
        }
        recordSyncedRows('accounts', accounts);
        await clearPendingSync('accounts', changedIds);
    } catch (e) {
        logSyncError('accounts', 'sync', e);
        const rows = accounts.map(a => ({ id: a.id, user_id: ownerId, data: a, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'accounts', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteAccountRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('accounts').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('accounts', 'delete', e);
        await enqueue({ table: 'accounts', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadAccounts(): Promise<Account[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase
                .from('accounts')
                .select('data')
                .eq('user_id', ownerId)
                .order('updated_at', { ascending: false });
            if (error) { logSyncError('accounts', 'load', error); }
            else if (data && data.length > 0) {
                const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
                const list = data.map(r => {
                    const raw = r.data as Record<string, any>;
                    return (encKey && raw?.encrypted ? decryptAccount(raw as any, encKey) : raw) as Account;
                });
                const merged = await mergePendingRows('accounts', list, KEYS.accounts);
                await AsyncStorage.setItem(KEYS.accounts, JSON.stringify(merged));
                return merged;
            }
        } catch (e) {
            logSyncError('accounts', 'load', e);
        }
    }
    const raw = await AsyncStorage.getItem(KEYS.accounts);
    return safeParse<Account[]>(raw);
}

// Journal entries are append-mostly (see JournalEntry's own doc comment on
// reversedByEntryId: a posted entry is never edited, only reversed by a new
// one) -- saved/loaded with the exact same sync shape as every other entity
// here regardless, since a reversal is itself just a new row like any other.
export async function saveJournalEntries(entries: JournalEntry[]): Promise<void> {
    await AsyncStorage.setItem(KEYS.journalEntries, JSON.stringify(entries));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const changed = diffChangedRows('journalEntries', entries);
    if (changed.length === 0) return;
    const changedIds = changed.map(je => je.id);
    await markPendingSync('journalEntries', changedIds);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        const rows = changed.map(je => ({
            id: je.id, user_id: ownerId,
            data: encKey ? encryptJournalEntry(je as unknown as Record<string, any>, encKey) : je,
            updated_at: new Date().toISOString(),
        }));

        const { error } = await supabase.from('journal_entries').upsert(rows, { onConflict: 'id' });
        if (error) {
            logSyncError('journalEntries', 'upsert', error);
            const fullRows = entries.map(je => ({
                id: je.id, user_id: ownerId,
                data: encKey ? encryptJournalEntry(je as unknown as Record<string, any>, encKey) : je,
                updated_at: new Date().toISOString(),
            }));
            await enqueue({ table: 'journal_entries', op: 'upsert', rows: fullRows, userId: ownerId });
            return;
        }
        recordSyncedRows('journalEntries', entries);
        await clearPendingSync('journalEntries', changedIds);
    } catch (e) {
        logSyncError('journalEntries', 'sync', e);
        const rows = entries.map(je => ({ id: je.id, user_id: ownerId, data: je, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'journal_entries', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row. Journal entries are normally append-only (a correction is a
// new reversal row, not an edit), but the diff-against-remote delete this
// replaced didn't know that -- it could still misfire purely from
// multi-tab staleness, with no actual deletion ever intended.
export async function deleteJournalEntryRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('journal_entries').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('journalEntries', 'delete', e);
        await enqueue({ table: 'journal_entries', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadJournalEntries(): Promise<JournalEntry[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase
                .from('journal_entries')
                .select('data')
                .eq('user_id', ownerId)
                .order('updated_at', { ascending: false });
            if (error) { logSyncError('journalEntries', 'load', error); }
            else if (data && data.length > 0) {
                const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
                const list = data.map(r => {
                    const raw = r.data as Record<string, any>;
                    return (encKey && raw?.encrypted ? decryptJournalEntry(raw as any, encKey) : raw) as JournalEntry;
                });
                const merged = await mergePendingRows('journalEntries', list, KEYS.journalEntries);
                await AsyncStorage.setItem(KEYS.journalEntries, JSON.stringify(merged));
                return merged;
            }
        } catch (e) {
            logSyncError('journalEntries', 'load', e);
        }
    }
    const raw = await AsyncStorage.getItem(KEYS.journalEntries);
    return safeParse<JournalEntry[]>(raw);
}

// ─── Assets ───────────────────────────────────────────────────────────────────
export async function saveAssets(assets: Asset[]): Promise<void> {
    await AsyncStorage.setItem(KEYS.assets, JSON.stringify(assets));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const changed = diffChangedRows('assets', assets);
    if (changed.length === 0) return;
    const changedIds = changed.map(a => a.id);
    await markPendingSync('assets', changedIds);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        const rows = changed.map(a => ({
            id: a.id, user_id: ownerId,
            data: encKey ? encryptAsset(a as unknown as Record<string, any>, encKey) : a,
            updated_at: new Date().toISOString(),
        }));

        const { error } = await supabase.from('assets').upsert(rows, { onConflict: 'id' });
        if (error) {
            logSyncError('assets', 'upsert', error);
            const fullRows = assets.map(a => ({
                id: a.id, user_id: ownerId,
                data: encKey ? encryptAsset(a as unknown as Record<string, any>, encKey) : a,
                updated_at: new Date().toISOString(),
            }));
            await enqueue({ table: 'assets', op: 'upsert', rows: fullRows, userId: ownerId });
            return;
        }
        recordSyncedRows('assets', assets);
        await clearPendingSync('assets', changedIds);
    } catch (e) {
        logSyncError('assets', 'sync', e);
        const rows = assets.map(a => ({ id: a.id, user_id: ownerId, data: a, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'assets', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteAssetRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('assets').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('assets', 'delete', e);
        await enqueue({ table: 'assets', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadAssets(): Promise<Asset[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase
                .from('assets')
                .select('data')
                .eq('user_id', ownerId)
                .order('updated_at', { ascending: false });
            if (error) { logSyncError('assets', 'load', error); }
            else if (data && data.length > 0) {
                const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
                const list = data.map(r => {
                    const raw = r.data as Record<string, any>;
                    return (encKey && raw?.encrypted ? decryptAsset(raw as any, encKey) : raw) as Asset;
                });
                const merged = await mergePendingRows('assets', list, KEYS.assets);
                await AsyncStorage.setItem(KEYS.assets, JSON.stringify(merged));
                return merged;
            }
        } catch (e) {
            logSyncError('assets', 'load', e);
        }
    }
    const raw = await AsyncStorage.getItem(KEYS.assets);
    return safeParse<Asset[]>(raw);
}

// Direct read for one specific owner's assets -- see
// loadTransactionsForOwner's comment for why this bypasses the
// active-workspace pointer and the AsyncStorage cache.
export async function loadAssetsForOwner(ownerId: string): Promise<Asset[]> {
    try {
        const { data, error } = await supabase
            .from('assets')
            .select('data')
            .eq('user_id', ownerId)
            .order('updated_at', { ascending: false });
        if (error) { logSyncError('assets', 'load_for_owner', error); return []; }
        if (!data || data.length === 0) return [];
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        return data.map(r => {
            const raw = r.data as Record<string, any>;
            return (encKey && raw?.encrypted ? decryptAsset(raw as any, encKey) : raw) as Asset;
        });
    } catch (e) {
        logSyncError('assets', 'load_for_owner', e);
        return [];
    }
}

// ─── Loans ────────────────────────────────────────────────────────────────────
export async function saveLoans(loans: Loan[]): Promise<void> {
    await AsyncStorage.setItem(KEYS.loans, JSON.stringify(loans));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const changed = diffChangedRows('loans', loans);
    if (changed.length === 0) return;
    const changedIds = changed.map(l => l.id);
    await markPendingSync('loans', changedIds);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        const rows = changed.map(l => ({
            id: l.id,
            user_id: ownerId,
            data: encKey ? encryptLoan(l as unknown as Record<string, any>, encKey) : l,
            updated_at: new Date().toISOString(),
        }));
        const { error } = await supabase.from('loans').upsert(rows, { onConflict: 'id' });
        if (error) {
            logSyncError('loans', 'upsert', error);
            const fullRows = loans.map(l => ({
                id: l.id, user_id: ownerId,
                data: encKey ? encryptLoan(l as unknown as Record<string, any>, encKey) : l,
                updated_at: new Date().toISOString(),
            }));
            await enqueue({ table: 'loans', op: 'upsert', rows: fullRows, userId: ownerId });
            return;
        }
        recordSyncedRows('loans', loans);
        await clearPendingSync('loans', changedIds);
    } catch (e) {
        logSyncError('loans', 'sync', e);
        const rows = loans.map(l => ({ id: l.id, user_id: ownerId, data: l, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'loans', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteLoanRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('loans').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('loans', 'delete', e);
        await enqueue({ table: 'loans', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadLoans(): Promise<Loan[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase.from('loans').select('data').eq('user_id', ownerId);
            if (error) { logSyncError('loans', 'load', error); }
            else if (data && data.length > 0) {
                const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
                const loans = data.map(r => {
                    const raw = r.data as Record<string, any>;
                    return (encKey && raw?.encrypted ? decryptLoan(raw as any, encKey) : raw) as Loan;
                });
                const merged = await mergePendingRows('loans', loans, KEYS.loans);
                await AsyncStorage.setItem(KEYS.loans, JSON.stringify(merged));
                return merged;
            }
        } catch (e) { logSyncError('loans', 'load', e); }
    }
    const raw = await AsyncStorage.getItem(KEYS.loans);
    return safeParse<Loan[]>(raw);
}

// Direct read for one specific owner's loans -- same shape as
// loadTransactionsForOwner/loadAssetsForOwner above (no AsyncStorage
// cache, bypasses the active-workspace pointer), for the Accountant
// Workspace client list, which needs every client business's data at
// once rather than whichever one is currently active.
export async function loadLoansForOwner(ownerId: string): Promise<Loan[]> {
    try {
        const { data, error } = await supabase.from('loans').select('data').eq('user_id', ownerId);
        if (error) { logSyncError('loans', 'load_for_owner', error); return []; }
        if (!data || data.length === 0) return [];
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        return data.map(r => {
            const raw = r.data as Record<string, any>;
            return (encKey && raw?.encrypted ? decryptLoan(raw as any, encKey) : raw) as Loan;
        });
    } catch (e) {
        logSyncError('loans', 'load_for_owner', e);
        return [];
    }
}

// ─── Budgets ──────────────────────────────────────────────────────────────────
export async function saveBudgets(budgets: Budget[]): Promise<void> {
    await AsyncStorage.setItem('@quad360/budgets', JSON.stringify(budgets));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const changed = diffChangedRows('budgets', budgets);
    if (changed.length === 0) return;
    const changedIds = changed.map(b => b.id);
    await markPendingSync('budgets', changedIds);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        const rows = changed.map(b => ({
            id: b.id,
            user_id: ownerId,
            data: encKey ? encryptBudget(b as unknown as Record<string, any>, encKey) : b,
            updated_at: new Date().toISOString(),
        }));
        const { error } = await supabase.from('budgets').upsert(rows, { onConflict: 'id' });
        if (error) {
            logSyncError('budgets', 'upsert', error);
            const fullRows = budgets.map(b => ({
                id: b.id, user_id: ownerId,
                data: encKey ? encryptBudget(b as unknown as Record<string, any>, encKey) : b,
                updated_at: new Date().toISOString(),
            }));
            await enqueue({ table: 'budgets', op: 'upsert', rows: fullRows, userId: ownerId });
            return;
        }
        recordSyncedRows('budgets', budgets);
        await clearPendingSync('budgets', changedIds);
    } catch (e) {
        logSyncError('budgets', 'sync', e);
        const rows = budgets.map(b => ({ id: b.id, user_id: ownerId, data: b, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'budgets', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteBudgetRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('budgets').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('budgets', 'delete', e);
        await enqueue({ table: 'budgets', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadBudgets(): Promise<Budget[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase.from('budgets').select('data').eq('user_id', ownerId);
            if (error) { logSyncError('budgets', 'load', error); }
            else if (data && data.length > 0) {
                const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
                const budgets = data.map(r => {
                    const raw = r.data as Record<string, any>;
                    return (encKey && raw?.encrypted ? decryptBudget(raw as any, encKey) : raw) as Budget;
                });
                const merged = await mergePendingRows('budgets', budgets, '@quad360/budgets');
                await AsyncStorage.setItem('@quad360/budgets', JSON.stringify(merged));
                return merged;
            }
        } catch (e) { logSyncError('budgets', 'load', e); }
    }
    const raw = await AsyncStorage.getItem('@quad360/budgets');
    return safeParse<Budget[]>(raw);
}

const CASH_POCKETS_KEY = '@quad360/cashPockets';

export async function saveCashPockets(pockets: CashPocket[]): Promise<void> {
    await AsyncStorage.setItem(CASH_POCKETS_KEY, JSON.stringify(pockets));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const ids = pockets.map(p => p.id);
    await markPendingSync('cash_pockets', ids);
    try {
        if (pockets.length > 0) {
            const rows = pockets.map(p => ({
                id: p.id,
                user_id: ownerId,
                data: p,
                updated_at: new Date().toISOString(),
            }));
            const { error } = await supabase.from('cash_pockets').upsert(rows, { onConflict: 'id' });
            if (error) {
                logSyncError('cash_pockets', 'upsert', error);
                await enqueue({ table: 'cash_pockets', op: 'upsert', rows, userId: ownerId });
                return;
            }
        }
        await clearPendingSync('cash_pockets', ids);
    } catch (e) {
        logSyncError('cash_pockets', 'sync', e);
        const rows = pockets.map(p => ({ id: p.id, user_id: ownerId, data: p, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'cash_pockets', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteCashPocketRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('cash_pockets').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('cash_pockets', 'delete', e);
        await enqueue({ table: 'cash_pockets', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadCashPockets(): Promise<CashPocket[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase.from('cash_pockets').select('data').eq('user_id', ownerId);
            if (error) { logSyncError('cash_pockets', 'load', error); }
            else if (data && data.length > 0) {
                const pockets = data.map(r => r.data as CashPocket);
                const merged = await mergePendingRows('cash_pockets', pockets, CASH_POCKETS_KEY);
                await AsyncStorage.setItem(CASH_POCKETS_KEY, JSON.stringify(merged));
                return merged;
            }
        } catch (e) { logSyncError('cash_pockets', 'load', e); }
    }
    const raw = await AsyncStorage.getItem(CASH_POCKETS_KEY);
    return safeParse<CashPocket[]>(raw);
}

// ─── Currency Accounts ──────────────────────────────────────────────────────
// Same JSONB-blob-per-row shape and sync pattern as Cash Pockets above --
// see supabase/migrations/039_currency_accounts.sql.

const CURRENCY_ACCOUNTS_KEY = '@quad360/currencyAccounts';

export async function saveCurrencyAccounts(accounts: CurrencyAccount[]): Promise<void> {
    await AsyncStorage.setItem(CURRENCY_ACCOUNTS_KEY, JSON.stringify(accounts));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const rows = accounts.map(a => ({
        id: a.id,
        user_id: ownerId,
        data: a,
        updated_at: new Date().toISOString(),
    }));
    const ids = accounts.map(a => a.id);
    await markPendingSync('currency_accounts', ids);
    try {
        if (rows.length > 0) {
            const { error } = await supabase.from('currency_accounts').upsert(rows, { onConflict: 'id' });
            if (error) {
                logSyncError('currency_accounts', 'upsert', error);
                // Same reasoning as saveTransactions -- queue the full
                // current array so an offline edit (or a write made before
                // the table migration has been applied) is replayed by
                // offlineSync.ts on reconnect instead of staying local-only.
                await enqueue({ table: 'currency_accounts', op: 'upsert', rows, userId: ownerId });
                return;
            }
        }
        await clearPendingSync('currency_accounts', ids);
    } catch (e) {
        logSyncError('currency_accounts', 'sync', e);
        if (rows.length > 0) await enqueue({ table: 'currency_accounts', op: 'upsert', rows, userId: ownerId });
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteCurrencyAccountRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('currency_accounts').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('currency_accounts', 'delete', e);
        await enqueue({ table: 'currency_accounts', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadCurrencyAccounts(): Promise<CurrencyAccount[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase.from('currency_accounts').select('data').eq('user_id', ownerId);
            // A successful query with zero rows is authoritative (the
            // workspace genuinely has none), not "try local instead" --
            // falling through to a stale local cache here could resurrect
            // accounts the owner already deleted from another device. Still
            // merges in any row THIS device itself marked pending (added/
            // edited, not yet confirmed synced) -- zero-rows-is-authoritative
            // and pending-row-is-kept aren't in tension: a genuinely-empty
            // remote response with a pending id just means that one row
            // hasn't landed yet either, same as the non-empty case below.
            if (!error && data) {
                const accounts = data.map(r => r.data as CurrencyAccount);
                const merged = await mergePendingRows('currency_accounts', accounts, CURRENCY_ACCOUNTS_KEY);
                await AsyncStorage.setItem(CURRENCY_ACCOUNTS_KEY, JSON.stringify(merged));
                return merged;
            }
            if (error) logSyncError('currency_accounts', 'load', error);
        } catch (e) { logSyncError('currency_accounts', 'load', e); }
    }
    const raw = await AsyncStorage.getItem(CURRENCY_ACCOUNTS_KEY);
    return safeParse<CurrencyAccount[]>(raw);
}

// ─── Locations ──────────────────────────────────────────────────────────────
// A business's physical stores/branches (see Location in types/index.ts for
// why this is deliberately separate from the multi-business switcher's
// team_members rows). Same JSONB-blob-per-row shape and sync pattern as
// Cash Pockets (005_cash_pockets_table.sql) / Currency Accounts above, with
// the current "owner OR active team member" RLS shape from the start (see
// 054_locations_table.sql).

const LOCATIONS_KEY = '@quad360/locations';

export async function saveLocations(locations: Location[]): Promise<void> {
    await AsyncStorage.setItem(LOCATIONS_KEY, JSON.stringify(locations));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const ids = locations.map(l => l.id);
    await markPendingSync('locations', ids);
    try {
        if (locations.length > 0) {
            const rows = locations.map(l => ({
                id: l.id,
                user_id: ownerId,
                data: l,
                updated_at: new Date().toISOString(),
            }));
            const { error } = await supabase.from('locations').upsert(rows, { onConflict: 'id' });
            if (error) {
                logSyncError('locations', 'upsert', error);
                await enqueue({ table: 'locations', op: 'upsert', rows, userId: ownerId });
                return;
            }
        }
        await clearPendingSync('locations', ids);
    } catch (e) {
        logSyncError('locations', 'sync', e);
        const rows = locations.map(l => ({ id: l.id, user_id: ownerId, data: l, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'locations', op: 'upsert', rows, userId: ownerId });
    }
}

export async function deleteLocationRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('locations').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('locations', 'delete', e);
        await enqueue({ table: 'locations', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadLocations(): Promise<Location[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase.from('locations').select('data').eq('user_id', ownerId);
            // A successful query with zero rows is authoritative (the
            // workspace genuinely has none), not "try local instead" --
            // falling through to a stale local cache here could resurrect
            // locations already deleted from another device, or another
            // workspace's locations after a business switch. Same fix
            // already applied to currency_accounts above.
            if (!error && data) {
                const locations = data.map(r => r.data as Location);
                const merged = await mergePendingRows('locations', locations, LOCATIONS_KEY);
                await AsyncStorage.setItem(LOCATIONS_KEY, JSON.stringify(merged));
                return merged;
            }
            if (error) logSyncError('locations', 'load', error);
        } catch (e) { logSyncError('locations', 'load', e); }
    }
    const raw = await AsyncStorage.getItem(LOCATIONS_KEY);
    return safeParse<Location[]>(raw);
}

// ─── Services ───────────────────────────────────────────────────────────────
// Quad360 POS's service catalog (see ServiceItem in types/index.ts for why
// this is deliberately separate from InventoryItem). Same JSONB-blob-per-row
// shape and sync pattern as Locations above, with the empty-result-is-
// authoritative fix already applied from the start (see loadLocations'
// own comment above for why that matters).

const SERVICES_KEY = '@quad360/services';

export async function saveServices(services: ServiceItem[]): Promise<void> {
    await AsyncStorage.setItem(SERVICES_KEY, JSON.stringify(services));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const ids = services.map(s => s.id);
    await markPendingSync('services', ids);
    try {
        if (services.length > 0) {
            const rows = services.map(s => ({
                id: s.id,
                user_id: ownerId,
                data: s,
                updated_at: new Date().toISOString(),
            }));
            const { error } = await supabase.from('services').upsert(rows, { onConflict: 'id' });
            if (error) {
                logSyncError('services', 'upsert', error);
                await enqueue({ table: 'services', op: 'upsert', rows, userId: ownerId });
                return;
            }
        }
        await clearPendingSync('services', ids);
    } catch (e) {
        logSyncError('services', 'sync', e);
        const rows = services.map(s => ({ id: s.id, user_id: ownerId, data: s, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'services', op: 'upsert', rows, userId: ownerId });
    }
}

export async function deleteServiceRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('services').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('services', 'delete', e);
        await enqueue({ table: 'services', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadServices(): Promise<ServiceItem[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase.from('services').select('data').eq('user_id', ownerId);
            if (!error && data) {
                const services = data.map(r => r.data as ServiceItem);
                const merged = await mergePendingRows('services', services, SERVICES_KEY);
                await AsyncStorage.setItem(SERVICES_KEY, JSON.stringify(merged));
                return merged;
            }
            if (error) logSyncError('services', 'load', error);
        } catch (e) { logSyncError('services', 'load', e); }
    }
    const raw = await AsyncStorage.getItem(SERVICES_KEY);
    return safeParse<ServiceItem[]>(raw);
}

// ─── Open Tabs ──────────────────────────────────────────────────────────────
// Checkout's running tabs/table management (see OpenTab in types/index.ts).
// Same JSONB-blob-per-row shape and sync pattern as Locations/Services
// above -- not gated by isStaffRole in OptimizedContexts' hydration (same
// reasoning as locations/services: a tab is an operational record staff
// rings sales against, not a financial record to withhold).

const OPEN_TABS_KEY = '@quad360/openTabs';

export async function saveOpenTabs(tabs: OpenTab[]): Promise<void> {
    await AsyncStorage.setItem(OPEN_TABS_KEY, JSON.stringify(tabs));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const ids = tabs.map(t => t.id);
    await markPendingSync('open_tabs', ids);
    try {
        if (tabs.length > 0) {
            const rows = tabs.map(t => ({
                id: t.id,
                user_id: ownerId,
                data: t,
                updated_at: new Date().toISOString(),
            }));
            const { error } = await supabase.from('open_tabs').upsert(rows, { onConflict: 'id' });
            if (error) {
                logSyncError('open_tabs', 'upsert', error);
                await enqueue({ table: 'open_tabs', op: 'upsert', rows, userId: ownerId });
                return;
            }
        }
        await clearPendingSync('open_tabs', ids);
    } catch (e) {
        logSyncError('open_tabs', 'sync', e);
        const rows = tabs.map(t => ({ id: t.id, user_id: ownerId, data: t, updated_at: new Date().toISOString() }));
        await enqueue({ table: 'open_tabs', op: 'upsert', rows, userId: ownerId });
    }
}

export async function deleteOpenTabRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('open_tabs').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('open_tabs', 'delete', e);
        await enqueue({ table: 'open_tabs', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadOpenTabs(): Promise<OpenTab[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase.from('open_tabs').select('data').eq('user_id', ownerId);
            if (!error && data) {
                const tabs = data.map(r => r.data as OpenTab);
                const merged = await mergePendingRows('open_tabs', tabs, OPEN_TABS_KEY);
                await AsyncStorage.setItem(OPEN_TABS_KEY, JSON.stringify(merged));
                return merged;
            }
            if (error) logSyncError('open_tabs', 'load', error);
        } catch (e) { logSyncError('open_tabs', 'load', e); }
    }
    const raw = await AsyncStorage.getItem(OPEN_TABS_KEY);
    return safeParse<OpenTab[]>(raw);
}

// ─── Team Members ─────────────────────────────────────────────────────────────
export async function loadTeamMembers(): Promise<TeamMember[]> {
    // getWorkspaceOwnerId() -- same fix as inviteTeamMember: an admin
    // viewing the Team screen while switched into a business they don't
    // own must see THAT business's invitee list (email, role, status), not
    // whatever's under their own account (typically nothing, which is what
    // made this look like "other users can't see the invitee's email").
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return [];
    try {
        const { data, error } = await supabase
            .from('team_members')
            .select('*')
            .eq('owner_user_id', ownerId)
            .order('invited_at', { ascending: false });
        if (error || !data) { logSyncError('team_members', 'load', error); return []; }
        return data.map(r => ({
            id:           r.id,
            ownerUserId:  r.owner_user_id,
            memberEmail:  r.member_email,
            memberUserId: r.member_user_id,
            role:         r.role,
            status:       r.status,
            inviteCode:   r.invite_code,
            invitedAt:    r.invited_at,
        }));
    } catch (e) {
        logSyncError('team_members', 'load', e);
        return [];
    }
}

// A team member joins per-invite (see joinTeamWithCode), one team_members
// row per business they're invited into -- nothing stops the same
// member_user_id having several ACTIVE rows across different owners, so a
// member of more than one business is already a shape the data supports.
// This is the "which businesses am I in" read: everything the in-app
// Switch Business control needs to list, without the caller having to know
// each owner's id up front.
//
// 'owner' here (unlike everywhere else this role union appears, e.g.
// inviteTeamMember/joinTeamWithCode below) covers a SECOND business this
// same login owns outright rather than one it was invited into -- see
// createBusiness() and migration 040. It's never assigned through the
// normal invite/join flow, only ever created alongside the team_members
// row itself.
export interface MyTeamMembership {
    membershipId: string;
    ownerUserId: string;
    ownerBusinessName: string;
    role: 'accountant' | 'manager' | 'staff' | 'admin' | 'external_accountant' | 'viewer' | 'owner';
}

// A membership in one of these roles means an advisory (not merely
// operational, and not the "I own this business outright" owner) relationship
// to a client business -- the Accountant Workspace's definition of "a
// client I should see," and FooterNav's definition of "does the My Clients
// tab have anything to show." Shared here, not duplicated in each of those
// two files, so a role added or removed can't make them disagree about
// which clients exist.
export const ADVISORY_ROLES: MyTeamMembership['role'][] = ['accountant', 'external_accountant', 'manager', 'admin'];

export async function loadMyTeamMemberships(): Promise<MyTeamMembership[]> {
    const myId = await getAuthUserId();
    if (!myId) return [];
    try {
        const { data, error } = await supabase
            .from('team_members')
            .select('id, owner_user_id, role')
            .eq('member_user_id', myId)
            .eq('status', 'active');
        if (error || !data || data.length === 0) { if (error) logSyncError('team_members', 'load_memberships', error); return []; }

        const ownerIds = data.map(r => r.owner_user_id);
        const { data: ownerSettings, error: settingsErr } = await supabase
            .from('settings')
            .select('user_id, data')
            .in('user_id', ownerIds);
        if (settingsErr) logSyncError('settings', 'load_for_memberships', settingsErr);
        const nameByOwner = new Map<string, string>(
            (ownerSettings ?? []).map(r => [r.user_id, (r.data as Record<string, any>)?.businessName || 'Business'])
        );

        return data.map(r => ({
            membershipId: r.id,
            ownerUserId: r.owner_user_id,
            ownerBusinessName: nameByOwner.get(r.owner_user_id) ?? 'Business',
            role: r.role,
        }));
    } catch (e) {
        logSyncError('team_members', 'load_memberships', e);
        return [];
    }
}

// Looks up this device's real, currently-active role on one specific
// business, straight from team_members -- never trust a cached/in-memory
// role for permission decisions, only this. Returns null when there's no
// active membership row (revoked, or the caller is the owner themselves,
// which is handled separately by resolveWorkspaceRole below).
async function getMyRoleForOwner(ownerUserId: string): Promise<MyTeamMembership['role'] | null> {
    const myId = await getAuthUserId();
    if (!myId) return null;
    try {
        const { data, error } = await supabase
            .from('team_members')
            .select('role')
            .eq('owner_user_id', ownerUserId)
            .eq('member_user_id', myId)
            .eq('status', 'active')
            .maybeSingle();
        if (error || !data) { if (error) logSyncError('team_members', 'get_role_for_owner', error); return null; }
        return data.role;
    } catch (e) {
        logSyncError('team_members', 'get_role_for_owner', e);
        return null;
    }
}

// The single source of truth for "what role does this signed-in device
// currently act as" -- called on every app boot/reload and after switching
// business, precisely because the workspace pointer (getWorkspaceOwnerId)
// can name either the signed-in user's own business or one they were
// merely invited into. Returns 'owner' when the pointer names their own
// business (the normal case). When it names someone else's business, this
// looks up the real, currently-active team_members role for that specific
// pairing -- it is never inferred, cached, or defaulted to a privileged
// role. Fails CLOSED: if that membership can't be confirmed (revoked
// access, or a lookup error), the workspace pointer is reset back to the
// user's own business rather than ever granting an unverified role.
export async function resolveWorkspaceRole(): Promise<'owner' | 'accountant' | 'manager' | 'staff' | 'admin' | 'external_accountant' | 'viewer'> {
    const myId = await getAuthUserId();
    const workspaceOwnerId = await getWorkspaceOwnerId();
    if (!myId || !workspaceOwnerId || workspaceOwnerId === myId) return 'owner';
    const role = await getMyRoleForOwner(workspaceOwnerId);
    if (!role) {
        await clearWorkspaceOwner().catch(() => {});
        return 'owner';
    }
    return role;
}

// A direct, race-free "what is this owner's business called" lookup --
// unlike patching a name off an in-memory teamMemberships array (which can
// be stale right after a call that just refreshed it in the same async
// flow, e.g. createBusiness -> refreshTeamMemberships -> switchBusiness),
// this always reads the current row straight from `settings`. Works
// identically whether ownerUserId is someone else's business or the
// caller's own -- every business, including your own primary one, has a
// settings row keyed by its owner's user_id.
export async function getBusinessNameForOwner(ownerUserId: string): Promise<string> {
    try {
        const { data, error } = await supabase
            .from('settings')
            .select('data')
            .eq('user_id', ownerUserId)
            .maybeSingle();
        if (error || !data) { if (error) logSyncError('settings', 'get_business_name_for_owner', error); return 'Business'; }
        return (data.data as Record<string, any>)?.businessName || 'Business';
    } catch (e) {
        logSyncError('settings', 'get_business_name_for_owner', e);
        return 'Business';
    }
}

export async function inviteTeamMember(
    memberEmail: string,
    role: 'accountant' | 'manager' | 'staff' | 'admin' | 'external_accountant' | 'viewer',
): Promise<string> {
    // getWorkspaceOwnerId(), not getAuthUserId() -- an admin inviting a
    // teammate while switched into a business they don't own must create
    // the invite under THAT business, not under their own account. Using
    // the caller's raw auth id here meant an admin's invite silently
    // attached to whatever business (if any) they themselves own instead
    // of the one they were actually trying to manage.
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) throw new Error('Not authenticated.');
    // Use two segments of random to reduce collision probability
    const seg1 = Math.random().toString(36).substring(2, 5).toUpperCase();
    const seg2 = Math.random().toString(36).substring(2, 5).toUpperCase();
    const inviteCode = (seg1 + seg2).substring(0, 6);
    const { error } = await supabase.from('team_members').insert({
        owner_user_id: ownerId,
        member_email:  memberEmail.toLowerCase().trim(),
        role,
        invite_code:   inviteCode,
        status:        'pending',
    });
    if (error) throw new Error(error.message);
    return inviteCode;
}

export async function removeTeamMember(memberId: string): Promise<void> {
    const { error } = await supabase.from('team_members').delete().eq('id', memberId);
    if (error) logSyncError('team_members', 'delete', error);
}

// Called when a team member joins using their invite code. Goes through
// the claim_team_invite() RPC (see migration 032) rather than a direct
// select-by-code + update-by-id -- RLS on team_members has no way to
// verify the caller actually holds the invite_code (it can only see
// row values, not the WHERE clause a client chooses to filter on), so a
// raw select+update let any authenticated caller claim any business's
// pending invite without knowing its code. The RPC does the code match
// and the activation as one atomic, server-side UPDATE.
export async function joinTeamWithCode(
    inviteCode: string,
): Promise<{ ownerId: string; role: 'accountant' | 'manager' | 'staff' | 'admin' | 'external_accountant' | 'viewer' }> {
    const { data, error } = await supabase
        .rpc('claim_team_invite', { p_invite_code: inviteCode.toUpperCase() })
        .single();
    if (error || !data || !(data as any).owner_user_id) throw new Error('Invalid or already used invite code.');
    return { ownerId: (data as any).owner_user_id, role: (data as any).role };
}

export interface SentBusinessInvite {
    id: string;
    businessEmail: string;
    role: 'accountant' | 'external_accountant';
    inviteCode: string;
    createdAt: string;
}

// The inverse of inviteTeamMember: an accountant (or anyone offering to
// manage a business, not yet necessarily on Quad360) creates a pending
// row naming THEMSELVES as member_user_id, with owner_user_id left null
// until a business owner claims the code (see migration 052's
// claim_business_invite). member_email here is the business's contact
// email, purely informational/for the accountant's own "who did I send
// this to" list -- claiming is still only ever by code, never by email
// match, same as the owner-initiated flow.
export async function inviteBusinessAsAccountant(
    businessEmail: string,
    role: 'accountant' | 'external_accountant' = 'external_accountant',
): Promise<string> {
    const myId = await getAuthUserId();
    if (!myId) throw new Error('Not authenticated.');
    const seg1 = Math.random().toString(36).substring(2, 5).toUpperCase();
    const seg2 = Math.random().toString(36).substring(2, 5).toUpperCase();
    const inviteCode = (seg1 + seg2).substring(0, 6);
    const { error } = await supabase.from('team_members').insert({
        owner_user_id: null,
        member_user_id: myId,
        member_email: businessEmail.toLowerCase().trim(),
        role,
        invite_code: inviteCode,
        status: 'pending',
    });
    if (error) throw new Error(error.message);
    return inviteCode;
}

// A business owner's side of the same flow: entering the code an
// accountant sent them fills in owner_user_id as the caller and activates
// the row -- after this, the accountant appears in that business's normal
// team member list (loadTeamMembers), exactly as if the business owner
// had invited them the usual way.
export async function joinBusinessInviteWithCode(
    inviteCode: string,
): Promise<{ accountantId: string; role: 'accountant' | 'external_accountant' }> {
    const { data, error } = await supabase
        .rpc('claim_business_invite', { p_invite_code: inviteCode.toUpperCase() })
        .single();
    if (error || !data || !(data as any).member_user_id) throw new Error('Invalid or already used invite code.');
    return { accountantId: (data as any).member_user_id, role: (data as any).role };
}

// Every invite this signed-in accountant has sent and is still waiting on
// -- scoped by team_members_self_invite_select's RLS policy to rows this
// caller actually created, so this can never list another accountant's
// pending invites.
export async function listMySentBusinessInvites(): Promise<SentBusinessInvite[]> {
    const myId = await getAuthUserId();
    if (!myId) return [];
    try {
        const { data, error } = await supabase
            .from('team_members')
            .select('id, member_email, role, invite_code, invited_at')
            .is('owner_user_id', null)
            .eq('member_user_id', myId)
            .eq('status', 'pending');
        if (error) { logSyncError('team_members', 'list_sent_business_invites', error); return []; }
        return (data ?? []).map(r => ({
            id: r.id,
            businessEmail: r.member_email,
            role: r.role,
            inviteCode: r.invite_code,
            createdAt: r.invited_at,
        }));
    } catch (e) {
        logSyncError('team_members', 'list_sent_business_invites', e);
        return [];
    }
}

// Cancels an invite this accountant sent but hasn't been claimed yet --
// same RLS scoping as listMySentBusinessInvites, so this can only ever
// delete the caller's own unclaimed invites.
export async function cancelSentBusinessInvite(inviteId: string): Promise<void> {
    const { error } = await supabase.from('team_members').delete().eq('id', inviteId);
    if (error) logSyncError('team_members', 'cancel_sent_business_invite', error);
}

// Creates a SECOND (or third, ...) business this same login owns outright,
// via the create-business edge function -- see that function's header
// comment for why it's a shadow Supabase Auth identity rather than a new
// column on every workspace table. The caller is responsible for calling
// refreshTeamMemberships() and switchBusiness(ownerId) afterward (see
// OptimizedContexts.tsx) to actually move into the new business; this
// function only creates it.
export async function createBusiness(businessName: string, currency: string, currencyCode: string): Promise<{ ownerId: string }> {
    const { data, error } = await supabase.functions.invoke('create-business', {
        body: { businessName, currency, currencyCode },
    });
    if (error) {
        // Same FunctionsHttpError unwrap every other edge-function caller in
        // this file uses (see aiAdvisor.ts for the canonical version) -- the
        // edge function always replies with a JSON { error } body on failure.
        const errResponse = (error as { context?: Response }).context;
        if (errResponse && typeof errResponse.json === 'function') {
            const body = await errResponse.json().catch(() => null);
            if (body?.error) throw new Error(body.error);
        }
        throw new Error(error.message || 'Could not create the new business.');
    }
    if (!data?.ownerUserId) throw new Error('Could not create the new business.');
    return { ownerId: data.ownerUserId };
}

// ─── Inventory (now synced with Supabase for backup) ──────────────────────────
export async function saveInventory(items: InventoryItem[]): Promise<void> {
    await AsyncStorage.setItem('@quad360/inventory', JSON.stringify(items));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const changed = diffChangedRows('inventory', items);
    if (changed.length === 0) return;
    await markPendingSync('inventory', changed.map(item => item.id));
    try {
        const rows = changed.map(item => ({
            id: item.id,
            user_id: ownerId,
            name: item.name,
            sku: item.sku ?? null,
            category: item.category,
            quantity: item.quantity,
            unit: item.unit,
            cost_price: item.costPrice,
            selling_price: item.sellingPrice,
            low_stock_threshold: item.lowStockThreshold,
            supplier: item.supplier ?? null,
            price_history: item.priceHistory ?? [],
            // expiry_date, item_type, and stock_count_history were previously
            // local-only -- present in AsyncStorage but never included in this
            // upsert, so any reload that hit the Supabase branch below (any
            // signed-in device, essentially every real account) silently
            // reconstructed items WITHOUT them, permanently losing expiry
            // dates and stock-count/item-type history the moment a second
            // device or a fresh session pulled from the cloud. batches is new
            // in this same fix, not a pre-existing gap -- see InventoryBatch's
            // comment (types/index.ts).
            expiry_date: item.expiryDate ?? null,
            item_type: item.itemType ?? null,
            stock_count_history: item.stockCountHistory ?? [],
            batches: item.batches ?? [],
            // Same gap the comment above already describes for the other
            // four fields, reopened by pendingDeliveries (deliveryTracking.ts) --
            // see migration 053. Without this, a "Record Order"/"Mark
            // Received" action is lost the moment this device's cache is
            // rebuilt from Supabase (next launch, or a second device).
            pending_deliveries: item.pendingDeliveries ?? [],
            // Same gap as pending_deliveries above, reopened by locationId
            // (added this same multi-location feature) -- see migration 055.
            location_id: item.locationId ?? null,
            created_at: item.createdAt,
            updated_at: item.updatedAt,
        }));

        const { error } = await supabase.from('inventory').upsert(rows, { onConflict: 'id' });
        if (error) {
            logSyncError('inventory', 'upsert', error);
            await enqueue({ table: 'inventory', op: 'upsert', rows, userId: ownerId });
            return;
        }
        recordSyncedRows('inventory', items);
        await clearPendingSync('inventory', changed.map(item => item.id));
    } catch (e) {
        logSyncError('inventory', 'sync', e);
    }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteInventoryItemRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('inventory').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('inventory', 'delete', e);
        await enqueue({ table: 'inventory', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadInventory(): Promise<InventoryItem[] | null> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const { data, error } = await supabase
                .from('inventory')
                .select('*')
                .eq('user_id', ownerId)
                .order('updated_at', { ascending: false });
            if (error) { logSyncError('inventory', 'load', error); }
            else if (data && data.length > 0) {
                const items = data.map(row => ({
                    id: row.id,
                    name: row.name,
                    sku: row.sku ?? undefined,
                    category: row.category,
                    quantity: row.quantity,
                    unit: row.unit,
                    costPrice: row.cost_price,
                    sellingPrice: row.selling_price,
                    lowStockThreshold: row.low_stock_threshold,
                    supplier: row.supplier ?? undefined,
                    priceHistory: row.price_history && row.price_history.length > 0 ? row.price_history : undefined,
                    expiryDate: row.expiry_date ?? undefined,
                    itemType: row.item_type ?? undefined,
                    stockCountHistory: row.stock_count_history && row.stock_count_history.length > 0 ? row.stock_count_history : undefined,
                    batches: row.batches && row.batches.length > 0 ? row.batches : undefined,
                    pendingDeliveries: row.pending_deliveries && row.pending_deliveries.length > 0 ? row.pending_deliveries : undefined,
                    locationId: row.location_id ?? undefined,
                    createdAt: row.created_at,
                    updatedAt: row.updated_at,
                } as InventoryItem));
                const merged = await mergePendingRows('inventory', items, '@quad360/inventory');
                await AsyncStorage.setItem('@quad360/inventory', JSON.stringify(merged));
                return merged;
            }
        } catch (e) {
            logSyncError('inventory', 'load', e);
        }
    }
    const raw = await AsyncStorage.getItem('@quad360/inventory');
    return safeParse<InventoryItem[]>(raw);
}

// Direct read for one specific owner's inventory -- see
// loadTransactionsForOwner's comment for why this bypasses the
// active-workspace pointer and the AsyncStorage cache. Mirrors
// loadInventory's own field mapping exactly (no decrypt step here either
// -- inventory's cost/selling price are never actually encrypted today
// despite being listed in ENCRYPTED_FIELDS; that's a separate, pre-existing
// gap in loadInventory/saveInventory, not something this function should
// diverge from).
export async function loadInventoryForOwner(ownerId: string): Promise<InventoryItem[]> {
    try {
        const { data, error } = await supabase
            .from('inventory')
            .select('*')
            .eq('user_id', ownerId)
            .order('updated_at', { ascending: false });
        if (error) { logSyncError('inventory', 'load_for_owner', error); return []; }
        if (!data || data.length === 0) return [];
        return data.map(row => ({
            id: row.id,
            name: row.name,
            sku: row.sku ?? undefined,
            category: row.category,
            quantity: row.quantity,
            unit: row.unit,
            costPrice: row.cost_price,
            sellingPrice: row.selling_price,
            lowStockThreshold: row.low_stock_threshold,
            supplier: row.supplier ?? undefined,
            priceHistory: row.price_history && row.price_history.length > 0 ? row.price_history : undefined,
            expiryDate: row.expiry_date ?? undefined,
            itemType: row.item_type ?? undefined,
            stockCountHistory: row.stock_count_history && row.stock_count_history.length > 0 ? row.stock_count_history : undefined,
            batches: row.batches && row.batches.length > 0 ? row.batches : undefined,
            pendingDeliveries: row.pending_deliveries && row.pending_deliveries.length > 0 ? row.pending_deliveries : undefined,
            locationId: row.location_id ?? undefined,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        } as InventoryItem));
    } catch (e) {
        logSyncError('inventory', 'load_for_owner', e);
        return [];
    }
}

// ─── Language (per-device, not synced) ───────────────────────────────────────
export async function saveLanguage(lang: Language): Promise<void> {
    await AsyncStorage.setItem(KEYS.language, lang);
}
export async function loadLanguage(): Promise<Language> {
    const raw = await AsyncStorage.getItem(KEYS.language);
    return (raw as Language) ?? 'en';
}

// Which Location this device is currently viewing -- per-device, same as
// Language above, never synced (see Location's own comment in types/index.ts
// for why this is a view preference, not business data). Empty string
// stored for "All Locations" since AsyncStorage can't hold null directly.
const SELECTED_LOCATION_KEY = '@quad360/selectedLocationId';
export async function saveSelectedLocationId(id: string | null): Promise<void> {
    await AsyncStorage.setItem(SELECTED_LOCATION_KEY, id ?? '');
}
export async function loadSelectedLocationId(): Promise<string | null> {
    const raw = await AsyncStorage.getItem(SELECTED_LOCATION_KEY);
    return raw || null;
}

// ─── Capital Commitments ────────────────────────────────────────────────────
// Local-only (device storage), same as language/theme preferences — no
// Supabase table exists for this yet, so this doesn't pretend to sync
// across devices the way transactions/loans/etc. do.
const CAPITAL_COMMITMENTS_KEY = '@quad360/capitalCommitments';
export async function saveCapitalCommitments(commitments: CapitalCommitment[]): Promise<void> {
    await AsyncStorage.setItem(CAPITAL_COMMITMENTS_KEY, JSON.stringify(commitments));
}
export async function loadCapitalCommitments(): Promise<CapitalCommitment[] | null> {
    const raw = await AsyncStorage.getItem(CAPITAL_COMMITMENTS_KEY);
    return safeParse<CapitalCommitment[]>(raw);
}

// ─── Readiness History ───────────────────────────────────────────────────────
// Local-only, same as Capital Commitments above — no Supabase table exists
// for this yet, so a business's readiness trend doesn't follow them across
// devices. Good enough for a v1: the trend still builds correctly as long
// as they keep using the same device.
export const READINESS_HISTORY_KEY = '@quad360/readinessHistory';
export async function saveReadinessHistory(history: ReadinessSnapshot[]): Promise<void> {
    await AsyncStorage.setItem(READINESS_HISTORY_KEY, JSON.stringify(history));
}
export async function loadReadinessHistory(): Promise<ReadinessSnapshot[] | null> {
    const raw = await AsyncStorage.getItem(READINESS_HISTORY_KEY);
    return safeParse<ReadinessSnapshot[]>(raw);
}

// ─── Forecast History (Rolling Forecast) ─────────────────────────────────────
// Same local-only pattern as Readiness History above -- monthly snapshots of
// the 12-month annual revenue forecast, so "Forecast -> Actual -> Variance ->
// Update -> Forecast again" has an actual trend to show instead of only ever
// today's number. See forecastHistory.ts.
export const FORECAST_HISTORY_KEY = '@quad360/forecastHistory';
export async function saveForecastHistory(history: ForecastSnapshot[]): Promise<void> {
    await AsyncStorage.setItem(FORECAST_HISTORY_KEY, JSON.stringify(history));
}
export async function loadForecastHistory(): Promise<ForecastSnapshot[] | null> {
    const raw = await AsyncStorage.getItem(FORECAST_HISTORY_KEY);
    return safeParse<ForecastSnapshot[]>(raw);
}

// ─── Data Confidence History ─────────────────────────────────────────────────
// Same local-only pattern as Readiness History above -- the "cold start"
// trend (see dataConfidenceHistory.ts) only needs to survive on this
// device to do its job.
export const DATA_CONFIDENCE_HISTORY_KEY = '@quad360/dataConfidenceHistory';
export async function saveDataConfidenceHistory(history: DataConfidenceSnapshot[]): Promise<void> {
    await AsyncStorage.setItem(DATA_CONFIDENCE_HISTORY_KEY, JSON.stringify(history));
}
export async function loadDataConfidenceHistory(): Promise<DataConfidenceSnapshot[] | null> {
    const raw = await AsyncStorage.getItem(DATA_CONFIDENCE_HISTORY_KEY);
    return safeParse<DataConfidenceSnapshot[]>(raw);
}

// ─── Health Score History ────────────────────────────────────────────────────
// Same local-only pattern as Readiness History above -- the aggregate
// overallHealth score (healthScoreHistory.ts) this app otherwise
// recomputes fresh on every render, with no memory of where it was last
// month.
export const HEALTH_SCORE_HISTORY_KEY = '@quad360/healthScoreHistory';
export async function saveHealthScoreHistory(history: HealthScoreSnapshot[]): Promise<void> {
    await AsyncStorage.setItem(HEALTH_SCORE_HISTORY_KEY, JSON.stringify(history));
}
export async function loadHealthScoreHistory(): Promise<HealthScoreSnapshot[] | null> {
    const raw = await AsyncStorage.getItem(HEALTH_SCORE_HISTORY_KEY);
    return safeParse<HealthScoreSnapshot[]>(raw);
}

// ─── Bad Debt Provisions ──────────────────────────────────────────────────────
// Same local-only pattern as Readiness History above -- no Supabase table
// exists for this yet, so provisions raised on one device don't follow the
// business to another. The journal entries they post (journalEntry.ts's
// buildBadDebtProvisionDraft) already sync like every other journal entry;
// only this record of WHICH receivable each one was raised against, and
// whether it's since been reversed, is local-only for now.
export const BAD_DEBT_PROVISIONS_KEY = '@quad360/badDebtProvisions';
export async function saveBadDebtProvisions(provisions: BadDebtProvision[]): Promise<void> {
    await AsyncStorage.setItem(BAD_DEBT_PROVISIONS_KEY, JSON.stringify(provisions));
}
export async function loadBadDebtProvisions(): Promise<BadDebtProvision[] | null> {
    const raw = await AsyncStorage.getItem(BAD_DEBT_PROVISIONS_KEY);
    return safeParse<BadDebtProvision[]>(raw);
}

// ─── Receivable Write-Offs ─────────────────────────────────────────────────────
// Same local-only pattern as Bad Debt Provisions above.
export const RECEIVABLE_WRITE_OFFS_KEY = '@quad360/receivableWriteOffs';
export async function saveReceivableWriteOffs(writeOffs: ReceivableWriteOff[]): Promise<void> {
    await AsyncStorage.setItem(RECEIVABLE_WRITE_OFFS_KEY, JSON.stringify(writeOffs));
}
export async function loadReceivableWriteOffs(): Promise<ReceivableWriteOff[] | null> {
    const raw = await AsyncStorage.getItem(RECEIVABLE_WRITE_OFFS_KEY);
    return safeParse<ReceivableWriteOff[]>(raw);
}

// ─── Inventory Write-Downs ──────────────────────────────────────────────────────
// Same local-only pattern as Bad Debt Provisions above.
export const INVENTORY_WRITE_DOWNS_KEY = '@quad360/inventoryWriteDowns';
export async function saveInventoryWriteDowns(writeDowns: InventoryWriteDown[]): Promise<void> {
    await AsyncStorage.setItem(INVENTORY_WRITE_DOWNS_KEY, JSON.stringify(writeDowns));
}
export async function loadInventoryWriteDowns(): Promise<InventoryWriteDown[] | null> {
    const raw = await AsyncStorage.getItem(INVENTORY_WRITE_DOWNS_KEY);
    return safeParse<InventoryWriteDown[]>(raw);
}

// ─── Production Cycles ──────────────────────────────────────────────────────────
// Same local-only pattern as Bad Debt Provisions above -- a cycle carries no
// financial weight of its own (see ProductionCycle's own doc comment), so
// there's no ledger concern here at all, just a record of which date range
// and unit count to read the real transactions against.
export const PRODUCTION_CYCLES_KEY = '@quad360/productionCycles';
export async function saveProductionCycles(cycles: ProductionCycle[]): Promise<void> {
    await AsyncStorage.setItem(PRODUCTION_CYCLES_KEY, JSON.stringify(cycles));
}
export async function loadProductionCycles(): Promise<ProductionCycle[] | null> {
    const raw = await AsyncStorage.getItem(PRODUCTION_CYCLES_KEY);
    return safeParse<ProductionCycle[]>(raw);
}

// ─── Stock Adjustments (Returns / Damaged) ───────────────────────────────────────
// Same local-only pattern as the records above -- no ledger entry of its
// own (see StockAdjustment's own doc comment).
export const STOCK_ADJUSTMENTS_KEY = '@quad360/stockAdjustments';
export async function saveStockAdjustments(adjustments: StockAdjustment[]): Promise<void> {
    await AsyncStorage.setItem(STOCK_ADJUSTMENTS_KEY, JSON.stringify(adjustments));
}
export async function loadStockAdjustments(): Promise<StockAdjustment[] | null> {
    const raw = await AsyncStorage.getItem(STOCK_ADJUSTMENTS_KEY);
    return safeParse<StockAdjustment[]>(raw);
}

// ─── Savings Check-Ins (Financial Sustainability's weekly save) ─────────────
// Same local-only pattern as the records above -- a behavioral log of "I set
// this aside this week," not a ledger movement (see SavingsCheckIn's own
// doc comment in types/index.ts).
export const SAVINGS_CHECKINS_KEY = '@quad360/savingsCheckIns';
export async function saveSavingsCheckIns(checkIns: SavingsCheckIn[]): Promise<void> {
    await AsyncStorage.setItem(SAVINGS_CHECKINS_KEY, JSON.stringify(checkIns));
}
export async function loadSavingsCheckIns(): Promise<SavingsCheckIn[] | null> {
    const raw = await AsyncStorage.getItem(SAVINGS_CHECKINS_KEY);
    return safeParse<SavingsCheckIn[]>(raw);
}

// Every local-only snapshot-history key above, in one place. All four
// share the exact trait that makes them dangerous to forget clearing: no
// Supabase table backs them (see each section's own comment), and they
// carry no per-account namespacing, so a second identity on this device
// silently inherits the first one's history with nothing else that will
// ever overwrite it. This list is the single source FINANCIAL_CACHE_KEYS
// spreads below AND that storage.test.ts asserts against directly --
// exactly the bug class that already shipped twice (readinessHistory
// once, then forecastHistory/dataConfidenceHistory once more) because the
// old approach was "remember to add the new key to two separate hand
// -maintained lists." A fourth history slice now only has to be added
// HERE to be covered by both the account-switch clear and its test.
export const SNAPSHOT_HISTORY_KEYS = [
    READINESS_HISTORY_KEY,
    FORECAST_HISTORY_KEY,
    DATA_CONFIDENCE_HISTORY_KEY,
    HEALTH_SCORE_HISTORY_KEY,
] as const;

// ─── FX Rate Snapshots (local only) ───────────────────────────────────────────
// Same local-only pattern as Readiness/Data Confidence History above. Live FX
// rates (macroFeed.ts) only give a spot value -- to suggest a real "% change
// over N months" for a MacroAssumption, this device builds its own short
// history by recording a snapshot each time a live rate is fetched, rather
// than paying for (or fabricating) historical data.
const FX_SNAPSHOTS_KEY = '@quad360/fxSnapshots';
export async function saveFxSnapshots(snapshots: FxRateSnapshot[]): Promise<void> {
    await AsyncStorage.setItem(FX_SNAPSHOTS_KEY, JSON.stringify(snapshots));
}
export async function loadFxSnapshots(): Promise<FxRateSnapshot[] | null> {
    const raw = await AsyncStorage.getItem(FX_SNAPSHOTS_KEY);
    return safeParse<FxRateSnapshot[]>(raw);
}

// ─── PIN (local only — never sent to server) ──────────────────────────────────
// PIN is now stored securely using expo-secure-store
// Shared with registerLocalAccount/switchLocalAccount below so a PIN typed
// against the multi-account registry hashes identically to one checked here.
const PIN_SALT = 'Q360_SME_2025';
// Versioned so pinMatchesHash can tell a hash produced by the slow KDF below
// apart from one produced by the original single-SHA256 scheme -- every PIN
// hash already saved on a real device predates this and has no prefix.
const PIN_HASH_VERSION_PREFIX = 'pbkdf2v1:';
// Benchmarked against CryptoJS's pure-JS PBKDF2 (no native SubtleCrypto on
// RN): ~100-150ms on a mid-range device for one hash. A 6-digit PIN is only
// 10^6 possible values, so this isn't about making it unguessable -- a fast
// single SHA256 pass makes that whole space checkable in well under a
// second if the hash is ever extracted from a device; 20k iterations pushes
// a full offline sweep into the hours-to-days range instead, while staying
// well short of the length a login-time PIN check would start to feel slow.
const PIN_KDF_ITERATIONS = 20000;

// The original hash -- kept ONLY so pinMatchesHash can still verify a PIN
// against a hash saved before this migration existed. Never used to produce
// a NEW stored hash (that's hashPinValue below).
function legacyHashPinValue(pin: string): string {
    return CryptoJS.SHA256(pin + PIN_SALT).toString(CryptoJS.enc.Hex) + '_Q360';
}

export function hashPinValue(pin: string): string {
    return PIN_HASH_VERSION_PREFIX + CryptoJS.PBKDF2(pin, PIN_SALT, { keySize: 256 / 32, iterations: PIN_KDF_ITERATIONS }).toString(CryptoJS.enc.Hex) + '_Q360';
}

// True if `pin` matches `storedHash`, whichever of the two schemes above
// produced it -- every caller that compares a typed PIN against a saved
// hash goes through this (never a bare `===`) so an already-installed
// device's existing legacy hash keeps working during the migration.
function pinMatchesHash(pin: string, storedHash: string): boolean {
    if (storedHash.startsWith(PIN_HASH_VERSION_PREFIX)) return hashPinValue(pin) === storedHash;
    return legacyHashPinValue(pin) === storedHash;
}
export async function savePin(pin: string): Promise<void> {
    // Store hash not raw PIN so plaintext never sits in storage
    await savePinSecurely(hashPinValue(pin));
    // Every path that changes the PIN (initial setup, Change PIN, a reset)
    // funnels through this one function -- keeping Face ID/fingerprint
    // sign-in's own stored copy in sync here, once, means none of those
    // callers has to remember to do it separately. Without this, changing
    // the PIN would leave biometric sign-in quietly submitting the OLD
    // PIN forever, which login()'s hash check would then just as quietly
    // reject every time.
    if (await isBiometricLoginEnabledFlag()) {
        await saveBiometricPinSecurely(pin).catch(() => {});
    }
}
export async function loadPin(): Promise<string | null> {
    return loadPinSecurely();
}

// Face ID / fingerprint sign-in -- see secureStorage.ts's own comment for
// why the raw PIN (not a hash) is what's stored here, and only there.
// `pin` must be the CURRENT, already-verified PIN (the caller has just
// confirmed it, e.g. by successfully logging in with it) -- this never
// re-checks it, it only decides whether to let biometrics stand in for
// typing it next time.
export async function enableBiometricLogin(pin: string): Promise<boolean> {
    try {
        await saveBiometricPinSecurely(pin);
        await setBiometricLoginEnabledFlag(true);
        return true;
    } catch {
        // No biometric/passcode enrolled on this device, or the OS
        // declined -- nothing to turn on.
        return false;
    }
}

export async function disableBiometricLogin(): Promise<void> {
    await clearBiometricPinSecurely();
    await setBiometricLoginEnabledFlag(false);
}

export async function isBiometricLoginEnabled(): Promise<boolean> {
    return isBiometricLoginEnabledFlag();
}

// Prompts Face ID/fingerprint and returns the stored PIN on success, or
// null on cancel/failure -- the caller passes this straight into login(pin)
// exactly as if it had been typed, so every check login() already does
// (lockout, 2FA) applies unchanged rather than a separate "biometric path"
// re-implementing any of them.
export async function tryBiometricPin(): Promise<string | null> {
    return loadBiometricPinSecurely();
}

// The one-time "enable Face ID?" prompt after a manual PIN login checks
// this first, so declining once doesn't mean being asked on every future
// login -- see hasAskedAboutBiometricLogin's own comment.
export async function shouldOfferBiometricLogin(): Promise<boolean> {
    if (await isBiometricLoginEnabledFlag()) return false;
    return !(await hasAskedAboutBiometricLogin());
}

export async function markBiometricLoginPromptShown(): Promise<void> {
    await setAskedAboutBiometricLogin();
}

// Step-up re-check for a high-risk action within an already-authenticated
// session (deleting business data, removing a team member, sharing with a
// lender) -- deliberately NOT the full login() flow, which also handles
// lockout counters, 2FA, and re-establishing the cloud session. Those all
// matter at sign-in; re-running them here would be both wrong (a step-up
// check shouldn't be able to lock the account out of the app it's already
// inside) and unnecessary (the session is already live).
export async function verifyPin(pin: string): Promise<boolean> {
    const saved = await loadPin();
    if (!saved) return false;
    if (!pinMatchesHash(pin, saved)) return false;
    // A device that's been fine for months shouldn't need a forced PIN
    // reset just to pick up the stronger hash -- migrate it the moment it's
    // seen to verify correctly under the old scheme.
    if (!saved.startsWith(PIN_HASH_VERSION_PREFIX)) {
        await savePinSecurely(hashPinValue(pin)).catch(() => {});
    }
    return true;
}

// ─── Auth secret (the real Supabase Auth password — local only, never sent
// anywhere except as the password field in Supabase's own sign-in/sign-up
// calls) ─────────────────────────────────────────────────────────────────
// A 6-digit PIN is far too small a space to ever be a real remote-auth
// credential — see OptimizedContexts.tsx's login/setupAccount for why this
// exists. generateAuthSecret() produces a high-entropy value that is never
// derived from the PIN, so brute-forcing PINs offline no longer yields a
// working Supabase password.
export function generateAuthSecret(): string {
    return CryptoJS.lib.WordArray.random(32).toString(CryptoJS.enc.Hex);
}
export async function saveAuthSecret(secret: string): Promise<void> {
    await saveAuthSecretSecurely(secret);
}
export async function loadAuthSecret(): Promise<string | null> {
    return loadAuthSecretSecurely();
}
export async function clearAuthSecret(): Promise<void> {
    await clearAuthSecretSecurely();
}

// ─── Multiple accounts on one device ───────────────────────────────────────
// The pin/authSecret/profile above are a SINGLE slot holding whichever one
// account is currently active on this device -- every login, PIN reset, or
// device verification overwrites them. That's fine for the common case (one
// business per device), but it means two owners (or one owner testing two
// businesses) sharing a browser kept silently evicting each other: resetting
// account B's PIN overwrote account A's locally-stored credential, even
// though nothing about account A's real data ever changed server-side.
//
// This registry is additive, not a replacement -- everything above keeps
// working exactly as before for the single-account case. Each entry holds
// what's needed to both verify a returning PIN locally and re-establish that
// account's cloud session without re-deriving the secret from the PIN (see
// generateAuthSecret's own comment for why the PIN itself must never be the
// real credential).
export interface LocalAccountRecord {
    email: string;
    businessName: string;
    pinHash: string;
    authSecret: string;
    createdAt: string;
}

// The UI-facing shape -- never includes pinHash/authSecret, so a component
// that lists "other accounts on this device" can't accidentally leak them
// into a render tree, log, or crash report.
export interface LocalAccountSummary {
    email: string;
    businessName: string;
    createdAt: string;
}

async function loadLocalAccountRecords(): Promise<LocalAccountRecord[]> {
    const raw = await loadLocalAccountsSecurely();
    return safeParse<LocalAccountRecord[]>(raw) ?? [];
}

// Called wherever an account's PIN/authSecret is (re)established on this
// device -- setupAccount (brand new) and recoverAccount (PIN reset, device
// verification, or an email+PIN login that re-derived a fresh secret) alike
// -- so the NEXT time a different account becomes active here, this one is
// still switchable back to instead of silently gone.
export async function registerLocalAccount(email: string, businessName: string, pin: string, authSecret: string, createdAt: string): Promise<void> {
    const accounts = await loadLocalAccountRecords();
    const idx = accounts.findIndex(a => a.email.toLowerCase() === email.trim().toLowerCase());
    // An in-progress recovery flow sometimes only knows the email (not the
    // business name) at this point -- keep whatever name was already on
    // file for this account rather than blanking it out.
    const resolvedBusinessName = businessName.trim() || (idx >= 0 ? accounts[idx].businessName : 'My Business');
    const record: LocalAccountRecord = {
        email: email.trim(), businessName: resolvedBusinessName, pinHash: hashPinValue(pin), authSecret, createdAt,
    };
    if (idx >= 0) accounts[idx] = record; else accounts.push(record);
    await saveLocalAccountsSecurely(JSON.stringify(accounts));
}

// For the account-switcher UI -- every account this device currently knows
// how to unlock, safe to render directly.
export async function listLocalAccounts(): Promise<LocalAccountSummary[]> {
    const accounts = await loadLocalAccountRecords();
    return accounts.map(({ email, businessName, createdAt }) => ({ email, businessName, createdAt }));
}

// Backfills the registry with whatever account is CURRENTLY active on this
// device but never went through registerLocalAccount -- the account
// registry was added well after the single active pin/profile/authSecret
// slots it sits on top of, so any account whose most recent setup/
// recovery/reset on this device predates the registry has a perfectly
// working PIN and session but is completely invisible to Switch Account.
// Called at boot (see AuthProvider) so this self-heals on the very next
// load rather than needing another reset to fix itself. Uses the PIN HASH
// already sitting in the active slot -- never the raw PIN, which isn't
// (and shouldn't be) recoverable from local storage.
export async function ensureActiveAccountRegistered(): Promise<void> {
    const [profile, pinHash, authSecret] = await Promise.all([loadProfile(), loadPin(), loadAuthSecret()]);
    if (!profile || !pinHash || !authSecret) return;
    const accounts = await loadLocalAccountRecords();
    if (accounts.some(a => a.email.toLowerCase() === profile.email.toLowerCase())) return;
    accounts.push({
        email: profile.email, businessName: profile.businessName, pinHash, authSecret,
        createdAt: profile.createdAt ?? new Date().toISOString(),
    });
    await saveLocalAccountsSecurely(JSON.stringify(accounts));
}

async function mirrorAccountIntoActiveSlots(account: LocalAccountRecord): Promise<void> {
    await savePinSecurely(account.pinHash);
    await saveAuthSecretSecurely(account.authSecret);
    await AsyncStorage.setItem(KEYS.profile, JSON.stringify({
        email: account.email, businessName: account.businessName, createdAt: account.createdAt,
    } as StoredProfile));
}

// Verifies the PIN against a SPECIFIC registered account (not whichever one
// happens to be active), and if it matches, mirrors that account into the
// active pin/authSecret/profile slots every other function in this file
// already reads from -- callers still go through the same
// clearLocalFinancialCache + Supabase re-sign-in steps login()/recoverAccount()
// already use, so switching an account active is otherwise identical to
// logging into it fresh. Used by the pre-login Welcome Back screen, where
// nothing about this session has been verified yet.
export async function switchLocalAccount(email: string, pin: string): Promise<'ok' | 'wrong-pin' | 'not-found'> {
    const accounts = await loadLocalAccountRecords();
    const idx = accounts.findIndex(a => a.email.toLowerCase() === email.trim().toLowerCase());
    if (idx === -1) return 'not-found';
    const account = accounts[idx];
    if (!pinMatchesHash(pin, account.pinHash)) return 'wrong-pin';
    // Same migrate-on-verify as verifyPin above -- this registry entry gets
    // the stronger hash the next time its PIN is typed correctly, instead
    // of needing a separate reset flow just for this.
    if (!account.pinHash.startsWith(PIN_HASH_VERSION_PREFIX)) {
        accounts[idx] = { ...account, pinHash: hashPinValue(pin) };
        await saveLocalAccountsSecurely(JSON.stringify(accounts)).catch(() => {});
    }
    await mirrorAccountIntoActiveSlots(accounts[idx]);
    return 'ok';
}

// Same switch, no PIN check -- for the IN-APP account switcher (Header),
// used only once a session is already unlocked and rendering real
// financial data. Re-verifying a PIN to move between two accounts this
// same device has already vouched for (each was itself established
// through its own real signup/recovery/reset flow) adds friction without
// adding security once the device itself is already trusted for this
// session -- the same posture Google's or Slack's account switcher takes.
// The PIN's actual job -- gating entry to the app in the first place --
// already happened before this was ever reachable.
export async function switchLocalAccountDirect(email: string): Promise<'ok' | 'not-found'> {
    const accounts = await loadLocalAccountRecords();
    const account = accounts.find(a => a.email.toLowerCase() === email.trim().toLowerCase());
    if (!account) return 'not-found';
    await mirrorAccountIntoActiveSlots(account);
    return 'ok';
}

// Drops one account from the switcher list without touching any other
// registered account -- used by "Delete Account" (that specific account
// should stop being offered as a switch target; the others on this device
// must stay exactly as they were).
export async function removeLocalAccount(email: string | undefined | null): Promise<void> {
    if (!email) return;
    const accounts = await loadLocalAccountRecords();
    const filtered = accounts.filter(a => a.email.toLowerCase() !== email.trim().toLowerCase());
    if (filtered.length !== accounts.length) await saveLocalAccountsSecurely(JSON.stringify(filtered));
}

// Wipes the whole registry -- only for a genuine full-device reset ("Erase
// local data" / "Reset app"), where forgetting every account this device
// has ever known about is the actual intent, unlike a single logout or a
// single account deletion.
export async function clearLocalAccountsRegistry(): Promise<void> {
    await clearLocalAccountsSecurely();
}

// ─── Field-encryption key sync ─────────────────────────────────────────────
// getFieldEncryptionKey() (encryption.ts) derived the AES key straight from
// authSecret -- fine until a password reset calls generateAuthSecret() again
// to mint a brand-new one (by design: a reset re-establishes trust with a
// fresh high-entropy secret, see LoginScreen.tsx). That regeneration also
// silently swapped out the encryption key underneath every row already
// synced to Supabase with the OLD secret, which no longer decrypts --
// amount/description/category (and every other encrypted field) come back
// as undefined, which is what crashed every screen reading them and made
// the account look wiped after a reset.
//
// Fix: keep one canonical field-encryption key per account in Supabase
// user_metadata, completely decoupled from the auth password. Call this
// once a live session exists (signup, and critically before a password
// reset's local secret gets overwritten) -- it pulls the existing key if
// Supabase already has one, or (first time only) adopts whatever this
// device can currently derive and publishes that as canonical so every
// future device/reset converges on the same key instead of each reset
// minting a new, incompatible one.
// `client` defaults to the shared app-wide session (every existing caller's
// case: this account either already is, or is about to become, the active
// session in this browser). The PIN-reset flow (LoginScreen.tsx) passes an
// ephemeral, non-persisted client instead when it's resetting an account
// that ISN'T the one currently active on this device -- see that client's
// own comment for why. `trustLocalAuthSecret` must be false in that same
// situation: loadAuthSecret() below returns whichever account is CURRENTLY
// active on this device, which would be a completely different account's
// secret, not the one being reset -- deriving a fallback key from it would
// mint (and publish to Supabase as canonical) a key that doesn't actually
// belong to this account.
export async function syncFieldEncryptionKey(client: typeof supabase = supabase, trustLocalAuthSecret: boolean = true): Promise<void> {
    try {
        const { data: { user } } = await client.auth.getUser();
        if (!user) return;
        const remoteKey = user.user_metadata?.field_encryption_key as string | undefined;
        if (remoteKey) {
            await setEncryptionKey(remoteKey);
            // Backfills business_encryption_keys for an account that
            // already had a canonical key before that table existed --
            // every subsequent login re-asserts it, so an existing account
            // becomes readable by its active team members the next time it
            // signs in, with no separate migration/backfill step needed.
            await publishSharedFieldEncryptionKey(client, user.id, remoteKey);
            return;
        }
        const currentAuthSecret = trustLocalAuthSecret ? await loadAuthSecret() : null;
        const key = currentAuthSecret ? deriveFieldEncryptionKey(currentAuthSecret) : await generateEncryptionKey();
        await setEncryptionKey(key);
        await client.auth.updateUser({ data: { field_encryption_key: key } }).catch(() => {});
        await publishSharedFieldEncryptionKey(client, user.id, key);
    } catch (e) {
        logSyncError('encryptionKey', 'sync', e);
    }
}

// Mirrors the canonical key into business_encryption_keys (migration 051)
// so an active team member (accountant/manager/staff) can read it via that
// table's RLS policy -- user_metadata above is only ever readable by the
// owning identity itself, not by anyone else's session, which is exactly
// the gap that left every team member decrypting a client's data with
// their OWN key instead of the client's.
async function publishSharedFieldEncryptionKey(client: typeof supabase, ownerId: string, key: string): Promise<void> {
    try {
        await client.from('business_encryption_keys').upsert(
            { user_id: ownerId, field_encryption_key: key, updated_at: new Date().toISOString() },
            { onConflict: 'user_id' },
        );
    } catch (e) {
        logSyncError('business_encryption_keys', 'publish', e);
    }
}

// In-memory only, per app session -- a team member's own derived key for
// THEIR OWN business never goes through this cache (resolveFieldEncryptionKeyForOwner
// short-circuits to the fast local path for that case), so this only ever
// holds OTHER businesses' keys the caller is an active team member of.
// Cleared on logout/account-switch along with every other in-memory cache
// in this file via the existing identity-change reset paths.
const sharedEncryptionKeyCache = new Map<string, string | null>();

export function resetSharedEncryptionKeyCache(): void {
    sharedEncryptionKeyCache.clear();
}

// The one place every encrypted read/write in this file resolves its key
// from, instead of each call site assuming "the caller's own authSecret is
// always the right key" -- true only when the active workspace IS the
// caller's own business. ownerId is whatever the call site already has in
// scope (getWorkspaceOwnerId()'s result for the normal save/load
// functions, or the explicit ownerId parameter for the *ForOwner
// functions) -- never re-derived here, so this can't disagree with which
// business the caller actually means.
export async function resolveFieldEncryptionKeyForOwner(ownerId: string | null): Promise<string | null> {
    const myId = await getAuthUserId();
    if (!ownerId || !myId || ownerId === myId) {
        // The overwhelmingly common case (viewing your own business, or no
        // workspace pointer resolved yet) -- identical to the old
        // unconditional behavior, no network round-trip, no cache.
        return getFieldEncryptionKey(await loadAuthSecret());
    }
    if (sharedEncryptionKeyCache.has(ownerId)) return sharedEncryptionKeyCache.get(ownerId)!;
    // A SECOND (or third...) business this SAME real identity owns outright
    // -- a shadow business, see createBusiness()'s header comment -- is
    // still encrypted with this identity's own key: nobody ever signs in
    // AS the shadow identity, so every write to it happens under this same
    // real session regardless of which user_id the row is tagged with (see
    // switchBusiness()'s own comment). Only an actual OTHER party's
    // business -- one this identity was invited INTO, never owns -- needs
    // the remote business_encryption_keys fetch below. Without this check,
    // every owned shadow business would wrongly take that branch, find no
    // row there (nothing ever publishes one for an identity nobody signs
    // in as), and silently write every new record UNENCRYPTED from then on.
    const myRole = await getMyRoleForOwner(ownerId);
    if (myRole === 'owner') {
        const localKey = await getFieldEncryptionKey(await loadAuthSecret());
        sharedEncryptionKeyCache.set(ownerId, localKey);
        return localKey;
    }
    try {
        const { data, error } = await supabase
            .from('business_encryption_keys')
            .select('field_encryption_key')
            .eq('user_id', ownerId)
            .maybeSingle();
        if (error) logSyncError('business_encryption_keys', 'load', error);
        const key = (data?.field_encryption_key as string | undefined) ?? null;
        sharedEncryptionKeyCache.set(ownerId, key);
        return key;
    } catch (e) {
        logSyncError('business_encryption_keys', 'load', e);
        // Never cache a failure -- a transient network error shouldn't
        // permanently lock this business out of decryption for the rest of
        // the session the way caching `null` here would.
        return null;
    }
}

// ─── Profile ──────────────────────────────────────────────────────────────────
export interface StoredProfile { email: string; businessName: string; phone?: string; createdAt?: string }

// ─── Username accounts ─────────────────────────────────────────────────────────
// Supabase Auth only speaks email/password -- there's no separate "username"
// concept anywhere in this backend. Rather than build a second, parallel auth
// system for traders with no email address, a username account is a normal
// account whose "email" is a synthetic, unroutable address derived from the
// chosen username. It satisfies signUp/signInWithPassword's email-shaped
// requirement while never being sent anywhere. Every UI spot that renders an
// account's email for a human should go through accountDisplayName() instead
// of reading .email directly, so a username account shows its username, not
// "trader1@users.quad360.local".
export const USERNAME_ACCOUNT_DOMAIN = 'users.quad360.local';

export function usernameToLoginEmail(username: string): string {
    return `${username.trim().toLowerCase()}@${USERNAME_ACCOUNT_DOMAIN}`;
}

export function isUsernameAccountEmail(email: string | null | undefined): boolean {
    return !!email && email.trim().toLowerCase().endsWith('@' + USERNAME_ACCOUNT_DOMAIN);
}

// What a real person typed to sign in (email OR username) into the address
// signInWithPassword etc. actually need. Left untouched if it already looks
// like an email -- only bare usernames get the synthetic domain appended, so
// a real email typed by mistake still fails as itself rather than being
// mangled into a different lookup.
export function loginIdentifierToEmail(input: string): string {
    const trimmed = input.trim();
    return trimmed.includes('@') ? trimmed : usernameToLoginEmail(trimmed);
}

// Inverse of the above, for display: a username account shows just the
// username; a real email account shows the email as-is.
export function accountDisplayName(email: string | null | undefined): string {
    if (!email) return '';
    return isUsernameAccountEmail(email) ? email.split('@')[0] : email;
}

export async function saveProfile(p: StoredProfile): Promise<void> {
    await AsyncStorage.setItem(KEYS.profile, JSON.stringify(p));
    const userId = await getAuthUserId();
    if (!userId) return;
    try {
        const { error } = await supabase.from('profiles').upsert(
            { id: userId, email: p.email, business_name: p.businessName },
            { onConflict: 'id' },
        );
        if (error) logSyncError('profiles', 'upsert', error);
    } catch (e) {
        logSyncError('profiles', 'sync', e);
    }
}

export async function loadProfile(): Promise<StoredProfile | null> {
    const raw = await AsyncStorage.getItem(KEYS.profile);
    return safeParse<StoredProfile>(raw);
}

// login(pin) (OptimizedContexts.tsx) is a PURELY LOCAL check -- it verifies
// a PIN against whatever profile happens to be cached on this device and
// has no way to know which email the caller actually intends. On the
// email+PIN sign-in form, calling it unconditionally used to mean: type a
// DIFFERENT email than the one cached on this device, but the SAME PIN
// (easy to do by accident when testing multiple accounts with a memorable
// PIN), and this device would silently unlock the OTHER, cached account
// instead -- the email typed was never actually checked against anything.
// Callers must gate the local PIN fallback on this matching first.
export function localProfileMatchesEmail(profile: StoredProfile | null, email: string): boolean {
    return !!profile && profile.email.trim().toLowerCase() === email.trim().toLowerCase();
}

// ─── Consent tracking ─────────────────────────────────────────────────────────
// Append-only: a new row per acceptance, matching user_consents' schema (see
// migration 013). Never overwrites a prior acceptance, so re-consenting after
// a policy change is a new dated record, not a silently-lost history of what
// was agreed to and when. No-ops (rather than throwing) when signed out or
// offline — recording consent must never block the signup flow it's called
// from; a failed write here is logged, not surfaced as a blocking error.
export async function recordConsent(consentType: string, version: string): Promise<void> {
    const userId = await getAuthUserId();
    if (!userId) return;
    try {
        const { error } = await supabase.from('user_consents').insert({
            user_id: userId, consent_type: consentType, version,
        });
        if (error) logSyncError('user_consents', 'insert', error);
    } catch (e) {
        logSyncError('user_consents', 'insert', e);
    }
}

// ─── Full data export / import / clear ───────────────────────────────────────
// v1 only ever exported transactions/settings/goals -- a real "download my
// data" has to cover every table this account's data actually lives in, not
// a subset. v2 adds the rest of what's already loaded into app state
// (invoices/assets/loans/budgets/inventory/cashPockets/staff/payrollRuns/
// capitalCommitments/readinessHistory) plus the two tables never surfaced as
// context state at all (audit_logs, user_consents), fetched directly here.
export interface AppBackup {
    version: number;
    exportedAt: string;
    profile: StoredProfile | null;
    transactions: Transaction[];
    settings: BusinessSettings;
    goals: FinancialGoal[];
    invoices?: Invoice[];
    assets?: Asset[];
    loans?: Loan[];
    budgets?: Budget[];
    inventory?: InventoryItem[];
    cashPockets?: CashPocket[];
    currencyAccounts?: CurrencyAccount[];
    locations?: Location[];
    services?: ServiceItem[];
    staff?: StaffMember[];
    payrollRuns?: PayrollRun[];
    capitalCommitments?: CapitalCommitment[];
    readinessHistory?: ReadinessSnapshot[];
    forecastHistory?: ForecastSnapshot[];
    dataConfidenceHistory?: DataConfidenceSnapshot[];
    healthScoreHistory?: HealthScoreSnapshot[];
    savingsCheckIns?: SavingsCheckIn[];
    auditLogs?: unknown[];
    consents?: unknown[];
}

export interface ExportInput {
    transactions: Transaction[];
    settings: BusinessSettings;
    goals: FinancialGoal[];
    invoices: Invoice[];
    assets: Asset[];
    loans: Loan[];
    budgets: Budget[];
    inventory: InventoryItem[];
    cashPockets: CashPocket[];
    currencyAccounts: CurrencyAccount[];
    locations: Location[];
    services: ServiceItem[];
    staff: StaffMember[];
    payrollRuns: PayrollRun[];
    capitalCommitments: CapitalCommitment[];
    readinessHistory: ReadinessSnapshot[];
    forecastHistory: ForecastSnapshot[];
    dataConfidenceHistory: DataConfidenceSnapshot[];
    healthScoreHistory: HealthScoreSnapshot[];
    savingsCheckIns: SavingsCheckIn[];
}

export async function exportAllData(input: ExportInput): Promise<string> {
    const userId = await getAuthUserId();
    const profile = await loadProfile();

    let auditLogs: unknown[] = [];
    let consents: unknown[] = [];
    if (userId) {
        const [auditRes, consentRes] = await Promise.all([
            supabase.from('audit_logs').select('*').eq('user_id', userId),
            supabase.from('user_consents').select('*').eq('user_id', userId),
        ]);
        if (auditRes.error) logSyncError('audit_logs', 'select', auditRes.error); else auditLogs = auditRes.data ?? [];
        if (consentRes.error) logSyncError('user_consents', 'select', consentRes.error); else consents = consentRes.data ?? [];
    }

    const backup: AppBackup = {
        version: 2,
        exportedAt: new Date().toISOString(),
        profile,
        ...input,
        auditLogs,
        consents,
    };
    return JSON.stringify(backup, null, 2);
}

export async function importAllData(json: string): Promise<AppBackup> {
    let parsed: AppBackup;
    try { parsed = JSON.parse(json) as AppBackup; }
    catch { throw new Error('Invalid JSON — could not parse the backup file.'); }
    if (!parsed.version || !Array.isArray(parsed.transactions)) {
        throw new Error('Invalid backup format. Make sure you are pasting a Quad360 backup.');
    }
    // Every field below is optional on AppBackup (v1 files predate them) --
    // restore only what the file actually contains rather than overwriting
    // current data with an empty array for anything a v1 backup never had.
    const restores: Promise<void>[] = [
        saveTransactions(parsed.transactions),
        saveSettings(parsed.settings),
        saveGoals(parsed.goals ?? []),
    ];
    if (parsed.invoices) restores.push(saveInvoices(parsed.invoices));
    if (parsed.assets) restores.push(saveAssets(parsed.assets));
    if (parsed.loans) restores.push(saveLoans(parsed.loans));
    if (parsed.budgets) restores.push(saveBudgets(parsed.budgets));
    if (parsed.inventory) restores.push(saveInventory(parsed.inventory));
    if (parsed.cashPockets) restores.push(saveCashPockets(parsed.cashPockets));
    if (parsed.currencyAccounts) restores.push(saveCurrencyAccounts(parsed.currencyAccounts));
    if (parsed.locations) restores.push(saveLocations(parsed.locations));
    if (parsed.services) restores.push(saveServices(parsed.services));
    if (parsed.staff) restores.push(saveStaff(parsed.staff));
    if (parsed.payrollRuns) restores.push(savePayrollRuns(parsed.payrollRuns));
    if (parsed.capitalCommitments) restores.push(saveCapitalCommitments(parsed.capitalCommitments));
    if (parsed.readinessHistory) restores.push(saveReadinessHistory(parsed.readinessHistory));
    if (parsed.forecastHistory) restores.push(saveForecastHistory(parsed.forecastHistory));
    if (parsed.dataConfidenceHistory) restores.push(saveDataConfidenceHistory(parsed.dataConfidenceHistory));
    if (parsed.healthScoreHistory) restores.push(saveHealthScoreHistory(parsed.healthScoreHistory));
    if (parsed.savingsCheckIns) restores.push(saveSavingsCheckIns(parsed.savingsCheckIns));
    await Promise.all(restores);
    return parsed;
}

// Every locally-cached key that holds business/account-specific data,
// shared by clearAllData and clearLocalFinancialCache below so the two
// can't drift apart (each used to maintain its own separate copy of this
// list, which is exactly how READINESS_HISTORY_KEY ended up missing from
// both — a second account on this device, or even the switcher's Switch
// Account, would render the FIRST account's readiness-score history as
// its own, since that key has no Supabase table backing it and nothing
// was ever clearing the stale local copy). Most of these are cheap,
// low-severity "which UI element has this device already dismissed"
// bookkeeping -- included anyway since a second account inheriting a
// stranger's dismissed alerts, celebrated goals, or usage streak is a
// real (if minor) correctness bug, and the cost of clearing one extra
// key is effectively zero. LEARNED_RULES_KEY and the bank-profile cache
// are the one AsyncStorage keys here that leak real business identity
// (supplier/customer name patterns, which bank the account uses) rather
// than just app UI state.
const FINANCIAL_CACHE_KEYS = [
    KEYS.transactions, KEYS.settings, KEYS.goals, KEYS.invoices,
    KEYS.assets, KEYS.loans, KEYS.staff, KEYS.payrollRuns,
    '@quad360/inventory', '@quad360/budgets', CASH_POCKETS_KEY, CURRENCY_ACCOUNTS_KEY, CAPITAL_COMMITMENTS_KEY, LOCATIONS_KEY, SERVICES_KEY, OPEN_TABS_KEY,
    'quad360_tactic_executions_v1', 'quad360_tactic_outcomes_v1', '@quad360/financing',
    ...SNAPSHOT_HISTORY_KEYS,
    // transactionCategorization.ts's learned category-correction rules --
    // keyed by transaction description text, so this can otherwise leak
    // one business's actual supplier/customer names into another
    // account's auto-categorization on this device.
    'quad360_learned_category_rules_v1',
    // bankProfileManager.ts's saved column-mapping profiles -- reveals
    // which bank(s) this business uses, not just app UI state.
    '@smeApp_bankProfiles',
    // DashboardScreen.tsx
    '@quad360/celebrated_goal_ids', '@quad360/monthly_mission',
    // Header.tsx -- dismissed alert ids
    '@quad360/dismissed_alerts',
    // diagnosisDismissal.ts -- "mark as intentional" dismissed diagnosis ids
    '@quad360/dismissed_diagnoses',
    // diagnosisHistory.ts -- weekly diagnosis snapshots for the "is this
    // improving" follow-up on Financial Assessment
    '@quad360/diagnosis_history',
    // RetentionNudges.tsx -- usage streak/milestone state; a second
    // account inheriting a stranger's streak is exactly the kind of
    // "looks like MY data" bug this device already had enough of.
    '@quad360/milestones_seen', '@quad360/streak_date', '@quad360/streak_count', '@quad360/retention_last_seen',
    // invoiceReminders.ts
    '@quad360/invoice_reminder_state',
    // Bad debt provisions / receivable write-offs (financeOptimized /
    // journalEntry.ts) -- missing from this list until now, the exact
    // recurring "forgot to add the new local-only key" bug this list's own
    // header comment describes: without it, a second account on this
    // device would inherit the first account's doubtful-receivable and
    // write-off records.
    BAD_DEBT_PROVISIONS_KEY, RECEIVABLE_WRITE_OFFS_KEY, INVENTORY_WRITE_DOWNS_KEY, PRODUCTION_CYCLES_KEY, STOCK_ADJUSTMENTS_KEY,
    // Financial Sustainability's weekly-save check-ins -- a streak/habit
    // log, exactly the kind of "looks like MY data" leak this list's own
    // header comment already flags for RetentionNudges' usage streak above.
    SAVINGS_CHECKINS_KEY,
];

// Clears local storage only — Supabase data is preserved so user can sign back in and recover.
// Wipes every locally-cached key. Used on logout/account switch so a new
// identity on the same device never inherits the previous user's cached data
// (transactions/staff/payroll had no per-user namespacing, so a stale cache
// could otherwise leak into the next session — see clearLocalCache below for
// the logout-specific variant that also preserves nothing).
export async function clearAllData(): Promise<void> {
    await AsyncStorage.multiRemove([
        ...FINANCIAL_CACHE_KEYS,
        KEYS.pin, KEYS.profile, KEYS.language, KEYS.workspaceOwner,
    ]);
    await clearAllSecureData();
    // Without this, the in-memory delta-sync snapshot (see "Delta-sync
    // cache" above) would still think the PREVIOUS account's records were
    // already synced -- if a new/different account happened to reuse any
    // of the same client-generated ids, their real data could be silently
    // skipped on upload.
    resetSyncDiffCache();
    // Same reasoning for the shared-field-encryption-key cache: a stale
    // entry for a business the PREVIOUS identity was a team member of must
    // never be reused to decrypt that business's data under a new identity
    // on this device.
    resetSharedEncryptionKeyCache();
}

// Clears the local cache of financial/business data (everything except the
// device-level PIN/profile) — called whenever the signed-in identity changes
// (logout, or setup/recover/join running without a prior explicit logout),
// so a different account never renders or re-uploads a previous user's data.
export async function clearLocalFinancialCache(): Promise<void> {
    await AsyncStorage.multiRemove([
        ...FINANCIAL_CACHE_KEYS,
        // getWorkspaceOwnerId() falls back to this cached id before the
        // current session's own user id -- every one of the 27 call sites
        // keyed off it (every save/load in this file) would otherwise keep
        // reading and writing whichever OTHER account this device last
        // pointed at (e.g. from an earlier team-join test), even after a
        // brand-new identity signs in here via setup/recover/join. This was
        // the one key clearLocalFinancialCache's own "whenever the
        // signed-in identity changes" contract didn't actually keep --
        // exactly the bug where a PIN reset for one account, on a device
        // that had ever pointed at a different account's workspace,
        // silently lands the owner in the OTHER account's data instead.
        KEYS.workspaceOwner,
    ]);
    // See the matching note in clearAllData above -- same reasoning applies
    // whenever the signed-in identity changes, not just on explicit logout.
    resetSyncDiffCache();
    resetSharedEncryptionKeyCache();
}

// Backs Settings' "Reset Business Data" action. Its own confirmation dialog
// promises two things clearAllData() doesn't deliver: (1) it "permanently
// deletes" transactions/invoices/goals/assets/loans/inventory -- but
// clearAllData() only ever clears the local AsyncStorage cache, never
// Supabase, so the "deleted" records simply resync right back down the next
// time this device (or any other) reloads. deleteAccountData() had this
// exact same bug and was already fixed for the "Delete Account" flow (see
// its own comment); this was the equivalent fix for "Reset Business Data",
// which never got it. (2) it promises "your account and settings are
// kept" -- but clearAllData() also wipes the local PIN, profile, and
// settings, signing the device out in the process.
//
// Owner-gated internally, not just by hiding the button in the UI: a team
// member's getWorkspaceOwnerId() resolves to the OWNER's id (that's how
// they see the shared workspace), so without this check an invited
// accountant -- meant to be read+export only -- could wipe the owner's
// entire business dataset.
export async function deleteAllBusinessRecords(): Promise<void> {
    const authUserId = await getAuthUserId();
    const ownerId = await getWorkspaceOwnerId();
    if (authUserId && ownerId && authUserId === ownerId) {
        const tables = ['transactions', 'invoices', 'goals', 'assets', 'loans', 'inventory'];
        const results = await Promise.all(
            tables.map(table => supabase.from(table).delete().eq('user_id', ownerId))
        );
        results.forEach((r, i) => { if (r.error) logSyncError(tables[i], 'delete', r.error); });
    }
    await AsyncStorage.multiRemove([
        KEYS.transactions, KEYS.goals, KEYS.invoices, KEYS.assets, KEYS.loans, '@quad360/inventory',
    ]);
    resetSyncDiffCache();
}

// ─── Staff ────────────────────────────────────────────────────────────────────
// Cloud-first, mirroring the pattern used by transactions/loans/budgets/etc.:
// save upserts to Supabase (and removes rows deleted locally), load prefers
// Supabase and falls back to the local cache when offline/no owner yet.
export async function saveStaff(staff: StaffMember[]): Promise<void> {
    await AsyncStorage.setItem(KEYS.staff, JSON.stringify(staff));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const ids = staff.map(s => s.id);
    await markPendingSync('staff', ids);
    try {
        const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
        await syncStaffToSupabase(staff, ownerId, encKey);
        await clearPendingSync('staff', ids);
    } catch (e) { logSyncError('staff', 'sync', e); }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deleteStaffMemberRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('staff').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('staff', 'delete', e);
        await enqueue({ table: 'staff', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadStaff(): Promise<StaffMember[]> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const encKey = await resolveFieldEncryptionKeyForOwner(ownerId);
            const remote = await loadStaffFromSupabase(ownerId, encKey);
            const merged = await mergePendingRows('staff', remote, KEYS.staff);
            if (merged.length > 0) {
                await AsyncStorage.setItem(KEYS.staff, JSON.stringify(merged));
                return merged;
            }
        } catch (e) { logSyncError('staff', 'load', e); }
    }
    try {
        const raw = await AsyncStorage.getItem(KEYS.staff);
        return safeParse<StaffMember[]>(raw) ?? [];
    } catch { return []; }
}

// ─── Payroll Runs ─────────────────────────────────────────────────────────────
export async function savePayrollRuns(runs: PayrollRun[]): Promise<void> {
    await AsyncStorage.setItem(KEYS.payrollRuns, JSON.stringify(runs));
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    const ids = runs.map(r => r.id);
    await markPendingSync('payroll_runs', ids);
    try {
        await syncPayrollRunsToSupabase(runs, ownerId);
        await clearPendingSync('payroll_runs', ids);
    } catch (e) { logSyncError('payroll_runs', 'sync', e); }
}

// Explicit, by-id remote delete -- see deleteTransactionRemote's own
// comment for why this replaced diffing the local array against every
// remote row.
export async function deletePayrollRunRemote(id: string): Promise<void> {
    const ownerId = await getWorkspaceOwnerId();
    if (!ownerId) return;
    try {
        const { error } = await supabase.from('payroll_runs').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        logSyncError('payroll_runs', 'delete', e);
        await enqueue({ table: 'payroll_runs', op: 'delete', rows: [id], userId: ownerId });
    }
}

export async function loadPayrollRuns(): Promise<PayrollRun[]> {
    const ownerId = await getWorkspaceOwnerId();
    if (ownerId) {
        try {
            const remote = await loadPayrollRunsFromSupabase(ownerId);
            const merged = await mergePendingRows('payroll_runs', remote, KEYS.payrollRuns);
            if (merged.length > 0) {
                await AsyncStorage.setItem(KEYS.payrollRuns, JSON.stringify(merged));
                return merged;
            }
        } catch (e) { logSyncError('payroll_runs', 'load', e); }
    }
    try {
        const raw = await AsyncStorage.getItem(KEYS.payrollRuns);
        return safeParse<PayrollRun[]>(raw) ?? [];
    } catch { return []; }
}

// ─── Staff — Supabase sync ────────────────────────────────────────────────────
export async function syncStaffToSupabase(staff: StaffMember[], userId: string, encKey: string | null = null): Promise<void> {
    if (!staff.length) return;
    const rows = staff.map(s => ({
        id: s.id,
        user_id: userId,
        data: encKey ? encryptStaffMember(s as unknown as Record<string, any>, encKey) : s,
        updated_at: new Date().toISOString(),
    }));
    const { error } = await supabase.from('staff').upsert(rows, { onConflict: 'id' });
    // Thrown (not swallowed) -- saveStaff's own try/catch is what decides
    // whether to clear the pending-sync marker, and needs to actually know
    // whether this succeeded. Silently eating the error here used to mean
    // the marker got cleared even when the row never actually reached
    // Supabase.
    if (error) throw error;
}

export async function loadStaffFromSupabase(userId: string, encKey: string | null = null): Promise<StaffMember[]> {
    try {
        const { data, error } = await supabase.from('staff').select('data').eq('user_id', userId).order('data->createdAt', { ascending: true });
        if (error || !data) return [];
        return data.map((r: any) => {
            const raw = r.data as Record<string, any>;
            return (encKey && raw?.encrypted ? decryptStaffMember(raw as any, encKey) : raw) as StaffMember;
        });
    } catch { return []; }
}

// ─── Payroll Runs — Supabase sync ─────────────────────────────────────────────
export async function syncPayrollRunsToSupabase(runs: PayrollRun[], userId: string): Promise<void> {
    if (!runs.length) return;
    const rows = runs.map(r => ({ id: r.id, user_id: userId, data: r, updated_at: new Date().toISOString() }));
    const { error } = await supabase.from('payroll_runs').upsert(rows, { onConflict: 'id' });
    // Thrown (not swallowed) -- same reasoning as syncStaffToSupabase above.
    if (error) throw error;
}

export async function loadPayrollRunsFromSupabase(userId: string): Promise<PayrollRun[]> {
    try {
        const { data, error } = await supabase.from('payroll_runs').select('data').eq('user_id', userId).order('data->createdAt', { ascending: false });
        if (error || !data) return [];
        return data.map((r: any) => r.data as PayrollRun);
    } catch { return []; }
}

export async function deleteStaffFromSupabase(staffId: string, userId: string): Promise<void> {
    try {
        await supabase.from('staff').delete().eq('id', staffId).eq('user_id', userId);
    } catch { /* offline */ }
}

export async function deletePayrollRunFromSupabase(runId: string, userId: string): Promise<void> {
    try {
        await supabase.from('payroll_runs').delete().eq('id', runId).eq('user_id', userId);
    } catch { /* offline */ }
}

// ─── Merchant Financing — Supabase sync ──────────────────────────────────────
export async function syncFinancingToSupabase(financing: FinancingContextData, userId: string): Promise<void> {
    try {
        if (!financing) return;
        const row = { id: 'financing', user_id: userId, data: financing, updated_at: new Date().toISOString() };
        await supabase.from('merchant_financing').upsert([row], { onConflict: 'id,user_id' });
    } catch { /* offline — local save already done */ }
}

export async function loadFinancingFromSupabase(userId: string): Promise<FinancingContextData | null> {
    try {
        const { data, error } = await supabase.from('merchant_financing').select('data').eq('user_id', userId).single();
        if (error || !data) return null;
        return data.data as FinancingContextData;
    } catch { return null; }
}

// Permanently deletes all Supabase data for the owner. Use only for explicit "Delete Account" action.
// Real cloud deletion, not the local-only wipe SettingsScreen's copy used to
// imply while actually calling clearAllData() alone (a stale AsyncStorage
// cache is what that clears — the Supabase rows survived, so "sign back in"
// would have brought everything right back, contradicting the screen's own
// "permanently removes... from the cloud... cannot be undone" text).
//
// Deliberately scope-aware: getWorkspaceOwnerId() resolves to the OWNER's id
// for a team member (that's how they see the shared workspace), so using it
// unconditionally here — as the code this replaces did — would let a staff
// or accountant account's own "delete my account" wipe the OWNER's entire
// business data out from under them. Only the tables genuinely private to
// the account being deleted are ever touched unless authUserId IS the
// workspace owner.
export async function deleteAccountData(): Promise<void> {
    // Captured before anything below signs this device out, so the deleted
    // account can be dropped from the local multi-account registry (see
    // registerLocalAccount) without disturbing any OTHER account this
    // device also knows about.
    const deletedEmail = (await loadProfile())?.email;
    const authUserId = await getAuthUserId();
    if (!authUserId) { await clearAllData(); await removeLocalAccount(deletedEmail); return; }
    const workspaceOwnerId = await getWorkspaceOwnerId();
    const isOwner = authUserId === workspaceOwnerId;

    const results: { table: string; error: unknown }[] = [];
    const del = async (table: string, column: string, value: string) => {
        const { error } = await supabase.from(table).delete().eq(column, value);
        if (error) results.push({ table, error });
    };

    if (isOwner) {
        // The shared business dataset — only ever deleted when the account
        // being deleted IS the workspace owner, since every team member
        // (accountant/staff) reads and writes these same rows.
        await Promise.all([
            ...['transactions', 'goals', 'settings', 'invoices', 'assets', 'inventory', 'loans', 'budgets',
                'cash_pockets', 'merchant_financing']
                .map(t => del(t, 'user_id', authUserId)),
            // staff/payroll_runs store user_id as TEXT (see migration 004),
            // not a UUID column, but .eq() sends the same string either way.
            del('staff', 'user_id', authUserId),
            del('payroll_runs', 'user_id', authUserId),
            del('financing_pipeline_listings', 'business_user_id', authUserId),
            del('loan_monitoring_shares', 'business_user_id', authUserId),
        ]);
        // A team member who was reading this owner's workspace loses that
        // access once the owner's account (and all underlying data) is gone.
        await del('team_members', 'owner_user_id', authUserId);
    } else {
        // A team member deleting their OWN account: remove their own
        // membership row so they stop appearing in the owner's team list,
        // but never touch the owner's business data.
        await del('team_members', 'member_user_id', authUserId);
    }

    // Identity-scoped rows every account has, owner or member alike.
    await Promise.all([
        del('audit_logs', 'user_id', authUserId),
        del('two_factor_auth', 'user_id', authUserId),
        del('two_factor_verification_logs', 'user_id', authUserId),
        del('user_consents', 'user_id', authUserId),
    ]);
    await del('profiles', 'id', authUserId);

    results.forEach(r => logSyncError(r.table, 'delete', r.error));

    // The `payments` table (webhook-only, keyed by email, deny-all RLS) and
    // the actual auth.users login identity both require the service-role
    // key — neither is reachable from the authenticated client no matter
    // what RLS policy exists. See supabase/functions/delete-account, which
    // must be deployed separately for those two to actually be removed;
    // this call degrades gracefully (data is already gone above either way)
    // if that function isn't deployed yet.
    try {
        await supabase.functions.invoke('delete-account');
    } catch (e) {
        logSyncError('delete-account-function', 'invoke', e);
    }

    await clearAllData();
    await removeLocalAccount(deletedEmail);
    await supabase.auth.signOut();
}
