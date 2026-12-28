import type { Request } from 'express';

import { asyncHandler, NotFoundError } from '../lib/errors.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';
import type { DuplicateMode } from '../services/duplicate-service.ts';
import { duplicateService } from '../services/duplicate-service.ts';

const uid = (req: Request): string => (req.user as { sub: string }).sub;

export const list = asyncHandler(async (req, res) => {
    const { mode, across } = req.query as unknown as { mode: DuplicateMode; across: boolean };
    res.json({
        groups: await duplicateService.groups(uid(req), mode, across),
        progress: await duplicateService.progress(uid(req)),
    });
});

export const resolve = asyncHandler(async (req, res) => {
    const { keepId, removeIds } = req.body as { keepId: string; removeIds: string[] };
    res.json({ removed: await duplicateService.remove(uid(req), keepId, removeIds) });
});

export const clean = asyncHandler(async (req, res) => {
    const { mode, across } = req.body as { mode: DuplicateMode; across: boolean };
    res.json(await duplicateService.startClean(uid(req), mode, across));
});

export const cleanStatus = asyncHandler(async (req, res) => {
    res.json(await duplicateService.cleanStatus(uid(req)));
});

export const ratingPreview = asyncHandler(async (req, res) => {
    res.json(await duplicateService.ratingPreview(uid(req)));
});

export const ratingFix = asyncHandler(async (req, res) => {
    res.json(await duplicateService.ratingFix(uid(req)));
});

/** "Re-sort this folder": the files go back to the sorter, which decides again. */
export const resort = asyncHandler(async (req, res) => {
    const { categoryId } = req.body as { categoryId: string };
    if (!(await categoryRepository.findById(uid(req), categoryId)))
        throw new NotFoundError('Category not found.');
    res.json({ queued: await fileRepository.requeueCategory(uid(req), categoryId) });
});

/** Everything back to Unsorted, queued for the sorter; the folders themselves stay. */
export const unsortAll = asyncHandler(async (req, res) => {
    res.json({ queued: await fileRepository.unsortAll(uid(req)) });
});
