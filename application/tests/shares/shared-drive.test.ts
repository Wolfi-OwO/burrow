import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { api, base, closeServer, png, registerOwner, resetDatabase, upload } from '../common.ts';

type Right = 'add' | 'organise' | 'delete';

interface World {
    owner: string;
    guest: { token: string; id: string };
    stranger: string;
    shared: string;
    below: string;
    other: string;
    inside: string;
    outside: string;
    shareId: string;
    token: string;
}

/** An owner with a shared folder "Trips" (with one folder below it), a private folder, and a file in each. */
async function world(rights: Partial<Record<Right, boolean>>): Promise<World> {
    const { token: owner } = await registerOwner();
    const guest = await registerOwner('guest');
    const stranger = (await registerOwner('stranger')).token;
    const folder = async (name: string, parentId: string | null = null): Promise<string> =>
        (await api('POST', '/api/categories', { token: owner, body: { name, parentId } })).json
            .id as string;
    const shared = await folder('Trips');
    const below = await folder('Italy', shared);
    const other = await folder('Private');
    const filed = async (name: string, seed: number, categoryId: string): Promise<string> => {
        const id = (await upload(owner, name, await png(seed))).json.file.id as string;
        await api('PATCH', `/api/files/${id}`, { token: owner, body: { categoryId } });
        return id;
    };
    const inside = await filed('in.png', 1, shared);
    const outside = await filed('secret.png', 2, other);
    const made = await api('POST', '/api/shares', {
        token: owner,
        body: {
            categoryId: shared,
            access: 'users',
            userIds: [guest.id],
            rights: { [guest.id]: { add: false, organise: false, delete: false, ...rights } },
        },
    });
    assert.equal(made.status, 201);
    const { id: shareId, token } = made.json.share as { id: string; token: string };
    return { owner, guest, stranger, shared, below, other, inside, outside, shareId, token };
}

async function send(w: World, token: string | null, name = 'new.png'): Promise<number> {
    const form = new FormData();
    form.append('file', await png(9), name);
    const reply = await fetch(`${base}/api/s/${w.token}/drive/files`, {
        method: 'POST',
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: form,
    });
    return reply.status;
}

interface Call {
    name: string;
    needs: Right[];
    run: (w: World, token: string) => Promise<number>;
}

const call =
    (method: string, path: (w: World) => string, body?: (w: World) => unknown) =>
    async (w: World, token: string): Promise<number> =>
        (
            await api(method, `/api/s/${w.token}/drive${path(w)}`, {
                token,
                ...(body ? { body: body(w) } : {}),
            })
        ).status;

/** Every endpoint that changes something, with what it needs. A new one belongs in this list. */
const WRITES: Call[] = [
    { name: 'add a file', needs: ['add'], run: (w, token) => send(w, token) },
    {
        name: 'make a folder',
        needs: ['organise'],
        run: call(
            'POST',
            () => '/folders',
            () => ({ name: 'Rome' }),
        ),
    },
    {
        name: 'rename a folder',
        needs: ['organise'],
        run: call(
            'PATCH',
            (w) => `/folders/${w.below}`,
            () => ({ name: 'Roma' }),
        ),
    },
    {
        name: 'move a folder',
        needs: ['organise'],
        run: call(
            'POST',
            (w) => `/folders/${w.below}/move`,
            (w) => ({ parentId: w.shared }),
        ),
    },
    {
        name: 'remove a folder',
        needs: ['delete'],
        run: call('DELETE', (w) => `/folders/${w.below}`),
    },
    {
        name: 'rename a file',
        needs: ['organise'],
        run: call(
            'PATCH',
            (w) => `/files/${w.inside}`,
            () => ({ name: 'beach.png' }),
        ),
    },
    {
        name: 'move files',
        needs: ['organise'],
        run: call(
            'POST',
            () => '/files/move',
            (w) => ({ ids: [w.inside], categoryId: w.below }),
        ),
    },
    {
        name: 'copy files',
        needs: ['add', 'organise'],
        run: call(
            'POST',
            () => '/files/copy',
            (w) => ({ ids: [w.inside], categoryId: w.below }),
        ),
    },
    {
        name: 'delete files',
        needs: ['delete'],
        run: call(
            'POST',
            () => '/files/delete',
            (w) => ({ ids: [w.inside] }),
        ),
    },
];

const ALL: Right[] = ['add', 'organise', 'delete'];
const only = (rights: Right[]): Partial<Record<Right, boolean>> =>
    Object.fromEntries(rights.map((right) => [right, true]));

/** What the owner's drive holds, to see that a refused request changed nothing. */
const snapshot = async (w: World): Promise<string> => {
    const files = (await api('GET', '/api/files', { token: w.owner })).json.files as {
        id: string;
        name: string;
        categoryId: string | null;
    }[];
    const folders = (await api('GET', '/api/categories', { token: w.owner })).json.categories as {
        name: string;
        path: string;
    }[];
    return JSON.stringify([
        files.map((f) => [f.id, f.name, f.categoryId]).sort(),
        folders.map((f) => [f.name, f.path]).sort(),
    ]);
};

describe('a shared drive with rights', () => {
    beforeEach(resetDatabase);
    after(closeServer);

    for (const write of WRITES) {
        it(`${write.name}: allowed with ${write.needs.join(' and ')}`, async () => {
            const w = await world(only(write.needs));
            const status = await write.run(w, w.guest.token);
            assert.ok(status >= 200 && status < 300, String(status));
        });

        it(`${write.name}: refused without ${write.needs.join(' or ')}`, async () => {
            for (const missing of write.needs) {
                await resetDatabase();
                const w = await world(only(ALL.filter((right) => right !== missing)));
                const before = await snapshot(w);
                assert.equal(await write.run(w, w.guest.token), 403);
                assert.equal(await snapshot(w), before);
            }
        });

        it(`${write.name}: refused to a stranger and after revoking`, async () => {
            const w = await world(only(ALL));
            const before = await snapshot(w);
            assert.equal(await write.run(w, w.stranger), 403);
            await api('PATCH', `/api/shares/${w.shareId}`, {
                token: w.owner,
                body: { revoked: true },
            });
            assert.equal(await write.run(w, w.guest.token), 404);
            assert.equal(await snapshot(w), before);
        });
    }

    it('reaches nothing outside the shared folder, with every right', async () => {
        const w = await world(only(ALL));
        const attempts: Call['run'][] = [
            call(
                'PATCH',
                (x) => `/files/${x.outside}`,
                () => ({ name: 'mine.png' }),
            ),
            call(
                'PATCH',
                (x) => `/files/${x.inside}`,
                (x) => ({ categoryId: x.other }),
            ),
            call(
                'PATCH',
                (x) => `/files/${x.inside}`,
                () => ({ categoryId: null }),
            ),
            call(
                'POST',
                () => '/files/move',
                (x) => ({
                    ids: [x.inside, x.outside],
                    categoryId: x.below,
                }),
            ),
            call(
                'POST',
                () => '/files/move',
                (x) => ({ ids: [x.inside], categoryId: x.other }),
            ),
            call(
                'POST',
                () => '/files/copy',
                (x) => ({ ids: [x.outside], categoryId: x.shared }),
            ),
            call(
                'POST',
                () => '/files/delete',
                (x) => ({ ids: [x.outside] }),
            ),
            call(
                'POST',
                () => '/folders',
                (x) => ({ name: 'Sneaky', parentId: x.other }),
            ),
            call(
                'PATCH',
                (x) => `/folders/${x.other}`,
                () => ({ name: 'Mine' }),
            ),
            call(
                'POST',
                (x) => `/folders/${x.other}/move`,
                (x) => ({ parentId: x.shared }),
            ),
            call(
                'POST',
                (x) => `/folders/${x.below}/move`,
                (x) => ({ parentId: x.other }),
            ),
            call('DELETE', (x) => `/folders/${x.other}`),
            call('GET', (x) => `/files?folder=${x.other}`),
        ];
        const before = await snapshot(w);
        for (const attempt of attempts) assert.equal(await attempt(w, w.guest.token), 404);
        assert.equal(await snapshot(w), before);
    });

    it('does not let the shared folder itself be renamed, moved or removed', async () => {
        const w = await world(only(ALL));
        for (const attempt of [
            call(
                'PATCH',
                (x) => `/folders/${x.shared}`,
                () => ({ name: 'Mine' }),
            ),
            call(
                'POST',
                (x) => `/folders/${x.shared}/move`,
                (x) => ({ parentId: x.below }),
            ),
            call('DELETE', (x) => `/folders/${x.shared}`),
        ])
            assert.equal(await attempt(w, w.guest.token), 403);
    });

    it('shows the folders and files of the share, naming nothing above or beside it', async () => {
        const w = await world({});
        const get = (path: string): ReturnType<typeof api> =>
            api('GET', `/api/s/${w.token}/drive${path}`, { token: w.guest.token });
        const overview = (await get('')).json as {
            rights: Record<Right, boolean>;
            folders: { name: string }[];
        };
        assert.deepEqual(overview.rights, { add: false, organise: false, delete: false });
        assert.deepEqual(overview.folders.map((f) => f.name).sort(), ['Italy', 'Trips']);
        const files = (await get('/files')).json.files as {
            name: string;
            categoryPath: string[];
        }[];
        assert.deepEqual(
            files.map((f) => [f.name, f.categoryPath]),
            [['in.png', ['Trips']]],
        );
    });

    it('asks a signed-out visitor to sign in, and never writes for an open link', async () => {
        const w = await world(only(ALL));
        assert.equal(await send(w, null), 401);
        await api('PATCH', `/api/shares/${w.shareId}`, {
            token: w.owner,
            body: { access: 'link' },
        });
        assert.equal(await send(w, w.stranger), 403);
        assert.equal(await send(w, w.guest.token), 403);
    });

    it('takes a right away from the next request on, and keeps the others on a new name list', async () => {
        const w = await world(only(['add']));
        assert.equal(await send(w, w.guest.token), 201);
        await api('PATCH', `/api/shares/${w.shareId}`, {
            token: w.owner,
            body: { userIds: [w.guest.id] },
        });
        assert.equal(await send(w, w.guest.token, 'second.png'), 201);
        await api('PATCH', `/api/shares/${w.shareId}`, {
            token: w.owner,
            body: { rights: { [w.guest.id]: { add: false, organise: false, delete: false } } },
        });
        assert.equal(await send(w, w.guest.token, 'third.png'), 403);
    });

    it('tells the owner who changed what', async () => {
        const w = await world(only(ALL));
        await send(w, w.guest.token, 'ferry.png');
        await call(
            'POST',
            () => '/files/delete',
            (x) => ({ ids: [x.inside] }),
        )(w, w.guest.token);
        const list = (await api('GET', '/api/shares/activity', { token: w.owner })).json
            .activity as { action: string; subject: string }[];
        assert.deepEqual(
            list.map((a) => `${a.action} ${a.subject}`),
            ['deleted in.png', 'added ferry.png'],
        );
        const theirs = await api('GET', '/api/shares/activity', { token: w.guest.token });
        assert.deepEqual(theirs.json.activity, []);
    });

    describe('through an open link', () => {
        const open = async (
            link: { add: boolean; organise: boolean; uploadLimit?: number },
            hours: number | null = 24,
        ): Promise<World & { status: number }> => {
            const w = await world({});
            const made = await api('PATCH', `/api/shares/${w.shareId}`, {
                token: w.owner,
                body: { access: 'link', expiresInHours: hours, link },
            });
            return { ...w, status: made.status };
        };
        const anyone = (method: string, w: World, path: string, body?: unknown) =>
            api(method, `/api/s/${w.token}/drive${path}`, body ? { body } : {});

        it('needs an end date before it can let anyone change something', async () => {
            const w = await open({ add: true, organise: false }, null);
            assert.equal(w.status, 400);
            assert.equal(await send(w, null), 401);
        });

        it('lets a signed-out visitor add and rename, and records them', async () => {
            const w = await open({ add: true, organise: true });
            assert.equal(await send(w, null), 201);
            const renamed = await anyone('PATCH', w, `/files/${w.inside}`, { name: 'sea.png' });
            assert.equal(renamed.status, 204);
            const list = (await api('GET', '/api/shares/activity', { token: w.owner })).json
                .activity as { actor: string }[];
            assert.deepEqual([...new Set(list.map((a) => a.actor))], ['Someone with the link']);
        });

        it('never deletes and never copies', async () => {
            const w = await open({ add: true, organise: true });
            const before = await snapshot(w);
            for (const [method, path, body] of [
                ['POST', '/files/delete', { ids: [w.inside] }],
                ['DELETE', `/folders/${w.below}`, undefined],
                ['POST', '/files/copy', { ids: [w.inside], categoryId: w.below }],
            ] as const)
                assert.equal((await anyone(method, w, path, body)).status, 403);
            assert.equal(await snapshot(w), before);
        });

        it('does nothing that was not ticked', async () => {
            const w = await open({ add: false, organise: false });
            assert.equal(await send(w, null), 403);
            const renamed = await anyone('PATCH', w, `/files/${w.inside}`, { name: 'x.png' });
            assert.equal(renamed.status, 403);
        });

        it('stops at the upload allowance of the link', async () => {
            const one = (await png(9)).size;
            const w = await open({ add: true, organise: false, uploadLimit: one + 10 });
            assert.equal(await send(w, null, 'first.png'), 201);
            assert.equal(await send(w, null, 'second.png'), 507);
        });
    });
});
