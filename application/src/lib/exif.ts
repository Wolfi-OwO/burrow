import { open } from 'node:fs/promises';

import exifr from 'exifr';

// Enough for any photo a phone or camera writes; it bounds what one upload can put into memory.
const MAX_BYTES = 64 * 1024 * 1024;

/**
 * Read here and not by exifr: given a path it leaves the file open, and Node 24 ends the whole process with
 * ERR_INVALID_STATE when the garbage collector finds that handle.
 */
async function head(path: string): Promise<Buffer> {
    const handle = await open(path, 'r');
    try {
        const { size } = await handle.stat();
        const buffer = Buffer.alloc(Math.min(size, MAX_BYTES));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

export interface ExifInfo {
    latitude: number | null;
    longitude: number | null;
    takenAt: Date | null;
}

/** @returns Where and when a photo says it was taken, or null when it carries neither (or cannot be read). */
export async function readExif(path: string): Promise<ExifInfo | null> {
    try {
        const data = (await exifr.parse(await head(path), {
            gps: true,
            // latitude and longitude are computed from these raw tags, so picking only the computed names drops them.
            pick: [
                'DateTimeOriginal',
                'GPSLatitude',
                'GPSLatitudeRef',
                'GPSLongitude',
                'GPSLongitudeRef',
            ],
        })) as { latitude?: number; longitude?: number; DateTimeOriginal?: Date } | undefined;
        if (!data) return null;
        const latitude = typeof data.latitude === 'number' ? data.latitude : null;
        const longitude = typeof data.longitude === 'number' ? data.longitude : null;
        const takenAt = data.DateTimeOriginal instanceof Date ? data.DateTimeOriginal : null;
        return latitude === null && longitude === null && takenAt === null
            ? null
            : { latitude, longitude, takenAt };
    } catch {
        // Not every image has metadata, and a damaged block must not fail the upload.
        return null;
    }
}
