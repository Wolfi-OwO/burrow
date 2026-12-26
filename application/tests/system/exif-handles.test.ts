import assert from 'node:assert/strict';
import { mkdtemp, readdir, readlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import sharp from 'sharp';

import { readExif } from '../../src/lib/exif.ts';

// Reads /proc, so it can only tell on Linux.
test('reading a picture leaves no file open', { skip: process.platform !== 'linux' }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'exif-'));
    try {
        for (const format of ['png', 'jpeg'] as const) {
            const path = join(dir, `a.${format}`);
            await sharp({ create: { width: 8, height: 8, channels: 3, background: '#c33' } })
                .toFormat(format)
                .toFile(path);
            await readExif(path);
        }
        const targets = await Promise.all(
            (await readdir('/proc/self/fd')).map((fd) =>
                readlink(`/proc/self/fd/${fd}`).catch(() => ''),
            ),
        );
        assert.deepEqual(
            targets.filter((target) => target.startsWith(dir)),
            [],
        );
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
