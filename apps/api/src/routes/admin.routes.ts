import { Router } from 'express';

import * as admin from '../handlers/admin.handlers.ts';
import { requireAdmin, requireAuth } from '../middlewares/auth.ts';
import { validateBody, validateIdParam } from '../middlewares/validate.ts';
import { adminUserPatchSchema } from '../schemas/admin.schemas.ts';

/** User management. Every route re-reads the caller's role from the database, never from the token alone. */
export const adminRouter = Router();
adminRouter.use('/admin', requireAuth, requireAdmin);

adminRouter.get('/admin/users', admin.listUsers);
adminRouter.patch(
    '/admin/users/:id',
    validateIdParam(),
    validateBody(adminUserPatchSchema),
    admin.patchUser,
);
adminRouter.delete('/admin/users/:id', validateIdParam(), admin.removeUser);
