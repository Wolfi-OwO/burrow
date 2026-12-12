import { whileLeader } from '../lib/cluster.ts';
import { publish } from '../lib/events.ts';
import { config } from '../config/index.ts';
import { getPool } from '../database/connection.ts';
import { blobStore, isCache } from '../lib/blob-store.ts';
import { logger } from '../lib/logger.ts';
import type { FileRecord } from '../models/file.model.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { sessionRepository } from '../repository/session.repository.ts';
import { schedulerRepository } from '../repository/scheduler.repository.ts';
import { storageService } from './storage-service.ts';
import { classificationService } from './classification-service.ts';
import { duplicateService } from './duplicate-service.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const TICK_MS = 60 * 1000;
/** Ended sessions are kept this long (for investigating a suspicious login), then deleted. */
export const SESSION_RETENTION_DAYS = 7;
const PURGE_EVERY_TICKS = 60;
/** How often the blob cache is checked against its size and the disk's free space. */
const BLOB_SWEEP_EVERY_TICKS = 5;

/**
 * FR-040: runs per day grow linearly with the backlog, from the minimum (an idle drive) to the maximum
 * (a backlog of `backlogForMaxRuns` or more). Defaults give 10 to 30 runs a day.
 *
 * @param backlog - Files still waiting for a first classification.
 */
export function runsPerDay(backlog: number): number {
    const { minRunsPerDay, maxRunsPerDay, backlogForMaxRuns } = config.sorting;
    const share = Math.min(Math.max(backlog, 0) / backlogForMaxRuns, 1);
    return Math.round(minRunsPerDay + (maxRunsPerDay - minRunsPerDay) * share);
}

/** @returns The time between two runs for a backlog of this size. */
export function intervalMs(backlog: number): number {
    return DAY_MS / runsPerDay(backlog);
}

/**
 * Decides whether a run is due.
 *
 * @param lastRun - When the previous run started, or null if it never ran.
 * @param backlog - Files waiting.
 * @param now - The current time.
 */
export function isDue(lastRun: Date | null, backlog: number, now: Date): boolean {
    if (backlog === 0) return false;
    return lastRun === null || now.getTime() - lastRun.getTime() >= intervalMs(backlog);
}

/** Processes one bounded batch of the backlog. @returns How many files were decided. */
async function runBatch(): Promise<number> {
    let decided = 0;
    const perUser = new Map<string, number>();
    for (const file of await fileRepository.nextBacklog(config.sorting.batchSize)) {
        if (await classificationService.classify(file)) {
            decided += 1;
            perUser.set(file.userId, (perUser.get(file.userId) ?? 0) + 1);
        }
    }
    for (const userId of perUser.keys())
        await duplicateService.ratingFix(userId).catch(() => undefined);
    tell(perUser);
    return decided;
}

/** Once at start-up: pictures already filed on the wrong side of an SFW / NSFW pair are moved by their score. */
async function startupRatingPass(): Promise<void> {
    try {
        const { rows } = await getPool().query('SELECT DISTINCT user_id FROM files');
        for (const row of rows) {
            const moved = await duplicateService.ratingFix(row.user_id as string);
            if (moved.toExplicit + moved.toSafe > 0)
                logger.info({ moved }, 'rating pass moved files');
        }
    } catch (error) {
        logger.warn({ err: error }, 'rating pass failed');
    }
}

/** Lets each owner's open pages know how many of their files the sorter just decided. */
function tell(perUser: Map<string, number>): void {
    for (const [userId, decided] of perUser)
        publish(userId, { type: 'sorting.done', data: { decided } });
}

/** How long "Sort now" keeps working through the backlog before it hands the rest back to the schedule. */
const SORT_NOW_BUDGET_MS = 4 * 60_000;

/**
 * Works through the whole backlog batch after batch. A file that failed stays unclassified, so it is skipped for
 * the rest of this run instead of being fetched again forever.
 */
async function runUntilEmpty(userId: string): Promise<{ decided: number; remaining: number }> {
    const deadline = Date.now() + SORT_NOW_BUDGET_MS;
    const tried: string[] = [];
    const perUser = new Map<string, number>();
    let decided = 0;
    while (Date.now() < deadline) {
        const batch = await fileRepository.nextBacklog(config.sorting.batchSize, tried, userId);
        if (batch.length === 0) break;
        for (const file of batch) {
            tried.push(file.id);
            if (await classificationService.classify(file)) {
                decided += 1;
                perUser.set(file.userId, (perUser.get(file.userId) ?? 0) + 1);
            }
        }
    }
    tell(perUser);
    return { decided, remaining: await fileRepository.backlogSize(userId) };
}

/** One account's "Sort now": the page shows its progress and reloads can find it again. */
export interface SortJob {
    running: boolean;
    total: number;
    done: number;
    /** When the run began, as an ISO time; a page that opens mid-run uses it for the time left. */
    startedAt: string | null;
}
/** Set when the server is shutting down: a run cut short by that is not over, it is resumed by the next start. */
let stopping = false;
/** The runs this process is working on, per account: two accounts sort at the same time, never sharing a bar. */
const jobs = new Map<string, SortJob>();
/** The account's own run as its status page shows it. Read from the database: the replica asked is not always the one running it. */
export const sortJob = (userId: string): Promise<SortJob> => schedulerRepository.progress(userId);

/**
 * Works through one account's backlog in the background, no time limit, a few files at a time, telling that account how
 * it goes. When it ends, its SFW / NSFW folders are checked against the classifier's scores. Only that account's files
 * are touched, and only that account hears about it.
 */
async function runInBackground(userId: string): Promise<void> {
    const job = jobs.get(userId);
    if (!job) return;
    const tried: string[] = [];
    let decidedHere = 0;
    let lastTold = 0;
    // False when another replica already runs the sort: then this call must leave its bookkeeping alone.
    let acquired = false;
    // One worker at a time asks for the next file and writes it down before the next one asks. Without that, the
    // workers all start with the same question, get the same file, classify it several times and count it each time.
    let gate: Promise<unknown> = Promise.resolve();
    // At most one progress write in flight, so a slow database cannot collect a queue of them.
    let progressWriting = false;
    const claim = (): Promise<FileRecord | undefined> => {
        const next = gate.then(async () => {
            const [file] = await fileRepository.nextBacklog(1, tried, userId);
            if (file) tried.push(file.id);
            return file;
        });
        gate = next.catch(() => undefined);
        return next;
    };
    const work = async (): Promise<void> => {
        for (;;) {
            const file = await claim();
            if (!file) return;
            if (await classificationService.classify(file)) decidedHere += 1;
            job.done += 1;
            if (Date.now() - lastTold > 1000) {
                lastTold = Date.now();
                if (!progressWriting) {
                    progressWriting = true;
                    void schedulerRepository
                        .setProgress(userId, job.done)
                        .catch(() => undefined)
                        .finally(() => {
                            progressWriting = false;
                        });
                }
                publish(userId, {
                    type: 'sorting.progress',
                    data: { done: job.done, total: job.total },
                });
            }
        }
    };
    try {
        await getPool().transaction(async (tx) => {
            if (!(await schedulerRepository.tryLockUser(tx, userId))) return;
            acquired = true;
            // Written on its own connection, not on `tx`: the transaction stays open for the whole run, and a row lock
            // taken inside it made every progress write below queue behind it, one pooled connection each, until the
            // pool was empty and the whole app crawled.
            await schedulerRepository.markRun();
            await Promise.all(Array.from({ length: config.sorting.concurrency }, () => work()));
        });
        await duplicateService.ratingFix(userId).catch(() => undefined);
        tell(new Map([[userId, decidedHere]]));
    } catch (error) {
        if (!stopping) logger.error({ err: error, userId }, 'sort now failed');
    } finally {
        jobs.delete(userId);
        if (acquired) {
            await schedulerRepository.setProgress(userId, job.done).catch(() => undefined);
            // A run stopped by a shutdown stays written down as active, so the next start takes it up again, and the
            // pages are not told it finished.
            if (!stopping) {
                publish(userId, {
                    type: 'sorting.progress',
                    data: { done: job.done, total: job.total, finished: true },
                });
                await schedulerRepository.endRun(userId).catch((error: unknown) => {
                    logger.error({ err: error }, 'could not write down the end of the sort run');
                });
                // The run produced many new picture embeddings: compare them now that the CPU is free again.
                await duplicateService.checkAll().catch((error: unknown) => {
                    logger.warn({ err: error }, 'duplicate comparison after the sort run failed');
                });
            }
        }
    }
}

export const schedulerService = {
    /**
     * "Sort now" without waiting, for one account: starts that account's background run and answers at once. Its run
     * already going is joined, not started twice; other accounts' runs are not its business.
     */
    async startSortAll(
        userId: string,
    ): Promise<{ started: boolean; total: number; reason?: string }> {
        if (!config.vision.url)
            return { started: false, total: 0, reason: 'The vision service is not set up.' };
        const going = await schedulerRepository.progress(userId);
        if (jobs.has(userId) || going.running)
            return {
                started: false,
                total: going.total || jobs.get(userId)?.total || 0,
                reason: 'Already sorting.',
            };
        await fileRepository.requeueUnsorted(userId);
        const total = await fileRepository.backlogSize(userId);
        if (total === 0) return { started: false, total: 0, reason: 'Nothing is waiting.' };
        jobs.set(userId, { running: true, total, done: 0, startedAt: new Date().toISOString() });
        await schedulerRepository.beginRun(userId, total);
        void runInBackground(userId);
        return { started: true, total };
    },

    /**
     * Takes up the "Sort now" runs that were going when the server stopped. The files already decided are not waiting
     * any more, so the same total and what is left of the account's backlog give the same bar its page showed before.
     *
     * @returns Whether at least one run was taken up.
     */
    async resumeInterrupted(): Promise<boolean> {
        if (!config.vision.url) return false;
        let resumed = false;
        for (const run of await schedulerRepository.activeRuns()) {
            if (jobs.has(run.userId)) continue;
            // Written down as active but a replica still holds the lock: it is running, not interrupted.
            if (await schedulerRepository.lockHeld(run.userId)) continue;
            const left = await fileRepository.backlogSize(run.userId);
            if (left === 0) {
                await schedulerRepository.endRun(run.userId);
                continue;
            }
            const total = Math.max(run.total, left);
            jobs.set(run.userId, {
                running: true,
                total,
                done: total - left,
                startedAt: run.startedAt.toISOString(),
            });
            logger.info(
                { total, left, userId: run.userId },
                'resuming the sort run that was interrupted',
            );
            void runInBackground(run.userId);
            resumed = true;
        }
        return resumed;
    },

    /**
     * "Sort now": classifies everything of one account that is still waiting, not just one batch.
     *
     * @returns The counts, or null when that account's run holds the lock or no vision service is configured.
     */
    async sortAll(userId: string): Promise<{ decided: number; remaining: number } | null> {
        if (!config.vision.url) return null;
        if ((await fileRepository.backlogSize(userId)) === 0) return { decided: 0, remaining: 0 };
        const result = await getPool().transaction(async (tx) => {
            if (!(await schedulerRepository.tryLockUser(tx, userId))) return null;
            return runUntilEmpty(userId);
        });
        if (result) await duplicateService.checkAll();
        return result;
    },

    /**
     * One scheduler step. The advisory lock makes this safe with more than one process (FR-042), and the
     * `classified_at` filter makes a second run skip everything the first one decided (FR-041).
     *
     * @param force - Skip the "is it due" check ("sort now").
     * @returns How many files were decided, or null when nothing ran.
     */
    async tick(force = false): Promise<number | null> {
        if (!config.vision.url) return null;
        const backlog = await fileRepository.backlogSize();
        if (!force && !isDue(await schedulerRepository.lastRunAt(), backlog, new Date()))
            return null;
        if (backlog === 0) return 0;

        return getPool().transaction(async (tx) => {
            if (!(await schedulerRepository.tryLock(tx))) return null;
            await schedulerRepository.markRun(tx);
            return runBatch();
        });
    },

    /**
     * Starts the background work on the one replica that is the leader (the others stand by and take over when it
     * goes away). @returns A function that stops it.
     */
    start(): () => void {
        if (!config.sorting.schedulerEnabled) {
            logger.info('scheduler disabled on this instance');
            return () => undefined;
        }
        return whileLeader('background', () => schedulerService.runBackground());
    },

    /** The loop itself, on the leader. @returns A function that stops it. */
    runBackground(): () => void {
        stopping = false;
        void startupRatingPass();
        // With an object store: copy what was stored before it existed (a no-op once done), in the background.
        blobStore.backfill().catch((error: unknown) => {
            logger.warn({ err: error }, 'copying existing blobs to the object store failed');
        });
        schedulerService.resumeInterrupted().catch((error: unknown) => {
            logger.error({ err: error }, 'could not resume the sort run');
        });
        duplicateService.resumeInterrupted().catch((error: unknown) => {
            logger.error({ err: error }, 'could not resume removing duplicates');
        });
        let ticks = 0;
        const timer = setInterval(() => {
            ticks += 1;
            // A run whose replica was removed is taken up by the leader within a minute.
            schedulerService.resumeInterrupted().catch(() => undefined);
            if (ticks % PURGE_EVERY_TICKS === 0) {
                sessionRepository.purgeEnded(SESSION_RETENTION_DAYS).catch((error: unknown) => {
                    logger.error({ err: error }, 'session purge failed');
                });
            }
            // Keep the local disk within its cache size and above its reserve (does nothing without a cache).
            if (ticks % BLOB_SWEEP_EVERY_TICKS === 0 && isCache()) {
                storageService
                    .diskFree()
                    .then((free) => blobStore.sweep(free, config.quota.diskReserveBytes))
                    .catch((error: unknown) => {
                        logger.warn({ err: error }, 'blob cache sweep failed');
                    });
            }
            // The "same picture, other size" search trickles along a batch a minute, except while a sort run needs
            // the CPU (it compares everything itself when it ends).
            if (jobs.size === 0) {
                duplicateService.keyBatch().catch((error: unknown) => {
                    logger.warn({ err: error }, 'content key step failed');
                });
                duplicateService.checkBatch().catch((error: unknown) => {
                    logger.warn({ err: error }, 'duplicate comparison step failed');
                });
            }
            schedulerService.tick().then(
                (n) => {
                    if (n !== null) logger.info({ decided: n }, 'scheduler run finished');
                },
                (error: unknown) => logger.error({ err: error }, 'scheduler run failed'),
            );
        }, TICK_MS);
        timer.unref();
        return () => {
            stopping = true;
            clearInterval(timer);
        };
    },
};
