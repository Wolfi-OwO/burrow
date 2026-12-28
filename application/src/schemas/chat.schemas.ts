import { z } from 'zod';

export const chatSendSchema = z.object({ message: z.string().trim().min(1).max(1500) }).strict();

export const chatActionSchema = z
    .object({
        decision: z.enum(['confirm', 'decline']),
        /** delete_matching only: the pictures still ticked. */
        ids: z.array(z.uuid()).max(1000).optional(),
    })
    .strict();
