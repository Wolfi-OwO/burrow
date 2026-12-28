import { jobStatus, listJobs } from '../lib/jobs.ts';
import { unpackUpload, unzipInDrive } from '../services/background-jobs.ts';
import { processStored, storeUpload } from '../services/file-jobs.ts';
import { randomUUID } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

import { config } from '../config/index.ts';

import type { Request, Response } from 'express';

import { blobStore } from '../lib/blob-store.ts';
import { asyncHandler, BadRequestError, NotFoundError } from '../lib/errors.ts';
import { thumbnailPath } from '../lib/thumbnail.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import type { FileListFilter } from '../repository/file.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { fileService } from '../services/file-service.ts';

const uid = (req: Request): string => (req.user as { sub: string }).sub;

export const list = asyncHandler(async (req, res) => {
    const q = req.query as unknown as {
        category?: string;
        status?: FileListFilter['status'];
        type?: FileListFilter['type'];
        name?: string;
        subtree: boolean;
        limit: number;
        offset: number;
    };
    const filter: FileListFilter = { subtree: q.subtree, limit: q.limit, offset: q.offset };
    if (q.category !== undefined) filter.category = q.category;
    if (q.status !== undefined) filter.status = q.status;
    if (q.type !== undefined) filter.type = q.type;
    if (q.name !== undefined) filter.name = q.name;
    res.json({ files: await fileService.list(uid(req), filter) });
});

/** FR-016/FR-017: one blob per content, an over-size upload never reaches the store. */
/**
 * Takes a staged file into the drive, however it arrived (one multipart request, or the last piece of a chunked
 * upload). A .zip is unpacked in the background (the request answers at once with a job id and the page follows the
 * progress on its event stream); anything else is stored now. Either way it goes into `categoryId` when given.
 */
export async function ingest(
    res: Response,
    userId: string,
    staged: { path: string; size: number; name: string; mime: string; modifiedAt?: Date | null },
    categoryId: string | null,
    /** Set for a chunked upload: it is stored by the worker, under this id. */
    queued?: string,
): Promise<void> {
    if (categoryId !== null && !(await categoryRepository.findById(userId, categoryId))) {
        const safe = resolve(staged.path);
        if (!safe.startsWith(resolve(config.storage.dir) + sep))
            throw new Error('Path is outside its folder.');
        await rm(safe, { force: true });
        throw new NotFoundError('Category not found.');
    }
    if (/\.zip$/i.test(staged.name)) {
        const job = queued ?? randomUUID();
        await unpackUpload(userId, staged.path, { name: staged.name, categoryId }, job);
        res.status(202).json({ job });
        return;
    }
    if (queued) {
        await storeUpload(userId, queued, staged.path, {
            name: staged.name,
            mime: staged.mime,
            size: staged.size,
            categoryId,
        });
        res.status(202).json({ job: queued });
        return;
    }
    const result = await fileService.upload(
        userId,
        staged.path,
        staged.size,
        staged.name,
        staged.mime,
        categoryId,
        staged.modifiedAt ?? null,
    );
    await processStored(userId, result.file);
    res.status(201).json({ file: result.file, deduplicated: result.deduplicated });
}

/** The optional `categoryId` field of an upload: file it straight into the folder the upload was started from. */
export const folderOf = (raw: unknown): string | null =>
    typeof raw === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)
        ? raw
        : null;

/** FR-016/FR-017: one blob per content, an over-size upload never reaches the store. */
/** The modified time the browser reports for the picked file (milliseconds since 1970), or null. */
function modifiedFrom(value: string | undefined): Date | null {
    const ms = Number(value);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
}

export const upload = asyncHandler(async (req, res) => {
    const staged = req.file;
    if (!staged) throw new BadRequestError('Send the file as the "file" field.');
    await ingest(
        res,
        uid(req),
        {
            path: staged.path,
            size: staged.size,
            name: staged.originalname,
            mime: staged.mimetype,
            modifiedAt: modifiedFrom(
                (req.body as { lastModified?: string } | undefined)?.lastModified,
            ),
        },
        folderOf((req.body as { categoryId?: string } | undefined)?.categoryId),
    );
});

export const get = asyncHandler(async (req, res) => {
    res.json(await fileService.get(uid(req), req.params.id as string));
});

/** Ownership is checked by the lookup itself: another user's id is a 404, not a 403. */
export const content = asyncHandler(async (req, res) => {
    const file = await fileService.get(uid(req), req.params.id as string);
    res.type(file.mime).set({
        'Content-Length': String(file.size),
        // Whatever the mime says, the browser must never run an upload as part of this origin.
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
    });
    (await blobStore.open(file.blobSha256)).pipe(res);
});

export const thumbnail = asyncHandler(async (req, res) => {
    const file = await fileService.get(uid(req), req.params.id as string);
    const path = await thumbnailPath(file.blobSha256);
    if (!path) throw new NotFoundError('No thumbnail for this file.');
    const { size } = await stat(path);
    res.type('image/webp').set({
        'Content-Length': String(size),
        'Cache-Control': 'private, max-age=86400',
    });
    // sendFile needs an absolute path; BLOB_DIR may be relative (./data).
    res.sendFile(resolve(path));
});

export const moveMany = asyncHandler(async (req, res) => {
    const { ids, categoryId } = req.body as { ids: string[]; categoryId: string | null };
    res.json({ moved: await fileService.moveMany(uid(req), ids, categoryId) });
});

export const copyMany = asyncHandler(async (req, res) => {
    const { ids, categoryId } = req.body as { ids: string[]; categoryId: string | null };
    res.json({ copied: await fileService.copyMany(uid(req), ids, categoryId) });
});

export const removeMany = asyncHandler(async (req, res) => {
    const { ids } = req.body as { ids: string[] };
    res.json({ deleted: await fileService.removeMany(uid(req), ids) });
});

export const patch = asyncHandler(async (req, res) => {
    const { name, categoryId } = req.body as { name?: string; categoryId?: string | null };
    const id = req.params.id as string;
    if (name !== undefined) await fileService.rename(uid(req), id, name);
    if (categoryId !== undefined) await fileService.move(uid(req), id, categoryId);
    res.json(await fileService.get(uid(req), id));
});

export const remove = asyncHandler(async (req, res) => {
    await fileService.remove(uid(req), req.params.id as string);
    res.status(204).end();
});

export const search = asyncHandler(async (req, res) => {
    const { q, limit, category } = req.query as unknown as {
        q: string;
        limit: number;
        category?: string;
    };
    // FR-022: the empty state is explicit, not a silently empty list.
    const files = await fileService.search(uid(req), q, limit, category);
    res.json({ query: q, total: files.length, empty: files.length === 0, files });
});

export const typeCounts = asyncHandler(async (req, res) => {
    const raw = typeof req.query.category === 'string' ? req.query.category : undefined;
    const category =
        raw === 'unsorted'
            ? 'unsorted'
            : raw !== undefined &&
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)
              ? raw
              : undefined;
    res.json({ counts: await fileRepository.typeCounts(uid(req), category) });
});

/** What is being worked on for this account, so a page that was reloaded shows it again. */
export const jobs = asyncHandler(async (req, res) => {
    res.json({ jobs: await listJobs(uid(req)) });
});

/** Where a background job stands, for a page that missed its events. */
export const job = asyncHandler(async (req, res) => {
    const status = await jobStatus(uid(req), req.params.id as string);
    if (!status) throw new NotFoundError('Job not found.');
    res.json(status);
});

/**
 * Unpacks .zip files that are already in the drive (one, a chosen few, or all of them): the contents are saved in
 * the same folder and each zip that unpacked is removed. Runs in the background and reports on the event stream.
 */
export const unzip = asyncHandler(async (req, res) => {
    const { ids } = req.body as { ids?: string[] };
    const user = uid(req);
    const zips = await fileRepository.zipFiles(user, ids ?? null);
    const job = randomUUID();
    // Written down before the answer, so a replica removed a moment later does not take the job with it.
    if (zips.length > 0) await unzipInDrive(user, zips, job);
    res.status(202).json({ job, count: zips.length });
});
