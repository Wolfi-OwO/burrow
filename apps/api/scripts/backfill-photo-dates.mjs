// One-off, safe to repeat: gives every picture that has no date yet the one its metadata carries (capture time, GPS),
// or else the one in its file name. Pictures uploaded before v1.22.2 never got one, because the metadata was read after
// the upload had already moved the file away.
//
// Run inside the api container:  node scripts/backfill-photo-dates.mjs        (add --dry to only count)
// Pictures not in the local cache are fetched from the bucket one by one, so a large library takes a while.
import pg from 'pg';

const dist = new URL('../dist/', import.meta.url);
const { blobStore } = await import(new URL('lib/blob-store.js', dist));
const { readExif } = await import(new URL('lib/exif.js', dist));
const { dateFromName } = await import(new URL('lib/file-date.js', dist));

const dry = process.argv.includes('--dry');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const PARALLEL = 4;

let last = '00000000-0000-0000-0000-000000000000';
let seen = 0,
    fromPicture = 0,
    fromName = 0,
    none = 0,
    failed = 0;
for (;;) {
    const { rows } = await pool.query(
        `SELECT id, name, blob_sha256 FROM files
          WHERE mime LIKE 'image/%' AND taken_at IS NULL AND id > $1 ORDER BY id LIMIT 100`,
        [last],
    );
    if (rows.length === 0) break;
    last = rows[rows.length - 1].id;
    let next = 0;
    await Promise.all(
        Array.from({ length: PARALLEL }, async () => {
            while (next < rows.length) {
                const row = rows[next++];
                seen += 1;
                try {
                    let info = null;
                    if (!dry) {
                        const path = await blobStore.ensureLocal(row.blob_sha256);
                        info = await readExif(path);
                    } else {
                        info = null;
                    }
                    const named = dateFromName(row.name);
                    const takenAt = info?.takenAt ?? named;
                    if (info?.takenAt) fromPicture += 1;
                    else if (named) fromName += 1;
                    else none += 1;
                    if (!dry && (takenAt || info?.latitude != null))
                        await pool.query(
                            'UPDATE files SET taken_at = COALESCE($2, taken_at), latitude = COALESCE($3, latitude), longitude = COALESCE($4, longitude) WHERE id = $1',
                            [row.id, takenAt, info?.latitude ?? null, info?.longitude ?? null],
                        );
                } catch (error) {
                    failed += 1;
                    console.log('failed', row.id, String(error).slice(0, 120));
                }
            }
        }),
    );
    console.log(new Date().toISOString(), { seen, fromPicture, fromName, none, failed });
}
console.log('DONE', { seen, fromPicture, fromName, none, failed, dry });
await pool.end();
process.exit(0);
