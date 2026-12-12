import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { dateFromName } from '../src/lib/file-date.ts';

const iso = (name: string): string | null => dateFromName(name)?.toISOString() ?? null;

describe('date in a file name', () => {
    it('reads the formats phones and screenshot tools write', () => {
        assert.equal(iso('20260828_222841.jpg'), '2026-08-28T22:28:41.000Z');
        assert.equal(
            iso('Screenshot_20260827_105434_TradeRepublic.jpg'),
            '2026-08-27T10:54:34.000Z',
        );
        assert.equal(iso('IMG-20260827-WA0001.jpg'), '2026-08-27T00:00:00.000Z');
        assert.equal(iso('Screenshot 2026-08-27 at 10.54.34.png'), '2026-08-27T10:54:34.000Z');
        assert.equal(iso('PXL_20261105_143012345.jpg')?.slice(0, 10), '2026-11-05');
    });

    it('ignores numbers that only look like a date', () => {
        assert.equal(iso('photo.jpg'), null);
        assert.equal(iso('1234567890123.jpg'), null);
        assert.equal(iso('20261340_000000.jpg'), null);
        assert.equal(iso('19990101.jpg'), null);
        assert.equal(iso('Rechnung 20310101.pdf'), null);
    });
});
