import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';

import { config } from '../../src/config/index.ts';
import { getPool } from '../../src/database/connection.ts';
import { jobDir } from '../../src/services/job-files.ts';
import {
    api,
    base,
    closeServer,
    idle,
    png,
    registerOwner,
    resetDatabase,
    upload,
} from '../common.ts';

/** Sends a file in pieces and completes it; the answer is the queued job's id, which is also the file's. */
async function send(token: string, name: string, data: Buffer): Promise<string> {
    const started = await api('POST', '/api/uploads', { token, body: { name, size: data.length } });
    const id = started.json.id as string;
    const chunkBytes = started.json.chunkBytes as number;
    for (let i = 0; i < (started.json.chunks as number); i++)
        await fetch(`${base}/api/uploads/${id}/chunks/${String(i)}`, {
            method: 'PUT',
            headers: {
                authorization: `Bearer ${token}`,
                'content-type': 'application/octet-stream',
            },
            body: new Uint8Array(data.subarray(i * chunkBytes, (i + 1) * chunkBytes)),
        });
    const done = await api('POST', `/api/uploads/${id}/complete`, { token });
    assert.equal(done.status, 202, JSON.stringify(done.json));
    return id;
}

const job = async (token: string, id: string): Promise<Record<string, unknown>> =>
    (await api('GET', `/api/jobs/${id}`, { token })).json as Record<string, unknown>;

/** Makes the next inserts into `files` fail, the way a database that is briefly unwell would. */
const breakFiles = (): Promise<unknown> =>
    getPool().query('ALTER TABLE files ADD CONSTRAINT queue_test_break CHECK (false) NOT VALID');
const mendFiles = (): Promise<unknown> =>
    getPool().query('ALTER TABLE files DROP CONSTRAINT IF EXISTS queue_test_break');

const soon = async (check: () => Promise<boolean>): Promise<void> => {
    const end = Date.now() + 20_000;
    while (!(await check())) {
        if (Date.now() > end) throw new Error('timed out');
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
};

describe('the upload queue', () => {
    after(closeServer);
    beforeEach(resetDatabase);
    afterEach(async () => {
        await mendFiles();
        config.jobs.processUploads = false;
    });

    it('takes a file through store, preview, sort and rating, and says where it stands', async () => {
        config.jobs.processUploads = true;
        const owner = await registerOwner();
        const picture = Buffer.from(await (await png(7)).arrayBuffer());
        const id = await send(owner.token, 'picture.png', picture);
        await idle();
        const ended = await job(owner.token, id);
        assert.equal(ended.status, 'done');
        assert.equal(ended.step, 'rating');
        assert.equal(ended.name, 'picture.png');
        assert.deepEqual(ended.result, { fileId: id, duplicate: false });
        assert.equal((await api('GET', `/api/files/${id}`, { token: owner.token })).status, 200);
        const listed = (await api('GET', '/api/jobs', { token: owner.token })).json.jobs as {
            id: string;
        }[];
        assert.deepEqual(
            listed.map((j) => j.id),
            [id],
        );
        // Nothing of the staged upload is left behind.
        await assert.rejects(readdir(jobDir(id)));
    });

    it('queues the same steps for a small file sent in one request', async () => {
        config.jobs.processUploads = true;
        const owner = await registerOwner();
        const sent = await upload(owner.token, 'small.png', await png(8));
        assert.equal(sent.status, 201);
        await idle();
        const listed = (await api('GET', '/api/jobs', { token: owner.token })).json.jobs as {
            status: string;
            name: string;
        }[];
        // Under the file's own id, which is how the page that sent it follows it.
        assert.equal(
            (await job(owner.token, (sent.json.file as { id: string }).id)).status,
            'done',
        );
        assert.deepEqual(
            listed.map((j) => [j.name, j.status]),
            [['small.png', 'done']],
        );
    });

    it('shows nobody else my jobs', async () => {
        const owner = await registerOwner();
        const other = await registerOwner('other');
        const id = await send(owner.token, 'mine.txt', Buffer.from('mine'));
        await idle();
        assert.equal((await api('GET', `/api/jobs/${id}`, { token: other.token })).status, 404);
        assert.deepEqual((await api('GET', '/api/jobs', { token: other.token })).json.jobs, []);
    });

    it('tries a failed step again after a pause and then succeeds', async () => {
        const owner = await registerOwner();
        await breakFiles();
        const id = await send(owner.token, 'later.txt', Buffer.from('worth another try'));
        await soon(async () => (await job(owner.token, id)).attempts === 1);
        const waiting = await job(owner.token, id);
        assert.equal(waiting.status, 'queued');
        const due = await getPool().query(
            'SELECT run_after > now() AS later FROM background_jobs WHERE id = $1',
            [id],
        );
        assert.equal((due.rows[0] as { later: boolean }).later, true);
        await mendFiles();
        await idle();
        assert.equal((await job(owner.token, id)).status, 'done');
        assert.equal((await api('GET', `/api/files/${id}`, { token: owner.token })).status, 200);
    });

    it('gives up with a reason when the staged bytes are gone', async () => {
        const owner = await registerOwner();
        await breakFiles();
        const id = await send(owner.token, 'gone.txt', Buffer.from('soon gone'));
        await soon(async () => (await job(owner.token, id)).attempts === 1);
        await rm(join(jobDir(id), 'file'), { force: true });
        await rm(join(config.storage.dir, 'blobs'), { recursive: true, force: true });
        await mendFiles();
        await idle();
        const ended = await job(owner.token, id);
        assert.equal(ended.status, 'failed');
        assert.match(String(ended.error), /Send the file again/);
    });
});
