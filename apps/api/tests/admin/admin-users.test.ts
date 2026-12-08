import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { config } from '../../src/config/index.ts';
import { getPool } from '../../src/database/connection.ts';
import { api, closeServer, registerOwner, resetDatabase } from '../helpers.ts';

after(closeServer);
beforeEach(resetDatabase);

const GIB = 1024 ** 3;

/** Registers an account; `admin` flips the stored role (the token still says user, the server must not care). */
async function account(
    name: string,
    admin = false,
): Promise<Awaited<ReturnType<typeof registerOwner>>> {
    const user = await registerOwner(name);
    if (admin) await getPool().query(`UPDATE users SET role = 'admin' WHERE id = $1`, [user.id]);
    return user;
}

describe('admin user management', () => {
    it('keeps ordinary accounts out, and judges the role by the database, not the token', async () => {
        const plain = await account('plain');
        assert.equal((await api('GET', '/api/admin/users', { token: plain.token })).status, 403);
        assert.equal((await api('GET', '/api/admin/users')).status, 401);
        const boss = await account('boss', true);
        const list = await api('GET', '/api/admin/users', { token: boss.token });
        assert.equal(list.status, 200);
        assert.equal(list.json.users.length, 2);
        // Demoted in the database: the same token stops working for admin routes at once.
        await getPool().query(`UPDATE users SET role = 'user' WHERE id = $1`, [boss.id]);
        assert.equal((await api('GET', '/api/admin/users', { token: boss.token })).status, 403);
    });

    it('gives ordinary accounts 5 GB in total and admins no limit', async () => {
        const plain = await account('plain');
        const boss = await account('boss', true);
        const rows = (await api('GET', '/api/admin/users', { token: boss.token })).json.users as {
            username: string;
            effectiveQuotaBytes: number | null;
        }[];
        assert.equal(rows.find((r) => r.username === 'plain')?.effectiveQuotaBytes, 5 * GIB);
        assert.equal(rows.find((r) => r.username === 'boss')?.effectiveQuotaBytes, null);
        assert.equal(config.quota.userBytes, 5 * GIB);
        const start = (token: string, size: number): ReturnType<typeof api> =>
            api('POST', '/api/uploads', { token, body: { name: 'big.bin', size } });
        assert.notEqual((await start(plain.token, 6 * GIB)).status, 201, 'over 5 GB is refused');
        assert.equal((await start(boss.token, 15 * GIB)).status, 201, 'an admin may send 15 GB');
    });

    it('sets a quota for one account and back to the default', async () => {
        const plain = await account('plain');
        const boss = await account('boss', true);
        const set = await api('PATCH', `/api/admin/users/${plain.id}`, {
            token: boss.token,
            body: { quotaGb: 50 },
        });
        assert.equal(set.json.effectiveQuotaBytes, 50 * GIB);
        const back = await api('PATCH', `/api/admin/users/${plain.id}`, {
            token: boss.token,
            body: { quotaGb: null },
        });
        assert.equal(back.json.effectiveQuotaBytes, 5 * GIB);
        const bad = await api('PATCH', `/api/admin/users/${plain.id}`, {
            token: boss.token,
            body: { quotaGb: -1 },
        });
        assert.equal(bad.status, 400);
    });

    it('promotes an account and ends its sessions so the new role is in the next token', async () => {
        const plain = await account('plain');
        const boss = await account('boss', true);
        await api('PATCH', `/api/admin/users/${plain.id}`, {
            token: boss.token,
            body: { role: 'admin' },
        });
        assert.equal((await api('GET', '/api/me', { token: plain.token })).status, 401);
        const again = await api('POST', '/api/auth/login', {
            body: { username: 'plain', password: 'correct horse battery' },
        });
        assert.equal(again.status, 200);
        assert.equal(
            (await api('GET', '/api/admin/users', { token: again.json.accessToken })).status,
            200,
        );
    });

    it('disables an account: live sessions end and sign-in is refused, until it is enabled again', async () => {
        const plain = await account('plain');
        const boss = await account('boss', true);
        await api('PATCH', `/api/admin/users/${plain.id}`, {
            token: boss.token,
            body: { disabled: true },
        });
        assert.equal((await api('GET', '/api/me', { token: plain.token })).status, 401);
        const login = (): ReturnType<typeof api> =>
            api('POST', '/api/auth/login', {
                body: { username: 'plain', password: 'correct horse battery' },
            });
        assert.equal((await login()).status, 403);
        await api('PATCH', `/api/admin/users/${plain.id}`, {
            token: boss.token,
            body: { disabled: false },
        });
        assert.equal((await login()).status, 200);
    });

    it('never locks the last admin out, nor lets an admin remove themselves', async () => {
        const boss = await account('boss', true);
        for (const body of [{ role: 'user' }, { disabled: true }]) {
            const r = await api('PATCH', `/api/admin/users/${boss.id}`, {
                token: boss.token,
                body,
            });
            assert.equal(r.status, 400, 'own account');
        }
        assert.equal(
            (await api('DELETE', `/api/admin/users/${boss.id}`, { token: boss.token })).status,
            400,
        );
        const second = await account('second', true);
        // Two admins: the second may demote the first, but then the second is the last one.
        assert.equal(
            (
                await api('PATCH', `/api/admin/users/${boss.id}`, {
                    token: second.token,
                    body: { role: 'user' },
                })
            ).status,
            200,
        );
        assert.equal(
            (
                await api('PATCH', `/api/admin/users/${second.id}`, {
                    token: second.token,
                    body: { role: 'user' },
                })
            ).status,
            400,
        );
    });

    it('deletes an account with its files, and answers 404 for a stranger id', async () => {
        const plain = await account('plain');
        const boss = await account('boss', true);
        const gone = await api('DELETE', `/api/admin/users/${plain.id}`, { token: boss.token });
        assert.equal(gone.status, 204);
        const { rows } = await getPool().query('SELECT 1 FROM users WHERE id = $1', [plain.id]);
        assert.equal(rows.length, 0);
        const missing = await api('DELETE', `/api/admin/users/${plain.id}`, { token: boss.token });
        assert.equal(missing.status, 404);
    });
});
