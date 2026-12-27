/**
 * What happens to an upload after its request was answered, one step at a time: store it, make the preview, tag and
 * sort it, check the rating. A file that was stored within its request joins at the preview.
 */
import { copyFile, link, mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { config } from '../config/index.ts';
import { publish } from '../lib/events.ts';
import { blobStore } from '../lib/blob-store.ts';
import {
    enqueue,
    PermanentError,
    registerJob,
    savePayload,
    type Job,
    type Lane,
} from '../lib/jobs.ts';
import { thumbnailPath } from '../lib/thumbnail.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { classificationService } from './classification-service.ts';
import { duplicateService } from './duplicate-service.ts';
import { fileService } from './file-service.ts';
import { inside, jobDir } from './job-files.ts';

export interface StagedFile {
    name: string;
    mime: string;
    size: number;
    categoryId: string | null;
    sha256?: string;
    fileId?: string;
}

const exists = (path: string): Promise<boolean> =>
    stat(path).then(
        () => true,
        () => false,
    );

/** Stores the staged upload as a file whose id is the job's, so a second run finds what the first one made. */
async function store(job: Job, data: StagedFile): Promise<boolean> {
    if (await fileRepository.findById(job.userId, job.id)) return false;
    const staged = join(jobDir(job.id), 'file');
    if (!(await exists(staged))) {
        // Storing moves the file into the blob folder first; a run that failed after that finds it there.
        const kept = data.sha256
            ? await blobStore.ensureLocal(data.sha256).catch(() => null)
            : null;
        if (!kept)
            throw new PermanentError('This upload was lost on the server. Send the file again.');
        await mkdir(dirname(staged), { recursive: true });
        await copyFile(kept, `${staged}.part`);
        await rename(`${staged}.part`, staged);
    }
    const result = await fileService.upload(
        job.userId,
        staged,
        data.size,
        data.name,
        data.mime,
        data.categoryId,
        null,
        {
            id: job.id,
            keepOnError: true,
            onHashed: async (sha256) => {
                data.sha256 = sha256;
                await savePayload(job.id, { ...data });
                // The small preview first, from the file still at hand: it is there when the card appears, while the
                // original is still on its way to the bucket.
                if (data.mime.startsWith('image/')) await thumbnailPath(sha256, staged);
            },
        },
    );
    return result.deduplicated;
}

/** A very big picture takes its time: it waits in its own lane instead of in front of everyone else's. */
const processingLane = (file: { size: number }): Lane =>
    file.size > config.vision.maxBytes ? 'large' : 'process';

async function run(job: Job): Promise<Record<string, unknown>> {
    const data = job.payload as unknown as StagedFile;
    const fileId = data.fileId ?? job.id;
    if (job.step === 'store') {
        const duplicate = await store(job, data);
        await savePayload(job.id, { ...data, fileId: job.id, duplicate });
        return { next: 'preview', lane: processingLane(data) };
    }
    const file = await fileRepository.findById(job.userId, fileId);
    // Deleted while it waited: nothing left to do.
    if (!file) return {};
    switch (job.step) {
        case 'preview':
            if (file.mime.startsWith('image/')) await thumbnailPath(file.blobSha256);
            return { next: 'sort' };
        case 'sort':
            // Only what nobody has filed or looked at yet: a folder the person chose stays.
            if (config.vision.url && file.status === 'unsorted' && !file.classifiedAt) {
                if (!(await classificationService.classify(file)))
                    throw new Error('The file could not be tagged.');
                publish(job.userId, { type: 'sorting.done', data: { decided: 1 } });
            }
            return { next: 'rating' };
        default:
            await duplicateService.ratingFix(job.userId);
            return { fileId, duplicate: job.payload.duplicate === true };
    }
}

/** Uploads a person is waiting for; they are listed for them by name. */
registerJob('file', {
    lane: 'files',
    run,
    failed() {
        // The job's status and message are what the page shows.
    },
    async cleanup(job) {
        await rm(jobDir(job.id), { recursive: true, force: true });
    },
});

/**
 * Takes over a finished chunked upload: the job gets its own name for the staged file (a hard link, no copy), and only
 * then is the caller's removed.
 */
export async function storeUpload(
    userId: string,
    id: string,
    stagedPath: string,
    data: StagedFile,
): Promise<void> {
    const source = inside(config.storage.dir, stagedPath);
    await mkdir(jobDir(id), { recursive: true });
    await link(source, join(jobDir(id), 'file')).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    await enqueue(userId, 'file', { ...data }, { id, step: 'store', name: data.name, priority: 0 });
}

/**
 * Queues preview, tags, sorting and rating for a file that is stored already. A file the person sent themselves is
 * listed for them; one of many from a zip waits behind those.
 */
export async function processStored(
    userId: string,
    file: { id: string; name: string; size: number },
    fromMany = false,
): Promise<void> {
    if (!config.jobs.processUploads) return;
    await enqueue(
        userId,
        'file',
        { fileId: file.id },
        // Under the file's id, so the page that sent it can follow it.
        {
            id: file.id,
            step: 'preview',
            lane: processingLane(file),
            ...(fromMany ? { priority: 2 } : { name: file.name }),
        },
    );
}
