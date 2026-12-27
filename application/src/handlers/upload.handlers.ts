import type { Request } from 'express';

import { config } from '../config/index.ts';
import { storageService } from '../services/storage-service.ts';
import { chunkedUpload, isUploadId } from '../lib/chunked-upload.ts';
import { tryLock } from '../lib/cluster.ts';
import { semaphore } from '../lib/semaphore.ts';
import { jobStatus } from '../lib/jobs.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { AppError, asyncHandler, NotFoundError, ServiceUnavailableError } from '../lib/errors.ts';
import { userRepository } from '../repository/user.repository.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import { folderOf, ingest } from './file.handlers.ts';

const uid = (req: Request): string => (req.user as { sub: string }).sub;
/** Ordinary accounts get the file cap; admins get ADMIN_MAX_FILE_GB (0 = none). Read from the database, not the token. */
const maxBytesFor = async (req: Request): Promise<number> =>
    (await userRepository.findById(uid(req)))?.role === 'admin'
        ? config.adminMaxFileBytes
        : config.maxFileBytes;

const startSlot = semaphore(1);

/** Announces a big file: the answer says how large each piece is and how many there will be. */
export const start = asyncHandler(async (req, res) => {
    const { name, size, mime, categoryId, fingerprint } = req.body as {
        name: string;
        size: number;
        mime?: string;
        categoryId?: string;
        fingerprint?: string;
    };
    if (categoryId !== undefined && !(await categoryRepository.findById(uid(req), categoryId)))
        throw new NotFoundError('Category not found.');
    const limit = await maxBytesFor(req);
    // Checking and creating happen one at a time: started together, every upload would see the same free disk.
    const release = await startSlot();
    try {
        // Refused now, before a single piece is sent, rather than after hours of upload.
        await storageService.assertRoom(
            uid(req),
            size + (await chunkedUpload.pendingBytes(uid(req), { name, size, fingerprint })),
            await chunkedUpload.promisedBytes(),
        );
        const session = await chunkedUpload.start(
            uid(req),
            {
                name,
                size,
                mime: mime ?? 'application/octet-stream',
                categoryId: categoryId ?? null,
                ...(fingerprint ? { fingerprint } : {}),
            },
            limit,
        );
        res.status(201).json(session);
    } finally {
        release();
    }
});

export const status = asyncHandler(async (req, res) => {
    res.json(await chunkedUpload.received(uid(req), req.params.id as string));
});

export const piece = asyncHandler(async (req, res) => {
    await chunkedUpload.write(uid(req), req.params.id as string, Number(req.params.index), req);
    res.status(204).end();
});

/**
 * Finishing holds a database connection for its lock and needs more for the work, so only a few run at once: with the
 * whole pool waiting on itself the replica would hang. The rest of the pool also has to cover the two event listeners,
 * the leader's lock and the worker's two lanes.
 */
const finishing = semaphore(Math.max(1, Math.min(4, Math.floor(config.databasePoolMax / 4))));

/**
 * The last step: once every piece is in, the file is taken into the drive like any other upload. It can be asked again
 * after any failure, a replica killed half way included: the upload's id becomes the file's id (or the job's), so a
 * second time answers with what the first one made.
 */
export const finish = asyncHandler(async (req, res) => {
    const id = req.params.id as string;
    const user = uid(req);
    if (!isUploadId(id)) throw new NotFoundError('Upload not found.');
    const leave = await finishing();
    let release: (() => Promise<void>) | null = null;
    try {
        release = await tryLock(`upload:${id}`);
        if (!release)
            throw new ServiceUnavailableError(
                'This upload is being finished. Try again in a moment.',
            );
        const there = await fileRepository.findById(user, id);
        if (there) {
            await chunkedUpload.discard(id);
            res.status(201).json({ file: there, deduplicated: false });
            return;
        }
        const queued = await jobStatus(user, id);
        // A job that failed for good no longer has the bytes; anything else is on its way.
        if (queued) {
            await chunkedUpload.discard(id);
            res.status(202).json({ job: id });
            return;
        }
        const done = await chunkedUpload.finish(user, id);
        try {
            await ingest(
                res,
                user,
                { path: done.path, size: done.size, name: done.name, mime: done.mime },
                done.categoryId ?? folderOf(undefined),
                id,
            );
        } catch (error) {
            // Refused for good (folder gone): nothing to try again. Anything else keeps the pieces.
            if (error instanceof AppError && error.statusCode < 500)
                await chunkedUpload.discard(id);
            throw error;
        }
        await chunkedUpload.discard(id);
    } finally {
        await release?.();
        leave();
    }
});
