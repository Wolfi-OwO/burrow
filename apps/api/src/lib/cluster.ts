import type pg from 'pg';

import { getPool } from '../database/connection.ts';
import { logger } from './logger.ts';

/**
 * Everything that has to be true "once for the whole service" and not "once per process" lives here, on PostgreSQL:
 * several API replicas can run at the same time (the autoscaler adds them under load) and agree through the database.
 * A session-level advisory lock is released by the server itself when the connection that holds it dies, so a replica
 * that crashes or is removed never leaves a lock behind.
 */

export type Release = () => Promise<void>;

/** The key of a named lock: 64 bits taken from the name by the server, so every replica derives the same number. */
const KEY = 'hashtextextended($1, 0)';

/** @returns A function that releases the lock, or null when another connection holds it. Never waits. */
export async function tryLock(name: string): Promise<Release | null> {
    const client = await getPool().connect();
    try {
        const { rows } = await client.query(`SELECT pg_try_advisory_lock(${KEY}) AS ok`, [name]);
        if ((rows[0] as { ok?: boolean } | undefined)?.ok !== true) {
            client.release();
            return null;
        }
    } catch (error) {
        client.release(true);
        throw error;
    }
    let released = false;
    return async () => {
        if (released) return;
        released = true;
        try {
            await client.query(`SELECT pg_advisory_unlock(${KEY})`, [name]);
            client.release();
        } catch {
            // A connection that cannot unlock is thrown away; closing it drops the lock.
            client.release(true);
        }
    };
}

/** @returns Whether some connection holds the named lock right now, without taking it. */
export async function isHeld(name: string): Promise<boolean> {
    const { rows } = await getPool().query(
        `SELECT EXISTS (
             SELECT 1 FROM pg_locks
             WHERE locktype = 'advisory' AND granted AND objsubid = 1
               AND ((classid::bigint << 32) | objid::bigint) = ${KEY}) AS held`,
        [name],
    );
    return rows[0]?.held === true;
}

/** Takes one of `count` named places if one is free, else null: "at most N of this at once, across all replicas". */
export async function trySlot(name: string, count: number): Promise<Release | null> {
    for (let i = 0; i < count; i++) {
        const release = await tryLock(`slot:${name}:${String(i)}`);
        if (release) return release;
    }
    return null;
}

/**
 * Waits for a free place among `count`. `onWaiting` is told once when the first try fails, so the page can say
 * "queued"; an abort ends the wait.
 */
export async function acquireSlot(
    name: string,
    count: number,
    onWaiting: () => void,
    signal: AbortSignal,
    pollMs = 400,
): Promise<Release> {
    let told = false;
    for (;;) {
        if (signal.aborted) throw new Error('aborted');
        const release = await trySlot(name, count);
        if (release) return release;
        if (!told) {
            told = true;
            onWaiting();
        }
        await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, pollMs + Math.random() * 100);
            signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), {
                once: true,
            });
        });
    }
}

/**
 * Runs `start` on exactly one replica at a time (the leader) and calls the function it returns to stop when
 * leadership is lost or the process stops. The others keep asking every `retryMs`, so when the leader goes away
 * another takes over within that time.
 */
export function whileLeader(name: string, start: () => () => void, retryMs = 10_000): () => void {
    let stopped = false;
    let stopWork: (() => void) | null = null;
    let client: pg.PoolClient | null = null;
    let timer: NodeJS.Timeout | null = null;

    const lose = (): void => {
        stopWork?.();
        stopWork = null;
        client?.release(true);
        client = null;
    };

    const attempt = async (): Promise<void> => {
        if (stopped) return;
        try {
            if (client) {
                // The lock lives as long as this connection: a ping tells us it is still there.
                await client.query('SELECT 1');
            } else {
                const candidate = await getPool().connect();
                try {
                    const { rows } = await candidate.query(
                        `SELECT pg_try_advisory_lock(${KEY}) AS ok`,
                        [`leader:${name}`],
                    );
                    if ((rows[0] as { ok?: boolean } | undefined)?.ok === true) {
                        client = candidate;
                        logger.info({ role: name }, 'this replica is now the leader');
                        stopWork = start();
                    } else {
                        candidate.release();
                    }
                } catch (error) {
                    candidate.release(true);
                    throw error;
                }
            }
        } catch (error) {
            logger.warn({ err: error, role: name }, 'leader check failed, giving the role up');
            lose();
        } finally {
            if (!stopped) {
                timer = setTimeout(() => void attempt(), retryMs);
                timer.unref();
            }
        }
    };
    void attempt();
    return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        lose();
    };
}

/** A LISTEN on one channel with its own connection, reconnecting when that connection is lost. */
export function listen(channel: string, onMessage: (payload: string) => void): () => void {
    let stopped = false;
    let client: pg.PoolClient | null = null;
    const connect = async (): Promise<void> => {
        if (stopped) return;
        try {
            const c = await getPool().connect();
            client = c;
            c.on('notification', (m) => {
                if (m.channel === channel && m.payload) onMessage(m.payload);
            });
            const drop = (): void => {
                if (client !== c) return;
                client = null;
                c.release(true);
                if (!stopped) setTimeout(() => void connect(), 2000).unref();
            };
            c.on('error', drop);
            c.on('end', drop);
            await c.query(`LISTEN ${channel}`);
        } catch (error) {
            logger.warn({ err: error, channel }, 'could not listen, retrying');
            client?.release(true);
            client = null;
            if (!stopped) setTimeout(() => void connect(), 2000).unref();
        }
    };
    void connect();
    return () => {
        stopped = true;
        client?.release(true);
        client = null;
    };
}

export async function notify(channel: string, payload: string): Promise<void> {
    await getPool().query('SELECT pg_notify($1, $2)', [channel, payload]);
}
