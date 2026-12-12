import { z } from 'zod';
import { FILE_TYPES } from '../lib/file-types.ts';

const name = z.string().trim().min(1).max(120);

export const categoryCreateSchema = z
    .object({
        name,
        parentId: z.number().int().positive().nullable().default(null),
        publicPreview: z.boolean().default(false),
    })
    .strict();
export const categoryPatchSchema = z
    .object({ name: name.optional(), publicPreview: z.boolean().optional() })
    .strict()
    .refine((v) => v.name !== undefined || v.publicPreview !== undefined, 'Nothing to change.');
export const categoryMoveSchema = z
    .object({ parentId: z.number().int().positive().nullable() })
    .strict();
export const categoryDeleteQuerySchema = z.object({
    // subtree: the folder and every folder below it go; the files are lifted up and never deleted.
    onNonEmpty: z.enum(['block', 'moveUp', 'subtree']).default('block'),
});
export const categoryDeleteManySchema = z
    .object({ ids: z.array(z.number().int().positive()).min(1).max(500) })
    .strict();

const words = (max: number, each = 80): z.ZodArray<z.ZodString> =>
    z.array(z.string().trim().min(1).max(each)).max(max);
export const categoryRuleSchema = z
    .object({
        // A rule read from the API carries its folder's id; a client that sends the whole thing back must not be refused.
        categoryId: z.number().int().optional(),
        extensions: words(40, 16).default([]),
        kinds: z.array(z.enum(FILE_TYPES)).max(10).default([]),
        strict: z.boolean().default(true),
        nameContains: words(40).default([]),
        description: z.string().trim().max(500).default(''),
        lookFor: words(20, 120).default([]),
        avoid: words(20, 120).default([]),
        minConfidence: z.number().min(0.05).max(0.99).nullable().default(null),
        catchAll: z.boolean().default(false),
    })
    .strict();
export const categoryTimelineQuerySchema = z.object({
    granularity: z.enum(['day', 'month', 'year']).default('month'),
    subtree: z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    limit: z.coerce.number().int().min(1).max(200).default(120),
    offset: z.coerce.number().int().min(0).default(0),
});
export const categorySimilarQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(40),
});
export const categorySimilarAcceptSchema = z
    .object({ ids: z.array(z.uuid()).min(1).max(500) })
    .strict();
