import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { api, base, closeServer, png, registerOwner, resetDatabase, upload } from '../common.ts';

/** The owner, one stranger account, a category with one file inside, and a file left unfiled. */
async function setup(): Promise<{
    owner: string;
    guest: { token: string; id: string };
    categoryId: string;
    inside: string;
    outside: string;
}> {
    const { token: owner } = await registerOwner();
    const guest = await registerOwner('guest');
    const categoryId = (
        await api('POST', '/api/categories', {
            token: owner,
            body: { name: 'Trips', parentId: null },
        })
    ).json.id as string;
    const inside = (await upload(owner, 'in.png', await png(1))).json.file.id as string;
    const outside = (await upload(owner, 'out.png', await png(2))).json.file.id as string;
    await api('PATCH', `/api/files/${inside}`, { token: owner, body: { categoryId } });
    return { owner, guest, categoryId, inside, outside };
}

describe('shares', () => {
    beforeEach(resetDatabase);
    after(closeServer);

    it('lets anyone open a link share without signing in, and only sees the shared file', async () => {
        const { owner, inside, outside } = await setup();
        const made = await api('POST', '/api/shares', {
            token: owner,
            body: { fileId: inside, access: 'link', expiresInHours: null },
        });
        assert.equal(made.status, 201);
        const token = made.json.share.token as string;

        const page = await api('GET', `/api/s/${token}`);
        assert.equal(page.status, 200);
        assert.deepEqual(
            page.json.files.map((f: { id: string }) => f.id),
            [inside],
        );
        const bytes = await fetch(`${base}/api/s/${token}/files/${inside}/content`);
        assert.equal(bytes.status, 200);
        assert.equal(
            (await api('GET', `/api/s/${token}/files/${outside}/content`)).status,
            404,
            'a file the link does not cover stays private',
        );
    });

    it('does not tell a visitor where a shared photo was taken', async () => {
        const { token: owner } = await registerOwner();
        const sharp = (await import('sharp')).default;
        // Invented coordinates.
        const buffer = await sharp({
            create: { width: 8, height: 8, channels: 3, background: { r: 31, g: 90, b: 40 } },
        })
            .withExif({
                IFD3: {
                    GPSLatitudeRef: 'N',
                    GPSLatitude: '10/1 30/1 0/1',
                    GPSLongitudeRef: 'E',
                    GPSLongitude: '20/1 15/1 0/1',
                },
            })
            .jpeg()
            .toBuffer();
        const id = (
            await upload(
                owner,
                'place.jpg',
                new Blob([new Uint8Array(buffer)], { type: 'image/jpeg' }),
            )
        ).json.file.id as string;
        const token = (
            await api('POST', '/api/shares', {
                token: owner,
                body: { fileId: id, access: 'link', expiresInHours: null },
            })
        ).json.share.token as string;

        const visitor = (await api('GET', `/api/s/${token}`)).json.files[0];
        assert.equal(visitor.latitude, null);
        assert.equal(visitor.longitude, null);
        const own = (await api('GET', `/api/s/${token}`, { token: owner })).json.files[0];
        assert.equal(own.latitude, 10.5);

        // A drive link lists the same files through another route.
        const drive = (
            await api('POST', '/api/shares', {
                token: owner,
                body: { drive: true, access: 'link', expiresInHours: null },
            })
        ).json.share.token as string;
        const listed = (await api('GET', `/api/s/${drive}/drive/files`)).json.files[0];
        assert.equal(listed.latitude, null);
        assert.equal(listed.longitude, null);
        const mine = (await api('GET', `/api/s/${drive}/drive/files`, { token: owner })).json
            .files[0];
        assert.equal(mine.latitude, 10.5);
    });

    it('shares a whole category: its own files, and every folder below it that opens in turn', async () => {
        const { owner, categoryId, inside } = await setup();
        const sub = (
            await api('POST', '/api/categories', {
                token: owner,
                body: { name: 'Alps', parentId: categoryId },
            })
        ).json.id as string;
        const deep = (await upload(owner, 'deep.png', await png(3))).json.file.id as string;
        await api('PATCH', `/api/files/${deep}`, { token: owner, body: { categoryId: sub } });
        const other = (
            await api('POST', '/api/categories', { token: owner, body: { name: 'Elsewhere' } })
        ).json.id as string;
        const made = await api('POST', '/api/shares', {
            token: owner,
            body: { categoryId, access: 'link', expiresInHours: null },
        });
        const token = made.json.share.token as string;

        const root = await api('GET', `/api/s/${token}`);
        assert.deepEqual(
            root.json.files.map((f: { id: string }) => f.id),
            [inside],
        );
        assert.deepEqual(
            root.json.folders.map((f: { name: string }) => f.name),
            ['Alps'],
        );

        const alps = await api('GET', `/api/s/${token}?folder=${String(sub)}`);
        assert.deepEqual(
            alps.json.files.map((f: { id: string }) => f.id),
            [deep],
        );
        assert.equal(alps.json.trail.length, 2);
        assert.equal(
            (await api('GET', `/api/s/${token}/files/${deep}/content`)).status,
            200,
            'a file in a subfolder can be opened',
        );

        // A folder outside the shared one is not reachable through this link.
        assert.equal((await api('GET', `/api/s/${token}?folder=${String(other)}`)).status, 404);
    });

    it('counts the kinds of file per folder, so the filter bar offers only what the folder holds', async () => {
        const { owner, categoryId } = await setup();
        const all = await api('GET', '/api/files/types', { token: owner });
        const here = await api('GET', `/api/files/types?category=${String(categoryId)}`, {
            token: owner,
        });
        assert.equal(all.json.counts.all, 2);
        assert.equal(here.json.counts.all, 1);
        const empty = (
            await api('POST', '/api/categories', { token: owner, body: { name: 'Empty' } })
        ).json.id as string;
        assert.equal(
            (await api('GET', `/api/files/types?category=${String(empty)}`, { token: owner })).json
                .counts.all,
            0,
        );
    });

    it("shares the whole drive as its folders first, and only the owner's", async () => {
        const { owner, guest, inside, outside } = await setup();
        // a stranger's own file must never appear in the owner's drive link
        await upload(guest.token, 'theirs.png', await png(9));
        const made = await api('POST', '/api/shares', {
            token: owner,
            body: { drive: true, access: 'link', expiresInHours: null },
        });
        assert.equal(made.status, 201);
        assert.equal(made.json.share.kind, 'drive');
        assert.equal(made.json.share.name, 'Everything');
        const token = made.json.share.token as string;
        const page = await api('GET', `/api/s/${token}`);
        // At the top: the folders, and only the files that lie in none.
        assert.deepEqual(
            page.json.files.map((f: { id: string }) => f.id),
            [outside],
        );
        assert.equal(page.json.folders.length, 1);
        assert.equal(page.json.hasMore, false);
        const folder = page.json.folders[0].id as string;
        const opened = await api('GET', `/api/s/${token}?folder=${folder}`);
        assert.deepEqual(
            opened.json.files.map((f: { id: string }) => f.id),
            [inside],
        );
        assert.equal(opened.json.trail[0].id, 'drive');
        const thumb = await api('GET', `/api/s/${token}/files/${outside}/thumbnail`);
        assert.equal(thumb.status, 200);
        const theirs = (await api('GET', '/api/files?limit=10', { token: guest.token })).json
            .files[0].id as string;
        assert.equal((await api('GET', `/api/s/${token}/files/${theirs}/content`)).status, 404);
    });

    it('refuses a share that names more than one target', async () => {
        const { owner, categoryId } = await setup();
        const bad = await api('POST', '/api/shares', {
            token: owner,
            body: { drive: true, categoryId, access: 'link', expiresInHours: null },
        });
        assert.equal(bad.status, 400);
    });

    it('asks anonymous visitors to sign in and refuses accounts that are not listed', async () => {
        const { owner, guest, inside } = await setup();
        const { token } = (
            await api('POST', '/api/shares', {
                token: owner,
                body: { fileId: inside, access: 'users', expiresInHours: null, userIds: [] },
            })
        ).json.share;
        assert.equal((await api('GET', `/api/s/${token as string}`)).status, 401);
        assert.equal(
            (await api('GET', `/api/s/${token as string}`, { token: guest.token })).status,
            403,
        );

        const listed = await api('GET', '/api/shares', { token: owner });
        const id = listed.json.shares[0].id as string;
        await api('PATCH', `/api/shares/${id}`, { token: owner, body: { userIds: [guest.id] } });
        assert.equal(
            (await api('GET', `/api/s/${token as string}`, { token: guest.token })).status,
            200,
        );
        const mine = await api('GET', '/api/shared-with-me', { token: guest.token });
        assert.equal(mine.json.shares.length, 1);
        assert.equal(mine.json.shares[0].name, 'in.png');
    });

    it('ends a link at once when it is revoked, and an expired link is the same 404 as an unknown one', async () => {
        const { owner, inside } = await setup();
        const made = await api('POST', '/api/shares', {
            token: owner,
            body: { fileId: inside, access: 'link', expiresInHours: null },
        });
        const { id, token } = made.json.share as { id: string; token: string };
        await api('PATCH', `/api/shares/${id}`, { token: owner, body: { revoked: true } });
        assert.equal((await api('GET', `/api/s/${token}`)).status, 404);
        assert.equal((await api('GET', `/api/s/${'x'.repeat(43)}`)).status, 404);
        await api('PATCH', `/api/shares/${id}`, { token: owner, body: { revoked: false } });
        assert.equal((await api('GET', `/api/s/${token}`)).status, 200);
    });

    it("never lets another account touch someone's share, and finds accounts by name", async () => {
        const { owner, guest, inside } = await setup();
        const id = (
            await api('POST', '/api/shares', {
                token: owner,
                body: { fileId: inside, access: 'link', expiresInHours: 24 },
            })
        ).json.share.id as string;
        assert.equal(
            (
                await api('PATCH', `/api/shares/${id}`, {
                    token: guest.token,
                    body: { revoked: true },
                })
            ).status,
            404,
        );
        assert.equal(
            (await api('DELETE', `/api/shares/${id}`, { token: guest.token })).status,
            404,
        );
        const found = await api('GET', '/api/users/search?q=gue', { token: owner });
        assert.deepEqual(
            found.json.users.map((u: { username: string }) => u.username),
            ['guest'],
        );
        assert.equal((await api('DELETE', `/api/shares/${id}`, { token: owner })).status, 204);
    });

    it('refuses to share a file that is not yours', async () => {
        const { owner, guest, inside } = await setup();
        assert.equal(
            (
                await api('POST', '/api/shares', {
                    token: guest.token,
                    body: { fileId: inside, access: 'link', expiresInHours: null },
                })
            ).status,
            404,
        );
        assert.ok(owner);
    });

    it('gives chat apps a picture only for a link anyone may open, never for a whole drive', async () => {
        const { owner, categoryId } = await setup();
        const share = async (body: object): Promise<string> =>
            (await api('POST', '/api/shares', { token: owner, body })).json.share.token as string;
        const open = await share({ categoryId, access: 'link' });
        const picture = await fetch(`${base}/api/s/${open}/preview`);
        assert.equal(picture.status, 200);
        assert.equal(picture.headers.get('content-type'), 'image/webp');
        const restricted = await share({ categoryId, access: 'users' });
        assert.equal((await fetch(`${base}/api/s/${restricted}/preview`)).status, 404);
        const drive = await share({ drive: true, access: 'link' });
        assert.equal((await fetch(`${base}/api/s/${drive}/preview`)).status, 404);
    });
});
