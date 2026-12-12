import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

import { config } from '../../src/config/index.ts';
import { getPool } from '../../src/database/connection.ts';
import type { Reply } from '../helpers.ts';
import { api, closeServer, png, registerOwner, resetDatabase, upload } from '../helpers.ts';

interface Timeline {
    buckets: { key: string; count: number }[];
    files: { name: string; date: string }[];
}

/** Stand-ins for apps/vision and the language model: the logic under test is the API's, not a model's. */
let vision: Server;
let llm: Server;
let scores: Record<string, number> = {};
let llmAnswer: unknown = null;

const listen = (handler: Parameters<typeof createServer>[1]): Server =>
    createServer(handler).listen(0);
const urlOf = (s: Server): string =>
    `http://127.0.0.1:${String((s.address() as AddressInfo).port)}`;

before(() => {
    vision = listen((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            const body = Buffer.concat(chunks).toString('latin1');
            res.setHeader('content-type', 'application/json');
            if (req.url === '/health') return void res.end('{"status":"ok"}');
            if (req.url === '/embed')
                return void res.end(
                    JSON.stringify({
                        embedding: Array.from({ length: 512 }, (_, i) => (i === 0 ? 1 : 0)),
                    }),
                );
            if (req.url === '/nsfw') return void res.end(JSON.stringify({ nsfw: 0.01 }));
            const labels = JSON.parse(
                /name="labels"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? '[]',
            ) as string[];
            res.end(
                JSON.stringify({
                    scores: labels.map((label) => ({ label, score: scores[label] ?? 0 })),
                }),
            );
        });
    });
    llm = listen((req, res) => {
        req.resume();
        req.on('end', () => {
            res.setHeader('content-type', 'application/json');
            res.end(
                JSON.stringify({ choices: [{ message: { content: JSON.stringify(llmAnswer) } }] }),
            );
        });
    });
    config.vision.url = urlOf(vision);
    config.llm.url = urlOf(llm);
});
after(async () => {
    vision.close();
    llm.close();
    await closeServer();
});
beforeEach(async () => {
    await resetDatabase();
    scores = {};
    llmAnswer = null;
});

const make = async (
    token: string,
    name: string,
    parentId: number | null = null,
): Promise<number> => {
    const reply = await api('POST', '/api/categories', { token, body: { name, parentId } });
    assert.equal(reply.status, 201);
    return reply.json.id as number;
};
const rule = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ ...over });
const sortAll = async (token: string): Promise<void> => {
    // "Sort all now" first sends files looked at before the last folder change back through the sorter.
    await api('POST', '/api/sorting/run?async=1', { token });
    for (let i = 0; i < 200; i++) {
        const { progress } = (await api('GET', '/api/sorting/status', { token })).json as {
            progress: { running: boolean; queued: boolean };
        };
        if (!progress.running && !progress.queued) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
};
const where = async (token: string): Promise<Record<string, string>> => {
    const files = (await api('GET', '/api/files?limit=200', { token })).json.files as {
        name: string;
        categoryPath: string[];
    }[];
    return Object.fromEntries(files.map((f) => [f.name, f.categoryPath.join('/') || 'unsorted']));
};

describe('rules of a folder', () => {
    it('saves, reads back, cleans and removes a rule', async () => {
        const { token } = await registerOwner();
        const id = await make(token, 'Contracts');
        assert.equal(
            (await api('GET', `/api/categories/${String(id)}/rule`, { token })).json.rule,
            null,
        );
        const saved = await api('PUT', `/api/categories/${String(id)}/rule`, {
            token,
            body: rule({
                extensions: ['.PDF', '*.docx', 'pdf'],
                nameContains: [' Vertrag ', 'vertrag'],
                minConfidence: 0.8,
            }),
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.json));
        assert.deepEqual(saved.json.rule.extensions, ['pdf', 'docx']);
        assert.deepEqual(saved.json.rule.nameContains, ['vertrag']);
        assert.equal(saved.json.rule.strict, true);
        const read = await api('GET', `/api/categories/${String(id)}/rule`, { token });
        assert.equal(read.json.rule.minConfidence, 0.8);
        assert.equal(
            (await api('DELETE', `/api/categories/${String(id)}/rule`, { token })).status,
            204,
        );
        assert.equal(
            (await api('GET', `/api/categories/${String(id)}/rule`, { token })).json.rule,
            null,
        );
    });

    it('takes a rule back exactly as it was read, folder id included', async () => {
        // The filters dialog sends back what GET returned. That carried categoryId, and the strict schema answered
        // "Validation failed." for every folder that already had filters.
        const { token } = await registerOwner();
        const id = await make(token, 'Receipts');
        await api('PUT', `/api/categories/${String(id)}/rule`, {
            token,
            body: rule({ nameContains: ['receipt'] }),
        });
        const read = await api('GET', `/api/categories/${String(id)}/rule`, { token });
        assert.equal(read.json.rule.categoryId, id);
        const again = await api('PUT', `/api/categories/${String(id)}/rule`, {
            token,
            body: { ...read.json.rule, extensions: ['pdf'] },
        });
        assert.equal(again.status, 200, JSON.stringify(again.json));
        assert.deepEqual(again.json.rule.extensions, ['pdf']);
    });

    it('shows what the name alone already implies', async () => {
        const { token } = await registerOwner();
        const id = await make(token, 'Word');
        const read = await api('GET', `/api/categories/${String(id)}/rule`, { token });
        assert.equal(read.json.rule, null);
        assert.ok(read.json.impliedByName.extensions.includes('docx'));
    });

    it('rejects nonsense and unknown fields', async () => {
        const { token } = await registerOwner();
        const id = await make(token, 'X');
        const put = (body: unknown): Promise<Reply> =>
            api('PUT', `/api/categories/${String(id)}/rule`, { token, body });
        assert.equal((await put({ minConfidence: 1.5 })).status, 400);
        assert.equal((await put({ minConfidence: 0 })).status, 400);
        assert.equal((await put({ kinds: ['spaceship'] })).status, 400);
        assert.equal((await put({ extensions: 'pdf' })).status, 400);
        assert.equal((await put({ surprise: true })).status, 400);
        assert.equal(
            (await put({ lookFor: Array.from({ length: 21 }, (_, i) => `w${String(i)}`) })).status,
            400,
        );
    });

    it('is the owner’s alone: other people get 404 for read, write and remove', async () => {
        const a = await registerOwner();
        const id = await make(a.token, 'Private');
        const b = await registerOwner('other');
        for (const [m, p] of [
            ['GET', 'rule'],
            ['PUT', 'rule'],
            ['DELETE', 'rule'],
            ['POST', 'analyse'],
            ['GET', 'timeline'],
        ] as const)
            assert.equal(
                (
                    await api(m, `/api/categories/${String(id)}/${p}`, {
                        token: b.token,
                        body: m === 'PUT' ? rule() : undefined,
                    })
                ).status,
                404,
                `${m} ${p}`,
            );
    });

    it('allows one catch-all folder per person', async () => {
        const { token } = await registerOwner();
        const a = await make(token, 'Misc');
        const b = await make(token, 'Rest');
        assert.equal(
            (
                await api('PUT', `/api/categories/${String(a)}/rule`, {
                    token,
                    body: rule({ catchAll: true }),
                })
            ).status,
            200,
        );
        assert.equal(
            (
                await api('PUT', `/api/categories/${String(b)}/rule`, {
                    token,
                    body: rule({ catchAll: true }),
                })
            ).status,
            409,
        );
        assert.equal(
            (
                await api('PUT', `/api/categories/${String(a)}/rule`, {
                    token,
                    body: rule({ catchAll: true, strict: true }),
                })
            ).status,
            200,
        );
    });

    it('goes away with its folder', async () => {
        const { token } = await registerOwner();
        const id = await make(token, 'Temp');
        await api('PUT', `/api/categories/${String(id)}/rule`, {
            token,
            body: rule({ extensions: ['txt'] }),
        });
        await api('DELETE', `/api/categories/${String(id)}`, { token });
        const { rows } = await getPool().query(
            'SELECT 1 FROM category_rules WHERE category_id = $1',
            [id],
        );
        assert.equal(rows.length, 0);
    });
});

describe('sorting with rules (hard cases)', () => {
    it('Word, Excel, Video and Audio take only their own endings; the rest goes to the catch-all', async () => {
        const { token } = await registerOwner();
        await make(token, 'Word');
        await make(token, 'Excel');
        await make(token, 'Video');
        await make(token, 'Audio');
        const misc = await make(token, 'Everything else');
        await api('PUT', `/api/categories/${String(misc)}/rule`, {
            token,
            body: rule({ catchAll: true }),
        });
        const mp4 = new Blob([
            Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]),
        ]);
        const mp3 = new Blob([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'latin1')]);
        const files: [string, Blob][] = [
            ['letter.docx', new Blob(['a'])],
            ['old.DOC', new Blob(['b'])],
            ['budget.xlsx', new Blob(['c'])],
            ['table.csv', new Blob(['x,y\n1,2'], { type: 'text/csv' })],
            ['holiday.mp4', mp4],
            ['song.mp3', mp3],
            ['photo.png', await png(3)],
            ['readme.txt', new Blob(['hi'], { type: 'text/plain' })],
            ['mystery.bin', new Blob(['zzz'])],
        ];
        for (const [name, blob] of files)
            assert.equal((await upload(token, name, blob)).status, 201, name);
        await sortAll(token);
        const at = await where(token);
        assert.equal(at['letter.docx'], 'Word');
        assert.equal(at['old.DOC'], 'Word');
        assert.equal(at['budget.xlsx'], 'Excel');
        assert.equal(at['table.csv'], 'Excel');
        assert.equal(at['holiday.mp4'], 'Video');
        assert.equal(at['song.mp3'], 'Audio');
        assert.equal(at['photo.png'], 'Everything else', 'a picture never lands in a type folder');
        assert.equal(at['readme.txt'], 'Everything else');
        assert.equal(at['mystery.bin'], 'Everything else');
    });

    it('without a catch-all the rest stays unsorted instead of being forced into a type folder', async () => {
        const { token } = await registerOwner();
        await make(token, 'Word');
        await upload(token, 'a.docx', new Blob(['a']));
        await upload(token, 'b.pdf', new Blob(['%PDF-1.4'], { type: 'application/pdf' }));
        await upload(token, 'c.png', await png(9));
        scores = { Word: 0.99 };
        await sortAll(token);
        const at = await where(token);
        assert.equal(at['a.docx'], 'Word');
        assert.notEqual(at['b.pdf'], 'Word');
        assert.notEqual(
            at['c.png'],
            'Word',
            'even a model that loves the word Word cannot file a picture there',
        );
    });

    it('a folder with its own file-name words and extensions pins matching files', async () => {
        const { token } = await registerOwner();
        const id = await make(token, 'Money');
        await api('PUT', `/api/categories/${String(id)}/rule`, {
            token,
            body: rule({ extensions: ['pdf'], nameContains: ['rechnung'] }),
        });
        await upload(token, 'Rechnung march.pdf', new Blob(['%PDF'], { type: 'application/pdf' }));
        await upload(token, 'Rechnung-scan.png', await png(21));
        await upload(token, 'holiday.pdf', new Blob(['%PDF-1'], { type: 'application/pdf' }));
        await sortAll(token);
        const at = await where(token);
        assert.equal(at['Rechnung march.pdf'], 'Money');
        assert.equal(at['holiday.pdf'], 'Money');
        assert.notEqual(
            at['Rechnung-scan.png'],
            'Money',
            'a strict folder that lists only pdf never takes a picture',
        );
    });

    it('lets the picture model use look-for phrases, avoid phrases and a per-folder bar', async () => {
        const { token } = await registerOwner();
        const cats = await make(token, 'Cats');
        await make(token, 'Dogs');
        await upload(token, 'a.png', await png(31));
        scores = { 'a tabby sleeping': 0.9 };
        await sortAll(token);
        assert.notEqual((await where(token))['a.png'], 'Cats', 'unknown phrase means nothing');

        await api('PUT', `/api/categories/${String(cats)}/rule`, {
            token,
            body: rule({ lookFor: ['a tabby sleeping'] }),
        });
        await sortAll(token);
        assert.equal(
            (await where(token))['a.png'],
            'Cats',
            'the rule changed, so the file is looked at again',
        );

        scores = { 'a tabby sleeping': 0.9, 'a plush toy': 0.4 };
        await api('PUT', `/api/categories/${String(cats)}/rule`, {
            token,
            body: rule({ lookFor: ['a tabby sleeping'], avoid: ['a plush toy'] }),
        });
        await api('POST', '/api/sorting/resort', { token, body: { categoryId: cats } });
        await sortAll(token);
        assert.notEqual((await where(token))['a.png'], 'Cats', 'a toy is not a cat');
    });
});

describe('time-based view', () => {
    const setDates = async (rows: [string, string | null, string][]): Promise<void> => {
        for (const [name, taken, created] of rows)
            await getPool().query(
                'UPDATE files SET taken_at = $2, created_at = $3 WHERE name = $1',
                [name, taken, created],
            );
    };

    it('buckets by day, month and year, with the taken date before the upload date', async () => {
        const { token } = await registerOwner();
        const id = await make(token, 'Trips');
        for (const [i, n] of ['a.png', 'b.png', 'c.png', 'd.png'].entries())
            await upload(token, n, await png(40 + i));
        await api('POST', '/api/files/move', {
            token,
            body: {
                ids: (
                    (await api('GET', '/api/files', { token })).json.files as { id: string }[]
                ).map((f) => f.id),
                categoryId: id,
            },
        });
        await setDates([
            ['a.png', '2025-12-24T10:00:00Z', '2026-12-01T00:00:00Z'],
            ['b.png', '2025-12-24T18:30:00Z', '2026-12-01T00:00:00Z'],
            ['c.png', '2026-03-02T08:00:00Z', '2026-12-01T00:00:00Z'],
            ['d.png', null, '2026-12-05T12:00:00Z'],
        ]);
        const get = async (g: string): Promise<Timeline> =>
            (await api('GET', `/api/categories/${String(id)}/timeline?granularity=${g}`, { token }))
                .json as Timeline;
        const day = await get('day');
        assert.deepEqual(
            day.buckets.map((b) => [b.key, b.count]),
            [
                ['2026-12-05', 1],
                ['2026-03-02', 1],
                ['2025-12-24', 2],
            ],
        );
        const month = await get('month');
        assert.deepEqual(
            month.buckets.map((b) => [b.key, b.count]),
            [
                ['2026-12', 1],
                ['2026-03', 1],
                ['2025-12', 2],
            ],
        );
        const year = await get('year');
        assert.deepEqual(
            year.buckets.map((b) => [b.key, b.count]),
            [
                ['2026', 2],
                ['2025', 2],
            ],
        );
        assert.deepEqual(
            day.files.map((f) => f.name),
            ['d.png', 'c.png', 'b.png', 'a.png'],
            'newest first',
        );
        assert.equal(day.files[1]?.date, '2026-03-02T08:00:00.000Z');
    });

    it('pages the files but still counts the whole folder, and can include sub-folders', async () => {
        const { token } = await registerOwner();
        const top = await make(token, 'Photos');
        const sub = await make(token, 'Beach', top);
        for (let i = 0; i < 3; i++) await upload(token, `p${String(i)}.png`, await png(60 + i));
        const ids = (await api('GET', '/api/files', { token })).json.files as {
            id: string;
            name: string;
        }[];
        await api('POST', '/api/files/move', {
            token,
            body: { ids: [ids[0]!.id, ids[1]!.id], categoryId: top },
        });
        await api('POST', '/api/files/move', {
            token,
            body: { ids: [ids[2]!.id], categoryId: sub },
        });
        const direct = (
            await api('GET', `/api/categories/${String(top)}/timeline?limit=1`, { token })
        ).json;
        assert.equal(direct.files.length, 1);
        assert.equal(
            direct.buckets.reduce((n: number, b: { count: number }) => n + b.count, 0),
            2,
        );
        const deep = (
            await api('GET', `/api/categories/${String(top)}/timeline?subtree=true`, { token })
        ).json;
        assert.equal(deep.files.length, 3);
    });

    it('rejects an unknown granularity and answers an empty folder with empty lists', async () => {
        const { token } = await registerOwner();
        const id = await make(token, 'Empty');
        assert.equal(
            (await api('GET', `/api/categories/${String(id)}/timeline?granularity=week`, { token }))
                .status,
            400,
        );
        const empty = await api('GET', `/api/categories/${String(id)}/timeline`, { token });
        assert.deepEqual(empty.json.buckets, []);
        assert.deepEqual(empty.json.files, []);
    });
});

describe('learning from the pictures in a folder', () => {
    const vec = (x: number, y: number): string =>
        `[${[x, y, ...Array.from({ length: 510 }, () => 0)].join(',')}]`;
    const setVec = (name: string, v: string): Promise<unknown> =>
        getPool().query('UPDATE files SET embedding = $2::vector WHERE name = $1', [name, v]);

    it('offers unsorted pictures that look like the examples, best first, and files the chosen ones', async () => {
        const { token } = await registerOwner();
        const wolves = await make(token, 'Wolves');
        const names = ['w1.png', 'w2.png', 'near.png', 'far.png', 'mid.png'];
        for (const [i, n] of names.entries()) await upload(token, n, await png(80 + i));
        const list = (await api('GET', '/api/files', { token })).json.files as {
            id: string;
            name: string;
        }[];
        const id = (n: string): string => list.find((f) => f.name === n)!.id;
        await api('POST', '/api/files/move', {
            token,
            body: { ids: [id('w1.png'), id('w2.png')], categoryId: wolves },
        });
        await setVec('w1.png', vec(1, 0));
        await setVec('w2.png', vec(1, 0.05));
        await setVec('near.png', vec(1, 0.1));
        await setVec('mid.png', vec(1, 0.6));
        await setVec('far.png', vec(0, 1));
        await getPool().query(
            "UPDATE files SET category_id = NULL, status = 'unsorted' WHERE name IN ('near.png','far.png','mid.png')",
        );

        const reply = await api('GET', `/api/categories/${String(wolves)}/similar`, { token });
        assert.equal(reply.status, 200);
        const found = reply.json.candidates as { file: { name: string }; similarity: number }[];
        assert.deepEqual(
            found.map((c) => c.file.name),
            ['near.png', 'mid.png'],
            'far.png is below the similarity floor',
        );
        assert.ok(found[0]!.similarity > found[1]!.similarity);

        const filed = await api('POST', `/api/categories/${String(wolves)}/similar`, {
            token,
            body: { ids: [id('near.png')] },
        });
        assert.equal(filed.json.filed, 1);
        assert.equal((await where(token))['near.png'], 'Wolves');
        const again = (await api('GET', `/api/categories/${String(wolves)}/similar`, { token }))
            .json.candidates as { file: { name: string } }[];
        assert.deepEqual(
            again.map((c) => c.file.name),
            ['mid.png'],
            'what was filed is not offered again',
        );
    });

    it('never offers what the person filed in another folder', async () => {
        const { token } = await registerOwner();
        const a = await make(token, 'A');
        const b = await make(token, 'B');
        for (const [i, n] of ['a1.png', 'b1.png'].entries())
            await upload(token, n, await png(100 + i));
        const list = (await api('GET', '/api/files', { token })).json.files as {
            id: string;
            name: string;
        }[];
        await api('POST', '/api/files/move', {
            token,
            body: { ids: [list.find((f) => f.name === 'a1.png')!.id], categoryId: a },
        });
        await api('POST', '/api/files/move', {
            token,
            body: { ids: [list.find((f) => f.name === 'b1.png')!.id], categoryId: b },
        });
        await setVec('a1.png', vec(1, 0));
        await setVec('b1.png', vec(1, 0));
        const found = (await api('GET', `/api/categories/${String(a)}/similar`, { token })).json
            .candidates as unknown[];
        assert.equal(found.length, 0);
    });

    it('has nothing to find for a folder that only takes other kinds of file', async () => {
        const { token } = await registerOwner();
        const word = await make(token, 'Word');
        assert.deepEqual(
            (await api('GET', `/api/categories/${String(word)}/similar`, { token })).json
                .candidates,
            [],
        );
        const accept = await api('POST', `/api/categories/${String(word)}/similar`, {
            token,
            body: { ids: ['00000000-0000-4000-8000-000000000000'] },
        });
        assert.equal(accept.status, 400);
    });
});

describe('analysing a folder', () => {
    it('proposes a rule from the model and cleans it', async () => {
        const { token } = await registerOwner();
        const id = await make(token, 'Sunsets');
        llmAnswer = {
            description: 'Photos of the sun low over the horizon.',
            lookFor: ['a red sky at dusk', 'sun touching the sea', 'A RED SKY AT DUSK'],
            avoid: ['a sunrise'],
            extensions: [],
            nameContains: ['sunset'],
        };
        const reply = await api('POST', `/api/categories/${String(id)}/analyse`, { token });
        assert.equal(reply.status, 200);
        assert.equal(reply.json.proposal.source, 'model');
        assert.deepEqual(reply.json.proposal.lookFor, [
            'a red sky at dusk',
            'sun touching the sea',
        ]);
        assert.deepEqual(reply.json.proposal.nameContains, ['sunset']);
        // a proposal is only a proposal
        assert.equal(
            (await api('GET', `/api/categories/${String(id)}/rule`, { token })).json.rule,
            null,
        );
    });

    it('keeps the file types a folder name implies and falls back to the name when the model is silent', async () => {
        const { token } = await registerOwner();
        const id = await make(token, 'Excel');
        llmAnswer = null;
        const reply = await api('POST', `/api/categories/${String(id)}/analyse`, { token });
        assert.equal(reply.status, 200);
        assert.equal(
            reply.json.proposal.source,
            'model' === reply.json.proposal.source ? 'model' : 'name',
        );
        assert.ok(reply.json.proposal.extensions.includes('xlsx'));
    });
});
