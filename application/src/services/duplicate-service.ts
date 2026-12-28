import { tryLock } from '../lib/cluster.ts';
import { config } from '../config/index.ts';
import { publish } from '../lib/events.ts';
import { logger } from '../lib/logger.ts';
import type { FileView } from '../models/file.model.ts';
import { blobStore } from '../lib/blob-store.ts';
import { contentKey, keyKind } from '../lib/content-key.ts';
import { blobRepository } from '../repository/blob.repository.ts';
import { getPool } from '../database/connection.ts';
import { duplicateRepository } from '../repository/duplicate.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { fileService } from './file-service.ts';
import sharp from 'sharp';

export type DuplicateMode = 'exact' | 'similar';

export interface DuplicateGroup {
    /** Stable for the group's members, so the page can key on it. */
    id: string;
    /** The copy to keep: sorted first, then the biggest (best quality), then the oldest. */
    keepId: string;
    files: FileView[];
}

/** Connected groups of ids from pairs (a copy of a copy of a copy is one group, not three). */
function group(pairs: [string, string][]): string[][] {
    const parent = new Map<string, string>();
    const find = (x: string): string => {
        let root = x;
        while (parent.get(root) !== root && parent.has(root)) root = parent.get(root) as string;
        parent.set(x, root);
        return root;
    };
    for (const [a, b] of pairs) {
        if (!parent.has(a)) parent.set(a, a);
        if (!parent.has(b)) parent.set(b, b);
        parent.set(find(a), find(b));
    }
    const groups = new Map<string, string[]>();
    for (const id of parent.keys()) groups.set(find(id), [...(groups.get(find(id)) ?? []), id]);
    return [...groups.values()].filter((g) => g.length > 1);
}

/** The one to keep: already filed beats unfiled, bigger beats smaller, older beats newer. */
function pickKeeper(files: FileView[]): string {
    const ranked = [...files].sort(
        (a, b) =>
            Number(b.categoryId !== null) - Number(a.categoryId !== null) ||
            b.size - a.size ||
            a.createdAt.getTime() - b.createdAt.getTime(),
    );
    return (ranked[0] as FileView).id;
}

/** Tells the accounts that own the files just compared that their comparison moved on. */
/**
 * Splits copies by the folder they are in. An unsorted copy was not put anywhere on purpose, so it counts as a copy
 * of the filed one (of the folder with the most, if there are several).
 */
function byFolder(files: FileView[]): FileView[][] {
    const loose = files.filter((f) => f.categoryId === null);
    const byId = new Map<string, FileView[]>();
    for (const file of files) {
        if (file.categoryId === null) continue;
        byId.set(file.categoryId, [...(byId.get(file.categoryId) ?? []), file]);
    }
    const folders = [...byId.values()].sort((a, b) => b.length - a.length);
    if (folders[0]) folders[0].push(...loose);
    else folders.push(loose);
    return folders;
}

function announceChecked(owners: string[]): void {
    for (const userId of owners) publish(userId, { type: 'duplicates.checked', data: {} });
}

const PERSIST_EVERY = 10;
const EVENT_EVERY_MS = 250;

export interface CleanStatus {
    running: boolean;
    mode: DuplicateMode | null;
    total: number;
    done: number;
    removed: number;
}

/**
 * Removes everything `groups` finds, copy by copy, writing the progress down and telling open pages as it goes. Safe to
 * start again after a restart: the groups are looked at again, so what is already gone is not counted twice.
 */
async function runClean(
    userId: string,
    mode: DuplicateMode,
    total: number,
    across = false,
): Promise<void> {
    // One cleanup loop per account across all replicas: a database lock instead of a set in this process.
    const unlock = await tryLock(`duplicates:clean:${userId}`);
    if (!unlock) return;
    try {
        const before = await duplicateRepository.cleanRun(userId);
        const todo = (await duplicateService.groups(userId, mode, across)).flatMap((g) =>
            g.files.filter((f) => f.id !== g.keepId).map((f) => f.id),
        );
        // A resumed run has already removed part of the total; what is left to do is the rest.
        let done = Math.max(0, total - todo.length);
        let removed = before?.removed ?? 0;
        let lastEvent = 0;
        const say = (finished: boolean): void => {
            publish(userId, {
                type: 'duplicates.progress',
                data: { done, total, removed, mode, finished },
            });
            lastEvent = Date.now();
        };
        say(false);
        for (const id of todo) {
            try {
                await fileService.remove(userId, id);
                removed += 1;
            } catch {
                // Already gone or not theirs: nothing to remove.
            }
            done += 1;
            if (done % PERSIST_EVERY === 0)
                await duplicateRepository.progressClean(userId, done, removed);
            if (Date.now() - lastEvent >= EVENT_EVERY_MS) say(false);
        }
        await duplicateRepository.progressClean(userId, total, removed);
        await duplicateRepository.endClean(userId);
        done = total;
        say(true);
    } catch (error) {
        logger.error({ err: error, userId }, 'removing duplicates failed');
        await duplicateRepository.endClean(userId).catch(() => undefined);
        publish(userId, {
            type: 'duplicates.progress',
            data: { done: 0, total, removed: 0, mode, finished: true, failed: true },
        });
    } finally {
        await unlock();
    }
}

/** Side of the grey grid two pictures are reduced to before they are compared. */
const GRID = 32;
/**
 * Mean difference per cell (0 to 255) up to which two reduced pictures count as the same picture. Measured: a
 * resized or re-compressed copy scores 0.2 or less, a different digit in the same big type 6 to 8, a black square
 * against a digit 32. 3 keeps every real copy and rejects all of those.
 */
export const SAME_SIGHT_MAX_DIFF = 3;

/**
 * The picture reduced to a grey grid, once on black and once on white. A transparent PNG with black digits turns
 * into one all-black square when it is only flattened onto black, so every such picture looked like every other;
 * on white the digits show, and the pair has to agree on both backgrounds.
 */
async function grid(sha256: string): Promise<Buffer> {
    const path = await blobStore.ensureLocal(sha256);
    const onto = (background: string) =>
        sharp(path, { failOn: 'none' })
            .rotate()
            .resize(GRID, GRID, { fit: 'fill' })
            .flatten({ background })
            .greyscale()
            .raw()
            .toBuffer();
    return Buffer.concat(await Promise.all([onto('#000'), onto('#fff')]));
}

/** True when two pictures look the same at 32x32: the embedding found them alike, this keeps only real copies. */
export async function samePicture(shaA: string, shaB: string): Promise<boolean> {
    try {
        const [a, b] = await Promise.all([grid(shaA), grid(shaB)]);
        let sum = 0;
        for (let i = 0; i < a.length; i++) sum += Math.abs((a[i] as number) - (b[i] as number));
        return sum / a.length <= SAME_SIGHT_MAX_DIFF;
    } catch {
        // A blob that cannot be read or decoded is never offered for deletion on the embedding's word alone.
        return false;
    }
}

export const duplicateService = {
    /**
     * One background step of the "same picture, other size" search: compares the next few files that were never
     * compared and stores what they are nearly identical to. The page only reads the stored pairs.
     *
     * @returns How many files were compared (0 when nothing is waiting or another process holds the lock).
     */
    async checkBatch(limit = config.duplicateBatch): Promise<number> {
        return getPool()
            .transaction(async (tx) => {
                if (!(await duplicateRepository.tryLock(tx))) return 0;
                const ids = await duplicateRepository.pending(limit, tx);
                if (ids.length === 0) return 0;
                await duplicateRepository.compare(
                    ids,
                    config.duplicateMaxDistance,
                    samePicture,
                    tx,
                );
                return { count: ids.length, owners: await duplicateRepository.ownersOf(ids, tx) };
            })
            .then((result) => {
                // Open pages show how far the comparison is: tell them the moment a batch is stored.
                if (typeof result === 'number') return result;
                announceChecked(result.owners);
                return result.count;
            });
    },

    /**
     * One background step of the content-key backfill: files stored before the key existed get theirs, so copies under
     * other names with other bytes are found among old files too. Pictures and other kinds with no content reading are
     * only marked, nothing is read for them.
     *
     * @returns How many blobs were looked at.
     */
    async keyBatch(limit = 20): Promise<number> {
        const todo = await blobRepository.withoutContentKey(limit);
        for (const blob of todo) {
            let key: string | null = null;
            if (keyKind(blob.name, blob.mime) !== null) {
                key = await blobStore
                    .ensureLocal(blob.sha256)
                    .then((path) => contentKey(path, blob.name, blob.mime))
                    .catch(() => null);
            }
            await blobRepository.setContentKey(blob.sha256, key);
        }
        return todo.length;
    },

    /** Works through everything waiting, batch after batch (after a sort run produced many new embeddings). */
    async checkAll(): Promise<number> {
        let total = 0;
        for (;;) {
            const n = await duplicateService.checkBatch();
            if (n === 0) return total;
            total += n;
        }
    },

    /** How far the comparison is for this user. */
    progress(userId: string): Promise<{ checked: number; pending: number }> {
        return duplicateRepository.progress(userId);
    },

    /**
     * Copies count only within one folder: the same picture filed in two categories is there on purpose, so it is
     * neither listed nor removed. `across` compares the whole drive, for someone who asks for it.
     */
    async groups(userId: string, mode: DuplicateMode, across = false): Promise<DuplicateGroup[]> {
        const idGroups =
            mode === 'exact'
                ? await fileRepository.exactDuplicateIds(userId)
                : group(await duplicateRepository.pairs(userId, config.duplicateMaxDistance));
        const files = await fileRepository.byIds(userId, idGroups.flat());
        const byId = new Map(files.map((f) => [f.id, f]));
        return idGroups
            .flatMap((ids) => {
                const members = ids
                    .map((id) => byId.get(id))
                    .filter((f): f is FileView => f !== undefined);
                return across ? [members] : byFolder(members);
            })
            .filter((members) => members.length > 1)
            .map((members) => ({
                id: members.map((f) => f.id).sort()[0] as string,
                keepId: pickKeeper(members),
                files: members,
            }))
            .sort((a, b) => b.files.length - a.files.length);
    },

    /** Deletes the chosen copies; a file the user does not own is skipped, and the keeper is never touched. */
    async remove(userId: string, keepId: string, removeIds: string[]): Promise<number> {
        let removed = 0;
        for (const id of removeIds) {
            if (id === keepId) continue;
            try {
                await fileService.remove(userId, id);
                removed += 1;
            } catch {
                // Already gone or not theirs: nothing to remove.
            }
        }
        return removed;
    },

    /**
     * "Remove all duplicates": in every group keep the best copy and delete the rest, in the background. The run is
     * written down, so it shows the same progress when the page is closed and opened again.
     */
    async startClean(
        userId: string,
        mode: DuplicateMode,
        across = false,
    ): Promise<CleanStatus & { started: boolean; reason?: string }> {
        const current = await duplicateService.cleanStatus(userId);
        if (current.running) return { ...current, started: false, reason: 'Already removing.' };
        const total = (await duplicateService.groups(userId, mode, across)).reduce(
            (sum, g) => sum + g.files.filter((f) => f.id !== g.keepId).length,
            0,
        );
        if (total === 0) return { ...current, started: false, reason: 'No duplicates to remove.' };
        await duplicateRepository.beginClean(userId, mode, total);
        void runClean(userId, mode, total, across);
        return { running: true, mode, total, done: 0, removed: 0, started: true };
    },

    /** The account's latest cleanup: going, or finished with what it removed. */
    async cleanStatus(userId: string): Promise<CleanStatus> {
        const run = await duplicateRepository.cleanRun(userId);
        return run
            ? {
                  running: run.active,
                  mode: run.mode,
                  total: run.total,
                  done: run.done,
                  removed: run.removed,
              }
            : { running: false, mode: null, total: 0, done: 0, removed: 0 };
    },

    /** After a restart: carries on with the cleanups that were going. */
    async resumeInterrupted(): Promise<number> {
        const runs = await duplicateRepository.activeCleans();
        for (const run of runs) void runClean(run.userId, run.mode, run.total);
        return runs.length;
    },

    /** How many files the rating check would move. */
    async ratingPreview(userId: string): Promise<{ toExplicit: number; toSafe: number }> {
        const found = await fileRepository.ratingMisfiles(userId);
        return {
            toExplicit: found.filter((m) => m.toExplicit).length,
            toSafe: found.filter((m) => !m.toExplicit).length,
        };
    },

    /** Moves every file whose NSFW score contradicts its SFW / NSFW category into the sibling that fits. */
    async ratingFix(userId: string): Promise<{ toExplicit: number; toSafe: number }> {
        const found = await fileRepository.ratingMisfiles(userId);
        // The rating check moves files on its own: that is not the person choosing, so it teaches the sorter nothing.
        for (const m of found)
            await fileRepository.setCategory(userId, m.id, m.toCategoryId, undefined, {
                teach: false,
            });
        return {
            toExplicit: found.filter((m) => m.toExplicit).length,
            toSafe: found.filter((m) => !m.toExplicit).length,
        };
    },
};
