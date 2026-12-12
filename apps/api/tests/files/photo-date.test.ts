import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { closeServer, png, registerOwner, resetDatabase, upload } from '../helpers.ts';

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
});
