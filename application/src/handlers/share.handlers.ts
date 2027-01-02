import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { Request } from 'express';

import { blobStore } from '../lib/blob-store.ts';
import { asyncHandler, NotFoundError } from '../lib/errors.ts';
import { thumbnailPath } from '../lib/thumbnail.ts';
import { shareActivityRepository } from '../repository/share-activity.repository.ts';
import { shareService } from '../services/share-service.ts';

const uid = (req: Request): string => (req.user as { sub: string }).sub;
const viewer = (req: Request): string | null =>
    (req.user as { sub: string } | undefined)?.sub ?? null;

export const create = asyncHandler(async (req, res) => {
    res.status(201).json({
        share: await shareService.create(
            uid(req),
            req.body as Parameters<typeof shareService.create>[1],
        ),
    });
});

export const listMine = asyncHandler(async (req, res) => {
    res.json({ shares: await shareService.listMine(uid(req)) });
});

export const sharedWithMe = asyncHandler(async (req, res) => {
    res.json({ shares: await shareService.listSharedWithMe(uid(req)) });
});

export const update = asyncHandler(async (req, res) => {
    res.json({
        share: await shareService.update(
            uid(req),
            req.params.id as string,
            req.body as Parameters<typeof shareService.update>[2],
        ),
    });
});

/** What others changed in this account's drive, newest first. */
export const activity = asyncHandler(async (req, res) => {
    res.json({ activity: await shareActivityRepository.list(uid(req)) });
});

export const remove = asyncHandler(async (req, res) => {
    await shareService.remove(uid(req), req.params.id as string);
    res.status(204).end();
});

export const searchUsers = asyncHandler(async (req, res) => {
    const { q } = req.query as unknown as { q: string };
    res.json({ users: await shareService.searchUsers(uid(req), q) });
});

/** The public page behind a link: what it points at and the files it covers. */
export const open = asyncHandler(async (req, res) => {
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const folder =
        typeof req.query.folder === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.query.folder)
            ? req.query.folder
            : undefined;
    const { share, files, hasMore, folders, trail } = await shareService.open(
        req.params.token as string,
        viewer(req),
        offset,
        folder,
    );
    res.set('Cache-Control', 'private, no-store');
    // Where a photo was taken is the owner's business: a visitor gets the file, not a ready-made map point.
    const shown =
        viewer(req) === share.ownerId
            ? files
            : files.map((f) => ({
                  ...f,
                  latitude: null,
                  longitude: null,
                  place: null,
                  placeScore: null,
              }));
    res.json({
        share: shareService.view(share, viewer(req)),
        files: shown,
        hasMore,
        folders,
        trail,
    });
});

export const content = asyncHandler(async (req, res) => {
    const file = await shareService.content(
        req.params.token as string,
        viewer(req),
        req.params.fileId as string,
    );
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.type(file.mime).set({
        'Content-Length': String(file.size),
        'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        // Whatever the mime says, the browser must never run an upload as part of this origin.
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
    });
    (await blobStore.open(file.blobSha256)).pipe(res);
});

export const thumbnail = asyncHandler(async (req, res) => {
    const file = await shareService.content(
        req.params.token as string,
        viewer(req),
        req.params.fileId as string,
    );
    const path = await thumbnailPath(file.blobSha256);
    if (!path) throw new NotFoundError('No thumbnail for this file.');
    const { size } = await stat(path);
    res.type('image/webp').set({
        'Content-Length': String(size),
        'Cache-Control': 'private, no-store',
    });
    res.sendFile(resolve(path));
});

/** The picture a chat app shows under a pasted link. */
export const preview = asyncHandler(async (req, res) => {
    const found = await shareService.preview(req.params.token as string);
    const path = found?.picture ? await thumbnailPath(found.picture.blobSha256) : null;
    if (!path) throw new NotFoundError('No preview for this link.');
    const { size } = await stat(path);
    res.type('image/webp').set({
        'Content-Length': String(size),
        // Short, so revoking a link also takes the picture away soon.
        'Cache-Control': 'public, max-age=300',
        'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    res.sendFile(resolve(path));
});
