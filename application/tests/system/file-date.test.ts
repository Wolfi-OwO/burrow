import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { dateFromName, pickDate } from '../../src/lib/file-date.ts';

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
        assert.equal(iso('9234567890123.jpg'), null);
        assert.equal(iso('20261340_000000.jpg'), null);
        assert.equal(iso('19990101.jpg'), null);
        assert.equal(iso('Rechnung 20310101.pdf'), null);
    });

    it("takes the name first, then the picture's own data, then the device's modified time", () => {
        const inside = new Date('2024-05-05T10:00:00Z');
        const device = new Date('2025-01-01T10:00:00Z');
        assert.deepEqual(pickDate('20230115_113854.jpg', inside, device), {
            date: new Date('2023-01-15T11:38:54Z'),
            source: 'name',
        });
        assert.equal(pickDate('holiday.jpg', inside, device)?.source, 'metadata');
        assert.equal(pickDate('holiday.jpg', null, device)?.source, 'modified');
        assert.equal(pickDate('holiday.jpg', null, null), null);
    });

    it('does not believe a date that cannot be right', () => {
        const now = new Date('2026-12-12T12:00:00Z');
        assert.equal(pickDate('a.jpg', new Date('1970-01-01T00:00:00Z'), null, now), null);
        assert.equal(pickDate('a.jpg', null, new Date('2031-01-01T00:00:00Z'), now), null);
        assert.equal(pickDate('a.jpg', new Date('invalid'), null, now), null);
    });

    it('finds the date in the file names phones, messengers and screenshot tools write', () => {
        const day = (name: string): string | undefined =>
            dateFromName(name)?.toISOString().slice(0, 10);
        assert.equal(day('Screenshot_20221211_231027_Opera GX.jpg'), '2022-12-11');
        assert.equal(day('IMG-20221225-WA0000.jpg'), '2022-12-25');
        assert.equal(day('SmartSelect_20221212_171306_Gallery.jpg'), '2022-12-12');
        assert.equal(day('20221020_103707.jpg'), '2022-10-20');
        assert.equal(day('IMG-20230109-WA0008.jpeg'), '2023-01-09');
        assert.equal(day('RDT_20230105_1230467955795697824976904.jpg'), '2023-01-05');
        assert.equal(day('Bildschirmfoto vom 2025-03-12 20-01-42.png'), '2025-03-12');
        assert.equal(day('thumbnail_Screenshot_20260827_093423_TradeRepublic.jpg'), '2026-08-27');
        assert.equal(day('1000011231.jpg'), undefined);
    });

    it('finds a date written day first, with the month spelled out, or as a Unix time', () => {
        const day = (name: string): string | undefined =>
            dateFromName(name)?.toISOString().slice(0, 10);
        assert.equal(day('Foto 15.01.2023.jpg'), '2023-01-15');
        assert.equal(day('scan_5-3-2022.pdf'), '2022-03-05');
        assert.equal(day('Screenshot 15 Jan 2023.png'), '2023-01-15');
        assert.equal(day('Rechnung 15. Januar 2023.pdf'), '2023-01-15');
        assert.equal(day('notes Jan 15, 2023.png'), '2023-01-15');
        assert.equal(day('Bild 3. Mai 2021.jpg'), '2021-05-03');
        assert.equal(day('1710799558.woofiowo_1000032830.jpg'), '2024-03-18');
        assert.equal(day('1673781234567.png'), '2023-01-15');
        assert.equal(day('31.02.2023.jpg'), undefined, 'there is no 31st of February');
        assert.equal(day('1000010776.jpg'), undefined, 'a running number, not a time');
        assert.equal(day('file_105736731.webp'), undefined);
    });
});
