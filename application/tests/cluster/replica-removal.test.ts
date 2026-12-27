/**
 * What an autoscaler does to a replica, done for real: these tests start the server as its own process, then stop or
 * kill it in the middle of work and ask a second process to carry on. SIGKILL is included on purpose: Docker sends it
 * ten seconds after SIGTERM, so nothing here may depend on the drain having finished.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { getPool } from '../../src/database/connection.ts';
import { closeServer, resetDatabase, zipOf } from '../common.ts';

const entry = fileURLToPath(new URL('../../src/server.ts', import.meta.url));
const running: ChildProcess[] = [];

interface Replica {
    url: string;
    child: ChildProcess;
    exited: Promise<number | null>;
}

const freePort = (): Promise<number> =>
    new Promise((resolve) => {
        const probe = createServer().listen(0, () => {
            const { port } = probe.address() as { port: number };
            probe.close(() => resolve(port));
        });
    });

async function replica(env: Record<string, string> = {}): Promise<Replica> {
    const port = await freePort();
    const child = spawn(process.execPath, ['--experimental-strip-types', entry], {
        env: { ...process.env, ...env, PORT: String(port) },
        stdio: 'ignore',
    });
    running.push(child);
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
    const url = `http://127.0.0.1:${String(port)}`;
    for (let i = 0; i < 100; i++) {
        const up = await fetch(`${url}/livez`).then(
            (r) => r.ok,
            () => false,
        );
        if (up) return { url, child, exited };
        await sleep(100);
    }
    throw new Error('the replica did not start');
}

const kill = async (r: Replica): Promise<void> => {
    r.child.kill('SIGKILL');
    await r.exited;
};

async function register(url: string): Promise<{ token: string; id: string }> {
    const response = await fetch(`${url}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'owner', password: 'correct horse battery' }),
    });
    assert.equal(response.status, 201);
    const json = (await response.json()) as { accessToken: string; user: { id: string } };
    return { token: json.accessToken, id: json.user.id };
}

/** Sends a whole file in pieces and returns the upload id, without completing it. */
async function sendPieces(url: string, token: string, name: string, data: Buffer): Promise<string> {
    const auth = { authorization: `Bearer ${token}` };
    const started = await fetch(`${url}/api/uploads`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ name, size: data.length }),
    });
    assert.equal(started.status, 201);
    const { id, chunks, chunkBytes } = (await started.json()) as {
        id: string;
        chunks: number;
        chunkBytes: number;
    };
    for (let i = 0; i < chunks; i++) {
        const sent = await fetch(`${url}/api/uploads/${id}/chunks/${String(i)}`, {
            method: 'PUT',
            headers: { ...auth, 'content-type': 'application/octet-stream' },
            body: new Uint8Array(data.subarray(i * chunkBytes, (i + 1) * chunkBytes)),
        });
        assert.equal(sent.status, 204);
    }
    return id;
}

const complete = (url: string, token: string, id: string): Promise<Response> =>
    fetch(`${url}/api/uploads/${id}/complete`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
    });

const fileNames = async (userId: string): Promise<string[]> =>
    (await getPool().query('SELECT name FROM files WHERE user_id = $1', [userId])).rows.map(
        (row) => (row as { name: string }).name,
    );

async function until(what: string, check: () => Promise<boolean>, ms = 30_000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await sleep(20);
    }
}

after(closeServer);
beforeEach(resetDatabase);
afterEach(() => {
    for (const child of running.splice(0)) child.kill('SIGKILL');
});

describe('a replica that is removed', () => {
    for (const orphanCommits of [false, true]) {
        it(`finishes an upload whose complete was cut off${orphanCommits ? ' after the row was written' : ''}`, async () => {
            const first = await replica();
            const owner = await register(first.url);
            const data = Buffer.from('the only copy of this file '.repeat(1000));
            const id = await sendPieces(first.url, owner.token, 'big.bin', data);

            // Holds the INSERT back, so the kill lands after the bytes were moved and before the row exists.
            const lock = await getPool().connect();
            await lock.query('BEGIN');
            await lock.query('LOCK TABLE files IN EXCLUSIVE MODE');
            assert.equal((await complete(first.url, owner.token, id)).status, 202);
            const blocked = async (): Promise<number[]> =>
                (
                    await getPool().query(
                        "SELECT pid FROM pg_locks WHERE relation = 'files'::regclass AND NOT granted",
                    )
                ).rows.map((row) => (row as { pid: number }).pid);
            await until('the insert to wait', async () => (await blocked()).length > 0);
            await kill(first);
            if (!orphanCommits)
                for (const pid of await blocked())
                    await getPool().query('SELECT pg_terminate_backend($1)', [pid]);
            await lock.query('COMMIT');
            lock.release();
            await sleep(300);

            const second = await replica({ JOB_POLL_MS: '200' });
            await until('the file', async () => (await fileNames(owner.id)).length > 0);
            const retry = await complete(second.url, owner.token, id);
            assert.equal(retry.status, 201, await retry.text());
            assert.deepEqual(await fileNames(owner.id), ['big.bin']);
        });
    }

    it('unpacks the rest of a zip that was half done, without doubling anything', async () => {
        const first = await replica();
        const owner = await register(first.url);
        const entries = Array.from({ length: 300 }, (_, i) => ({
            name: `note-${String(i)}.txt`,
            data: Buffer.from(`note number ${String(i)}`),
        }));
        const zip = Buffer.from(await zipOf(entries).arrayBuffer());
        const id = await sendPieces(first.url, owner.token, 'notes.zip', zip);
        assert.equal((await complete(first.url, owner.token, id)).status, 202);
        await until('the first files', async () => (await fileNames(owner.id)).length >= 5);
        await kill(first);
        const before = (await fileNames(owner.id)).length;
        assert.ok(before < entries.length, 'the kill came too late to test anything');

        const second = await replica({ JOB_POLL_MS: '200' });
        await until(
            'the rest of the zip',
            async () => (await fileNames(owner.id)).length >= entries.length,
        );
        await sleep(500);
        const names = await fileNames(owner.id);
        assert.equal(names.length, entries.length);
        assert.equal(new Set(names).size, entries.length);
        // A page that missed the events can still learn how it ended.
        const status = await fetch(`${second.url}/api/jobs/${id}`, {
            headers: { authorization: `Bearer ${owner.token}` },
        });
        const ended = (await status.json()) as { done: boolean; result: unknown };
        assert.deepEqual(
            [ended.done, ended.result],
            [true, { extracted: entries.length, skipped: 0 }],
        );
    });

    it('drains on SIGTERM: the piece in flight lands, new requests are still answered, and it exits cleanly', async () => {
        const one = await replica({ DRAIN_DELAY_MS: '1000' });
        const owner = await register(one.url);
        const auth = { authorization: `Bearer ${owner.token}` };
        const events = await fetch(`${one.url}/api/events`, { headers: auth });
        assert.equal(events.status, 200);
        const started = await fetch(`${one.url}/api/uploads`, {
            method: 'POST',
            headers: { ...auth, 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'slow.bin', size: 2000 }),
        });
        const { id } = (await started.json()) as { id: string };

        const slow = request(`${one.url}/api/uploads/${id}/chunks/0`, {
            method: 'PUT',
            headers: { ...auth, 'content-length': '2000' },
        });
        const answered = new Promise<number>((resolve, reject) => {
            slow.on('response', (r) => resolve(r.statusCode ?? 0)).on('error', reject);
        });
        slow.write(Buffer.alloc(1000, 1));
        await sleep(200);
        one.child.kill('SIGTERM');
        await sleep(200);
        const meanwhile = await fetch(`${one.url}/livez`).then(
            (r) => r.status,
            () => 0,
        );
        const ready = await fetch(`${one.url}/readyz`).then(
            (r) => r.status,
            () => 0,
        );
        await sleep(1500);
        slow.end(Buffer.alloc(1000, 2));
        assert.equal(await answered, 204);
        assert.equal(meanwhile, 200, 'a request during the drain is still answered');
        assert.equal(ready, 503, 'the replica says it is not ready any more');
        assert.equal(await one.exited, 0);
        await events.body?.cancel().catch(() => undefined);
    });

    it('finishes many uploads at once without running out of database connections', async () => {
        const one = await replica({ DATABASE_POOL_MAX: '8' });
        const owner = await register(one.url);
        const ids: string[] = [];
        for (let i = 0; i < 24; i++)
            ids.push(
                await sendPieces(
                    one.url,
                    owner.token,
                    `f${String(i)}.bin`,
                    Buffer.from(`file ${String(i)}`),
                ),
            );
        const answers = await Promise.all(
            ids.map((id) =>
                fetch(`${one.url}/api/uploads/${id}/complete`, {
                    method: 'POST',
                    headers: { authorization: `Bearer ${owner.token}` },
                    signal: AbortSignal.timeout(20_000),
                }).then((r) => r.status),
            ),
        );
        assert.deepEqual(answers, Array(24).fill(202));
        await until('all of them', async () => (await fileNames(owner.id)).length === 24);
    });

    it('says so when a zip does not fit, instead of unpacking nothing in silence', async () => {
        const one = await replica();
        const owner = await register(one.url);
        const zip = Buffer.from(
            await zipOf([{ name: 'big.txt', data: Buffer.alloc(5000, 'a') }]).arrayBuffer(),
        );
        const id = await sendPieces(one.url, owner.token, 'full.zip', zip);
        await getPool().query('UPDATE users SET quota_bytes = 100 WHERE id = $1', [owner.id]);
        assert.equal((await complete(one.url, owner.token, id)).status, 202);
        const status = async (): Promise<{ done: boolean; result: unknown }> =>
            (await (
                await fetch(`${one.url}/api/jobs/${id}`, {
                    headers: { authorization: `Bearer ${owner.token}` },
                })
            ).json()) as { done: boolean; result: unknown };
        await until('the job to end', async () => (await status()).done);
        assert.deepEqual((await status()).result, { failed: true });
    });
});
