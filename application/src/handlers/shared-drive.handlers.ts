import { rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

import type { Request, Response } from 'express';

import { config } from '../config/index.ts';
import { asyncHandler, BadRequestError } from '../lib/errors.ts';
import type { SharedScope } from '../services/share-access.ts';
import { sharedScope } from '../services/share-access.ts';
import { sharedDriveService } from '../services/shared-drive-service.ts';
import { folderOf } from './file.handlers.ts';

const actor = (req: Request): string | null =>
    (req.user as { sub: string } | undefined)?.sub ?? null;
const id = (req: Request): string => req.params.id as string;

/** Every handler starts from the share: who the owner is comes from the token, never from the request body. */
const inDrive = (handle: (scope: SharedScope, req: Request, res: Response) => Promise<void>) =>
    asyncHandler(async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        await handle(await sharedScope(req.params.token as string, actor(req)), req, res);
    });

export const overview = inDrive(async (scope, _req, res) => {
    res.json(await sharedDriveService.overview(scope));
});

export const files = inDrive(async (scope, req, res) => {
    const offset = Math.max(0, Number(req.query.offset) || 0);
    res.json(await sharedDriveService.files(scope, folderOf(req.query.folder), offset));
});

export const createFolder = inDrive(async (scope, req, res) => {
    const { name, parentId } = req.body as { name: string; parentId: string | null };
    res.status(201).json(await sharedDriveService.createFolder(scope, parentId, name));
});

export const renameFolder = inDrive(async (scope, req, res) => {
    const { name } = req.body as { name?: string };
    if (name === undefined) throw new BadRequestError('Nothing to change.');
    await sharedDriveService.renameFolder(scope, id(req), name);
    res.status(204).end();
});

export const moveFolder = inDrive(async (scope, req, res) => {
    const { parentId } = req.body as { parentId: string | null };
    await sharedDriveService.moveFolder(scope, id(req), parentId);
    res.status(204).end();
});

export const removeFolder = inDrive(async (scope, req, res) => {
    await sharedDriveService.removeFolder(scope, id(req));
    res.status(204).end();
});

export const patchFile = inDrive(async (scope, req, res) => {
    await sharedDriveService.patchFile(
        scope,
        id(req),
        req.body as { name?: string; categoryId?: string | null },
    );
    res.status(204).end();
});

export const move = inDrive(async (scope, req, res) => {
    const { ids, categoryId } = req.body as { ids: string[]; categoryId: string | null };
    res.json({ moved: await sharedDriveService.move(scope, ids, categoryId) });
});

export const copy = inDrive(async (scope, req, res) => {
    const { ids, categoryId } = req.body as { ids: string[]; categoryId: string | null };
    res.json({ copied: await sharedDriveService.copy(scope, ids, categoryId) });
});

export const remove = inDrive(async (scope, req, res) => {
    const { ids } = req.body as { ids: string[] };
    res.json({ deleted: await sharedDriveService.remove(scope, ids) });
});

/** The route has checked the right and the room before a byte was stored. */
export const upload = inDrive(async (scope, req, res) => {
    const staged = req.file;
    if (!staged) throw new BadRequestError('Send the file as the "file" field.');
    try {
        res.status(201).json(
            await sharedDriveService.upload(
                scope,
                {
                    path: staged.path,
                    size: staged.size,
                    name: staged.originalname,
                    mime: staged.mimetype,
                },
                folderOf((req.body as { folderId?: string } | undefined)?.folderId),
            ),
        );
    } finally {
        // Gone already when it was stored; left behind when the folder was not allowed.
        const safe = resolve(staged.path);
        if (safe.startsWith(resolve(config.storage.dir) + sep)) await rm(safe, { force: true });
    }
});
