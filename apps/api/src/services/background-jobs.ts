/** The three things that run after their request was answered: an uploaded zip, "unzip" in the drive, a link import. */
import { link, mkdir, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

import { config } from '../config/index.ts';
import { publish } from '../lib/events.ts';
import { enqueue, registerJob, savePayload, type Job } from '../lib/jobs.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { fileService } from './file-service.ts';
import { storageService } from './storage-service.ts';

/** The path, or an error if it leads out of `root`: these names start as ids a caller sent. */
function inside(root: string, path: string): string {
    const full = resolve(path);
    if (!full.startsWith(resolve(root) + sep)) throw new Error('Path is outside its folder.');
    return full;
}

export const jobDir = (id: string): string => {
    const root = join(config.storage.dir, 'tmp', 'jobs');
    return inside(root, join(root, id));
};

interface ZipUpload {
    name: string;
    categoryId: string | null;
    /** Room for the unpacked files, fixed on the first run: a later run must not count its own files against itself. */
    cap?: number;
}

registerJob('unpack-upload', {
    async run(job) {
        const payload = job.payload as unknown as ZipUpload;
        const { name, categoryId } = payload;
        if (payload.cap === undefined) {
            payload.cap = Math.min(
                config.zip.maxTotalBytes,
                await storageService.remaining(job.userId),
            );
            await savePayload(job.id, { ...payload });
        }
        const progress = (seen: number, total: number): void =>
            publish(job.userId, {
                type: 'upload.progress',
                data: { job: job.id, name, seen, total },
            });
        progress(0, 0);
        const archive = await fileService.uploadArchive(
            job.userId,
            join(jobDir(job.id), 'archive.zip'),
            progress,
            categoryId,
            { key: job.id, cap: payload.cap },
        );
        // Nothing came out of it: that is a failure to tell, not "0 files unpacked".
        if (archive.extracted === 0 && archive.skipped > 0)
            throw new Error('nothing in the archive could be unpacked');
        publish(job.userId, {
            type: 'upload.done',
            data: { job: job.id, name, extracted: archive.extracted, skipped: archive.skipped },
        });
        return { extracted: archive.extracted, skipped: archive.skipped };
    },
    async cleanup(job) {
        await rm(jobDir(job.id), { recursive: true, force: true });
    },
    failed(job) {
        publish(job.userId, {
            type: 'upload.failed',
            data: { job: job.id, name: job.payload.name },
        });
    },
});

/**
 * Gives the job its own name for the staged zip (a hard link, no copy), so whoever cleans up after the request cannot
 * remove it from under the unpacking. The staged name stays until the job is written down.
 */
export async function unpackUpload(
    userId: string,
    staged: string,
    input: ZipUpload,
    id: string,
): Promise<void> {
    const source = inside(config.storage.dir, staged);
    await mkdir(jobDir(id), { recursive: true });
    await link(source, join(jobDir(id), 'archive.zip')).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    await enqueue(userId, 'unpack-upload', { ...input }, id);
    await rm(source, { force: true });
}

const zipLabel = (names: string[]): string =>
    names.length === 1 ? (names[0] ?? 'archive') : `${String(names.length)} archives`;

registerJob('unzip-stored', {
    async run(job: Job) {
        const { ids, name, total } = job.payload as {
            ids: string[];
            name: string;
            total: number;
        };
        const report = (seen: number): void =>
            publish(job.userId, {
                type: 'upload.progress',
                data: { job: job.id, name, seen, total },
            });
        // A zip that was already unpacked is gone, so a second run only meets what is left.
        const zips = await fileRepository.zipFiles(job.userId, ids);
        const already = total - zips.length;
        report(already);
        const result = await fileService.unzipStored(
            job.userId,
            zips,
            (seen) => report(already + seen),
            job.id,
        );
        if (result.extracted === 0 && result.failed > 0)
            throw new Error('none of the archives could be unpacked');
        publish(job.userId, {
            type: 'upload.done',
            data: { job: job.id, name, extracted: result.extracted, skipped: result.failed },
        });
        return { extracted: result.extracted, skipped: result.failed };
    },
    failed(job) {
        publish(job.userId, {
            type: 'upload.failed',
            data: { job: job.id, name: job.payload.name },
        });
    },
});

export async function unzipInDrive(
    userId: string,
    zips: { id: string; name: string }[],
    id: string,
): Promise<void> {
    await enqueue(
        userId,
        'unzip-stored',
        {
            ids: zips.map((z) => z.id),
            name: zipLabel(zips.map((z) => z.name)),
            total: zips.length,
        },
        id,
    );
}
