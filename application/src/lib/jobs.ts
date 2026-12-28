import { randomUUID } from 'node:crypto';

import { config } from '../config/index.ts';
import { getPool } from '../database/connection.ts';
import { tryLock } from './cluster.ts';
import { AppError } from './errors.ts';
import { publish } from './events.ts';
import { isDraining } from './lifecycle.ts';
import { logger } from './logger.ts';

/**
 * A queue in PostgreSQL. A job is a row; a worker takes the oldest due one of a lane, holds its database lock while it
 * runs one step, and then writes down where it stands. A worker that dies loses the lock with its connection and the
 * job is due again, so every step has to be safe to run twice. A step that fails is tried again later, each time after
 * a longer pause.
 */
export interface Job {
    id: string;
    userId: string;
    step: string | null;
    payload: Record<string, unknown>;
}

/** What a step leaves behind: the name of the next step (and the lane it moves to), or the finished job's result. */
export type Outcome = { next: string; lane?: Lane } | Record<string, unknown> | void;

/**
 * `files` stores what a person just uploaded, `process` makes previews and sorts, `large` does that for very big
 * pictures so they hold up nobody, and `bulk` is zips and link imports, which can take an hour.
 */
export type Lane = 'files' | 'process' | 'large' | 'bulk';

interface Handler {
    lane: Lane;
    run(job: Job): Promise<Outcome>;
    /** Tells the person it did not work, after the last try. */
    failed(job: Job, message: string | null): void;
    /** Removes what a successful job needed, once it is marked done and will not run again. */
    cleanup?(job: Job): Promise<void>;
}

/** Thrown when trying again could not help. */
export class PermanentError extends Error {}

const MAX_ATTEMPTS = 5;
const POLL_MS = Number(process.env.JOB_POLL_MS) || 2_000;
const BACKOFF_MS = Number(process.env.JOB_BACKOFF_MS) || 5_000;
/** Jobs of one lane that may run at the same time. */
const SLOTS: Record<Lane, number> = { files: 4, process: 3, large: 1, bulk: 1 };
const LANES = Object.keys(SLOTS) as Lane[];
/**
 * A running job holds a database connection for its lock and needs more for its work, so the pool limits how many run.
 * What is left after the listeners, the leader and finishing uploads is shared. Storing and zips may always run one
 * (the budget the server has always had), so a full queue of pictures never stops an upload from being saved.
 */
const atOnce = (): number => Math.max(1, Math.floor((config.databasePoolMax - 5) / 3));
const mayStart = (lane: Lane): boolean => {
    const mine = busy.get(lane) ?? 0;
    if (mine === 0 && (lane === 'files' || lane === 'bulk')) return true;
    return mine < SLOTS[lane] && [...busy.values()].reduce((a, b) => a + b, 0) < atOnce();
};

const handlers = new Map<string, Handler>();
const busy = new Map<Lane, number>();
const wanted = new Set<Lane>();
const running = new Set<string>();

export const registerJob = (kind: string, handler: Handler): void => {
    handlers.set(kind, handler);
};

/** Whether this process works on jobs itself; `external` leaves them to the worker process. */
const isWorker = (): boolean => process.env.JOBS_WORKER !== 'external';

/** Only the person's own words about their own problem are passed on; anything else stays in the log. */
const messageFor = (error: unknown): string | null =>
    error instanceof PermanentError ||
    (error instanceof AppError && (error.statusCode < 500 || error.statusCode === 507))
        ? error.message
        : null;

const tell = (job: Job, name: string | null, status: string, step: string | null): void =>
    publish(job.userId, { type: 'job.progress', data: { job: job.id, name, status, step } });

async function runStep(id: string): Promise<boolean> {
    const release = await tryLock(`job:${id}`);
    if (!release) return false;
    try {
        const { rows } = await getPool().query(
            `UPDATE background_jobs SET status = 'running', attempts = attempts + 1
             WHERE id = $1 AND finished_at IS NULL AND run_after <= now()
             RETURNING user_id, kind, payload, attempts, step, name`,
            [id],
        );
        const row = rows[0] as
            | {
                  user_id: string;
                  kind: string;
                  payload: Job['payload'];
                  attempts: number;
                  step: string | null;
                  name: string | null;
              }
            | undefined;
        const handler = row && handlers.get(row.kind);
        if (!row || !handler) return false;
        running.add(id);
        const job: Job = { id, userId: row.user_id, step: row.step, payload: row.payload };
        const about = { job: id, kind: row.kind, step: row.step, attempt: row.attempts };
        try {
            if (row.attempts > MAX_ATTEMPTS)
                throw new PermanentError('It kept being cut off and was given up.');
            logger.info(about, 'job step started');
            tell(job, row.name, 'running', row.step);
            const outcome = (await handler.run(job)) ?? {};
            if ('next' in outcome && typeof outcome.next === 'string') {
                const lane = (outcome as { lane?: Lane }).lane ?? null;
                await getPool().query(
                    `UPDATE background_jobs SET status = 'queued', step = $2, lane = COALESCE($3, lane), attempts = 0,
                            priority = 1, last_error = NULL WHERE id = $1`,
                    [id, outcome.next, lane],
                );
                tell(job, row.name, 'queued', outcome.next);
                if (lane) wake(lane);
                return true;
            }
            await getPool().query(
                `UPDATE background_jobs SET status = 'done', finished_at = now(), payload = '{}', result = $2,
                        last_error = NULL WHERE id = $1`,
                [id, JSON.stringify(outcome)],
            );
            logger.info({ ...about, result: outcome }, 'job finished');
            tell(job, row.name, 'done', row.step);
            await handler.cleanup?.(job);
        } catch (error) {
            // On the way out an error says nothing about the job: leave it for the next worker.
            if (isDraining()) return false;
            const message = messageFor(error);
            const over = message !== null || row.attempts >= MAX_ATTEMPTS;
            logger[over ? 'error' : 'warn']({ ...about, err: error }, 'job step failed');
            const pause = Math.min(BACKOFF_MS * 4 ** (row.attempts - 1), 600_000);
            await getPool().query(
                over
                    ? `UPDATE background_jobs SET status = 'failed', finished_at = now(), payload = '{}',
                              result = '{"failed": true}', last_error = $2 WHERE id = $1`
                    : `UPDATE background_jobs SET status = 'queued', last_error = $2,
                              run_after = now() + make_interval(secs => $3) WHERE id = $1`,
                over ? [id, message] : [id, message, pause / 1000],
            );
            tell(job, row.name, over ? 'failed' : 'queued', row.step);
            if (over) handler.failed(job, message);
            else setTimeout(() => LANES.forEach(wake), pause + 50).unref();
        }
        return true;
    } finally {
        running.delete(id);
        await release();
    }
}

/** Takes one due job of a lane after the other until there is none; several of these run side by side. */
async function work(lane: Lane): Promise<void> {
    busy.set(lane, (busy.get(lane) ?? 0) + 1);
    try {
        let worked = true;
        while (!isDraining() && (worked || wanted.delete(lane))) {
            const { rows } = await getPool().query(
                `SELECT id FROM background_jobs
                 WHERE finished_at IS NULL AND lane = $1 AND run_after <= now()
                 ORDER BY priority, created_at LIMIT 20`,
                [lane],
            );
            worked = false;
            // The first one nobody else holds.
            for (const { id } of rows as { id: string }[]) {
                if (running.has(id)) continue;
                worked = await runStep(id);
                if (worked) break;
            }
        }
    } finally {
        busy.set(lane, (busy.get(lane) ?? 1) - 1);
    }
}

function wake(lane: Lane): void {
    if (!isWorker() || isDraining()) return;
    // A job written down while every slot was about to stop is still seen.
    wanted.add(lane);
    for (let n = 0; n < SLOTS[lane] && mayStart(lane); n++)
        work(lane).catch((error: unknown) => logger.warn({ err: error }, 'could not work on jobs'));
}

/** Writes the job down. Answer the request only after this has returned. */
export async function enqueue(
    userId: string,
    kind: string,
    payload: Job['payload'],
    options: { id?: string; step?: string; lane?: Lane; name?: string; priority?: number } = {},
): Promise<string> {
    const handler = handlers.get(kind);
    if (!handler) throw new Error(`No handler for ${kind} jobs.`);
    const id = options.id ?? randomUUID();
    await getPool().query(
        `INSERT INTO background_jobs (id, user_id, kind, payload, lane, step, name, priority)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
        [
            id,
            userId,
            kind,
            JSON.stringify(payload),
            options.lane ?? handler.lane,
            options.step ?? null,
            options.name ?? null,
            options.priority ?? 1,
        ],
    );
    wake(options.lane ?? handler.lane);
    return id;
}

export interface JobStatus {
    id: string;
    kind: string;
    name: string | null;
    status: 'queued' | 'running' | 'done' | 'failed';
    step: string | null;
    attempts: number;
    error: string | null;
    done: boolean;
    result: Record<string, unknown>;
}

const STATUS = `id, kind, name, status, step, attempts, last_error AS error, finished_at IS NOT NULL AS done,
    COALESCE(result, '{}') AS result`;

/** Where a job of this account stands, or null when there is none. */
export async function jobStatus(userId: string, id: string): Promise<JobStatus | null> {
    const { rows } = await getPool().query(
        `SELECT ${STATUS} FROM background_jobs WHERE id = $1 AND user_id = $2`,
        [id, userId],
    );
    return (rows[0] as JobStatus | undefined) ?? null;
}

/** The account's named jobs: everything still open and what ended in the last ten minutes. */
export async function listJobs(userId: string): Promise<JobStatus[]> {
    const { rows } = await getPool().query(
        `SELECT ${STATUS} FROM background_jobs
         WHERE user_id = $1 AND name IS NOT NULL
           AND (finished_at IS NULL OR finished_at > now() - interval '10 minutes')
         ORDER BY created_at DESC LIMIT 1000`,
        [userId],
    );
    return rows as unknown as JobStatus[];
}

export async function openJobs(userId: string, kind: string): Promise<number> {
    const { rows } = await getPool().query(
        `SELECT count(*)::int AS n FROM background_jobs
         WHERE user_id = $1 AND kind = $2 AND finished_at IS NULL`,
        [userId, kind],
    );
    return (rows[0] as { n: number }).n;
}

export async function savePayload(id: string, payload: Job['payload']): Promise<void> {
    await getPool().query('UPDATE background_jobs SET payload = $2 WHERE id = $1', [
        id,
        JSON.stringify(payload),
    ]);
}

/** Starts looking for due jobs, abandoned ones included; returns a function that stops it. */
export function startJobs(): () => void {
    if (!isWorker()) return () => undefined;
    const look = (): void => {
        for (const lane of LANES) wake(lane);
    };
    const tidy = (): void => {
        getPool()
            .query(
                `DELETE FROM background_jobs WHERE finished_at < now() - interval '1 day'
                   AND (status = 'done' OR finished_at < now() - interval '7 days')`,
            )
            .catch((error: unknown) => logger.warn({ err: error }, 'could not tidy the jobs'));
    };
    look();
    tidy();
    const timer = setInterval(look, POLL_MS);
    const daily = setInterval(tidy, 3_600_000);
    timer.unref();
    daily.unref();
    return () => {
        clearInterval(timer);
        clearInterval(daily);
    };
}

/** A planned removal is not the job's fault: it does not count towards giving up. */
export async function handBackJobs(): Promise<void> {
    if (running.size === 0) return;
    await getPool().query(
        `UPDATE background_jobs SET attempts = attempts - 1, status = 'queued'
         WHERE id = ANY($1) AND finished_at IS NULL`,
        [[...running]],
    );
}
