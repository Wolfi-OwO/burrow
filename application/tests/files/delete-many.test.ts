import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { api, closeServer, png, registerOwner, resetDatabase, upload } from '../common.ts';

describe('deleting several files', () => {
    beforeEach(resetDatabase);
    after(closeServer);

    const names = async (token: string): Promise<string[]> =>
        ((await api('GET', '/api/files?limit=50', { token })).json.files as { name: string }[])
            .map((f: { name: string }): string => f.name)
            .sort();

    it('removes the chosen files, keeps the rest and keeps content another file still uses', async () => {
        const { token } = await registerOwner();
        const a = (await upload(token, 'a.png', await png(1))).json.file.id as string;
        const b = (await upload(token, 'b.png', await png(2))).json.file.id as string;
        // Same bytes as a.png: the blob must survive deleting only one of the two.
        const twin = (await upload(token, 'twin.png', await png(1))).json.file.id as string;

        const reply = await api('POST', '/api/files/delete', { token, body: { ids: [a, b, b] } });
        assert.equal(reply.status, 200);
        assert.equal(reply.json.deleted, 2);
        assert.deepEqual(await names(token), ['twin.png']);
        assert.equal((await api('GET', `/api/files/${twin}/content`, { token })).status, 200);
    });

    it("never touches another account's files", async () => {
        const { token } = await registerOwner();
        const mine = (await upload(token, 'mine.png', await png(3))).json.file.id as string;
        const other = await registerOwner('other');

        const reply = await api('POST', '/api/files/delete', {
            token: other.token,
            body: { ids: [mine] },
        });
        assert.equal(reply.json.deleted, 0);
        assert.deepEqual(await names(token), ['mine.png']);
    });

    it('refuses an empty selection', async () => {
        const { token } = await registerOwner();
        const reply = await api('POST', '/api/files/delete', { token, body: { ids: [] } });
        assert.equal(reply.status, 400);
    });
});
