import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { api, closeServer, png, registerOwner, resetDatabase, upload } from '../common.ts';

/** A small JPEG that carries a capture time the way a phone camera writes it (Exif sub-directory). */
async function photoTakenAt(stamp: string, seed: number): Promise<Blob> {
    const sharp = (await import('sharp')).default;
    const buffer = await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: seed, g: 90, b: 40 } },
    })
        .withExif({ IFD2: { DateTimeOriginal: stamp } })
        .jpeg()
        .toBuffer();
    return new Blob([new Uint8Array(buffer)], { type: 'image/jpeg' });
}

describe('the date of a picture', () => {
    beforeEach(resetDatabase);
    after(closeServer);

    it('takes the capture time from the picture itself', async () => {
        const { token } = await registerOwner();
        // The store moves the uploaded file away; reading its metadata afterwards found nothing, for every picture.
        const reply = await upload(
            token,
            'IMG_0001.jpg',
            await photoTakenAt('2026:08:28 22:28:42', 11),
        );
        assert.equal(reply.status, 201, JSON.stringify(reply.json));
        // The stamp has no time zone, so it is read in the server's own: 22:28 local is 20:28 UTC on a CEST machine.
        assert.match(String(reply.json.file.takenAt), /^2026-08-28T2[02]:28:42/);
    });

    it('keeps the place a photo says it was taken', async () => {
        const { token } = await registerOwner();
        const sharp = (await import('sharp')).default;
        // Invented coordinates, written the way a phone camera writes them (GPS sub-directory).
        const buffer = await sharp({
            create: { width: 8, height: 8, channels: 3, background: { r: 31, g: 90, b: 40 } },
        })
            .withExif({
                IFD3: {
                    GPSLatitudeRef: 'N',
                    GPSLatitude: '10/1 30/1 0/1',
                    GPSLongitudeRef: 'E',
                    GPSLongitude: '20/1 15/1 0/1',
                },
            })
            .jpeg()
            .toBuffer();
        const reply = await upload(
            token,
            'place.jpg',
            new Blob([new Uint8Array(buffer)], { type: 'image/jpeg' }),
        );
        assert.equal(reply.status, 201, JSON.stringify(reply.json));
        assert.equal(reply.json.file.latitude, 10.5);
        assert.equal(reply.json.file.longitude, 20.25);
    });

    it('falls back to the date in the name when the picture has no metadata', async () => {
        const { token } = await registerOwner();
        const reply = await upload(token, 'Screenshot_20260827_105434_App.png', await png(12));
        assert.equal(reply.status, 201, JSON.stringify(reply.json));
        assert.match(String(reply.json.file.takenAt), /^2026-08-27T10:54:34/);
    });

    it('leaves the date empty when neither the picture nor the name has one', async () => {
        const { token } = await registerOwner();
        const reply = await upload(token, 'holiday.png', await png(13));
        assert.equal(reply.status, 201);
        assert.equal(reply.json.file.takenAt ?? null, null);
    });

    it("prefers the date in the name over the picture's own data, and the device time comes last", async () => {
        const { token } = await registerOwner();
        const named = await upload(
            token,
            '20230115_113854.jpg',
            await photoTakenAt('2026:08:28 22:28:42', 21),
        );
        assert.match(String(named.json.file.takenAt), /^2023-01-15T11:38:54/);

        const form = new FormData();
        form.append('lastModified', String(Date.UTC(2022, 5, 1, 8, 0, 0)));
        form.append('file', await png(22), 'holiday.png');
        const device = await api('POST', '/api/files', { token, form });
        assert.match(String(device.json.file.takenAt), /^2022-06-01T08:00:00/);

        const own = await upload(
            token,
            'IMG_0002.jpg',
            await photoTakenAt('2024:03:03 09:00:00', 23),
        );
        assert.match(String(own.json.file.takenAt), /^2024-03-03T/);
    });

    it('keeps the date when the file is moved to a folder or back', async () => {
        const { token } = await registerOwner();
        const folder = (await api('POST', '/api/categories', { token, body: { name: 'Trip' } }))
            .json.id as string;
        const { file } = (await upload(token, '20221225_101500.png', await png(31))).json;
        const before = (await api('GET', `/api/files/${file.id as string}`, { token })).json;
        await api('POST', '/api/files/move', {
            token,
            body: { ids: [file.id], categoryId: folder },
        });
        const inFolder = (await api('GET', `/api/files/${file.id as string}`, { token })).json;
        await api('POST', '/api/files/move', { token, body: { ids: [file.id], categoryId: null } });
        const back = (await api('GET', `/api/files/${file.id as string}`, { token })).json;
        for (const after of [inFolder, back]) {
            assert.equal(after.takenAt, before.takenAt);
            assert.equal(after.createdAt, before.createdAt);
        }
        assert.match(String(before.takenAt), /^2022-12-25T10:15:00/);
    });
});
