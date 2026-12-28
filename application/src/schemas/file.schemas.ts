import { z } from 'zod';

import { FILE_TYPES } from '../lib/file-types.ts';

export const fileListQuerySchema = z.object({
    category: z.union([z.literal('unsorted'), z.uuid()]).optional(),
    status: z.enum(['unsorted', 'sorted', 'review']).optional(),
    type: z.enum(FILE_TYPES).optional(),
    name: z.string().trim().min(1).max(200).optional(),
    subtree: z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    limit: z.coerce.number().int().min(1).max(200).default(60),
    offset: z.coerce.number().int().min(0).default(0),
});
export const fileMoveManySchema = z
    .object({
        ids: z.array(z.uuid()).min(1).max(1000),
        categoryId: z.uuid().nullable(),
    })
    .strict();
export const fileDeleteManySchema = z.object({ ids: z.array(z.uuid()).min(1).max(1000) }).strict();
export const filePatchSchema = z
    .object({
        name: z.string().trim().min(1).max(255).optional(),
        categoryId: z.uuid().nullable().optional(),
    })
    .strict()
    .refine((v) => v.name !== undefined || v.categoryId !== undefined, 'Nothing to change.');
export const searchQuerySchema = z.object({
    q: z.string().trim().min(1).max(200),
    /** Only look in this folder and the folders below it. */
    category: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const reviewResolveSchema = z
    .object({
        action: z.enum(['accept', 'move', 'leave']),
        categoryId: z.uuid().optional(),
    })
    .strict()
    .refine(
        (v) => v.action !== 'move' || v.categoryId !== undefined,
        'categoryId is required to move.',
    );

export const unzipSchema = z.object({ ids: z.array(z.uuid()).max(500).optional() }).strict();
