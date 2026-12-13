import type { Request } from 'express';

import { asyncHandler } from '../lib/errors.ts';
import { fileRepository } from '../repository/file.repository.ts';
import type { RuleInput } from '../lib/category-rules.ts';
import { categoryRuleService } from '../services/category-rule-service.ts';
import type { Granularity } from '../services/category-rule-service.ts';
import { categoryService } from '../services/category-service.ts';

const uid = (req: Request): string => (req.user as { sub: string }).sub;
const id = (req: Request): string => req.params.id as string;

export const tree = asyncHandler(async (req, res) => {
    res.json({ categories: await categoryService.tree(uid(req)) });
});

export const create = asyncHandler(async (req, res) => {
    const { name, parentId, publicPreview } = req.body as {
        name: string;
        parentId: string | null;
        publicPreview: boolean;
    };
    res.status(201).json(await categoryService.create(uid(req), parentId, name, publicPreview));
});

export const patch = asyncHandler(async (req, res) => {
    const { name, publicPreview } = req.body as { name?: string; publicPreview?: boolean };
    if (publicPreview !== undefined)
        await categoryService.setPublicPreview(uid(req), id(req), publicPreview);
    if (name !== undefined) await categoryService.rename(uid(req), id(req), name);
    res.json({ categories: await categoryService.tree(uid(req)) });
});

export const move = asyncHandler(async (req, res) => {
    const { parentId } = req.body as { parentId: string | null };
    await categoryService.move(uid(req), id(req), parentId);
    res.json({ categories: await categoryService.tree(uid(req)) });
});

export const remove = asyncHandler(async (req, res) => {
    const { onNonEmpty } = req.query as unknown as { onNonEmpty: 'block' | 'moveUp' | 'subtree' };
    if (onNonEmpty === 'subtree') {
        res.json(await categoryService.removeTree(uid(req), [id(req)]));
        return;
    }
    await categoryService.remove(uid(req), id(req), onNonEmpty);
    res.status(204).end();
});

/** Several folders at once, each with everything below it. */
export const removeMany = asyncHandler(async (req, res) => {
    const { ids } = req.body as { ids: string[] };
    res.json(await categoryService.removeTree(uid(req), ids));
});

/** Teaches the sorter from the pictures already in this folder. */
export const teach = asyncHandler(async (req, res) => {
    await categoryService.assertOwned(uid(req), id(req));
    res.json({ taught: await fileRepository.teachFromFolder(uid(req), id(req)) });
});

export const getRule = asyncHandler(async (req, res) => {
    res.json(await categoryRuleService.get(uid(req), id(req)));
});

export const putRule = asyncHandler(async (req, res) => {
    res.json({ rule: await categoryRuleService.save(uid(req), id(req), req.body as RuleInput) });
});

export const deleteRule = asyncHandler(async (req, res) => {
    await categoryRuleService.remove(uid(req), id(req));
    res.status(204).end();
});

export const analyse = asyncHandler(async (req, res) => {
    res.json({ proposal: await categoryRuleService.analyse(uid(req), id(req)) });
});

/** The folder's files by date, with the counts for the date line. */
export const timeline = asyncHandler(async (req, res) => {
    const q = req.query as unknown as {
        granularity: Granularity;
        subtree: boolean;
        limit: number;
        offset: number;
    };
    res.json(
        await categoryRuleService.timeline(
            uid(req),
            id(req),
            q.granularity,
            q.subtree,
            q.limit,
            q.offset,
        ),
    );
});

export const similar = asyncHandler(async (req, res) => {
    const { limit } = req.query as unknown as { limit: number };
    res.json({ candidates: await categoryRuleService.similar(uid(req), id(req), limit) });
});

export const acceptSimilar = asyncHandler(async (req, res) => {
    const { ids } = req.body as { ids: string[] };
    res.json({ filed: await categoryRuleService.acceptSimilar(uid(req), id(req), ids) });
});
