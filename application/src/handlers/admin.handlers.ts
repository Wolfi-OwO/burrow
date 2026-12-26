import type { Request } from 'express';

import { asyncHandler } from '../lib/errors.ts';
import { adminService } from '../services/admin-service.ts';

const uid = (req: Request): string => (req.user as { sub: string }).sub;

export const listUsers = asyncHandler(async (_req, res) => {
    res.json({ users: await adminService.listUsers() });
});

export const patchUser = asyncHandler(async (req, res) => {
    res.json(
        await adminService.updateUser(
            uid(req),
            req.params.id as string,
            req.body as Parameters<typeof adminService.updateUser>[2],
        ),
    );
});

export const removeUser = asyncHandler(async (req, res) => {
    await adminService.deleteUser(uid(req), req.params.id as string);
    res.status(204).end();
});
