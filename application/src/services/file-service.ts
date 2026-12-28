import { createHash } from 'node:crypto';
import { sniffMime } from '../lib/sniff.ts';
import { tidyFileName } from '../lib/file-name.ts';
import { rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

import sharp from 'sharp';

import { logger } from '../lib/logger.ts';
import { config } from '../config/index.ts';
import { getPool } from '../database/connection.ts';
import { blobStore } from '../lib/blob-store.ts';
import { NotFoundError, QuotaExceededError, ServiceUnavailableError } from '../lib/errors.ts';
import { readExif } from '../lib/exif.ts';
import { pickDate } from '../lib/file-date.ts';
import { contentKey } from '../lib/content-key.ts';
import { sha256File } from '../lib/hashing.ts';
import { extractZip } from '../lib/zip-extract.ts';
import type { FileRecord, FileView } from '../models/file.model.ts';
import { blobRepository } from '../repository/blob.repository.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import type { FileListFilter } from '../repository/file.repository.ts';
import { storageService } from './storage-service.ts';
import { fileRepository } from '../repository/file.repository.ts';

/** Result of an upload; `deduplicated` tells the caller the bytes already existed (FR-016). */
export interface UploadResult {
    file: FileRecord;
    deduplicated: boolean;
}

/**
 * @param raw - The name a browser sent; multer hands it over decoded as latin1.
 * @returns A display name without path parts, restored to UTF-8.
 */
export function cleanFileName(raw: string): string {
    const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
    const base = (utf8.includes('\uFFFD') ? raw : utf8).split(/[\\/]/).pop() ?? '';
    const cleaned = tidyFileName(base).slice(0, 255);
    return cleaned || 'unnamed';
}

/** Sniffs the real type from the bytes: an image sharp can decode wins over the client's claim. */
async function detectMime(path: string, claimed: string): Promise<string> {
    try {
        const { format } = await sharp(path, { failOn: 'none' }).metadata();
        if (format) return `image/${format}`;
    } catch {
        // not an image
    }
    const valid = /^[\w.+-]+\/[\w.+-]+$/.test(claimed) ? claimed : 'application/octet-stream';
    if (valid !== 'application/octet-stream') return valid;
    return (await sniffMime(path).catch(() => null)) ?? valid;
}

export interface ArchiveResult {
    files: FileRecord[];
    extracted: number;
    skipped: number;
}

/** A uuid that is always the same for the same key. */
function idFor(key: string): string {
    const h = createHash('sha256').update(key).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** How deep zips inside zips are followed. */
const MAX_ZIP_DEPTH = 3;

/**
 * Unpacks one archive into files, recursing into nested .zip entries. `budget` is shared, so the size cap covers the
 * whole tree: a zip of zips cannot unpack to more than one archive's allowance in total.
 */
async function unpack(
    userId: string,
    archive: string,
    stagingDir: string,
    categoryId: string | null,
    onProgress?: (seen: number, total: number) => void,
    depth = 0,
    budget = { used: 0, cap: config.zip.maxTotalBytes },
    /** Names this run of this archive, so each entry gets the same file id however often it is unpacked. */
    key?: string,
): Promise<ArchiveResult> {
    let entry = 0;
    const files: FileRecord[] = [];
    let skipped = 0;
    const store = async (path: string, size: number, name: string, id?: string): Promise<void> => {
        // Unpacked into the folder the upload was started from, like a single file would be.
        const { file } = await fileService.upload(userId, path, size, name, '', categoryId, null, {
            id,
        });
        files.push(file);
    };
    const summary = await extractZip(
        archive,
        stagingDir,
        {
            maxEntries: config.zip.maxEntries,
            maxEntryBytes: config.maxFileBytes,
            maxTotalBytes: Math.max(budget.cap - budget.used, 0),
            isFatal: (error) =>
                error instanceof QuotaExceededError || error instanceof ServiceUnavailableError,
        },
        async (path, size, name) => {
            const entryKey = key === undefined ? undefined : `${key}/${String(entry++)}`;
            budget.used += size;
            if (depth < MAX_ZIP_DEPTH && /\.zip$/i.test(name)) {
                try {
                    const inner = await unpack(
                        userId,
                        path,
                        stagingDir,
                        categoryId,
                        undefined,
                        depth + 1,
                        budget,
                        entryKey,
                    );
                    files.push(...inner.files);
                    skipped += inner.skipped;
                    await rm(path, { force: true });
                    return;
                } catch {
                    // Not a readable zip after all: keep it as an ordinary file.
                }
            }
            await store(path, size, name, entryKey && idFor(entryKey));
        },
        depth === 0 ? onProgress : undefined,
    );
    return { files, extracted: files.length, skipped: summary.skipped + skipped };
}

export const fileService = {
    /**
     * Stores an uploaded file: hash it, skip the write when the bytes already exist, and always
     * create a metadata row (FR-016, ADR-0002).
     *
     * @param userId - The owner.
     * @param stagedPath - multer's staged copy; consumed here.
     * @param originalName - The browser-sent name.
     * @param claimedMime - The browser-sent content type.
     */
    async upload(
        userId: string,
        stagedPath: string,
        size: number,
        originalName: string,
        claimedMime: string,
        categoryId: string | null = null,
        modifiedAt: Date | null = null,
        options: {
            id?: string | undefined;
            /** The caller still needs the staged file if this fails: it is the only copy of an upload. */
            keepOnError?: boolean;
            /** Told the content's hash before the file is moved into the store. */
            onHashed?: (sha256: string) => Promise<void>;
        } = {},
    ): Promise<UploadResult> {
        stagedPath = resolve(stagedPath);
        if (!stagedPath.startsWith(resolve(config.storage.dir) + sep))
            throw new Error('Path is outside its folder.');
        let done = false;
        try {
            if (options.id) {
                const there = await fileRepository.findById(userId, options.id);
                if (there) {
                    done = true;
                    return { file: there, deduplicated: false };
                }
            }
            const sha256 = await sha256File(stagedPath);
            await options.onHashed?.(sha256);
            const mime = await detectMime(stagedPath, claimedMime);
            // The bytes are stored once for everybody, but whether they "already existed" is answered from this
            // account's own files only: telling a person that another account holds the same file would let them
            // find out what other people store.
            const alreadyMine = await fileRepository.holdsBlob(userId, sha256);
            const fresh = await blobRepository.insertIfAbsent(sha256, size, mime);
            if (fresh) {
                // A failure here only costs the content match; the byte hash still works.
                const key = await contentKey(stagedPath, originalName, mime).catch(() => null);
                await blobRepository.setContentKey(sha256, key);
            }
            // Photos from a phone carry where and when they were taken. Read BEFORE the store takes the staged file: put()
            // moves it away, and reading afterwards found nothing, silently, so no picture ever got a date or a position.
            const exif = mime.startsWith('image/') ? await readExif(stagedPath) : null;
            await blobStore.put(sha256, stagedPath, mime);
            const file = await fileRepository.create({
                userId,
                blobSha256: sha256,
                name: cleanFileName(originalName),
                mime,
                size,
                categoryId,
                id: options.id,
            });
            // The INSERT already filed it; this only teaches the sorter the folder's new example.
            if (categoryId !== null) await fileRepository.setCategory(userId, file.id, categoryId);
            // The date: the name first, then what is inside the picture, then the device's modified time. Messengers
            // and screenshot tools strip the metadata, the name usually survives.
            const picked = pickDate(originalName, exif?.takenAt, modifiedAt);
            const info =
                exif || picked
                    ? {
                          latitude: exif?.latitude ?? null,
                          longitude: exif?.longitude ?? null,
                          takenAt: picked?.date ?? null,
                      }
                    : null;
            if (info) {
                await fileRepository.setExif(file.id, info);
                Object.assign(file, info);
            }
            done = true;
            return { file, deduplicated: alreadyMine };
        } finally {
            if (done || !options.keepOnError) await rm(stagedPath, { force: true });
        }
    },

    /**
     * A .zip is not stored itself: every file inside becomes its own file, exactly as if it had been uploaded one by
     * one (same dedupe, same classification queue). A zip inside a zip is unpacked too, down to a fixed depth.
     */
    async uploadArchive(
        userId: string,
        stagedPath: string,
        onProgress?: (seen: number, total: number) => void,
        categoryId: string | null = null,
        rerunnable?: { key: string; cap: number },
    ): Promise<ArchiveResult> {
        stagedPath = resolve(stagedPath);
        if (!stagedPath.startsWith(resolve(config.storage.dir) + sep))
            throw new Error('Path is outside its folder.');
        let unpacked = false;
        try {
            // Unpacking may not add more than the account has room for (the zip itself is removed afterwards).
            const cap =
                rerunnable?.cap ??
                Math.min(config.zip.maxTotalBytes, await storageService.remaining(userId));
            const result = await unpack(
                userId,
                stagedPath,
                dirname(stagedPath),
                categoryId,
                onProgress,
                0,
                {
                    used: 0,
                    cap,
                },
                rerunnable?.key,
            );
            unpacked = true;
            return result;
        } finally {
            // Only a zip that was read to the end is removed. One that failed half way is the person's only copy of
            // what was not unpacked yet (it may be many GB over a slow line), so it stays for the upload sweep.
            // A job that may run again keeps it until the job is written down as finished.
            if (unpacked && !rerunnable) await rm(stagedPath, { force: true });
        }
    },

    /**
     * Unpacks zips that are already in the drive: contents saved in the zip's own folder, then the zip is removed.
     * A zip that cannot be read, or that held nothing, stays where it is.
     */
    async unzipStored(
        userId: string,
        zips: FileRecord[],
        onProgress?: (done: number) => void,
        key?: string,
    ): Promise<{ extracted: number; failed: number }> {
        let extracted = 0;
        let failed = 0;
        let done = 0;
        for (const zip of zips) {
            try {
                const path = await blobStore.ensureLocal(zip.blobSha256);
                const result = await unpack(
                    userId,
                    path,
                    join(config.storage.dir, 'tmp'),
                    zip.categoryId,
                    undefined,
                    0,
                    { used: 0, cap: config.zip.maxTotalBytes },
                    key === undefined ? undefined : `${key}/${zip.id}`,
                );
                if (result.extracted === 0) failed += 1;
                else {
                    extracted += result.extracted;
                    await fileService.remove(userId, zip.id);
                }
            } catch (error) {
                logger.warn({ err: error, fileId: zip.id }, 'a zip could not be unpacked');
                failed += 1;
            }
            done += 1;
            onProgress?.(done);
        }
        return { extracted, failed };
    },

    list(userId: string, filter: FileListFilter): Promise<FileView[]> {
        return fileRepository.list(userId, filter);
    },

    async get(userId: string, id: string): Promise<FileView> {
        const file = await fileRepository.findById(userId, id);
        if (!file) throw new NotFoundError('File not found.');
        return file;
    },

    /** Files a file by hand under a category (or back to unsorted with null). */
    async move(userId: string, id: string, categoryId: string | null): Promise<FileView> {
        if (categoryId !== null && !(await categoryRepository.findById(userId, categoryId)))
            throw new NotFoundError('Category not found.');
        if (!(await fileRepository.setCategory(userId, id, categoryId)))
            throw new NotFoundError('File not found.');
        return this.get(userId, id);
    },

    /**
     * Files many files under one category at once (or back to unsorted with null), for a selection dragged onto a
     * folder. Only the account's own files are touched; an id that is not theirs is simply not counted.
     *
     * @returns How many files moved.
     */
    async moveMany(userId: string, ids: string[], categoryId: string | null): Promise<number> {
        if (categoryId !== null && !(await categoryRepository.findById(userId, categoryId)))
            throw new NotFoundError('Category not found.');
        return fileRepository.setCategoryMany(userId, [...new Set(ids)], categoryId);
    },

    /**
     * Puts copies of files into another folder. They count towards the storage limit like any file, though the bytes
     * are stored once, so a full disk does not stop a copy.
     */
    async copyMany(userId: string, ids: string[], categoryId: string | null): Promise<number> {
        if (categoryId !== null && !(await categoryRepository.findById(userId, categoryId)))
            throw new NotFoundError('Category not found.');
        const unique = [...new Set(ids)];
        await storageService.assertQuota(userId, await fileRepository.sizeOf(userId, unique));
        return (await fileRepository.copyMany(userId, unique, categoryId)).length;
    },

    async rename(userId: string, id: string, name: string): Promise<FileView> {
        if (!(await fileRepository.rename(userId, id, cleanFileName(name))))
            throw new NotFoundError('File not found.');
        return this.get(userId, id);
    },

    /** Deletes the metadata row and, once nothing else references the content, the blob itself. */
    async remove(userId: string, id: string): Promise<void> {
        const sha256 = await getPool().transaction(async (tx) => {
            const hash = await fileRepository.remove(userId, id, tx);
            if (!hash) throw new NotFoundError('File not found.');
            return (await fileRepository.blobReferences(hash, tx)) === 0 ? hash : null;
        });
        if (sha256) {
            await getPool().query('DELETE FROM blobs WHERE sha256 = $1', [sha256]);
            await blobStore.remove(sha256);
        }
    },

    /**
     * Deletes several files at once. An id that is already gone (or is someone else's) is skipped rather than
     * failing the batch: a selection made a minute ago may be partly stale.
     */
    async removeMany(userId: string, ids: string[]): Promise<number> {
        const { deleted, orphans } = await getPool().transaction(async (tx) => {
            const hashes = await fileRepository.removeMany(userId, ids, tx);
            const unused: string[] = [];
            for (const hash of new Set(hashes))
                if ((await fileRepository.blobReferences(hash, tx)) === 0) unused.push(hash);
            return { deleted: hashes.length, orphans: unused };
        });
        // A few at a time: with remote storage each removal is a round trip, one after another took minutes.
        for (let i = 0; i < orphans.length; i += 16)
            await Promise.all(
                orphans.slice(i, i + 16).map(async (sha256) => {
                    await getPool().query('DELETE FROM blobs WHERE sha256 = $1', [sha256]);
                    await blobStore.remove(sha256);
                }),
            );
        return deleted;
    },

    search(userId: string, query: string, limit: number, category?: string): Promise<FileView[]> {
        return fileRepository.search(userId, query, limit, category);
    },
};
