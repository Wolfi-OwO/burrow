import { randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync } from 'node:fs';
import {
    copyFile,
    mkdir,
    open,
    readdir,
    readFile,
    rename,
    rm,
    stat,
    utimes,
    writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { Readable } from 'node:stream';

import { config } from '../config/index.ts';
import { getPool } from '../database/connection.ts';
import { blobStore } from './blob-store.ts';
import { BadRequestError, NotFoundError, ForbiddenError } from './errors.ts';

/**
 * Big files arrive in pieces. The file is pre-allocated once and every piece is written at its own offset, in any
 * order and several at a time, so there is no reassembly step: when the last piece lands the file is already whole.
 * A dropped connection costs one piece, and the page can ask which pieces arrived and carry on.
 */
const root = join(config.storage.dir, 'tmp', 'uploads');
mkdirSync(root, { recursive: true });

const STALE_MS = 24 * 3_600_000;

interface Meta {
    userId: string;
    name: string;
    mime: string;
    size: number;
    chunkBytes: number;
    chunks: number;
    categoryId: string | null;
    /** What the page sends to recognise the same file again (size and last-modified time); older sessions have none. */
    fingerprint?: string;
    /** Set once "complete" has read the whole file: where to find it again if it was moved before a crash. */
    sha256?: string;
}

/** What starting an upload answers: the pieces that are already here are listed, so the page sends only the rest. */
export interface UploadSession {
    id: string;
    chunkBytes: number;
    chunks: number;
    received: number[];
}

/** Every session id is a uuid. */
const SESSION_ID = /^[0-9a-f-]{36}$/;

export const isUploadId = (id: string): boolean => SESSION_ID.test(id);

const exists = (path: string): Promise<boolean> =>
    stat(path).then(
        () => true,
        () => false,
    );

/**
 * The folder of one session, found by looking for it in the uploads folder. The path is built from the name on disk,
 * never from the id in the request, so nothing a client sends can reach outside the folder.
 */
async function dirOf(id: string): Promise<string> {
    const found = (await readdir(root)).find((entry) => entry === id && SESSION_ID.test(entry));
    if (found === undefined) throw new NotFoundError('Upload not found.');
    return join(root, found);
}

const readMeta = async (dir: string): Promise<Meta> =>
    JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as Meta;

/** The session with this id if it is this account's: its folder and what it was announced as. */
async function sessionOf(userId: string, id: string): Promise<{ dir: string; meta: Meta }> {
    const dir = await dirOf(id);
    let meta: Meta;
    try {
        meta = await readMeta(dir);
    } catch {
        throw new NotFoundError('Upload not found.');
    }
    if (meta.userId !== userId) throw new ForbiddenError('That upload is not yours.');
    return { dir, meta };
}

/** The pieces of one session that have fully arrived (each has a marker file written after its last byte). */
async function receivedIn(dir: string): Promise<number[]> {
    return (await readdir(dir))
        .map((f) => /^chunk-(\d+)\.ok$/.exec(f)?.[1])
        .filter((n): n is string => n !== undefined)
        .map(Number)
        .sort((a, b) => a - b);
}

/**
 * The unfinished session of this account for the same file, if there is one: the same name, size, folder and
 * fingerprint. When a crash or a second try left several, the one with the most pieces wins.
 */
async function findResumable(
    userId: string,
    input: { name: string; size: number; categoryId: string | null; fingerprint: string },
): Promise<{ dir: string; session: UploadSession } | null> {
    let best: { dir: string; session: UploadSession } | null = null;
    for (const entry of await readdir(root)) {
        if (!SESSION_ID.test(entry)) continue;
        const dir = join(root, entry);
        let meta: Meta;
        try {
            meta = await readMeta(dir);
        } catch {
            continue;
        }
        if (
            meta.userId !== userId ||
            meta.fingerprint !== input.fingerprint ||
            meta.name !== input.name ||
            meta.size !== input.size ||
            meta.categoryId !== input.categoryId
        )
            continue;
        // One whose bytes are gone for good can never be finished: offering it again would trap the file.
        if (!meta.sha256 && !(await exists(join(dir, 'data')))) continue;
        const received = await receivedIn(dir);
        if (!best || received.length > best.session.received.length)
            best = {
                dir,
                session: { id: entry, chunkBytes: meta.chunkBytes, chunks: meta.chunks, received },
            };
    }
    return best;
}

/**
 * How many bytes this account has announced in unfinished uploads. Starting a new one must count them: each start
 * is checked against what is already stored, so without this a person could open more big uploads than the quota
 * holds and only learn it after sending all of them. The same file again (resumed) is left out, it is already counted.
 */
async function pendingBytes(
    userId: string,
    again?: { name: string; size: number; fingerprint?: string | undefined },
): Promise<number> {
    let total = 0;
    for (const entry of await readdir(root)) {
        if (!SESSION_ID.test(entry)) continue;
        let meta: Meta;
        try {
            meta = await readMeta(join(root, entry));
        } catch {
            continue;
        }
        if (meta.userId !== userId) continue;
        if (
            again?.fingerprint !== undefined &&
            meta.fingerprint === again.fingerprint &&
            meta.name === again.name &&
            meta.size === again.size
        )
            continue;
        total += meta.size;
    }
    const { rows } = await getPool().query(
        `SELECT COALESCE(sum((payload->>'size')::bigint), 0)::float8 AS n FROM background_jobs
         WHERE user_id = $1 AND step = 'store' AND finished_at IS NULL`,
        [userId],
    );
    return total + (rows[0] as { n: number }).n;
}

/**
 * Disk space that unfinished uploads of every account still need. The file of a session is sparse, so a piece that
 * has not arrived takes no room yet and the free space of the disk does not show what has already been promised.
 */
async function promisedBytes(): Promise<number> {
    let total = 0;
    for (const entry of await readdir(root)) {
        if (!SESSION_ID.test(entry)) continue;
        try {
            const { size } = await readMeta(join(root, entry));
            const { blocks } = await stat(join(root, entry, 'data'));
            total += Math.max(0, size - blocks * 512);
        } catch {
            continue; // finished or removed while being read
        }
    }
    return total;
}

export const chunkedUpload = {
    pendingBytes,
    promisedBytes,
    async start(
        userId: string,
        input: {
            name: string;
            mime: string;
            size: number;
            categoryId: string | null;
            fingerprint?: string;
        },
        maxBytes: number = config.maxFileBytes,
    ): Promise<UploadSession> {
        if (maxBytes > 0 && input.size > maxBytes)
            throw new BadRequestError('The file is larger than the upload limit.');
        if (input.fingerprint) {
            const again = await findResumable(userId, { ...input, fingerprint: input.fingerprint });
            if (again) {
                // Resuming counts as activity, so the hourly sweep does not remove it half way.
                const now = new Date();
                await utimes(again.dir, now, now);
                return again.session;
            }
        }
        const id = randomUUID();
        const dir = join(root, id);
        const chunkBytes = config.uploadChunkBytes;
        const chunks = Math.max(1, Math.ceil(input.size / chunkBytes));
        await mkdir(dir, { recursive: true });
        const data = await open(join(dir, 'data'), 'w');
        try {
            await data.truncate(input.size);
        } finally {
            await data.close();
        }
        const meta: Meta = { userId, ...input, chunkBytes, chunks };
        await writeFile(join(dir, 'meta.json'), JSON.stringify(meta));
        return { id, chunkBytes, chunks, received: [] };
    },

    /** Which pieces have arrived, so an interrupted upload resumes instead of starting over. */
    async received(userId: string, id: string): Promise<{ chunks: number; received: number[] }> {
        const { dir, meta } = await sessionOf(userId, id);
        return { chunks: meta.chunks, received: await receivedIn(dir) };
    },

    /** Streams one piece to its place in the file. The length must be exactly what that piece should hold. */
    async write(userId: string, id: string, index: number, body: Readable): Promise<void> {
        const { dir, meta } = await sessionOf(userId, id);
        if (!Number.isInteger(index) || index < 0 || index >= meta.chunks)
            throw new BadRequestError('No such piece.');
        const start = index * meta.chunkBytes;
        const expected = Math.min(meta.chunkBytes, meta.size - start);
        let seen = 0;
        const guard = new Transform({
            transform(chunk: Buffer, _encoding, done) {
                seen += chunk.length;
                done(
                    seen > expected
                        ? new BadRequestError('The piece is larger than expected.')
                        : null,
                    chunk,
                );
            },
        });
        await pipeline(body, guard, createWriteStream(join(dir, 'data'), { flags: 'r+', start }));
        if (seen !== expected) throw new BadRequestError('The piece is shorter than expected.');
        await writeFile(join(dir, `chunk-${String(index)}.ok`), '');
    },

    /** Checks that every piece arrived and hands over the finished file; the caller owns (and removes) it. */
    async finish(
        userId: string,
        id: string,
    ): Promise<{
        path: string;
        size: number;
        name: string;
        mime: string;
        categoryId: string | null;
    }> {
        const { dir, meta } = await sessionOf(userId, id);
        const received = await receivedIn(dir);
        if (received.length !== meta.chunks)
            throw new BadRequestError(
                `${String(meta.chunks - received.length)} pieces are still missing.`,
            );
        const path = join(dir, 'data');
        if (!(await exists(path))) {
            // Storing moves the file away. A replica that died right after left it in the store: bring it back.
            const stored = meta.sha256
                ? await blobStore.ensureLocal(meta.sha256).catch(() => null)
                : null;
            if (!stored) {
                await rm(dir, { recursive: true, force: true });
                throw new NotFoundError('This upload was lost on the server. Send the file again.');
            }
            await copyFile(stored, `${path}.part`);
            await rename(`${path}.part`, path);
        }
        const { size } = await stat(path);
        if (size !== meta.size)
            throw new BadRequestError('The file is not the size it was announced with.');
        return { path, size, name: meta.name, mime: meta.mime, categoryId: meta.categoryId };
    },

    /** Notes the content's hash before the file is moved into the store. */
    async remember(userId: string, id: string, sha256: string): Promise<void> {
        const { dir, meta } = await sessionOf(userId, id);
        await writeFile(join(dir, 'meta.tmp'), JSON.stringify({ ...meta, sha256 }));
        await rename(join(dir, 'meta.tmp'), join(dir, 'meta.json'));
    },

    async discard(id: string): Promise<void> {
        const dir = await dirOf(id).catch(() => null);
        if (dir) await rm(dir, { recursive: true, force: true });
    },

    /** Drops uploads nobody finished (closed tab, lost connection), so they cannot fill the disk. */
    async sweep(): Promise<void> {
        for (const folder of [root, join(config.storage.dir, 'tmp', 'jobs')]) {
            for (const entry of await readdir(folder).catch(() => [])) {
                if (!SESSION_ID.test(entry)) continue;
                const dir = join(folder, entry);
                // A job still in the queue needs its file, however long the line is.
                if (folder !== root && (await isOpen(entry))) continue;
                const info = await stat(dir).catch(() => null);
                if (info && Date.now() - info.mtimeMs > STALE_MS)
                    await rm(dir, { recursive: true, force: true });
            }
        }
    },
};

/** Starts the hourly sweep; returns a function that stops it. */
const isOpen = async (id: string): Promise<boolean> =>
    ((
        await getPool().query(
            'SELECT 1 FROM background_jobs WHERE id = $1 AND finished_at IS NULL',
            [id],
        )
    ).rowCount ?? 0) > 0;

export function startUploadSweep(): () => void {
    void chunkedUpload.sweep();
    const timer = setInterval(() => void chunkedUpload.sweep(), 3_600_000);
    timer.unref();
    return () => clearInterval(timer);
}
