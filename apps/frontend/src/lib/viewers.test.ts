import { gzipSync } from 'fflate';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { notebookHtml } from './notebook.ts';
import { listTar } from './tar-list.ts';

const header = (name: string, size: number, type = '0'): Uint8Array => {
    const h = new Uint8Array(512);
    h.set(new TextEncoder().encode(name), 0);
    h.set(new TextEncoder().encode(size.toString(8).padStart(11, '0')), 124);
    h[156] = type.charCodeAt(0);
    return h;
};

const tar = (): Uint8Array => {
    const body = new Uint8Array(512);
    return Uint8Array.from([
        ...header('docs/', 0, '5'),
        ...header('docs/a.txt', 5),
        ...body,
        ...new Uint8Array(1024),
    ]);
};

describe('listTar', () => {
    it('lists files, skips directories', async () => {
        assert.deepEqual(await listTar(new Blob([tar()]), false), [
            { name: 'docs/a.txt', size: 5 },
        ]);
    });
    it('reads gzipped archives', async () => {
        assert.equal((await listTar(new Blob([gzipSync(tar())]), true)).length, 1);
    });
});

describe('notebookHtml', () => {
    it('renders markdown, escapes code and keeps output text', async () => {
        const nb = JSON.stringify({
            cells: [
                { cell_type: 'markdown', source: ['# Title'] },
                {
                    cell_type: 'code',
                    source: ['a < b'],
                    outputs: [{ output_type: 'stream', text: ['ok'] }],
                },
            ],
        });
        const html = await notebookHtml(nb);
        assert.match(html, /<h1/);
        assert.match(html, /a &lt; b/);
        assert.match(html, /ok/);
    });
});
