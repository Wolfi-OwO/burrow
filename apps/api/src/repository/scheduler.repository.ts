import type { DatabaseRow, Queryable } from '../database/connection.ts';
import { getPool } from '../database/connection.ts';

/** Arbitrary constant: the advisory-lock key that makes exactly one scheduler run at a time (FR-042). */
const SCHEDULER_LOCK_KEY = 874_100_001;

export const schedulerRepository = {
    /** @returns When the last run started, or null if it never ran. */
    async lastRunAt(db: Queryable = getPool()): Promise<Date | null> {
        const { rows } = await db.query('SELECT last_run_at FROM scheduler_state WHERE id = 1');
        return (rows[0]?.last_run_at as Date | null | undefined) ?? null;
    },

    async markRun(db: Queryable = getPool()): Promise<void> {
        await db.query('UPDATE scheduler_state SET last_run_at = now() WHERE id = 1');
    },

    /** Writes down that this account's "Sort now" run is going, over `total` files, so a restart can resume it. */
    async beginRun(userId: string, total: number, db: Queryable = getPool()): Promise<void> {
        await db.query(
            `INSERT INTO sort_runs (user_id, total, done, started_at) VALUES ($1, $2, 0, now())
             ON CONFLICT (user_id) DO UPDATE SET total = $2, done = 0, started_at = now()`,
            [userId, total],
        );
    },

    /** Writes down how many files this account's run has decided, for whichever replica is asked about it. */
    async setProgress(userId: string, done: number, db: Queryable = getPool()): Promise<void> {
        await db.query('UPDATE sort_runs SET done = $2 WHERE user_id = $1', [userId, done]);
    },

    /** @returns This account's run as its status page shows it, read from the database so every replica agrees. */
    async progress(
        userId: string,
        db: Queryable = getPool(),
    ): Promise<{ running: boolean; total: number; done: number; startedAt: string | null }> {
        const { rows } = await db.query(
            'SELECT total, done, started_at FROM sort_runs WHERE user_id = $1',
            [userId],
        );
        const row = rows[0];
        return {
            running: row !== undefined,
            total: Number(row?.total ?? 0),
            done: Number(row?.done ?? 0),
            startedAt: row?.started_at ? (row.started_at as Date).toISOString() : null,
        };
    },

    /** @returns Whether this account's run is written down as active, i.e. has not ended. */
    async isActive(userId: string, db: Queryable = getPool()): Promise<boolean> {
        const { rows } = await db.query('SELECT 1 FROM sort_runs WHERE user_id = $1', [userId]);
        return rows.length > 0;
    },

    /** @returns Whether some replica holds this account's sort lock right now, i.e. its run is really going. */
    async lockHeld(userId: string, db: Queryable = getPool()): Promise<boolean> {
        const { rows } = await db.query(
            `SELECT EXISTS (SELECT 1 FROM pg_locks
                            WHERE locktype = 'advisory' AND granted AND objsubid = 2
                              AND classid = $1::oid AND objid = (hashtext($2)::bigint & 4294967295)::oid) AS held`,
            [SCHEDULER_LOCK_KEY, userId],
        );
        return rows[0]?.held === true;
    },

    /** Writes down that this account's run is over. */
    async endRun(userId: string, db: Queryable = getPool()): Promise<void> {
        await db.query('DELETE FROM sort_runs WHERE user_id = $1', [userId]);
    },

    /** @returns The runs that were going when the server last stopped. */
    async activeRuns(
        db: Queryable = getPool(),
    ): Promise<{ userId: string; total: number; startedAt: Date }[]> {
        const { rows } = await db.query('SELECT user_id, total, started_at FROM sort_runs');
        return rows.map((r) => ({
            userId: String(r.user_id),
            total: Number(r.total),
            startedAt: r.started_at as Date,
        }));
    },

    /**
     * Takes the cluster-wide scheduler lock on the given client. Must be released on the SAME
     * connection, so callers pass a transaction-bound client; the lock is also dropped if the
     * connection dies, which is why this is an advisory lock and not a flag in a table.
     *
     * @returns True when this process now owns the scheduler.
     */
    async tryLock(db: Queryable): Promise<boolean> {
        const { rows } = await db.query('SELECT pg_try_advisory_xact_lock($1) AS locked', [
            SCHEDULER_LOCK_KEY,
        ]);
        return (rows[0] as DatabaseRow).locked === true;
    },

    /** The same, for one account's own run: two accounts can sort at the same time, one account only once. */
    async tryLockUser(db: Queryable, userId: string): Promise<boolean> {
        const { rows } = await db.query(
            'SELECT pg_try_advisory_xact_lock($1::int, hashtext($2)) AS locked',
            [SCHEDULER_LOCK_KEY, userId],
        );
        return (rows[0] as DatabaseRow).locked === true;
    },
};
