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

    /**
     * Puts an account in the line for its own "Sort now".
     *
     * @returns False when it is in the line already (waiting or being sorted).
     */
    async enqueue(userId: string, total: number, db: Queryable = getPool()): Promise<boolean> {
        const { rowCount } = await db.query(
            'INSERT INTO sort_runs (user_id, total) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING',
            [userId, total],
        );
        return (rowCount ?? 0) > 0;
    },

    /**
     * This account's place as its status page shows it, read from the database so every replica agrees. `running` is
     * true only while it is this account's turn; `queued` while it waits for one, with how many accounts are ahead.
     */
    async progress(
        userId: string,
        db: Queryable = getPool(),
    ): Promise<{
        running: boolean;
        queued: boolean;
        ahead: number;
        total: number;
        done: number;
        startedAt: string | null;
    }> {
        const { rows } = await db.query(
            `SELECT r.total, r.done, r.started_at, r.queued_at,
                    (SELECT count(*)::int FROM sort_runs o
                      WHERE o.user_id <> r.user_id AND (o.started_at IS NOT NULL OR o.queued_at < r.queued_at)) AS ahead
               FROM sort_runs r WHERE r.user_id = $1`,
            [userId],
        );
        const row = rows[0];
        const running = row?.started_at != null;
        return {
            running,
            queued: row !== undefined && !running,
            ahead: Number(row?.ahead ?? 0),
            total: Number(row?.total ?? 0),
            done: Number(row?.done ?? 0),
            startedAt: running ? (row?.started_at as Date).toISOString() : null,
        };
    },

    /** @returns Whether anybody is in the line. */
    async hasLine(db: Queryable = getPool()): Promise<boolean> {
        const { rows } = await db.query('SELECT 1 FROM sort_runs LIMIT 1');
        return rows.length > 0;
    },

    /** @returns The account whose turn it is: one whose turn was cut short first, else the one waiting longest. */
    async nextInLine(
        db: Queryable = getPool(),
    ): Promise<{ userId: string; total: number; done: number; attempts: number } | null> {
        const { rows } = await db.query(
            `SELECT user_id, total, done, attempts FROM sort_runs
              ORDER BY (started_at IS NULL), queued_at LIMIT 1`,
        );
        const row = rows[0];
        return row
            ? {
                  userId: String(row.user_id),
                  total: Number(row.total),
                  done: Number(row.done),
                  attempts: Number(row.attempts),
              }
            : null;
    },

    /** Starts an account's turn. @returns How many turns in a row have been started without ending, this one included. */
    async beginTurn(userId: string, db: Queryable = getPool()): Promise<number> {
        const { rows } = await db.query(
            'UPDATE sort_runs SET started_at = now(), attempts = attempts + 1 WHERE user_id = $1 RETURNING attempts',
            [userId],
        );
        return Number(rows[0]?.attempts ?? 0);
    },

    /** Writes down how many files this account's run has decided so far. */
    async setProgress(userId: string, done: number, db: Queryable = getPool()): Promise<void> {
        await db.query('UPDATE sort_runs SET done = $2 WHERE user_id = $1', [userId, done]);
    },

    /** Ends a turn that finished normally: the account goes to the back of the line with its progress kept. */
    async endTurn(userId: string, done: number, db: Queryable = getPool()): Promise<void> {
        await db.query(
            'UPDATE sort_runs SET done = $2, started_at = NULL, queued_at = now(), attempts = 0 WHERE user_id = $1',
            [userId, done],
        );
    },

    /** Takes an account out of the line: its run is over (or dropped). */
    async endRun(userId: string, db: Queryable = getPool()): Promise<void> {
        await db.query('DELETE FROM sort_runs WHERE user_id = $1', [userId]);
    },

    /** @returns Whether some replica holds the scheduler lock right now, i.e. a run is really going. */
    async lockHeld(db: Queryable = getPool()): Promise<boolean> {
        const { rows } = await db.query(
            `SELECT EXISTS (SELECT 1 FROM pg_locks
                            WHERE locktype = 'advisory' AND granted AND objsubid = 1
                              AND classid = ($1::bigint >> 32)::oid AND objid = ($1::bigint & 4294967295)::oid) AS held`,
            [SCHEDULER_LOCK_KEY],
        );
        return rows[0]?.held === true;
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
};
