import { ForbiddenError, QuotaExceededError } from '../lib/errors.ts';
import type { FileView } from '../models/file.model.ts';
import type { CategoryNode } from '../models/category.model.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { shareActivityRepository } from '../repository/share-activity.repository.ts';
import { shareRepository } from '../repository/share.repository.ts';
import { categoryService } from './category-service.ts';
import { processStored } from './file-jobs.ts';
import { fileService } from './file-service.ts';
import type { SharedScope } from './share-access.ts';
import { filesWithin, folderBelow, folderWithin, need } from './share-access.ts';

export const DRIVE_PAGE = 200;

export interface DriveFolder {
    id: string;
    name: string;
    parentId: string | null;
    depth: number;
    fileCount: number;
}

const record = (scope: SharedScope, action: string, subject: string): Promise<void> =>
    shareActivityRepository.add({ ...scope, action, subject });

const counted = (n: number): string => `${String(n)} file${n === 1 ? '' : 's'}`;

/** The folders the share reaches. The shared folder is the top: nothing above it is named. */
async function folders(scope: SharedScope): Promise<CategoryNode[]> {
    const all = await categoryService.tree(scope.ownerId);
    if (scope.root === null) return all;
    const root = all.find((c) => c.id === scope.root);
    return root
        ? all.filter((c) => c.path === root.path || c.path.startsWith(`${root.path}.`))
        : [];
}

/** A file as the other person sees it: its folders from the shared one downwards. */
export function withinPath(file: FileView, rootDepth: number): FileView {
    return rootDepth === 0 ? file : { ...file, categoryPath: file.categoryPath.slice(rootDepth) };
}

const rootDepth = (scope: SharedScope, list: CategoryNode[]): number =>
    scope.root === null
        ? 0
        : (list.find((c) => c.id === scope.root)?.path.split('.').length ?? 1) - 1;

async function folderName(scope: SharedScope, id: string): Promise<string> {
    return (await categoryRepository.findById(scope.ownerId, id))?.name ?? 'a folder';
}

async function fileName(scope: SharedScope, id: string): Promise<string> {
    return (await fileRepository.findById(scope.ownerId, id))?.name ?? 'a file';
}

export const sharedDriveService = {
    async overview(scope: SharedScope): Promise<{
        owner: string;
        rights: SharedScope['rights'];
        canCopy: boolean;
        root: string | null;
        folders: DriveFolder[];
    }> {
        return {
            owner: scope.ownerName,
            rights: scope.rights,
            canCopy: scope.rights.add && scope.rights.organise && !scope.viaLink,
            root: scope.root,
            // The shared folder comes first and is depth 0, like a top-level folder of a shared drive.
            folders: (await folders(scope)).map((c, _i, list) => ({
                id: c.id,
                name: c.name,
                parentId: c.id === scope.root ? null : c.parentId,
                depth: scope.root === null ? c.depth : c.depth - (list[0]?.depth ?? c.depth),
                fileCount: c.fileCount,
            })),
        };
    },

    /** The files of one folder of the share; without one, of the top (which for a whole drive means unfiled files). */
    async files(
        scope: SharedScope,
        folderId: string | null,
        offset: number,
    ): Promise<{ files: FileView[]; hasMore: boolean }> {
        const folder = folderId ?? scope.root;
        await folderWithin(scope, folder);
        const found = await fileRepository.list(scope.ownerId, {
            category: folder ?? 'unsorted',
            limit: DRIVE_PAGE + 1,
            offset,
        });
        const depth = rootDepth(scope, await folders(scope));
        return {
            files: found.slice(0, DRIVE_PAGE).map((f) => {
                const file = withinPath(f, depth);
                // A link is open to anyone who has it, so it gets no map point; invited members do.
                return scope.viaLink && scope.actorId !== scope.ownerId
                    ? { ...file, latitude: null, longitude: null, place: null, placeScore: null }
                    : file;
            }),
            hasMore: found.length > DRIVE_PAGE,
        };
    },

    async createFolder(
        scope: SharedScope,
        parentId: string | null,
        name: string,
    ): Promise<{ id: string }> {
        need(scope, 'organise');
        const parent = parentId ?? scope.root;
        await folderWithin(scope, parent);
        const made = await categoryService.create(scope.ownerId, parent, name, false);
        await record(scope, 'made a folder', made.name);
        return { id: made.id };
    },

    async renameFolder(scope: SharedScope, id: string, name: string): Promise<void> {
        need(scope, 'organise');
        await folderBelow(scope, id);
        const before = await folderName(scope, id);
        await categoryService.rename(scope.ownerId, id, name);
        await record(scope, 'renamed a folder', `${before} to ${name}`);
    },

    async moveFolder(scope: SharedScope, id: string, parentId: string | null): Promise<void> {
        need(scope, 'organise');
        await folderBelow(scope, id);
        const parent = parentId ?? scope.root;
        await folderWithin(scope, parent);
        await categoryService.move(scope.ownerId, id, parent);
        await record(scope, 'moved a folder', await folderName(scope, id));
    },

    /** The folder and those below it go; their files are lifted up one level and never deleted. */
    async removeFolder(scope: SharedScope, id: string): Promise<void> {
        need(scope, 'delete');
        await folderBelow(scope, id);
        const name = await folderName(scope, id);
        await categoryService.removeTree(scope.ownerId, [id]);
        await record(scope, 'removed a folder', name);
    },

    async patchFile(
        scope: SharedScope,
        id: string,
        patch: { name?: string; categoryId?: string | null },
    ): Promise<void> {
        need(scope, 'organise');
        await filesWithin(scope, [id]);
        if (patch.categoryId !== undefined) {
            await folderWithin(scope, patch.categoryId);
            await fileService.moveMany(scope.ownerId, [id], patch.categoryId);
            await record(scope, 'moved', await fileName(scope, id));
        }
        if (patch.name !== undefined) {
            const before = await fileName(scope, id);
            const renamed = await fileService.rename(scope.ownerId, id, patch.name);
            if (renamed.name !== before)
                await record(scope, 'renamed', `${before} to ${renamed.name}`);
        }
    },

    async move(scope: SharedScope, ids: string[], categoryId: string | null): Promise<number> {
        need(scope, 'organise');
        await filesWithin(scope, ids);
        await folderWithin(scope, categoryId);
        const moved = await fileService.moveMany(scope.ownerId, ids, categoryId);
        await record(scope, 'moved', counted(moved));
        return moved;
    },

    async copy(scope: SharedScope, ids: string[], categoryId: string | null): Promise<number> {
        need(scope, 'add', 'organise');
        // A copy fills the owner's storage without passing the link's allowance.
        if (scope.viaLink) throw new ForbiddenError('Copying needs a named account.');
        await filesWithin(scope, ids);
        await folderWithin(scope, categoryId);
        const copied = await fileService.copyMany(scope.ownerId, ids, categoryId);
        await record(scope, 'copied', counted(copied));
        return copied;
    },

    async remove(scope: SharedScope, ids: string[]): Promise<number> {
        need(scope, 'delete');
        await filesWithin(scope, ids);
        const what =
            ids.length === 1 ? await fileName(scope, ids[0] as string) : counted(ids.length);
        const deleted = await fileService.removeMany(scope.ownerId, ids);
        await record(scope, 'deleted', what);
        return deleted;
    },

    /** Stored in the owner's drive and counted against their storage. A zip stays a zip. */
    async upload(
        scope: SharedScope,
        staged: { path: string; size: number; name: string; mime: string },
        folderId: string | null,
    ): Promise<{ file: FileView; deduplicated: boolean }> {
        const folder = folderId ?? scope.root;
        await folderWithin(scope, folder);
        if (scope.viaLink && !(await shareRepository.reserveUpload(scope.shareId, staged.size)))
            throw new QuotaExceededError('This link cannot take any more files.');
        let result: Awaited<ReturnType<typeof fileService.upload>>;
        try {
            result = await fileService.upload(
                scope.ownerId,
                staged.path,
                staged.size,
                staged.name,
                staged.mime,
                folder,
                null,
            );
        } catch (error) {
            if (scope.viaLink) await shareRepository.releaseUpload(scope.shareId, staged.size);
            throw error;
        }
        await processStored(scope.ownerId, result.file);
        await record(scope, 'added', result.file.name);
        const depth = rootDepth(scope, await folders(scope));
        const stored = await fileService.get(scope.ownerId, result.file.id);
        // "Already there" answers for the owner's whole drive, so only the owner is told: anyone else could use it to
        // test whether the owner holds a given file.
        const deduplicated = scope.actorId === scope.ownerId && result.deduplicated;
        return { file: withinPath(stored, depth), deduplicated };
    },
};
