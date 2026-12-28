import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';

import { config } from '../config/index.ts';
import { storageService } from '../services/storage-service.ts';

const stagingDir = join(config.storage.dir, 'tmp');
mkdirSync(stagingDir, { recursive: true });

/** Multipart overhead (boundaries, field headers) allowed on top of the file cap. */
const MULTIPART_SLACK = 64 * 1024;

function stage(maxBytes: number): RequestHandler {
    return multer({ dest: stagingDir, limits: { fileSize: maxBytes, files: 1, fields: 5 } }).single(
        'file',
    );
}

/**
 * FR-017: rejects an over-size upload from its Content-Length header before a single byte is read or
 * stored; multer's own limit then stops a client that lies about the length.
 */
function rejectOversize(maxBytes: number): RequestHandler {
    return function check(req: Request, res: Response, next: NextFunction): void {
        const length = Number(req.header('content-length'));
        if (Number.isFinite(length) && length > maxBytes + MULTIPART_SLACK) {
            res.status(413).json({
                error: 'PayloadTooLargeError',
                message: 'The file is larger than the upload limit.',
                statusCode: 413,
            });
            return;
        }
        next();
    };
}

/** Refuses an upload that would not fit the account or the disk, from its Content-Length, before anything is read. */
/** Asks for room in the drive the file will land in, before the file is received. */
const requireRoom =
    (ownerOf: (req: Request, res: Response) => string | undefined): RequestHandler =>
    (req, res, next) => {
        const userId = ownerOf(req, res);
        if (!userId) {
            next();
            return;
        }
        storageService
            .assertRoom(userId, Number(req.header('content-length')))
            .then(() => next(), next);
    };

export const uploadFileFor = (
    ownerOf: (req: Request, res: Response) => string | undefined,
): RequestHandler[] => [
    rejectOversize(config.maxUploadBytes),
    requireRoom(ownerOf),
    stage(config.maxUploadBytes),
];

export const uploadFile: RequestHandler[] = uploadFileFor(
    (req) => (req.user as { sub: string } | undefined)?.sub,
);

export const uploadAvatar: RequestHandler[] = [
    rejectOversize(config.maxAvatarBytes),
    stage(config.maxAvatarBytes),
];
