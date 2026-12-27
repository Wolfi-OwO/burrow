/**
 * Uploads one large file through the built server and reports how much memory each process needed:
 * `node scripts/measure-upload-memory.mjs [MiB]` after `npm run build`, with DATABASE_URL (a throwaway, migrated
 * database), JWT_SECRET, CORS_ALLOWED_ORIGINS, BLOB_DIR and the S3_* variables of a throwaway bucket set.
 *
 * If the build has a worker (dist/worker.js) it runs as its own process, as in the compose file; MEASURE_INLINE=1
 * measures the API doing the jobs itself.
 */
import { spawn } from 'node:child_process';
import { createHash, randomFillSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';

const MEBIBYTE = 1024 * 1024;
const PORT = 8478;
const base = `http://127.0.0.1:${String(PORT)}`;
const size = (Number(process.argv[2]) || 1024) * MEBIBYTE;
const workerEntry = fileURLToPath(new URL('../dist/worker.js', import.meta.url));
const separate = existsSync(workerEntry) && !process.env.MEASURE_INLINE;

const env = {
    ...process.env,
    PORT: String(PORT),
    LOG_LEVEL: 'warn',
    API_RATE_LIMIT_MAX: '10000000',
    UPLOAD_RATE_LIMIT_MAX: '10000000',
    ...(separate ? { JOBS_WORKER: 'external' } : {}),
};
const start = (file) =>
    spawn(process.execPath, [file], { env, stdio: ['ignore', 'inherit', 'inherit'] });
const processes = {
    api: start(fileURLToPath(new URL('../dist/server.js', import.meta.url))),
};
if (separate) processes.worker = start(workerEntry);
process.on('exit', () => Object.values(processes).forEach((p) => p.kill('SIGKILL')));

const field = async (child, name) => {
    const status = await readFile(`/proc/${String(child.pid)}/status`, 'utf8');
    return Math.round(Number(new RegExp(`${name}:\\s+(\\d+)`).exec(status)?.[1]) / 1024);
};

for (let i = 0; i < 100; i++) {
    const up = await fetch(`${base}/readyz`).then(
        (r) => r.ok,
        () => false,
    );
    if (up) break;
    await sleep(100);
}
await sleep(1500);
const idle = {};
for (const [name, child] of Object.entries(processes)) idle[name] = await field(child, 'VmRSS');

const registered = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
        username: `mem${String(Date.now() % 1_000_000)}`,
        password: 'correct horse battery',
    }),
});
const { accessToken } = await registered.json();
const auth = { authorization: `Bearer ${accessToken}` };

const started = await fetch(`${base}/api/uploads`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'large.bin', size }),
});
if (started.status !== 201) throw new Error(await started.text());
const { id, chunks, chunkBytes } = await started.json();
const sent = createHash('sha256');
let began = Date.now();
for (let i = 0; i < chunks; i++) {
    const piece = randomFillSync(Buffer.allocUnsafe(Math.min(chunkBytes, size - i * chunkBytes)));
    sent.update(piece);
    const response = await fetch(`${base}/api/uploads/${id}/chunks/${String(i)}`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/octet-stream' },
        body: piece,
    });
    if (response.status !== 204) throw new Error(`piece ${String(response.status)}`);
}
const digest = sent.digest('hex');
console.log(`pieces sent in ${String(Math.round((Date.now() - began) / 1000))} s`);

began = Date.now();
const done = await fetch(`${base}/api/uploads/${id}/complete`, { method: 'POST', headers: auth });
const reply = await done.json();
console.log(`complete answered ${String(done.status)} after ${String(Date.now() - began)} ms`);

const s3 = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION ?? 'eu-central-1',
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    forcePathStyle: true,
});
const stored = () =>
    s3.send(
        new GetObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: `blobs/${digest.slice(0, 2)}/${digest.slice(2, 4)}/${digest}`,
            Range: 'bytes=0-7',
        }),
    );
let object;
while (!object) {
    object = await stored().catch(() => null);
    if (!object) await sleep(300);
    if (Date.now() - began > 300_000) throw new Error('the object never arrived in the bucket');
}
console.log(`in the bucket after ${String(Math.round((Date.now() - began) / 1000))} s`);
// What the provider holds must be the encrypted format, not the file.
const magic = await object.Body.transformToString();
console.log(
    `object in the bucket: ${String(object.ContentRange)}, starts with ${JSON.stringify(magic)}`,
);
// The later steps (preview, sorting) run after the file is stored.
await sleep(2000);

for (const [name, child] of Object.entries(processes))
    console.log(
        `${name}: ${String(idle[name])} MB idle, ${String(await field(child, 'VmHWM'))} MB peak`,
    );
process.exit(0);
