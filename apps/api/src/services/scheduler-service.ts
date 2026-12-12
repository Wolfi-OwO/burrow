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

/** How long the synchronous "Sort now" waits for its account's turn to finish before it hands back what is left. */
const SORT_NOW_BUDGET_MS = 4 * 60_000;

/** One account's place in the sort line, as its status page shows it. */
export interface SortJob {
    /** Its files are being sorted right now. */
    running: boolean;
    /** It is in the line and waits for its turn. */
    queued: boolean;
    /** How many accounts are in front of it. */
    ahead: number;
    total: number;
    done: number;
    /** When its turn began, as an ISO time; a page that opens mid-turn uses it for the time left. */
    startedAt: string | null;
}
/** Set when the server is shutting down: a turn cut short by that is not over, it is resumed by the next start. */
let stopping = false;
/** Whether this process is working through the line right now. */
let lineRunning = false;
/** The account's place as its status page shows it. Read from the database: the replica asked is not always the one running it. */
export const sortJob = (userId: string): Promise<SortJob> => schedulerRepository.progress(userId);

/** A turn that was started and never ended this many times in a row is not tried again: it is what kills the server. */
const MAX_TURN_ATTEMPTS = 3;

/**
 * Works through the line, one account at a time: a slice of that account's waiting files, then the next account's, so
 * the sorter changes from person to person and each person sees the bar only while their own files are being sorted.
 * An account with files left goes to the back of the line; one with none is done. Memory stays bounded however many
 * accounts ask, because only one account's files are in the sorter at any moment.
 */
async function runTheLine(): Promise<void> {
    if (lineRunning) return;
    lineRunning = true;
    // False when another replica already runs the line: then this call must leave its bookkeeping alone.
    let acquired = false;
    // At most one progress write in flight, so a slow database cannot collect a queue of them.
    let progressWriting = false;
    try {
        await getPool().transaction(async (tx) => {
            if (!(await schedulerRepository.tryLock(tx))) return;
            acquired = true;
            await schedulerRepository.markRun();
            while (!stopping) {
                // New uploads of accounts that are not in the line keep being sorted on the usual schedule, between
                // two turns, by the same one worker: a long run of one account does not hold everyone else back.
                if (
                    isDue(
                        await schedulerRepository.lastRunAt(),
                        await fileRepository.backlogSize(),
                        new Date(),
                    )
                ) {
                    await schedulerRepository.markRun();
                    await runBatch();
                }
                const turn = await schedulerRepository.nextInLine();
                if (!turn) break;
                const userId = turn.userId;
                const attempt = await schedulerRepository.beginTurn(userId);
                if (attempt > MAX_TURN_ATTEMPTS) {
                    // Its turn has been started and never ended several times: it kills the process, so it is dropped
                    // here instead of being resumed on every start. The person can press "Sort now" again.
                    logger.error(
                        { userId, attempt },
                        'dropping a sort run that keeps ending the process',
                    );
                    await schedulerRepository.endRun(userId);
                    publish(userId, {
                        type: 'sorting.progress',
                        data: { done: turn.done, total: turn.total, finished: true, dropped: true },
                    });
                    continue;
                }
                let done = turn.done;
                let decided = 0;
                let slice = 0;
                let lastTold = 0;
                const tried: string[] = [];
                publish(userId, { type: 'sorting.progress', data: { done, total: turn.total } });
                // One worker at a time asks for the next file and writes it down before the next one asks. Without
                // that, the workers all start with the same question, get the same file and classify it several times.
                let gate: Promise<unknown> = Promise.resolve();
                const claim = (): Promise<FileRecord | undefined> => {
                    const next = gate.then(async () => {
                        if (stopping || slice >= config.sorting.sliceFiles) return undefined;
                        const [file] = await fileRepository.nextBacklog(1, tried, userId);
                        if (file) {
                            tried.push(file.id);
                            slice += 1;
                        }
                        return file;
                    });
                    gate = next.catch(() => undefined);
                    return next;
                };
                const work = async (): Promise<void> => {
                    for (;;) {
                        const file = await claim();
                        if (!file) return;
                        if (await classificationService.classify(file)) decided += 1;
                        done += 1;
                        if (Date.now() - lastTold > 1000) {
                            lastTold = Date.now();
                            if (!progressWriting) {
                                progressWriting = true;
                                void schedulerRepository
                                    .setProgress(userId, done)
                                    .catch(() => undefined)
                                    .finally(() => {
                                        progressWriting = false;
                                    });
                            }
                            publish(userId, {
                                type: 'sorting.progress',
                                data: { done, total: turn.total },
                            });
                        }
                    }
                };
                await Promise.all(Array.from({ length: config.sorting.concurrency }, () => work()));
                // A shutdown mid-turn leaves the turn written down as started: the next start takes it up again.
                if (stopping) break;
                await duplicateService.ratingFix(userId).catch(() => undefined);
                tell(new Map([[userId, decided]]));
                // Nothing was decided although files were tried: the vision service is down. Going back to the line
                // would try the same files again for ever, so the run ends here; "Sort now" starts it afresh.
                const stuck = decided === 0 && slice > 0;
                if (stuck || (await fileRepository.backlogSize(userId)) === 0) {
                    await schedulerRepository.endRun(userId);
                    publish(userId, {
                        type: 'sorting.progress',
                        data: { done, total: turn.total, finished: true },
                    });
                } else {
                    await schedulerRepository.endTurn(userId, done);
                    publish(userId, {
                        type: 'sorting.progress',
                        data: { done, total: turn.total, queued: true },
                    });
                }
            }
        });
        if (acquired && !stopping) {
            // The run produced many new picture embeddings: compare them now that the CPU is free again.
            await duplicateService.checkAll().catch((error: unknown) => {
                logger.warn({ err: error }, 'duplicate comparison after the sort run failed');
            });
        }
    } catch (error) {
        if (!stopping) logger.error({ err: error }, 'sort line failed');
    } finally {
        lineRunning = false;
    }
}

export const schedulerService = {
    /**
     * "Sort now" without waiting, for one account: puts that account in the line and answers at once. An account that
     * is in the line already is told so; other accounts' files are not its business.
     */
    async startSortAll(
        userId: string,
    ): Promise<{ started: boolean; total: number; queued?: boolean; reason?: string }> {
        if (!config.vision.url)
            return { started: false, total: 0, reason: 'The vision service is not set up.' };
        const going = await schedulerRepository.progress(userId);
        if (going.running || going.queued)
            return { started: false, total: going.total, reason: 'Already sorting.' };
        await fileRepository.requeueUnsorted(userId);
        const total = await fileRepository.backlogSize(userId);
        if (total === 0) return { started: false, total: 0, reason: 'Nothing is waiting.' };
        if (!(await schedulerRepository.enqueue(userId, total)))
            return { started: false, total, reason: 'Already sorting.' };
        void runTheLine();
        const place = await schedulerRepository.progress(userId);
        return { started: true, total, queued: place.queued };
    },

    /**
     * Takes up the line after a restart. Called a short time after start-up and then every minute: the server gets to
     * answer its health checks first, and a run that crashes it is dropped after a few tries (see `runTheLine`).
     *
     * @returns Whether the line was started.
     */
    async resumeInterrupted(): Promise<boolean> {
        if (!config.vision.url || lineRunning || stopping) return false;
        if (!(await schedulerRepository.hasLine())) return false;
        // A replica that still holds the lock is running it: nothing was interrupted.
        if (await schedulerRepository.lockHeld()) return false;
        logger.info('taking up the sort line that was left when the server stopped');
        void runTheLine();
        return true;
    },

    /**
     * "Sort now", waiting for the result: the account takes its place in the same line as everybody else and this
     * call waits (for a few minutes at most) until its files are done. Nothing is sorted outside the line, so there is
     * one owner of the work however many people press the button.
     *
     * @returns How many files were decided and how many are left, or null when no vision service is configured.
     */
    async sortAll(userId: string): Promise<{ decided: number; remaining: number } | null> {
        if (!config.vision.url) return null;
        const before = await fileRepository.backlogSize(userId);
        if (before === 0) return { decided: 0, remaining: 0 };
        // Already in the line (this call is a repeat): join that run instead of adding a second one.
        if (await schedulerRepository.enqueue(userId, before)) void runTheLine();
        const deadline = Date.now() + SORT_NOW_BUDGET_MS;
        while (Date.now() < deadline) {
            const place = await schedulerRepository.progress(userId);
            if (!place.running && !place.queued) break;
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        const remaining = await fileRepository.backlogSize(userId);
        return { decided: Math.max(0, before - remaining), remaining };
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
        // Not at once: after a crash the server must be up and answering first, and a run that crashed it gets no
        // second chance within the same second.
        setTimeout(() => {
            schedulerService.resumeInterrupted().catch((error: unknown) => {
                logger.error({ err: error }, 'could not resume the sort run');
            });
        }, config.sorting.resumeDelayMs).unref();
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
            if (!lineRunning) {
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
