import { Router } from 'express';
import type { RequestHandler } from 'express';

import * as drive from '../handlers/shared-drive.handlers.ts';
import { asyncHandler } from '../lib/errors.ts';
import { requireAuth } from '../middlewares/auth.ts';
import { uploadRateLimiter } from '../middlewares/rate-limit.ts';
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
import { need, sharedScope } from '../services/share-access.ts';

/** Refuses before the upload is received, and measures the room of the owner, whose storage it will use. */
const mayUpload: RequestHandler = asyncHandler(async (req, res, next) => {
    const scope = await sharedScope(req.params.token as string, (req.user as { sub: string }).sub);
    need(scope, 'add');
    res.locals.ownerId = scope.ownerId;
    next();
});

/**
 * Everything a share can do, and nothing else: an endpoint that is not listed here does not accept a share. Passwords,
 * sharing, the assistant and the account stay with the owner.
 */
export const sharedDriveRouter = Router();
const at = '/s/:token/drive';

sharedDriveRouter.get(at, requireAuth, drive.overview);
sharedDriveRouter.get(`${at}/files`, requireAuth, drive.files);
sharedDriveRouter.post(
    `${at}/files`,
    requireAuth,
    uploadRateLimiter,
    mayUpload,
    ...uploadFileFor((_req, res) => res.locals.ownerId as string),
    drive.upload,
);
sharedDriveRouter.post(
    `${at}/files/move`,
    requireAuth,
    validateBody(fileMoveManySchema),
    drive.move,
);
sharedDriveRouter.post(
    `${at}/files/copy`,
    requireAuth,
    validateBody(fileMoveManySchema),
    drive.copy,
);
sharedDriveRouter.post(
    `${at}/files/delete`,
    requireAuth,
    validateBody(fileDeleteManySchema),
    drive.remove,
);
sharedDriveRouter.patch(
    `${at}/files/:id`,
    requireAuth,
    validateIdParam(),
    validateBody(filePatchSchema),
    drive.patchFile,
);
sharedDriveRouter.post(
    `${at}/folders`,
    requireAuth,
    validateBody(categoryCreateSchema),
    drive.createFolder,
);
sharedDriveRouter.patch(
    `${at}/folders/:id`,
    requireAuth,
    validateIdParam(),
    validateBody(categoryPatchSchema),
    drive.renameFolder,
);
sharedDriveRouter.post(
    `${at}/folders/:id/move`,
    requireAuth,
    validateIdParam(),
    validateBody(categoryMoveSchema),
    drive.moveFolder,
);
sharedDriveRouter.delete(`${at}/folders/:id`, requireAuth, validateIdParam(), drive.removeFolder);
