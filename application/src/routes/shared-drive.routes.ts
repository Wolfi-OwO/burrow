import { Router } from 'express';
import type { RequestHandler } from 'express';

import * as drive from '../handlers/shared-drive.handlers.ts';
import { asyncHandler, BadRequestError, QuotaExceededError } from '../lib/errors.ts';
import { optionalAuth } from '../middlewares/auth.ts';
import { linkUploadRateLimiter, uploadRateLimiter } from '../middlewares/rate-limit.ts';
import { uploadFileFor } from '../middlewares/upload.ts';
import { validateBody, validateIdParam } from '../middlewares/validate.ts';
import {
    categoryCreateSchema,
    categoryMoveSchema,
    categoryPatchSchema,
} from '../schemas/category.schemas.ts';
import {
    fileDeleteManySchema,
    fileMoveManySchema,
    filePatchSchema,
} from '../schemas/file.schemas.ts';
import { shareRepository } from '../repository/share.repository.ts';
import { need, sharedScope } from '../services/share-access.ts';

/** Room for the form fields and boundaries around the file in a request body. */
const FORM_OVERHEAD = 64 * 1024;

/** Refuses before the upload is received, and measures the room of the owner, whose storage it will use. */
const mayUpload: RequestHandler = asyncHandler(async (req, res, next) => {
    const user = req.user as { sub: string } | undefined;
    const scope = await sharedScope(req.params.token as string, user?.sub ?? null);
    need(scope, 'add');
    if (scope.viaLink) {
        const length = Number(req.header('content-length'));
        // Without a length nothing bounds what a stranger makes the server write to disk.
        if (!Number.isFinite(length)) throw new BadRequestError('Send the size of the file.');
        if (length > (await shareRepository.roomLeft(scope.shareId)) + FORM_OVERHEAD)
            throw new QuotaExceededError('This link cannot take any more files.');
    }
    res.locals.ownerId = scope.ownerId;
    next();
});

/**
 * Everything a share can do, and nothing else: an endpoint that is not listed here does not accept a share. Passwords,
 * sharing, the assistant and the account stay with the owner.
 */
export const sharedDriveRouter = Router();
const at = '/s/:token/drive';

sharedDriveRouter.get(at, optionalAuth, drive.overview);
sharedDriveRouter.get(`${at}/files`, optionalAuth, drive.files);
sharedDriveRouter.post(
    `${at}/files`,
    optionalAuth,
    uploadRateLimiter,
    linkUploadRateLimiter,
    mayUpload,
    ...uploadFileFor((_req, res) => res.locals.ownerId as string),
    drive.upload,
);
sharedDriveRouter.post(
    `${at}/files/move`,
    optionalAuth,
    validateBody(fileMoveManySchema),
    drive.move,
);
sharedDriveRouter.post(
    `${at}/files/copy`,
    optionalAuth,
    validateBody(fileMoveManySchema),
    drive.copy,
);
sharedDriveRouter.post(
    `${at}/files/delete`,
    optionalAuth,
    validateBody(fileDeleteManySchema),
    drive.remove,
);
sharedDriveRouter.patch(
    `${at}/files/:id`,
    optionalAuth,
    validateIdParam(),
    validateBody(filePatchSchema),
    drive.patchFile,
);
sharedDriveRouter.post(
    `${at}/folders`,
    optionalAuth,
    validateBody(categoryCreateSchema),
    drive.createFolder,
);
sharedDriveRouter.patch(
    `${at}/folders/:id`,
    optionalAuth,
    validateIdParam(),
    validateBody(categoryPatchSchema),
    drive.renameFolder,
);
sharedDriveRouter.post(
    `${at}/folders/:id/move`,
    optionalAuth,
    validateIdParam(),
    validateBody(categoryMoveSchema),
    drive.moveFolder,
);
sharedDriveRouter.delete(`${at}/folders/:id`, optionalAuth, validateIdParam(), drive.removeFolder);
