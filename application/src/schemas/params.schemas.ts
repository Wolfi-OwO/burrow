import { z } from 'zod';

/** A `:id` route parameter that must be a UUID. */
export const idParamSchema = z.object({ id: z.uuid() });
