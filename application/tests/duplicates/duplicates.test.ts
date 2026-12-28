import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { getPool } from '../../src/database/connection.ts';
import { duplicateRepository } from '../../src/repository/duplicate.repository.ts';
import { duplicateService } from '../../src/services/duplicate-service.ts';
import { api, closeServer, png, registerOwner, resetDatabase, upload } from '../common.ts';

const vector = (head: number, tail = 0): string =>
    `[${Array.from({ length: 512 }, (_, i) => (i === 0 ? head : i === 1 ? tail : 0)).join(',')}]`;

/** Grey pictures that look the same but differ in bytes (the size changes), as real copies in other sizes do. The
 * similar-picture search checks the pixels too, so solid colours that differ would never be offered as copies. */
async function plain(size: number): Promise<Blob> {
    const sharp = (await import('sharp')).default;
    const buffer = await sharp({
        create: { width: 8 + size, height: 8 + size, channels: 3, background: '#808080' },
    })
        .png()
        .toBuffer();
    return new Blob([new Uint8Array(buffer)], { type: 'image/png' });
}

interface CleanStatusJson {
    running: boolean;
    total: number;
    done: number;
    removed: number;
}
/** Waits for the background cleanup to end and returns its last status, as a reopened page would read it. */
async function finished(token: string): Promise<CleanStatusJson> {
    for (let i = 0; i < 100; i++) {
        const status = (await api('GET', '/api/duplicates/clean', { token }))
            .json as CleanStatusJson;
        if (!status.running) return status;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('the cleanup did not finish');
}

describe('duplicates and ratings', () => {
    beforeEach(resetDatabase);
    after(closeServer);

    it('finds a text saved under another name with other line endings as an exact copy', async () => {
        const { token } = await registerOwner();
        await upload(token, 'notes.txt', new Blob(['one\ntwo\n'], { type: 'text/plain' }));
        await upload(token, 'notes (2).txt', new Blob(['one\r\ntwo\r\n'], { type: 'text/plain' }));
        await upload(token, 'other.txt', new Blob(['three\n'], { type: 'text/plain' }));
        const found = await api('GET', '/api/duplicates?mode=exact', { token });
        assert.equal(found.json.groups.length, 1);
        assert.equal(found.json.groups[0].files.length, 2);
    });

    it('gives old files their content key in the background', async () => {
        const { token } = await registerOwner();
        await upload(token, 'a.txt', new Blob(['same\n'], { type: 'text/plain' }));
        await upload(token, 'b.txt', new Blob(['same\r\n'], { type: 'text/plain' }));
        await getPool().query('UPDATE blobs SET content_key = NULL, content_key_done = false');
        assert.equal(
            (await api('GET', '/api/duplicates?mode=exact', { token })).json.groups.length,
            0,
        );
        assert.equal(await duplicateService.keyBatch(), 2);
        assert.equal(
            (await api('GET', '/api/duplicates?mode=exact', { token })).json.groups.length,
            1,
        );
    });

    it('leaves a copy kept in another folder alone, unless asked to compare across folders', async () => {
        const { token } = await registerOwner();
        const folder = async (name: string): Promise<string> =>
            (await api('POST', '/api/categories', { token, body: { name } })).json.id as string;
        const [trips, family] = [await folder('Trips'), await folder('Family')];
        for (const categoryId of [trips, trips, family]) {
            const added = await upload(
                token,
                'beach.txt',
                new Blob(['sand\n'], { type: 'text/plain' }),
            );
            await api('PATCH', `/api/files/${added.json.file.id}`, { token, body: { categoryId } });
        }

        const within = await api('GET', '/api/duplicates?mode=exact', { token });
        assert.equal(within.json.groups.length, 1);
        assert.equal(within.json.groups[0].files.length, 2);
        const across = await api('GET', '/api/duplicates?mode=exact&across=true', { token });
        assert.equal(across.json.groups[0].files.length, 3);

        await api('POST', '/api/duplicates/clean', { token, body: { mode: 'exact' } });
        assert.equal((await finished(token)).removed, 1);
        const left = await api('GET', `/api/files?category=${family}`, { token });
        assert.equal(left.json.files.length, 1);
    });

    it('finds byte-identical files, keeps the filed one and removes the rest', async () => {
        const { token } = await registerOwner();
        const cat = (
            await api('POST', '/api/categories', { token, body: { name: 'Pics', parentId: null } })
        ).json.id as string;
        const same = await png(7);
        const first = (await upload(token, 'a.png', same)).json.file.id as string;
        const second = (await upload(token, 'b.png', same)).json.file.id as string;
        await upload(token, 'other.png', await png(8));
        await api('PATCH', `/api/files/${second}`, { token, body: { categoryId: cat } });

        const found = await api('GET', '/api/duplicates?mode=exact', { token });
        assert.equal(found.json.groups.length, 1);
        assert.equal(found.json.groups[0].files.length, 2);
        assert.equal(found.json.groups[0].keepId, second, 'the filed copy is the one to keep');

        const started = await api('POST', '/api/duplicates/clean', {
            token,
            body: { mode: 'exact' },
        });
        assert.equal(started.json.started, true);
        assert.equal(started.json.total, 1);
        const done = await finished(token);
        assert.equal(done.removed, 1);
        assert.equal(done.done, 1);
        const left = await api('GET', '/api/files?limit=50', { token });
        assert.equal(left.json.files.length, 2);
        assert.equal((await api('GET', `/api/files/${first}`, { token })).status, 404);
    });

    it('finds near-identical pictures by their embeddings, not unrelated ones', async () => {
        const { token } = await registerOwner();
        const ids: string[] = [];
        for (let i = 0; i < 3; i++)
            ids.push(
                (await upload(token, `p${String(i)}.png`, await plain(i))).json.file.id as string,
            );
        const db = getPool();
        await db.query('UPDATE files SET embedding = $2::vector WHERE id = $1', [
            ids[0],
            vector(1, 0),
        ]);
        await db.query('UPDATE files SET embedding = $2::vector WHERE id = $1', [
            ids[1],
            vector(1, 0.01),
        ]);
        await db.query('UPDATE files SET embedding = $2::vector WHERE id = $1', [
            ids[2],
            vector(0, 1),
        ]);

        // Nothing is searched when the page asks: until the background step has run there is nothing to show.
        const before = await api('GET', '/api/duplicates?mode=similar', { token });
        assert.equal(before.json.groups.length, 0);
        assert.deepEqual(before.json.progress, { checked: 0, pending: 3 });

        assert.equal(await duplicateService.checkBatch(), 3);
        const found = await api('GET', '/api/duplicates?mode=similar', { token });
        assert.deepEqual(found.json.progress, { checked: 3, pending: 0 });
        assert.equal(found.json.groups.length, 1);
        assert.deepEqual(
            found.json.groups[0].files.map((f: { id: string }) => f.id).sort(),
            [ids[0], ids[1]].sort(),
        );
    });

    it('does not offer different pictures as copies even when their embeddings are alike', async () => {
        const sharp = (await import('sharp')).default;
        // Big black digits on a dark ground: what a CLIP-style embedding cannot tell apart.
        const digit = async (d: string, size = 300): Promise<Blob> => {
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#26282c"/><text x="150" y="250" font-family="serif" font-weight="bold" font-size="320" text-anchor="middle" fill="#000">${d}</text></svg>`;
            const buffer = await sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();
            return new Blob([new Uint8Array(buffer)], { type: 'image/png' });
        };
        const { token } = await registerOwner();
        const four = (await upload(token, 'four.png', await digit('4'))).json.file.id as string;
        const fourSmall = (await upload(token, 'four-small.png', await digit('4', 120))).json.file
            .id as string;
        const one = (await upload(token, 'one.png', await digit('1'))).json.file.id as string;
        const five = (await upload(token, 'five.png', await digit('5'))).json.file.id as string;
        const db = getPool();
        for (const id of [four, fourSmall, one, five])
            await db.query('UPDATE files SET embedding = $2::vector WHERE id = $1', [
                id,
                vector(1, 0.001),
            ]);

        await duplicateService.checkAll();
        const found = await api('GET', '/api/duplicates?mode=similar', { token });
        assert.equal(found.json.groups.length, 1, 'only the two sizes of the 4 belong together');
        assert.deepEqual(
            found.json.groups[0].files.map((f: { id: string }) => f.id).sort(),
            [four, fourSmall].sort(),
        );
    });

    it('does not offer transparent pictures with different black digits as copies', async () => {
        const sharp = (await import('sharp')).default;
        // Big black digits on a transparent ground (the screenshots that were still grouped in production): flattened onto black alone they are all one black square.
        const digit = async (d: string, size = 300): Promise<Blob> => {
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><text x="150" y="250" font-family="serif" font-weight="bold" font-size="320" text-anchor="middle" fill="#000">${d}</text></svg>`;
            const buffer = await sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();
            return new Blob([new Uint8Array(buffer)], { type: 'image/png' });
        };
        const { token } = await registerOwner();
        const four = (await upload(token, 'four.png', await digit('4'))).json.file.id as string;
        const fourSmall = (await upload(token, 'four-small.png', await digit('4', 120))).json.file
            .id as string;
        const one = (await upload(token, 'one.png', await digit('1'))).json.file.id as string;
        const five = (await upload(token, 'five.png', await digit('5'))).json.file.id as string;
        const db = getPool();
        for (const id of [four, fourSmall, one, five])
            await db.query('UPDATE files SET embedding = $2::vector WHERE id = $1', [
                id,
                vector(1, 0.001),
            ]);

        await duplicateService.checkAll();
        const found = await api('GET', '/api/duplicates?mode=similar', { token });
        assert.equal(found.json.groups.length, 1, 'only the two sizes of the 4 belong together');
        assert.deepEqual(
            found.json.groups[0].files.map((f: { id: string }) => f.id).sort(),
            [four, fourSmall].sort(),
        );
    });

    it("compares in batches, finds a new file's older copies from the new side, and never compares twice", async () => {
        const { token } = await registerOwner();
        const old = (await upload(token, 'old.png', await plain(1))).json.file.id as string;
        const db = getPool();
        await db.query('UPDATE files SET embedding = $2::vector WHERE id = $1', [
            old,
            vector(1, 0),
        ]);
        assert.equal(await duplicateService.checkBatch(), 1, 'the first file is compared alone');
        assert.equal(await duplicateService.checkBatch(), 0, 'and not again');

        const fresh = (await upload(token, 'new.png', await plain(2))).json.file.id as string;
        await db.query('UPDATE files SET embedding = $2::vector WHERE id = $1', [
            fresh,
            vector(1, 0.005),
        ]);
        assert.equal(await duplicateService.checkBatch(), 1, 'only the new file is compared');
        const found = await api('GET', '/api/duplicates?mode=similar', { token });
        assert.equal(found.json.groups.length, 1);
        assert.equal(found.json.groups[0].files.length, 2);
        const stored = await db.query('SELECT count(*)::int AS n FROM duplicate_pairs');
        assert.equal(stored.rows[0]?.n, 1, 'one row per pair');
    });

    it('works through a long list a limited number of files per step', async () => {
        const { token } = await registerOwner();
        const db = getPool();
        for (let i = 0; i < 5; i++) {
            const id = (await upload(token, `q${String(i)}.png`, await png(70 + i))).json.file
                .id as string;
            await db.query('UPDATE files SET embedding = $2::vector WHERE id = $1', [
                id,
                vector(1, i),
            ]);
        }
        assert.equal(await duplicateService.checkBatch(2), 2);
        assert.deepEqual((await api('GET', '/api/duplicates', { token })).json.progress, {
            checked: 2,
            pending: 3,
        });
        assert.equal(await duplicateService.checkAll(), 3);
        assert.deepEqual((await api('GET', '/api/duplicates', { token })).json.progress, {
            checked: 5,
            pending: 0,
        });
    });

    it("forgets a file's pairs when it is deleted, and compares it again when its picture was looked at anew", async () => {
        const { token } = await registerOwner();
        const db = getPool();
        const ids: string[] = [];
        for (let i = 0; i < 2; i++) {
            ids.push(
                (await upload(token, `r${String(i)}.png`, await plain(i))).json.file.id as string,
            );
            await db.query('UPDATE files SET embedding = $2::vector WHERE id = $1', [
                ids[i],
                vector(1, 0.001 * i),
            ]);
        }
        await duplicateService.checkAll();
        assert.equal(
            (await api('GET', '/api/duplicates?mode=similar', { token })).json.groups.length,
            1,
        );

        // A new look at one picture makes it unknown again; it is compared anew.
        await duplicateRepository.forget(ids[0] as string);
        assert.equal(
            (await api('GET', '/api/duplicates?mode=similar', { token })).json.groups.length,
            0,
        );
        assert.equal(await duplicateService.checkAll(), 1);
        assert.equal(
            (await api('GET', '/api/duplicates?mode=similar', { token })).json.groups.length,
            1,
        );

        await api('DELETE', `/api/files/${ids[1] as string}`, { token });
        assert.equal(
            (await db.query('SELECT count(*)::int AS n FROM duplicate_pairs')).rows[0]?.n,
            0,
        );
    });

    it('moves files whose NSFW score contradicts their SFW / NSFW folder', async () => {
        const { token } = await registerOwner();
        const furry = (
            await api('POST', '/api/categories', { token, body: { name: 'Furry', parentId: null } })
        ).json.id as string;
        const sfw = (
            await api('POST', '/api/categories', { token, body: { name: 'SFW', parentId: furry } })
        ).json.id as string;
        const nsfw = (
            await api('POST', '/api/categories', { token, body: { name: 'NSFW', parentId: furry } })
        ).json.id as string;
        const wrong = (await upload(token, 'x.png', await png(50))).json.file.id as string;
        const right = (await upload(token, 'y.png', await png(51))).json.file.id as string;
        for (const [id, score] of [
            [wrong, 0.9],
            [right, 0.05],
        ] as const) {
            await api('PATCH', `/api/files/${id}`, { token, body: { categoryId: sfw } });
            await getPool().query('UPDATE files SET nsfw_score = $2 WHERE id = $1', [id, score]);
        }
        const preview = await api('GET', '/api/sorting/ratings', { token });
        assert.deepEqual(preview.json, { toExplicit: 1, toSafe: 0 });
        await api('POST', '/api/sorting/ratings', { token });
        assert.equal((await api('GET', `/api/files/${wrong}`, { token })).json.categoryId, nsfw);
        assert.equal((await api('GET', `/api/files/${right}`, { token })).json.categoryId, sfw);
    });

    it('unsorts everything and queues it for the sorter', async () => {
        const { token } = await registerOwner();
        const cat = (
            await api('POST', '/api/categories', { token, body: { name: 'Pics', parentId: null } })
        ).json.id as string;
        const ids: string[] = [];
        for (let i = 0; i < 3; i++)
            ids.push(
                (await upload(token, `u${String(i)}.png`, await png(80 + i))).json.file
                    .id as string,
            );
        for (const id of ids.slice(0, 2))
            await api('PATCH', `/api/files/${id}`, { token, body: { categoryId: cat } });
        const result = await api('POST', '/api/sorting/unsort-all', { token });
        assert.equal(result.json.queued, 2);
        for (const id of ids) {
            const file = (await api('GET', `/api/files/${id}`, { token })).json;
            assert.equal(file.categoryId, null);
            assert.equal(file.status, 'unsorted');
        }
        assert.equal(
            (await api('GET', '/api/categories', { token })).json.categories.length,
            1,
            'folders stay',
        );
    });

    it('sends a folder back to the sorter', async () => {
        const { token } = await registerOwner();
        const cat = (
            await api('POST', '/api/categories', { token, body: { name: 'Pics', parentId: null } })
        ).json.id as string;
        const id = (await upload(token, 'a.png', await png(60))).json.file.id as string;
        await api('PATCH', `/api/files/${id}`, { token, body: { categoryId: cat } });
        const queued = await api('POST', '/api/sorting/resort', {
            token,
            body: { categoryId: cat },
        });
        assert.equal(queued.json.queued, 1);
        const file = (await api('GET', `/api/files/${id}`, { token })).json;
        assert.equal(file.categoryId, null);
        assert.equal(file.status, 'unsorted');
    });

    it('keeps the finished run to show when the page is opened again, and says when there is nothing to remove', async () => {
        const { token } = await registerOwner();
        const same = await png(50);
        await upload(token, 'a.png', same);
        await upload(token, 'b.png', same);
        await api('POST', '/api/duplicates/clean', { token, body: { mode: 'exact' } });
        const last = await finished(token);
        assert.deepEqual([last.total, last.done, last.removed, last.running], [1, 1, 1, false]);

        const again = await api('POST', '/api/duplicates/clean', {
            token,
            body: { mode: 'exact' },
        });
        assert.equal(again.json.started, false);
        assert.equal(again.json.reason, 'No duplicates to remove.');
    });

    it('carries on with a run that was interrupted, without counting what was already removed', async () => {
        const { token } = await registerOwner();
        const same = await png(60);
        const ids: string[] = [];
        for (const name of ['a.png', 'b.png', 'c.png'])
            ids.push((await upload(token, name, same)).json.file.id as string);
        const user = (await getPool().query('SELECT user_id FROM files WHERE id = $1', [ids[0]]))
            .rows[0]?.user_id as string;
        // The server stopped after one of the three copies was removed (the run was to remove 2 in total).
        await getPool().query('DELETE FROM files WHERE id = $1', [ids[2]]);
        await getPool().query(
            `INSERT INTO duplicate_clean_runs (user_id, mode, total, done, removed, active)
             VALUES ($1, 'exact', 2, 1, 1, true)`,
            [user],
        );
        const { duplicateService } = await import('../../src/services/duplicate-service.ts');
        assert.equal(await duplicateService.resumeInterrupted(), 1);
        const last = await finished(token);
        assert.deepEqual([last.total, last.done, last.removed], [2, 2, 2]);
        assert.equal((await api('GET', '/api/files?limit=50', { token })).json.files.length, 1);
    });

    it('does not start a second run while one is going', async () => {
        const { token } = await registerOwner();
        const same = await png(70);
        await upload(token, 'a.png', same);
        await upload(token, 'b.png', same);
        const user = (await getPool().query('SELECT user_id FROM files LIMIT 1')).rows[0]
            ?.user_id as string;
        await getPool().query(
            `INSERT INTO duplicate_clean_runs (user_id, mode, total, done, removed, active)
             VALUES ($1, 'exact', 5, 2, 2, true)`,
            [user],
        );
        const second = await api('POST', '/api/duplicates/clean', {
            token,
            body: { mode: 'exact' },
        });
        assert.equal(second.json.started, false);
        assert.equal(second.json.reason, 'Already removing.');
        assert.equal(second.json.done, 2);
    });
});
