/**
 * Local load check: `node scripts/load-check.mjs [users...]` after `npm run build`, with DATABASE_URL (a throwaway,
 * migrated database), JWT_SECRET, CORS_ALLOWED_ORIGINS and BLOB_DIR set. It starts the built server itself.
 *
 * Each virtual user keeps the event stream open and browses with one to three seconds between requests; at the end
 * many of them sign in and finish uploads at the same moment. All of it comes from one address, so the rate limits
 * are raised. It measures this app and its database on one machine: not the proxy, not a database across a network.
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const PORT = 8479;
const base = `http://127.0.0.1:${String(PORT)}`;
const SECONDS = Number(process.env.LOAD_SECONDS) || 30;
const ACCOUNTS = 20;
const password = 'correct horse battery';
const levels = process.argv.slice(2).map(Number);

const server = spawn(
    process.execPath,
    [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
    {
        env: {
            ...process.env,
            PORT: String(PORT),
            LOG_LEVEL: 'silent',
            API_RATE_LIMIT_MAX: '10000000',
            LOGIN_RATE_LIMIT_MAX: '10000000',
            UPLOAD_RATE_LIMIT_MAX: '10000000',
        },
        stdio: ['ignore', 'inherit', 'inherit'],
    },
);
process.on('exit', () => server.kill('SIGKILL'));

const peakMegabytes = async () => {
    const status = await readFile(`/proc/${String(server.pid)}/status`, 'utf8');
    return Math.round(Number(/VmHWM:\s+(\d+)/.exec(status)?.[1]) / 1024);
};

const post = (path, body, token) =>
    fetch(base + path, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
    });

async function timed(samples, run) {
    const start = performance.now();
    let status = 0;
    try {
        const response = await run(AbortSignal.timeout(30_000));
        status = response.status;
        await response.arrayBuffer();
    } catch {
        // status stays 0: no answer
    }
    samples.push({ ms: performance.now() - start, ok: status > 0 && status < 400, status });
}

function report(label, samples) {
    const sorted = samples.map((s) => s.ms).sort((a, b) => a - b);
    const at = (p) => Math.round(sorted[Math.floor((sorted.length - 1) * p)] ?? 0);
    const bad = samples.filter((s) => !s.ok);
    console.log(
        `${label}: ${String(samples.length)} requests, p50 ${String(at(0.5))} ms, p95 ${String(at(0.95))} ms, ` +
            `errors ${String(bad.length)}${bad.length ? ` (${[...new Set(bad.map((s) => s.status))].join(', ')})` : ''}`,
    );
}

for (let i = 0; i < 100; i++) {
    if (
        await fetch(`${base}/readyz`).then(
            (r) => r.ok,
            () => false,
        )
    )
        break;
    await sleep(100);
}

const tokens = [];
for (let i = 0; i < ACCOUNTS; i++) {
    const username = `load${String(Date.now() % 100000)}x${String(i)}`;
    const response = await post('/api/auth/register', { username, password });
    if (response.status !== 201) throw new Error(`register: ${String(response.status)}`);
    tokens.push({ username, token: (await response.json()).accessToken });
}

for (const users of levels.length ? levels : [50, 500, 1000]) {
    const browse = [];
    const health = [];
    const stop = new AbortController();
    const until = Date.now() + SECONDS * 1000;
    let streams = 0;
    const user = async (n) => {
        const auth = { authorization: `Bearer ${tokens[n % ACCOUNTS].token}` };
        await sleep(Math.random() * 3000);
        await fetch(`${base}/api/events`, { headers: auth, signal: stop.signal }).then(
            (r) => {
                if (r.ok) streams++;
            },
            () => undefined,
        );
        while (Date.now() < until) {
            for (const path of ['/api/files', '/api/categories', '/api/files/types']) {
                await timed(browse, (signal) => fetch(base + path, { headers: auth, signal }));
                await sleep(1000 + Math.random() * 2000);
            }
        }
    };
    const probe = async () => {
        while (Date.now() < until) {
            await timed(health, (signal) => fetch(`${base}/readyz`, { signal }));
            await sleep(500);
        }
    };
    await Promise.all([probe(), ...Array.from({ length: users }, (_, n) => user(n))]);

    // Everyone at once: sign in, then finish a small upload.
    const burst = Math.min(users, 200);
    const logins = [];
    await Promise.all(
        Array.from({ length: burst }, (_, n) =>
            timed(logins, (signal) =>
                fetch(`${base}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ username: tokens[n % ACCOUNTS].username, password }),
                    signal,
                }),
            ),
        ),
    );
    const uploads = [];
    for (let n = 0; n < burst; n++) {
        const { token } = tokens[n % ACCOUNTS];
        const data = Buffer.from(`user ${String(n)} of ${String(users)} at ${String(Date.now())}`);
        const started = await post('/api/uploads', { name: 'load.txt', size: data.length }, token);
        const { id } = await started.json();
        await fetch(`${base}/api/uploads/${id}/chunks/0`, {
            method: 'PUT',
            headers: {
                authorization: `Bearer ${token}`,
                'content-type': 'application/octet-stream',
            },
            body: data,
        });
        uploads.push({ id, token });
    }
    const completes = [];
    await Promise.all(
        uploads.map(({ id, token }) =>
            timed(completes, (signal) =>
                fetch(`${base}/api/uploads/${id}/complete`, {
                    method: 'POST',
                    headers: { authorization: `Bearer ${token}` },
                    signal,
                }),
            ),
        ),
    );
    stop.abort();

    console.log(
        `\n== ${String(users)} users, ${String(SECONDS)} s, ${String(streams)} event streams`,
    );
    report('browsing', browse);
    report('readiness', health);
    report(`${String(burst)} sign-ins at once`, logins);
    report(`${String(burst)} uploads finishing at once`, completes);
    console.log(`server peak memory: ${String(await peakMegabytes())} MB`);
}
process.exit(0);
