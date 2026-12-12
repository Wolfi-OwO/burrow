import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

import { config } from '../../src/config/index.ts';
import { getPool } from '../../src/database/connection.ts';
import { schedulerRepository } from '../../src/repository/scheduler.repository.ts';
import { schedulerService } from '../../src/services/scheduler-service.ts';
import { api, closeServer, png, registerOwner, resetDatabase, upload } from '../helpers.ts';

/** A stand-in for apps/vision, so these tests exercise the API's own logic without a model. */
let vision: Server;
let behaviour = { nsfw: 0.01, scores: {} as Record<string, number> };
let embedCalls = 0;
let nsfwCalls = 0;
let seenToken: string | undefined;

before(() => {
    vision = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            const body = Buffer.concat(chunks).toString('latin1');
            res.setHeader('content-type', 'application/json');
            if (req.url === '/health') return void res.end('{"status":"ok"}');
            if (req.url === '/embed') {
                embedCalls += 1;
                seenToken = req.headers['x-internal-service-token'] as string | undefined;
                return void res.end(
                    JSON.stringify({
                        embedding: Array.from({ length: 512 }, (_, i) => (i === 0 ? 1 : 0)),
                    }),
                );
            }
            if (req.url === '/nsfw') {
                nsfwCalls += 1;
                return void res.end(JSON.stringify({ nsfw: behaviour.nsfw }));
            }
            const labels = JSON.parse(
                /name="labels"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? '[]',
            ) as string[];
            return void res.end(
                JSON.stringify({
                    scores: labels.map((label) => ({ label, score: behaviour.scores[label] ?? 0 })),
                }),
            );
        });
    }).listen(0);
    config.vision.url = `http://127.0.0.1:${String((vision.address() as AddressInfo).port)}`;
});
after(async () => {
    vision.close();
    await closeServer();
});
beforeEach(async () => {
    await resetDatabase();
    behaviour = { nsfw: 0.01, scores: {} };
    embedCalls = 0;
    nsfwCalls = 0;
});

const category = async (
    token: string,
    name: string,
    parentId: string | null = null,
    publicPreview = false,
): Promise<string> =>
    (await api('POST', '/api/categories', { token, body: { name, parentId, publicPreview } })).json
        .id as string;
interface FileJson {
    status: string;
    categoryId: string | null;
    categoryPath: string[];
    suggestedCategoryId: string | null;
    nsfwScore: number;
    place: string | null;
}
const fileOf = async (token: string, id: string): Promise<FileJson> =>
    (await api('GET', `/api/files/${id}`, { token })).json as FileJson;

describe('sorting', () => {
    it('files an image under the confident category and stores its embedding (FR-032)', async () => {
        const { token } = await registerOwner();
        const furry = await category(token, 'Furry');
        const wolf = await category(token, 'WOLF', furry);
        behaviour.scores = { Furry: 0.95, WOLF: 0.9 };
        const { file } = (await upload(token, 'a.png', await png(1))).json;

        assert.equal((await api('POST', '/api/sorting/run', { token })).json.decided, 1);
        const after = await fileOf(token, file.id as string);
        assert.equal(after.status, 'sorted');
        assert.equal(after.categoryId, wolf);
        assert.deepEqual(after.categoryPath, ['Furry', 'WOLF']);
        const row = await getPool().query(
            'SELECT vector_dims(embedding) AS d FROM files WHERE id = $1',
            [file.id],
        );
        assert.equal(row.rows[0]?.d, 512);
    });

    it('does not reprocess a file a previous run already decided (FR-041)', async () => {
        const { token } = await registerOwner();
        await category(token, 'Furry');
        behaviour.scores = { Furry: 0.95 };
        await upload(token, 'a.png', await png(2));
        await api('POST', '/api/sorting/run', { token });
        const callsAfterFirst = embedCalls;
        const second = await api('POST', '/api/sorting/run', { token });
        assert.equal(second.json.decided, 0);
        assert.equal(embedCalls, callsAfterFirst);
    });

    it('looks at the unsorted files again only after a folder changed, and counts them as waiting', async () => {
        const { token } = await registerOwner();
        await category(token, 'Furry');
        behaviour.scores = { Furry: 0.05 };
        for (let i = 0; i < 3; i++) await upload(token, `u${String(i)}.png`, await png(500 + i));
        await api('POST', '/api/sorting/run', { token });
        const waiting = async (): Promise<{ backlog: number; recheck: number }> => {
            const { json } = await api('GET', '/api/sorting/status', { token });
            return { backlog: json.backlog as number, recheck: json.recheck as number };
        };
        // Nothing fit, so all three stay unsorted, and nothing is waiting: pressing "Sort now" again would repeat itself.
        assert.deepEqual(await waiting(), { backlog: 0, recheck: 0 });
        const calls = embedCalls;
        const again = await api('POST', '/api/sorting/run?async=1', { token });
        assert.equal(again.json.started, false);
        assert.equal(embedCalls, calls);

        // A new folder could fit them, so they wait for another look and are counted.
        await new Promise((r) => setTimeout(r, 20));
        await category(token, 'Wolves');
        assert.deepEqual(await waiting(), { backlog: 0, recheck: 3 });
    });

    it('sends the internal service token to the vision service', async () => {
        const { token } = await registerOwner();
        await category(token, 'Furry');
        behaviour.scores = { Furry: 0.95 };
        config.vision.serviceToken = 'service-token-for-tests';
        try {
            await upload(token, 'a.png', await png(3));
            await api('POST', '/api/sorting/run', { token });
            assert.equal(seenToken, 'service-token-for-tests');
        } finally {
            config.vision.serviceToken = undefined;
        }
    });

    it('"Sort now" works through the whole backlog, not one batch', async () => {
        const { token } = await registerOwner();
        await category(token, 'Furry');
        behaviour.scores = { Furry: 0.95 };
        const before = config.sorting.batchSize;
        config.sorting.batchSize = 2;
        try {
            for (let i = 0; i < 5; i++) await upload(token, `g${String(i)}.png`, await png(40 + i));
            const run = await api('POST', '/api/sorting/run', { token });
            assert.equal(run.json.decided, 5);
            assert.equal(run.json.remaining, 0);
        } finally {
            config.sorting.batchSize = before;
        }
    });

    it('recognises a landmark, stores the guess, finds it by search and files it into a folder of that place', async () => {
        const { token } = await registerOwner();
        const paris = await category(token, 'Paris');
        behaviour.scores = { 'the Eiffel Tower in Paris': 0.9 };
        const { file } = (await upload(token, 'trip.png', await png(70))).json;
        await api('POST', '/api/sorting/run', { token });
        const after = await fileOf(token, file.id as string);
        assert.equal(after.place, 'Eiffel Tower, Paris');
        assert.equal(after.categoryId, paris);
        const found = await api('GET', '/api/search?q=eiffel', { token });
        assert.equal(found.json.files.length, 1);
    });

    it('two scheduler steps at once never double-run the backlog: exactly one process holds the lock (FR-042)', async () => {
        const { token } = await registerOwner();
        await category(token, 'Furry');
        behaviour.scores = { Furry: 0.95 };
        for (let i = 0; i < 5; i++) await upload(token, `f${String(i)}.png`, await png(20 + i));
        const results = await Promise.all([
            schedulerService.tick(true),
            schedulerService.tick(true),
        ]);
        assert.equal(
            results.filter((r) => r === null).length + results.filter((r) => r === 5).length,
            2,
        );
        assert.equal(
            results.reduce<number>((sum, r) => sum + (r ?? 0), 0),
            5,
        );
        assert.equal(embedCalls, 5);
    });

    it('sends a low-confidence file to the review queue with its suggestion (FR-043)', async () => {
        const { token } = await registerOwner();
        const furry = await category(token, 'Furry');
        behaviour.scores = { Furry: 0.4, 'something else': 0.6 };
        const { file } = (await upload(token, 'a.png', await png(3))).json;
        await api('POST', '/api/sorting/run', { token });

        const queue = (await api('GET', '/api/review', { token })).json.files;
        assert.equal(queue.length, 1);
        assert.equal(queue[0].id, file.id);
        assert.equal(queue[0].suggestedCategoryId, furry);
        assert.equal(queue[0].suggestedName, 'Furry');
        assert.equal(queue[0].categoryId, null);
    });

    it('lets the user accept, pick another category, or leave unsorted, and the item never returns (FR-044, FR-045)', async () => {
        const { token } = await registerOwner();
        const furry = await category(token, 'Furry');
        const nature = await category(token, 'Nature');
        behaviour.scores = { Furry: 0.4, Nature: 0.3 };
        const [a, b, c] = await Promise.all(
            [31, 32, 33].map(
                async (n) =>
                    (await upload(token, `f${String(n)}.png`, await png(n))).json.file.id as string,
            ),
        );
        await api('POST', '/api/sorting/run', { token });
        assert.equal((await api('GET', '/api/review', { token })).json.files.length, 3);

        assert.equal(
            (await api('POST', `/api/review/${a}`, { token, body: { action: 'accept' } })).json
                .categoryId,
            furry,
        );
        assert.equal(
            (
                await api('POST', `/api/review/${b}`, {
                    token,
                    body: { action: 'move', categoryId: nature },
                })
            ).json.categoryId,
            nature,
        );
        const left = (await api('POST', `/api/review/${c}`, { token, body: { action: 'leave' } }))
            .json;
        assert.equal(left.status, 'unsorted');
        assert.equal(left.categoryId, null);

        assert.equal((await api('GET', '/api/review', { token })).json.files.length, 0);
        const before = embedCalls;
        assert.equal((await api('POST', '/api/sorting/run', { token })).json.decided, 0);
        assert.equal(embedCalls, before);
        assert.equal(
            (await api('POST', `/api/review/${a}`, { token, body: { action: 'accept' } })).status,
            404,
        );
    });

    it('never auto-files an NSFW file into a category that may be previewed publicly (FR-037)', async () => {
        const { token } = await registerOwner();
        await api('PATCH', '/api/me', { token, body: { nsfwOptIn: true } });
        const shown = await category(token, 'Showcase', null, true);
        behaviour.scores = { Showcase: 0.99 };
        behaviour.nsfw = 0.97;
        const { file } = (await upload(token, 'a.png', await png(4))).json;
        await api('POST', '/api/sorting/run', { token });
        const after = await fileOf(token, file.id as string);
        assert.equal(after.status, 'review');
        assert.equal(after.categoryId, null);
        assert.equal(after.suggestedCategoryId, shown);
        assert.ok(after.nsfwScore > 0.9);
    });

    it('does not run the NSFW pass for an account that has not opted in (Art 9 DSGVO)', async () => {
        const { token } = await registerOwner();
        assert.equal((await api('GET', '/api/me', { token })).json.nsfwOptIn, false);
        await category(token, 'Wolves');
        behaviour.scores = { Wolves: 0.99 };
        const { file } = (await upload(token, 'a.png', await png(40))).json;
        await api('POST', '/api/sorting/run', { token });
        const after = await fileOf(token, file.id as string);
        assert.equal(nsfwCalls, 0);
        assert.equal(after.nsfwScore, null);
        assert.equal(after.status, 'sorted');
    });

    it('sends a file with no NSFW score to review instead of a public-preview category', async () => {
        const { token } = await registerOwner();
        const shown = await category(token, 'Showcase', null, true);
        behaviour.scores = { Showcase: 0.99 };
        const { file } = (await upload(token, 'a.png', await png(41))).json;
        await api('POST', '/api/sorting/run', { token });
        const after = await fileOf(token, file.id as string);
        assert.equal(after.status, 'review');
        assert.equal(after.suggestedCategoryId, shown);
    });

    it('forgets stored scores when the opt-in is withdrawn', async () => {
        const { token } = await registerOwner();
        await api('PATCH', '/api/me', { token, body: { nsfwOptIn: true } });
        await category(token, 'Wolves');
        behaviour.scores = { Wolves: 0.99 };
        const { file } = (await upload(token, 'a.png', await png(42))).json;
        await api('POST', '/api/sorting/run', { token });
        assert.ok((await fileOf(token, file.id as string)).nsfwScore !== null);
        assert.equal(
            (await api('PATCH', '/api/me', { token, body: { nsfwOptIn: false } })).json.nsfwOptIn,
            false,
        );
        assert.equal((await fileOf(token, file.id as string)).nsfwScore, null);
    });

    it('files a SFW file into the same public category normally', async () => {
        const { token } = await registerOwner();
        await api('PATCH', '/api/me', { token, body: { nsfwOptIn: true } });
        await category(token, 'Showcase', null, true);
        behaviour.scores = { Showcase: 0.99 };
        const { file } = (await upload(token, 'a.png', await png(5))).json;
        await api('POST', '/api/sorting/run', { token });
        assert.equal((await fileOf(token, file.id as string)).status, 'sorted');
    });

    it('marks non-image files as seen so they are not retried forever', async () => {
        const { token } = await registerOwner();
        await category(token, 'Docs');
        await upload(token, 'notes.txt', new Blob(['hello'], { type: 'text/plain' }));
        await api('POST', '/api/sorting/run', { token });
        assert.equal((await api('GET', '/api/sorting/status', { token })).json.backlog, 0);
    });

    it('keeps a file in the backlog when the vision service is unreachable, so the next run retries it', async () => {
        const { token } = await registerOwner();
        await category(token, 'Furry');
        await upload(token, 'a.png', await png(6));
        const real = config.vision.url;
        config.vision.url = 'http://127.0.0.1:1';
        await api('POST', '/api/sorting/run', { token });
        config.vision.url = real;
        assert.equal((await api('GET', '/api/sorting/status', { token })).json.backlog, 1);
    });

    it('reports the schedule: backlog, runs per day and whether vision is healthy', async () => {
        const { token } = await registerOwner();
        await upload(token, 'a.png', await png(7));
        const status = (await api('GET', '/api/sorting/status', { token })).json;
        assert.equal(status.backlog, 1);
        assert.equal(status.visionHealthy, true);
        assert.equal(status.runsPerDay, 10);
        assert.equal(status.autoFileThreshold, config.sorting.autoFileThreshold);
    });
    /** Waits until the background sorter has stopped, whoever started it. */
    async function settled(
        token: string,
    ): Promise<{ running: boolean; total: number; done: number }> {
        // The run is erased when it ends, so the last numbers it showed while going are what it reached.
        let last = { running: false, total: 0, done: 0 };
        for (let i = 0; i < 200; i++) {
            const { progress } = (await api('GET', '/api/sorting/status', { token })).json as {
                progress: { running: boolean; queued: boolean; total: number; done: number };
            };
            if (!progress.running && !progress.queued) return last;
            last = progress;
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('the sorter did not stop');
    }

    it('runs "Sort now" in the background, writes the run down while it goes and clears it at the end', async () => {
        const { token } = await registerOwner();
        await category(token, 'Furry');
        for (let i = 0; i < 3; i++) await upload(token, `a${String(i)}.png`, await png(20 + i));
        const started = await api('POST', '/api/sorting/run?async=1', { token });
        assert.equal(started.status, 202);
        assert.equal(started.json.started, true);
        assert.equal(started.json.total, 3);
        await settled(token);
        assert.equal((await api('GET', '/api/sorting/status', { token })).json.backlog, 0);
        assert.equal(await schedulerRepository.hasLine(), false, 'the run is cleared at the end');
    });

    /** Waits until nobody is in the sort line any more. */
    async function lineEmpty(): Promise<void> {
        for (let i = 0; i < 200 && (await schedulerRepository.hasLine()); i++)
            await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(await schedulerRepository.hasLine(), false, 'the sort line did not empty');
    }

    it('picks a turn that was cut short by a restart up again and finishes it', async () => {
        const { token, id } = await registerOwner();
        await category(token, 'Furry');
        for (let i = 0; i < 2; i++) await upload(token, `b${String(i)}.png`, await png(30 + i));
        // The server stopped in the middle of this account's turn.
        await schedulerRepository.enqueue(id, 5);
        await schedulerRepository.beginTurn(id);
        assert.equal(await schedulerService.resumeInterrupted(), true);
        await lineEmpty();
        assert.equal((await api('GET', '/api/sorting/status', { token })).json.backlog, 0);
    });

    it('does not resume anything when nobody is in the line', async () => {
        await registerOwner();
        assert.equal(await schedulerService.resumeInterrupted(), false);
    });

    it('drops a run whose turn keeps ending the process, instead of trying it on every start', async () => {
        const { token, id } = await registerOwner();
        await category(token, 'Furry');
        await upload(token, 'c.png', await png(35));
        await schedulerRepository.enqueue(id, 1);
        // Started three times in a row and never ended: the file it was on is what kills the server.
        for (let i = 0; i < 3; i++) await schedulerRepository.beginTurn(id);
        assert.equal(await schedulerService.resumeInterrupted(), true);
        await lineEmpty();
        assert.equal(
            (await api('GET', '/api/sorting/status', { token })).json.backlog,
            1,
            'the file was left alone',
        );
    });

    it('cannot be started twice: fifty presses at once make one run and every file is looked at once', async () => {
        const { token } = await registerOwner();
        await category(token, 'Furry');
        behaviour.scores = { Furry: 0.95 };
        for (let i = 0; i < 4; i++) await upload(token, `d${String(i)}.png`, await png(90 + i));
        const answers = await Promise.all(
            Array.from({ length: 50 }, () => api('POST', '/api/sorting/run?async=1', { token })),
        );
        assert.equal(answers.filter((a) => a.json.started === true).length, 1);
        await settled(token);
        assert.equal(embedCalls, 4, 'each file went through the sorter exactly once');
        assert.equal((await api('GET', '/api/sorting/status', { token })).json.backlog, 0);
    });

    it('lets the accounts take turns: whoever waited longest is next, and a turn ends at the back of the line', async () => {
        const a = await registerOwner('alice');
        const b = await registerOwner('bob');
        await schedulerRepository.enqueue(a.id, 10);
        await schedulerRepository.enqueue(b.id, 4);
        let alice = await schedulerRepository.progress(a.id);
        let bob = await schedulerRepository.progress(b.id);
        assert.deepEqual([alice.queued, alice.ahead, bob.queued, bob.ahead], [true, 0, true, 1]);

        await schedulerRepository.beginTurn(a.id);
        alice = await schedulerRepository.progress(a.id);
        bob = await schedulerRepository.progress(b.id);
        assert.deepEqual([alice.running, bob.running, bob.queued], [true, false, true]);

        await schedulerRepository.endTurn(a.id, 6);
        assert.equal((await schedulerRepository.nextInLine())?.userId, b.id);
        alice = await schedulerRepository.progress(a.id);
        bob = await schedulerRepository.progress(b.id);
        assert.deepEqual(
            [alice.running, alice.queued, alice.ahead, alice.done],
            [false, true, 1, 6],
        );
        assert.equal(bob.ahead, 0);
    });
});

describe('every account has its own sorter', () => {
    const progressOf = async (token: string): Promise<{ running: boolean; queued: boolean }> =>
        (await api('GET', '/api/sorting/status', { token })).json.progress as {
            running: boolean;
            queued: boolean;
        };
    const busy = async (token: string): Promise<boolean> => {
        const p = await progressOf(token);
        return p.running || p.queued;
    };

    it('shows each account only its own backlog', async () => {
        const a = await registerOwner('alice');
        const b = await registerOwner('bob');
        for (let i = 0; i < 2; i++) await upload(a.token, `a${String(i)}.png`, await png(40 + i));
        await upload(b.token, 'b.png', await png(50));
        assert.equal((await api('GET', '/api/sorting/status', { token: a.token })).json.backlog, 2);
        assert.equal((await api('GET', '/api/sorting/status', { token: b.token })).json.backlog, 1);
    });

    it('sorts only the files of the account that pressed "Sort now"', async () => {
        const a = await registerOwner('alice');
        const b = await registerOwner('bob');
        await category(a.token, 'Furry');
        await category(b.token, 'Furry');
        behaviour.scores = { Furry: 0.95 };
        const { file: mine } = (await upload(a.token, 'a.png', await png(60))).json;
        const { file: theirs } = (await upload(b.token, 'b.png', await png(61))).json;

        assert.equal((await api('POST', '/api/sorting/run', { token: a.token })).json.decided, 1);

        assert.equal((await fileOf(a.token, mine.id as string)).status, 'sorted');
        assert.equal(
            (await fileOf(b.token, theirs.id as string)).status,
            'unsorted',
            "alice's run left bob's file alone",
        );
        assert.equal((await api('GET', '/api/sorting/status', { token: b.token })).json.backlog, 1);
    });

    it("files a picture into its own owner's folder even when another account has one with the same name", async () => {
        const a = await registerOwner('alice');
        const b = await registerOwner('bob');
        const mineFolder = await category(a.token, 'Furry');
        const theirFolder = await category(b.token, 'Furry');
        behaviour.scores = { Furry: 0.95 };
        const { file: mine } = (await upload(a.token, 'a.png', await png(62))).json;
        const { file: theirs } = (await upload(b.token, 'b.png', await png(63))).json;
        await api('POST', '/api/sorting/run', { token: a.token });
        await api('POST', '/api/sorting/run', { token: b.token });
        assert.equal((await fileOf(a.token, mine.id as string)).categoryId, mineFolder);
        assert.equal((await fileOf(b.token, theirs.id as string)).categoryId, theirFolder);
    });

    it('keeps a run to its account: the other one sees no bar, is not blocked, and can run its own', async () => {
        const a = await registerOwner('alice');
        const b = await registerOwner('bob');
        await category(a.token, 'Furry');
        await category(b.token, 'Furry');
        for (let i = 0; i < 3; i++) await upload(a.token, `a${String(i)}.png`, await png(70 + i));
        await upload(b.token, 'b.png', await png(80));
        assert.equal(
            (await api('POST', '/api/sorting/run?async=1', { token: a.token })).json.started,
            true,
        );
        assert.equal(
            (await progressOf(b.token)).running,
            false,
            "bob sees no bar while alice's files are being sorted",
        );
        const bobs = await api('POST', '/api/sorting/run?async=1', { token: b.token });
        assert.equal(bobs.json.started, true, "alice's run does not block bob");
        assert.equal(bobs.json.total, 1, "and bob's run covers bob's file only");
        for (let i = 0; i < 100 && ((await busy(a.token)) || (await busy(b.token))); i++)
            await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal((await api('GET', '/api/sorting/status', { token: a.token })).json.backlog, 0);
        assert.equal((await api('GET', '/api/sorting/status', { token: b.token })).json.backlog, 0);
    });
});

describe('learning from what the person filed', () => {
    const exampleCount = async (): Promise<number> =>
        Number((await getPool().query('SELECT count(*) AS n FROM sorting_examples')).rows[0]?.n);

    it('files a new picture where the person put similar ones, against what the labels say', async () => {
        const { token } = await registerOwner();
        const party = await category(token, 'Matura feier');
        const furry = await category(token, 'Furry');
        // The picture model prefers the party folder for every picture, as it did for the person's real ones.
        behaviour.scores = { 'Matura feier': 0.8, Furry: 0.05 };
        const ids: string[] = [];
        for (let i = 0; i < 3; i++)
            ids.push(
                (await upload(token, `w${String(i)}.png`, await png(200 + i))).json.file
                    .id as string,
            );
        await api('POST', '/api/sorting/run', { token });
        for (const id of ids) assert.equal((await fileOf(token, id)).categoryId, party);

        // The person moves them to Furry; that is remembered.
        const moved = await api('POST', '/api/files/move', {
            token,
            body: { ids, categoryId: furry },
        });
        assert.equal(moved.json.moved, 3);
        assert.equal(await exampleCount(), 3);

        const next = (await upload(token, 'next.png', await png(210))).json.file.id as string;
        await api('POST', '/api/sorting/run', { token });
        const after = await fileOf(token, next);
        assert.equal(after.status, 'sorted');
        assert.equal(after.categoryId, furry);
    });

    it('files a picture next to the others taken the same day, even when nothing in it looks alike', async () => {
        const { token } = await registerOwner();
        const trip = await category(token, 'Hafner trip');
        behaviour.scores = {};
        // Four pictures of one day already sit in the folder (put there without teaching the sorter anything else).
        for (let i = 0; i < 4; i++) {
            const { file } = (
                await upload(token, `Screenshot_20260801_10000${String(i)}.png`, await png(400 + i))
            ).json;
            await getPool().query(
                "UPDATE files SET category_id = $2, status = 'sorted', classified_at = now() WHERE id = $1",
                [file.id, trip],
            );
        }
        const sameDay = (await upload(token, 'photo 2026-08-01 at 18.30.png', await png(410))).json
            .file.id as string;
        const otherDay = (await upload(token, 'photo 2026-09-15 at 09.10.png', await png(411))).json
            .file.id as string;
        await api('POST', '/api/sorting/run', { token });
        assert.equal((await fileOf(token, sameDay)).categoryId, trip);
        assert.equal((await fileOf(token, otherDay)).categoryId, null, 'another day says nothing');
    });

    it('teaches from a whole folder once, and answers 404 for a folder that does not exist', async () => {
        const { token } = await registerOwner();
        const party = await category(token, 'Party');
        behaviour.scores = { Party: 0.9 };
        for (let i = 0; i < 3; i++) await upload(token, `t${String(i)}.png`, await png(300 + i));
        await api('POST', '/api/sorting/run', { token });
        assert.equal(await exampleCount(), 0);
        const first = await api('POST', `/api/categories/${String(party)}/teach`, { token });
        assert.equal(first.json.taught, 3);
        assert.equal(await exampleCount(), 3);
        const again = await api('POST', `/api/categories/${String(party)}/teach`, { token });
        assert.equal(again.json.taught, 0);
        const theirs = await api('POST', '/api/categories/999999/teach', { token });
        assert.equal(theirs.status, 404);
    });

    it('forgets an example when the person moves the file back to Unsorted, and replaces it on a later move', async () => {
        const { token } = await registerOwner();
        const a = await category(token, 'A');
        const b = await category(token, 'B');
        const { file } = (await upload(token, 'x.png', await png(220))).json;
        await api('PATCH', `/api/files/${file.id as string}`, { token, body: { categoryId: a } });
        assert.equal(await exampleCount(), 1);
        await api('PATCH', `/api/files/${file.id as string}`, { token, body: { categoryId: b } });
        const rows = await getPool().query('SELECT category_id FROM sorting_examples');
        assert.equal(rows.rows.length, 1);
        assert.equal(String(rows.rows[0]?.category_id), b);
        await api('PATCH', `/api/files/${file.id as string}`, {
            token,
            body: { categoryId: null },
        });
        assert.equal(await exampleCount(), 0);
    });

    it('keeps what it was taught when everything is unsorted again, and loses it with the folder', async () => {
        const { token } = await registerOwner();
        const a = await category(token, 'A');
        const { file } = (await upload(token, 'x.png', await png(230))).json;
        await api('PATCH', `/api/files/${file.id as string}`, { token, body: { categoryId: a } });
        await api('POST', '/api/sorting/unsort-all', { token });
        assert.equal(await exampleCount(), 1, 'clearing where files sit does not clear the lesson');
        await api('DELETE', `/api/categories/${String(a)}`, { token });
        assert.equal(await exampleCount(), 0, 'a deleted folder has nothing left to teach');
    });

    it('does not count a move the system makes on its own', async () => {
        const { token } = await registerOwner();
        const a = await category(token, 'A');
        const { file } = (await upload(token, 'x.png', await png(240))).json;
        const { fileRepository } = await import('../../src/repository/file.repository.ts');
        const user = (await getPool().query('SELECT user_id FROM files WHERE id = $1', [file.id]))
            .rows[0]?.user_id as string;
        await fileRepository.setCategory(user, file.id as string, a, undefined, { teach: false });
        assert.equal(await exampleCount(), 0);
        await fileRepository.setCategory(user, file.id as string, a);
        assert.equal(await exampleCount(), 1);
    });

    it('stops suggesting a folder the person turned down for a picture, for pictures like it', async () => {
        const { token } = await registerOwner();
        const party = await category(token, 'Matura feier');
        // Not sure enough to file it, sure enough to suggest it: the wrong guess the person saw in Review.
        behaviour.scores = { 'Matura feier': 0.4 };
        const first = (await upload(token, 'one.png', await png(300))).json.file.id as string;
        await api('POST', '/api/sorting/run', { token });
        const asked = await fileOf(token, first);
        assert.equal(asked.status, 'review');
        assert.equal(asked.suggestedCategoryId, party);

        // "Not this folder": leave it unsorted.
        const left = await api('POST', `/api/review/${first}`, {
            token,
            body: { action: 'leave' },
        });
        assert.equal(left.status, 200);
        const rejected = await getPool().query('SELECT category_id FROM sorting_rejections');
        assert.deepEqual(
            rejected.rows.map((r) => String(r.category_id)),
            [party],
        );

        const next = (await upload(token, 'two.png', await png(301))).json.file.id as string;
        await api('POST', '/api/sorting/run', { token });
        const after = await fileOf(token, next);
        assert.equal(after.status, 'unsorted', 'no longer offered the folder that was turned down');
        assert.equal(after.suggestedCategoryId, null);
    });

    it('remembers the folder that was turned down when a suggestion is moved elsewhere, and forgets it when the picture is filed there', async () => {
        const { token } = await registerOwner();
        const party = await category(token, 'Matura feier');
        const furry = await category(token, 'Furry');
        behaviour.scores = { 'Matura feier': 0.4 };
        const id = (await upload(token, 'one.png', await png(310))).json.file.id as string;
        await api('POST', '/api/sorting/run', { token });
        await api('POST', `/api/review/${id}`, {
            token,
            body: { action: 'move', categoryId: furry },
        });
        const rejected = async (): Promise<string[]> =>
            (await getPool().query('SELECT category_id FROM sorting_rejections')).rows.map((r) =>
                String(r.category_id),
            );
        assert.deepEqual(await rejected(), [party]);
        const filed = await getPool().query('SELECT category_id FROM sorting_examples');
        assert.deepEqual(
            filed.rows.map((r) => String(r.category_id)),
            [furry],
        );

        // Changing its mind: filing it under the folder it first turned down takes the refusal back.
        await api('PATCH', `/api/files/${id}`, { token, body: { categoryId: party } });
        assert.deepEqual(await rejected(), []);
    });
});
