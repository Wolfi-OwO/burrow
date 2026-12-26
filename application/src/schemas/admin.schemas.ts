import { z } from 'zod';

const GIB = 1024 ** 3;

/**
 * `quotaGb`: a number sets the account's own storage limit, `null` goes back to the server default, 0 = no limit.
 * Gigabytes in the API because that is what the admin types; the column stays in bytes.
 */
export const adminUserPatchSchema = z
    .object({
        role: z.enum(['user', 'admin']).optional(),
        quotaGb: z.number().min(0).max(100_000).nullable().optional(),
        disabled: z.boolean().optional(),
    })
    .strict()
    .refine(
        (v) => v.role !== undefined || v.quotaGb !== undefined || v.disabled !== undefined,
        'Nothing to change.',
    );

export const quotaBytesOf = (gb: number | null): number | null =>
    gb === null ? null : Math.round(gb * GIB);
