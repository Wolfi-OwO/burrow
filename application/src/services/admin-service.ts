import type { DatabaseRow } from '../database/connection.ts';
import { getPool } from '../database/connection.ts';
import { config } from '../config/index.ts';
import { BadRequestError, ConflictError, NotFoundError } from '../lib/errors.ts';
import { logger } from '../lib/logger.ts';
import { sessionRepository } from '../repository/session.repository.ts';
import { quotaBytesOf } from '../schemas/admin.schemas.ts';
import { accountService } from './account-service.ts';

export interface AdminUserRow {
    id: string;
    username: string;
    displayName: string;
    role: 'user' | 'admin';
    disabled: boolean;
    /** The account's own limit in bytes; null = the default for its role; 0 = no limit. */
    quotaBytes: number | null;
    /** What actually applies, in bytes; null = no limit. */
    effectiveQuotaBytes: number | null;
    usedBytes: number;
    fileCount: number;
    createdAt: string;
}

function toRow(r: DatabaseRow): AdminUserRow {
    const own = r.quota_bytes === null ? null : Number(r.quota_bytes);
    const limit = own ?? (r.role === 'admin' ? 0 : config.quota.userBytes);
    return {
        id: r.id as string,
        username: r.username as string,
        displayName: r.display_name as string,
        role: r.role as 'user' | 'admin',
        disabled: r.disabled_at !== null,
        quotaBytes: own,
        effectiveQuotaBytes: limit === 0 ? null : limit,
        usedBytes: Number(r.used),
        fileCount: Number(r.files),
        createdAt: (r.created_at as Date).toISOString(),
    };
}

const SELECT = `SELECT u.id, u.username, u.display_name, u.role, u.quota_bytes, u.disabled_at, u.created_at,
                       coalesce(sum(f.size), 0)::bigint AS used, count(f.id) AS files
                  FROM users u LEFT JOIN files f ON f.user_id = u.id`;

/** Counts the admins that can still sign in, optionally leaving one account out of the count. */
async function otherActiveAdmins(exceptId: string): Promise<number> {
    const { rows } = await getPool().query(
        `SELECT count(*) AS n FROM users WHERE role = 'admin' AND disabled_at IS NULL AND id <> $1`,
        [exceptId],
    );
    return Number((rows[0] as DatabaseRow).n);
}

export const adminService = {
    async listUsers(): Promise<AdminUserRow[]> {
        const { rows } = await getPool().query(`${SELECT} GROUP BY u.id ORDER BY u.created_at`);
        return rows.map(toRow);
    },

    async getUser(id: string): Promise<AdminUserRow> {
        const { rows } = await getPool().query(`${SELECT} WHERE u.id = $1 GROUP BY u.id`, [id]);
        if (!rows[0]) throw new NotFoundError('User not found.');
        return toRow(rows[0]);
    },

    /**
     * Changes role, storage limit or enabled state. An admin cannot lock themselves out, and the last admin who
     * can sign in cannot be demoted or disabled: nobody would be left to undo it.
     */
    async updateUser(
        actorId: string,
        id: string,
        patch: { role?: 'user' | 'admin'; quotaGb?: number | null; disabled?: boolean },
    ): Promise<AdminUserRow> {
        const before = await adminService.getUser(id);
        const losesAdmin =
            (patch.role === 'user' && before.role === 'admin') ||
            (patch.disabled === true && before.role === 'admin' && !before.disabled);
        if (losesAdmin) {
            if (id === actorId)
                throw new BadRequestError('You cannot demote or disable your own account.');
            if ((await otherActiveAdmins(id)) === 0)
                throw new ConflictError('This is the last active admin.');
        }
        const sets: string[] = [];
        const values: unknown[] = [];
        if (patch.role !== undefined) {
            values.push(patch.role);
            sets.push(`role = $${String(values.length)}`);
        }
        if (patch.quotaGb !== undefined) {
            values.push(quotaBytesOf(patch.quotaGb));
            sets.push(`quota_bytes = $${String(values.length)}`);
        }
        if (patch.disabled !== undefined)
            sets.push(`disabled_at = ${patch.disabled ? 'now()' : 'NULL'}`);
        values.push(id);
        await getPool().query(
            `UPDATE users SET ${sets.join(', ')} WHERE id = $${String(values.length)}`,
            values,
        );
        // The role is inside the access token, so a changed role or a disabled account ends the live sessions:
        // the next sign-in carries the new role.
        if (patch.role !== undefined || patch.disabled === true)
            await sessionRepository.revokeAll(id);
        logger.info({ actor: actorId, target: id, patch }, 'admin changed an account');
        return adminService.getUser(id);
    },

    async deleteUser(actorId: string, id: string): Promise<void> {
        const user = await adminService.getUser(id);
        if (id === actorId)
            throw new BadRequestError('Delete your own account from your profile instead.');
        if (user.role === 'admin' && !user.disabled && (await otherActiveAdmins(id)) === 0)
            throw new ConflictError('This is the last active admin.');
        await accountService.deleteAccountAsAdmin(id);
        logger.info({ actor: actorId, target: id }, 'admin deleted an account');
    },
};
