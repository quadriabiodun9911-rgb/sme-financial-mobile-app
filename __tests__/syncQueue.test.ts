import { enqueue, dequeue, getQueue, queueSize, flushQueue } from '../src/utils/syncQueue';

jest.mock('@react-native-async-storage/async-storage', () => {
    let store: Record<string, string> = {};
    return {
        getItem: jest.fn(async (key: string) => store[key] ?? null),
        setItem: jest.fn(async (key: string, value: string) => { store[key] = value; }),
        clear: jest.fn(async () => { store = {}; }),
    };
});

import AsyncStorage from '@react-native-async-storage/async-storage';

beforeEach(async () => {
    await AsyncStorage.clear();
    jest.clearAllMocks();
});

// Helper: build a minimal op (without id/queuedAt/attempts)
const makeOp = (overrides: Partial<Parameters<typeof enqueue>[0]> = {}): Parameters<typeof enqueue>[0] => ({
    table: 'transactions',
    op: 'upsert',
    rows: [{ id: 'row1', data: { amount: 100 } }],
    userId: 'user-abc',
    ...overrides,
});

const makeMockSupabase = (shouldFail = false) => ({
    from: () => ({
        upsert: jest.fn(async () => shouldFail ? { error: { message: 'fail' } } : { error: null }),
        delete: () => ({ in: jest.fn(async () => ({ error: null })) }),
        // select().in() used by conflict resolution — return empty array so local always wins
        select: () => ({ in: jest.fn(async () => ({ data: [] })), eq: () => ({ single: async () => ({ data: null }) }) }),
    }),
});

// ─── enqueue ─────────────────────────────────────────────────────────────────

describe('enqueue', () => {
    it('adds an item to the queue', async () => {
        await enqueue(makeOp());
        const size = await queueSize();
        expect(size).toBe(1);
    });

    it('returns queue with expected fields on item', async () => {
        await enqueue(makeOp({ table: 'goals', userId: 'u1' }));
        const q = await getQueue();
        expect(q).toHaveLength(1);
        expect(q[0]).toMatchObject({ table: 'goals', userId: 'u1', op: 'upsert', attempts: 0 });
        expect(typeof q[0].id).toBe('string');
        expect(typeof q[0].queuedAt).toBe('string');
    });

    it('deduplicates upserts for same table+userId — second replaces first', async () => {
        const firstRows = [{ id: 'r1', data: 'old' }];
        const secondRows = [{ id: 'r1', data: 'new' }, { id: 'r2', data: 'extra' }];

        await enqueue(makeOp({ table: 'transactions', userId: 'u1', rows: firstRows }));
        await enqueue(makeOp({ table: 'transactions', userId: 'u1', rows: secondRows }));

        const q = await getQueue();
        // Still one entry (deduped)
        expect(q).toHaveLength(1);
        // Rows replaced with newer payload
        expect(q[0].rows).toEqual(secondRows);
        // attempts reset to 0
        expect(q[0].attempts).toBe(0);
    });

    it('does NOT deduplicate when table differs', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1' }));
        await enqueue(makeOp({ table: 'goals', userId: 'u1' }));
        expect(await queueSize()).toBe(2);
    });

    it('does NOT deduplicate when userId differs', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'user-a' }));
        await enqueue(makeOp({ table: 'transactions', userId: 'user-b' }));
        expect(await queueSize()).toBe(2);
    });

    it('does NOT deduplicate delete ops against upsert ops', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1', op: 'upsert' }));
        await enqueue(makeOp({ table: 'transactions', userId: 'u1', op: 'delete', rows: ['r1'] }));
        expect(await queueSize()).toBe(2);
    });
});

// ─── dequeue ─────────────────────────────────────────────────────────────────

describe('dequeue', () => {
    it('removes item by id', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1' }));
        const q = await getQueue();
        const id = q[0].id;
        await dequeue(id);
        expect(await queueSize()).toBe(0);
    });

    it('leaves other items intact when removing by id', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1' }));
        await enqueue(makeOp({ table: 'goals', userId: 'u1' }));
        const q = await getQueue();
        await dequeue(q[0].id);
        const remaining = await getQueue();
        expect(remaining).toHaveLength(1);
        expect(remaining[0].table).toBe('goals');
    });

    it('is a no-op when id does not exist', async () => {
        await enqueue(makeOp());
        await dequeue('nonexistent-id');
        expect(await queueSize()).toBe(1);
    });
});

// ─── queueSize ───────────────────────────────────────────────────────────────

describe('queueSize', () => {
    it('returns 0 for empty queue', async () => {
        expect(await queueSize()).toBe(0);
    });

    it('returns correct count after multiple enqueues', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1' }));
        await enqueue(makeOp({ table: 'goals', userId: 'u1' }));
        await enqueue(makeOp({ table: 'assets', userId: 'u1' }));
        expect(await queueSize()).toBe(3);
    });
});

// ─── flushQueue ──────────────────────────────────────────────────────────────

describe('flushQueue', () => {
    it('returns zeros when queue is empty', async () => {
        const result = await flushQueue(makeMockSupabase());
        expect(result).toEqual({ synced: 0, failed: 0 });
    });

    it('calls supabase upsert for each queued upsert item and removes on success', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1' }));
        // Use a different table so dedup doesn't collapse the two ops into one
        await enqueue(makeOp({ table: 'goals', userId: 'u1' }));

        const upsertSpy = jest.fn().mockResolvedValue({ error: null });
        const sb = {
            from: jest.fn().mockReturnValue({
                upsert: upsertSpy,
                delete: jest.fn().mockReturnValue({ in: jest.fn().mockResolvedValue({ error: null }) }),
                select: jest.fn().mockReturnValue({
                    in: jest.fn().mockResolvedValue({ data: [] }),
                    eq: jest.fn().mockReturnValue({ single: jest.fn().mockResolvedValue({ data: null }) }),
                }),
            }),
        };

        const result = await flushQueue(sb);
        expect(result.synced).toBe(2);
        expect(result.failed).toBe(0);
        expect(upsertSpy).toHaveBeenCalledTimes(2);
        // Queue should now be empty
        expect(await queueSize()).toBe(0);
    });

    it('increments attempts on failure and keeps item in queue', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1' }));
        const supabase = makeMockSupabase(true);

        const result = await flushQueue(supabase);
        expect(result.synced).toBe(0);
        expect(result.failed).toBe(1);

        const q = await getQueue();
        expect(q).toHaveLength(1);
        expect(q[0].attempts).toBe(1);
    });

    it('removes item from queue after 10 failed attempts', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1' }));
        const supabase = makeMockSupabase(true);

        // Flush 10 times — each failure increments attempts; on the 10th it gets dropped
        for (let i = 0; i < 10; i++) {
            await flushQueue(supabase);
        }

        expect(await queueSize()).toBe(0);
    });

    it('calls supabase delete for queued delete ops', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1', op: 'delete', rows: ['id-1', 'id-2'] }));

        const inFn = jest.fn(async () => ({ error: null }));
        const sb = {
            from: () => ({
                upsert: jest.fn(async () => ({ error: null })),
                delete: () => ({ in: inFn }),
                // select().in() is now also used by the delete branch's LWW
                // lookup -- empty result means "no remote row found", so the
                // delete proceeds unblocked.
                select: () => ({ in: jest.fn(async () => ({ data: [] })), eq: () => ({ single: async () => ({ data: null }) }) }),
            }),
        };

        const result = await flushQueue(sb);
        expect(result.synced).toBe(1);
        expect(result.failed).toBe(0);
        // in() is called as .in('id', ['id-1', 'id-2'])
        expect(inFn).toHaveBeenCalledWith('id', ['id-1', 'id-2']);
        expect(await queueSize()).toBe(0);
    });

    it('reports progress via onProgress callback', async () => {
        await enqueue(makeOp({ table: 'transactions', userId: 'u1' }));
        await enqueue(makeOp({ table: 'goals', userId: 'u1' }));

        const sb = makeMockSupabase(false);

        const progressCalls: Array<[number, number]> = [];
        await flushQueue(sb, (synced, total) => {
            progressCalls.push([synced, total]);
        });

        // onProgress called once per item (total=2, synced increments)
        expect(progressCalls.length).toBe(2);
        expect(progressCalls[0]).toEqual([1, 2]);
        expect(progressCalls[1]).toEqual([2, 2]);
    });

    describe('conflict resolution', () => {
        // Regression: this used to compare local/remote updatedAt as raw
        // strings. Local timestamps come from toISOString() ("...123Z");
        // Supabase's updated_at comes back in Postgres's own text format
        // ("...123456+00:00", microsecond precision, numeric offset). Those
        // two formats don't sort consistently against each other as plain
        // strings, so the comparison now parses both to epoch ms first.

        it('skips the upsert when the remote row is genuinely newer than local', async () => {
            await enqueue(makeOp({ table: 'transactions', userId: 'u1', rows: [{ id: 'row1', data: { amount: 100 } }] }));
            const remoteNewer = new Date(Date.now() + 60 * 60 * 1000).toISOString().replace('Z', '+00:00');

            const upsertSpy = jest.fn().mockResolvedValue({ error: null });
            const sb = {
                from: jest.fn().mockReturnValue({
                    upsert: upsertSpy,
                    select: jest.fn().mockReturnValue({
                        in: jest.fn().mockResolvedValue({ data: [{ id: 'row1', updated_at: remoteNewer }] }),
                    }),
                }),
            };

            const result = await flushQueue(sb);
            expect(upsertSpy).not.toHaveBeenCalled();
            expect(result.synced).toBe(1);
            expect(await queueSize()).toBe(0);
        });

        it('proceeds with the upsert when local is newer than the remote row', async () => {
            await enqueue(makeOp({ table: 'transactions', userId: 'u1', rows: [{ id: 'row1', data: { amount: 100 } }] }));
            const remoteOlder = new Date(Date.now() - 60 * 60 * 1000).toISOString().replace('Z', '+00:00');

            const upsertSpy = jest.fn().mockResolvedValue({ error: null });
            const sb = {
                from: jest.fn().mockReturnValue({
                    upsert: upsertSpy,
                    select: jest.fn().mockReturnValue({
                        in: jest.fn().mockResolvedValue({ data: [{ id: 'row1', updated_at: remoteOlder }] }),
                    }),
                }),
            };

            const result = await flushQueue(sb);
            expect(upsertSpy).toHaveBeenCalledTimes(1);
            expect(result.synced).toBe(1);
        });

        // Regression: queued deletes used to run unconditionally, with no
        // timestamp check at all -- a stale offline delete (device A) could
        // destroy a newer edit another device (B) had already synced to the
        // same row, silently (no error, no conflict signal).
        it('skips a queued delete when the remote row was updated after the delete was queued', async () => {
            await enqueue(makeOp({ table: 'transactions', userId: 'u1', op: 'delete', rows: ['row1'] }));
            // Simulate device B's edit landing on the server *after* device A
            // queued its offline delete of the same row.
            const remoteNewer = new Date(Date.now() + 60 * 60 * 1000).toISOString().replace('Z', '+00:00');

            const deleteInFn = jest.fn(async () => ({ error: null }));
            const sb = {
                from: jest.fn().mockReturnValue({
                    delete: () => ({ in: deleteInFn }),
                    select: jest.fn().mockReturnValue({
                        in: jest.fn().mockResolvedValue({ data: [{ id: 'row1', updated_at: remoteNewer }] }),
                    }),
                }),
            };

            const result = await flushQueue(sb);
            // The delete must never be sent -- the row (and B's newer edit) survives.
            expect(deleteInFn).not.toHaveBeenCalled();
            expect(result.synced).toBe(1);
            expect(result.failed).toBe(0);
            expect(await queueSize()).toBe(0);
        });

        it('proceeds with a queued delete when the remote row is older than when the delete was queued', async () => {
            await enqueue(makeOp({ table: 'transactions', userId: 'u1', op: 'delete', rows: ['row1'] }));
            const remoteOlder = new Date(Date.now() - 60 * 60 * 1000).toISOString().replace('Z', '+00:00');

            const deleteInFn = jest.fn(async () => ({ error: null }));
            const sb = {
                from: jest.fn().mockReturnValue({
                    delete: () => ({ in: deleteInFn }),
                    select: jest.fn().mockReturnValue({
                        in: jest.fn().mockResolvedValue({ data: [{ id: 'row1', updated_at: remoteOlder }] }),
                    }),
                }),
            };

            const result = await flushQueue(sb);
            expect(deleteInFn).toHaveBeenCalledWith('id', ['row1']);
            expect(result.synced).toBe(1);
        });

        it('proceeds with a queued delete when the row no longer exists remotely (created+deleted entirely offline)', async () => {
            await enqueue(makeOp({ table: 'transactions', userId: 'u1', op: 'delete', rows: ['row-never-synced'] }));

            const deleteInFn = jest.fn(async () => ({ error: null }));
            const sb = {
                from: jest.fn().mockReturnValue({
                    delete: () => ({ in: deleteInFn }),
                    // No remote row found -- nothing to protect against.
                    select: jest.fn().mockReturnValue({ in: jest.fn().mockResolvedValue({ data: [] }) }),
                }),
            };

            const result = await flushQueue(sb);
            expect(deleteInFn).toHaveBeenCalledWith('id', ['row-never-synced']);
            expect(result.synced).toBe(1);
        });

        it('only skips the specific rows superseded by a newer remote edit, deleting the rest', async () => {
            await enqueue(makeOp({ table: 'transactions', userId: 'u1', op: 'delete', rows: ['stale-row', 'fresh-row'] }));
            const remoteNewer = new Date(Date.now() + 60 * 60 * 1000).toISOString().replace('Z', '+00:00');
            const remoteOlder = new Date(Date.now() - 60 * 60 * 1000).toISOString().replace('Z', '+00:00');

            const deleteInFn = jest.fn(async () => ({ error: null }));
            const sb = {
                from: jest.fn().mockReturnValue({
                    delete: () => ({ in: deleteInFn }),
                    select: jest.fn().mockReturnValue({
                        in: jest.fn().mockResolvedValue({
                            data: [
                                { id: 'stale-row', updated_at: remoteNewer },
                                { id: 'fresh-row', updated_at: remoteOlder },
                            ],
                        }),
                    }),
                }),
            };

            const result = await flushQueue(sb);
            expect(deleteInFn).toHaveBeenCalledWith('id', ['fresh-row']);
            expect(result.synced).toBe(1);
        });
    });
});
