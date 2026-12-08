/**
 * Offline Sync Queue
 *
 * When Supabase writes fail (no internet), operations are queued here.
 * When connectivity is restored, the queue is flushed in order.
 *
 * Each entry stores the table name + full payload so the flush can
 * reconstruct the exact upsert without needing the original caller.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

const QUEUE_KEY = '@quad360/sync_queue';

export type SyncOperation = {
    id:        string;         // unique op id
    table:     string;         // supabase table name
    op:        'upsert' | 'delete';
    rows:      any[];          // rows to upsert, or ids to delete
    userId:    string;
    queuedAt:  string;         // ISO timestamp when originally enqueued
    updatedAt: string;         // ISO timestamp set/updated each time the op is enqueued
    attempts:  number;
};

// ─── Read / write queue ───────────────────────────────────────────────────────

export async function getQueue(): Promise<SyncOperation[]> {
    try {
        const raw = await AsyncStorage.getItem(QUEUE_KEY);
        return raw ? JSON.parse(raw) : [];
    } catch {
        return [];
    }
}

async function saveQueue(q: SyncOperation[]): Promise<void> {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(q));
}

// ─── Enqueue a failed operation ───────────────────────────────────────────────

export async function enqueue(op: Omit<SyncOperation, 'id' | 'queuedAt' | 'updatedAt' | 'attempts'>): Promise<void> {
    const q = await getQueue();
    const now = new Date().toISOString();
    // De-duplicate: if a upsert for the same table+userId already queued,
    // replace it — no point sending stale data when we have a newer full set.
    if (op.op === 'upsert') {
        const idx = q.findIndex(e => e.table === op.table && e.userId === op.userId && e.op === 'upsert');
        if (idx !== -1) {
            q[idx] = { ...q[idx], rows: op.rows, updatedAt: now, attempts: 0 };
            await saveQueue(q);
            return;
        }
    }
    q.push({
        ...op,
        id:        `${op.table}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        queuedAt:  now,
        updatedAt: now,
        attempts:  0,
    });
    await saveQueue(q);
}

// ─── Remove successfully synced operation ─────────────────────────────────────

export async function dequeue(opId: string): Promise<void> {
    const q = await getQueue();
    await saveQueue(q.filter(e => e.id !== opId));
}

// Every table's real upsert call in storage.ts uses `onConflict: 'id'`
// EXCEPT settings (keyed by user_id, not id -- see saveSettings) and
// merchant_financing (a compound 'id,user_id' key -- see
// syncFinancingToSupabase). flushQueue below replays a queued upsert
// against whichever table it was queued for, so it has to match each
// table's real unique constraint or Postgres rejects every single
// replay attempt -- not a transient failure, a deterministic one that
// retries forever (up to the 10-attempt cap) and then silently drops
// the change. Found via a stuck "1 change will retry when back online"
// banner that persisted across reloads: the queued settings upsert had
// no `id` field at all, so `onConflict: 'id'` could never match.
const TABLE_ONCONFLICT: Record<string, string> = {
    settings: 'user_id',
    merchant_financing: 'id,user_id',
};

// ─── Flush queue — call when internet is restored ─────────────────────────────

export async function flushQueue(
    supabase: any,
    onProgress?: (synced: number, total: number) => void,
): Promise<{ synced: number; failed: number }> {
    const q = await getQueue();
    if (q.length === 0) return { synced: 0, failed: 0 };

    let synced = 0;
    let failed = 0;

    for (let i = 0; i < q.length; i++) {
        const op = q[i];
        try {
            if (op.op === 'upsert') {
                // Conflict resolution: skip rows whose remote updated_at is newer than
                // the local updatedAt timestamp (remote wins — local data is stale).
                const localUpdatedAt = op.updatedAt ?? op.queuedAt;
                const rowIds: string[] = op.rows.map((r: any) => r.id).filter(Boolean);
                let rowsToUpsert = op.rows;
                if (rowIds.length > 0) {
                    const { data: remoteRows } = await supabase
                        .from(op.table)
                        .select('id, updated_at')
                        .in('id', rowIds);
                    if (remoteRows && remoteRows.length > 0) {
                        const remoteMap = new Map<string, string>(
                            remoteRows.map((r: { id: string; updated_at: string }) => [r.id, r.updated_at])
                        );
                        // Compare as epoch ms, not raw strings -- local
                        // timestamps are millisecond ISO ("...123Z") while
                        // Supabase's updated_at comes back with microsecond
                        // precision and a numeric offset ("...123456+00:00").
                        // 'Z' sorts above any digit lexicographically, so a
                        // raw string compare always judged local "newer"
                        // regardless of which timestamp actually was.
                        const localUpdatedAtMs = new Date(localUpdatedAt).getTime();
                        rowsToUpsert = op.rows.filter((r: any) => {
                            const remoteUpdatedAt = remoteMap.get(r.id);
                            // No remote row exists → always upsert
                            if (!remoteUpdatedAt) return true;
                            // Local is newer or equal → upsert; remote is newer → skip
                            return localUpdatedAtMs >= new Date(remoteUpdatedAt).getTime();
                        });
                    }
                }
                if (rowsToUpsert.length === 0) {
                    // All rows were superseded by newer remote data — dequeue without upserting
                    await dequeue(op.id);
                    synced++;
                    onProgress?.(synced, q.length);
                    continue;
                }
                const { error } = await supabase
                    .from(op.table)
                    .upsert(rowsToUpsert, { onConflict: TABLE_ONCONFLICT[op.table] ?? 'id' });
                if (error) throw new Error(error.message);
            } else if (op.op === 'delete') {
                // Same LWW guard as the upsert branch above, mirrored for deletes:
                // without it, a delete queued offline on device A would blow away
                // an edit device B made (and successfully synced) to the same row
                // *after* A queued the delete but *before* A came back online --
                // silently, with no error and no conflict signal anywhere.
                // `queuedAt`/`updatedAt` are set once, at enqueue time (see
                // enqueue() above), and never touched again by retries, so they
                // reliably mark "when the local delete decision was made".
                const localQueuedAt = op.updatedAt ?? op.queuedAt;
                const idsToDelete: string[] = (op.rows as any[]).filter(Boolean);
                let finalIds = idsToDelete;
                if (idsToDelete.length > 0) {
                    const { data: remoteRows } = await supabase
                        .from(op.table)
                        .select('id, updated_at')
                        .in('id', idsToDelete);
                    if (remoteRows && remoteRows.length > 0) {
                        const remoteMap = new Map<string, string>(
                            remoteRows.map((r: { id: string; updated_at: string }) => [r.id, r.updated_at])
                        );
                        // Same epoch-ms comparison as the upsert branch -- see the
                        // comment above about raw-string comparison being unsafe.
                        const localQueuedAtMs = new Date(localQueuedAt).getTime();
                        finalIds = idsToDelete.filter((id: string) => {
                            const remoteUpdatedAt = remoteMap.get(id);
                            // No remote row (never synced, or already gone) →
                            // nothing to protect, delete goes through.
                            if (!remoteUpdatedAt) return true;
                            // Local queued-at is newer or equal → delete goes
                            // through; remote is newer → remote wins, skip it.
                            return localQueuedAtMs >= new Date(remoteUpdatedAt).getTime();
                        });
                        const skipped = idsToDelete.filter(id => !finalIds.includes(id));
                        if (skipped.length > 0) {
                            // Same visibility convention as a skipped upsert
                            // (neither surfaces as a `failed` op — both are a
                            // resolved conflict, not an error) but logged, since
                            // "a delete silently didn't happen" is otherwise
                            // invisible anywhere, including in the sync-error path.
                            console.warn(
                                `[Quad360] sync conflict: skipped delete on "${op.table}" for row(s) ${skipped.join(', ')} -- remote was updated after the local delete was queued`
                            );
                        }
                    }
                }
                if (finalIds.length === 0) {
                    // Every target row was superseded by a newer remote edit --
                    // dequeue the op without deleting anything, same as the
                    // "all rows superseded" upsert case above.
                    await dequeue(op.id);
                    synced++;
                    onProgress?.(synced, q.length);
                    continue;
                }
                const { error } = await supabase
                    .from(op.table)
                    .delete()
                    .in('id', finalIds);
                if (error) throw new Error(error.message);
            }
            await dequeue(op.id);
            synced++;
            onProgress?.(synced, q.length);
        } catch {
            // Increment attempt count — drop after 10 failures
            const updated = { ...op, attempts: op.attempts + 1 };
            if (updated.attempts >= 10) {
                await dequeue(op.id); // give up after 10 tries
            } else {
                const q2 = await getQueue();
                const idx = q2.findIndex(e => e.id === op.id);
                if (idx !== -1) { q2[idx] = updated; await saveQueue(q2); }
            }
            failed++;
        }
    }

    return { synced, failed };
}

export async function queueSize(): Promise<number> {
    const q = await getQueue();
    return q.length;
}
