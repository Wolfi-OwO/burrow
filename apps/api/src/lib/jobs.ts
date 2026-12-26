import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { getPool } from '../database/connection.ts';
import { tryLock } from './cluster.ts';
import { isDraining } from './lifecycle.ts';
import { logger } from './logger.ts';

/**
 * Background work that survives the replica doing it. A job is a row; whoever holds its database lock runs it. A
 * replica that dies loses the lock with its connection, and the next one to look picks the job up and runs it again,
 * so every handler has to be safe to run twice.
 */
export interface Job {
    id: string;
    userId: string;
    payload: Record<string, unknown>;
}

interface Handler {
    /** What it returns is kept as the job's result. */
    run(job: Job): Promise<Record<string, unknown> | void>;
    /** Tells the person it did not work. Also called when the job has taken a replica down too often. */
    failed(job: Job): void;
    /** Removes what a successful run needed, once the job is marked finished and will not run again. */
    cleanup?(job: Job): Promise<void>;
}

/** A job that was cut off this often is probably what keeps cutting it off. */
const MAX_ATTEMPTS = 3;
/** Each running job holds a database connection for its lock, so they must not use up the pool. */
const MAX_AT_ONCE = 3;
const POLL_MS = Number(process.env.JOB_POLL_MS) || 15_000;

const handlers = new Map<string, Handler>();
/** Jobs this process is looking after, waiting or running; `running` are the ones it holds the lock of. */
const claimed = new Set<string>();
const running = new Set<string>();
let busy = 0;

export const registerJob = (kind: string, handler: Handler): void => {
    handlers.set(kind, handler);
};

async function runJob(id: string): Promise<void> {
    if (claimed.has(id)) return;
    claimed.add(id);
    while (busy >= MAX_AT_ONCE && !isDraining()) await sleep(200);
    if (isDraining()) {
        claimed.delete(id);
        return;
    }
    busy++;
    let release: (() => Promise<void>) | null = null;
    try {
        release = await tryLock(`job:${id}`);
        if (!release) return;
        const { rows } = await getPool().query(
            `UPDATE background_jobs SET attempts = attempts + 1 WHERE id = $1 AND finished_at IS NULL
             RETURNING user_id, kind, payload, attempts`,
            [id],
        );
        const row = rows[0] as
            | { user_id: string; kind: string; payload: Job['payload']; attempts: number }
            | undefined;
        const handler = row && handlers.get(row.kind);
        if (!row || !handler) return;
        running.add(id);
        const job: Job = { id, userId: row.user_id, payload: row.payload };
        const about = { job: id, kind: row.kind, attempt: row.attempts };
        let result: Record<string, unknown> = { failed: true };
        try {
            if (row.attempts > MAX_ATTEMPTS) {
                logger.error(about, 'background job given up: it kept being cut off');
                handler.failed(job);
            } else {
                logger.info(about, 'background job started');
                result = (await handler.run(job)) ?? {};
                logger.info({ ...about, result }, 'background job finished');
            }
        } catch (error) {
            // On the way out an error says nothing about the job: leave it for the next replica.
            if (isDraining()) return;
            logger.error({ ...about, err: error }, 'background job failed');
            handler.failed(job);
        }
        await getPool().query(
            `UPDATE background_jobs SET finished_at = now(), payload = '{}', result = $2 WHERE id = $1`,
            [id, JSON.stringify(result)],
        );
        if (!result.failed) await handler.cleanup?.(job);
    } catch (error) {
        logger.warn({ err: error }, 'could not run a background job');
    } finally {
        busy--;
        running.delete(id);
        claimed.delete(id);
        await release?.();
    }
}

/** Writes the job down, then starts it here. Answer the request only after this has returned. */
export async function enqueue(
    userId: string,
    kind: string,
    payload: Job['payload'],
    id: string = randomUUID(),
): Promise<{ id: string; done: Promise<void> }> {
    await getPool().query(
        `INSERT INTO background_jobs (id, user_id, kind, payload) VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO NOTHING`,
        [id, userId, kind, JSON.stringify(payload)],
    );
    return { id, done: runJob(id) };
}

export async function findJob(userId: string, id: string): Promise<boolean> {
    const { rowCount } = await getPool().query(
        'SELECT 1 FROM background_jobs WHERE id = $1 AND user_id = $2',
        [id, userId],
    );
    return (rowCount ?? 0) > 0;
}

/** Where a job of this account stands, or null when there is none. */
export async function jobStatus(
    userId: string,
    id: string,
): Promise<{ done: boolean; result: Record<string, unknown> } | null> {
    const { rows } = await getPool().query(
        'SELECT finished_at, result FROM background_jobs WHERE id = $1 AND user_id = $2',
        [id, userId],
    );
    const row = rows[0] as
        { finished_at: Date | null; result: Record<string, unknown> | null } | undefined;
    return row ? { done: row.finished_at !== null, result: row.result ?? {} } : null;
}

export async function savePayload(id: string, payload: Job['payload']): Promise<void> {
    await getPool().query('UPDATE background_jobs SET payload = $2 WHERE id = $1', [
        id,
        JSON.stringify(payload),
    ]);
}

/** Picks up what another replica left behind. */
async function recover(): Promise<void> {
    await getPool().query(
        `DELETE FROM background_jobs WHERE finished_at < now() - interval '1 day'`,
    );
    const { rows } = await getPool().query(
        'SELECT id FROM background_jobs WHERE finished_at IS NULL ORDER BY created_at LIMIT 20',
    );
    for (const row of rows as { id: string }[]) void runJob(row.id);
}

/** Starts looking for abandoned jobs; returns a function that stops it. */
export function startJobs(): () => void {
    const look = (): void => {
        recover().catch((error: unknown) => logger.warn({ err: error }, 'could not look for jobs'));
    };
    look();
    const timer = setInterval(look, POLL_MS);
    timer.unref();
    return () => clearInterval(timer);
}

/** A planned removal is not the job's fault: it does not count towards giving up. */
export async function handBackJobs(): Promise<void> {
    if (running.size === 0) return;
    await getPool().query(
        'UPDATE background_jobs SET attempts = attempts - 1 WHERE id = ANY($1) AND finished_at IS NULL',
        [[...running]],
    );
}
