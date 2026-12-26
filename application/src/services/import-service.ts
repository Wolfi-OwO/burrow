import { enqueue, registerJob } from '../lib/jobs.ts';
import { isDraining } from '../lib/lifecycle.ts';
import { jobDir } from './background-jobs.ts';
import { trySlot } from '../lib/cluster.ts';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { config } from '../config/index.ts';
import { AppError, BadRequestError, ForbiddenError, NotFoundError } from '../lib/errors.ts';
import { publish } from '../lib/events.ts';
import { logger } from '../lib/logger.ts';
import { checkTarget, downloadTo, LinkRefused, nameFromResponse } from '../lib/safe-fetch.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import { userRepository } from '../repository/user.repository.ts';
import { storageService } from './storage-service.ts';
import { fileService } from './file-service.ts';

const MEBIBYTE = 1024 * 1024;
const staging = join(config.storage.dir, 'tmp', 'imports');
mkdirSync(staging, { recursive: true });

/** A place per link an account has downloading right now, counted over every replica (a database lock each). */
const slotName = (userId: string): string => `import:${userId}`;

/** What to call the row on the page until the server has said what the file is really called. */
function provisionalName(link: string): string {
    try {
        return nameFromResponse({}, new URL(link));
    } catch {
        return 'link';
    }
}

/** Downloads one link and takes the file into the drive exactly like an upload; reports on the account's event stream. */
async function run(
    userId: string,
    job: string,
    link: string,
    categoryId: string | null,
    /** The job's own id: names its folder and its files. `job` is only what the page calls it. */
    own: string,
): Promise<boolean> {
    // One folder per job; a second run after a lost replica starts the download again into the same place.
    await mkdir(jobDir(own), { recursive: true });
    const destination = join(jobDir(own), 'download');
    let name = provisionalName(link);
    publish(userId, { type: 'import.progress', data: { job, name, seen: 0, total: 0 } });
    try {
        // What the account can still hold bounds the download: it stops, instead of fetching 10 GB to refuse it.
        await storageService.assertRoom(userId, 1);
        const room = await storageService.remaining(userId);
        // Admins are not held to the import limit or the ordinary file cap (ADMIN_MAX_FILE_GB, 0 = none); every
        // account is still held to the disk, so one download cannot fill the box past its reserve.
        const admin = (await userRepository.findById(userId))?.role === 'admin';
        const diskRoom = Math.max(
            0,
            (await storageService.diskFree()) - config.quota.diskReserveBytes,
        );
        const ordinary = Math.min(config.importUrl.maxBytes, config.maxFileBytes);
        const cap = Math.min(
            admin ? (config.adminMaxFileBytes > 0 ? config.adminMaxFileBytes : Infinity) : ordinary,
            diskRoom,
        );
        const got = await downloadTo(link, destination, {
            maxBytes: Math.min(cap, room),
            // Near a full drive the room, not the import limit, is what stopped the file; the old text blamed the limit
            // and sent people looking for a setting that was fine.
            limitMessage:
                room < cap
                    ? `Not enough room left in your drive for this file (${String(Math.floor(room / MEBIBYTE))} MB free). Delete files you no longer need and try again.`
                    : cap === diskRoom
                      ? 'The server does not have enough free disk space for this file.'
                      : undefined,
            allowPrivate: config.importUrl.allowPrivate,
            onProgress: (seen, total) =>
                publish(userId, { type: 'import.progress', data: { job, name, seen, total } }),
        });
        name = got.name;
        if (/\.zip$/i.test(name)) {
            // A zip is unpacked like an uploaded one, and reports the same way.
            publish(userId, { type: 'upload.progress', data: { job, name, seen: 0, total: 0 } });
            const archive = await fileService.uploadArchive(
                userId,
                got.path,
                (seen, total) =>
                    publish(userId, { type: 'upload.progress', data: { job, name, seen, total } }),
                categoryId,
                {
                    key: own,
                    cap: Math.min(config.zip.maxTotalBytes, await storageService.remaining(userId)),
                },
            );
            publish(userId, {
                type: 'upload.done',
                data: { job, name, extracted: archive.extracted, skipped: archive.skipped },
            });
            return true;
        }
        const result = await fileService.upload(
            userId,
            got.path,
            got.size,
            name,
            got.mime,
            categoryId,
            null,
            { id: own },
        );
        publish(userId, {
            type: 'import.done',
            data: { job, name, duplicate: result.deduplicated },
        });
    } catch (error) {
        // Cut off because the replica is leaving: not a failed import, the next replica runs it again.
        if (isDraining()) throw error;
        await rm(destination, { force: true });
        if (!(error instanceof LinkRefused)) logger.warn({ err: error }, 'link import failed');
        publish(userId, {
            type: 'import.failed',
            data: {
                job,
                name,
                message:
                    error instanceof LinkRefused
                        ? error.message
                        : 'The file could not be imported.',
            },
        });
        return false;
    }
    return true;
}

registerJob('import', {
    async run({ id, userId, payload }) {
        const { url, categoryId, job } = payload as {
            url: string;
            categoryId: string | null;
            job: string;
        };
        const ok = await run(userId, job, url, categoryId, id);
        await rm(jobDir(id), { recursive: true, force: true });
        return ok ? {} : { failed: true };
    },
    failed({ userId, payload }) {
        publish(userId, {
            type: 'import.failed',
            data: {
                job: payload.job,
                name: provisionalName(String(payload.url)),
                message: 'The file could not be imported.',
            },
        });
    },
});

export const importService = {
    /**
     * Checks the link at once (so an obviously bad one is answered in the request) and starts the download in the
     * background.
     *
     * @returns The job id that the progress events carry.
     */
    async start(
        userId: string,
        input: { url: string; categoryId: string | null; job?: string },
    ): Promise<{ job: string; done: Promise<void> }> {
        if (!config.importUrl.enabled)
            throw new ForbiddenError('Importing from a link is switched off on this server.');
        if (
            input.categoryId !== null &&
            !(await categoryRepository.findById(userId, input.categoryId))
        )
            throw new NotFoundError('Category not found.');
        try {
            await checkTarget(input.url, config.importUrl.allowPrivate);
        } catch (error) {
            if (error instanceof LinkRefused) throw new BadRequestError(error.message);
            throw error;
        }
        const slot = await trySlot(slotName(userId), config.importUrl.maxPerUser);
        if (!slot)
            throw new AppError(
                429,
                `Only ${String(config.importUrl.maxPerUser)} links can be imported at a time; wait for one to finish.`,
            );
        const job = input.job ?? randomUUID();
        // The place is taken above and given back when the download ends, however it ends.
        const queued = await enqueue(userId, 'import', {
            url: input.url,
            categoryId: input.categoryId,
            job,
        }).catch(async (error: unknown) => {
            await slot();
            throw error;
        });
        const done = queued.done.finally(() => void slot());
        return { job, done };
    },
};
