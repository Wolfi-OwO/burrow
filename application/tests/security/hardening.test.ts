import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { after, beforeEach, describe, it } from 'node:test';

import express from 'express';
import { pino } from 'pino';
import { pinoHttp } from 'pino-http';

// Read when the config module loads, so they are set before anything imports it.
process.env.GITHUB_CLIENT_ID = 'test-client';
process.env.GITHUB_CLIENT_SECRET = 'test-secret';

const { api, base, closeServer, png, registerOwner, resetDatabase, upload } =
    await import('../common.ts');
const { getPool } = await import('../../src/database/connection.ts');
const { loggedRequest, REDACTED_PATHS } = await import('../../src/lib/log-redaction.ts');
const { getProvider } = await import('../../src/lib/oauth-providers.ts');

after(closeServer);

const realFetch = globalThis.fetch;
/** Answers the provider's addresses from `answers`; everything else is the real network (the test server). */
function stubProvider(answers: Record<string, unknown>): () => void {
    globalThis.fetch = (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        return url in answers
            ? Promise.resolve(Response.json(answers[url]))
            : realFetch(input, init);
    };
    return () => {
        globalThis.fetch = realFetch;
    };
}

describe('logs', () => {
    it('never holds a token, a cookie or a secret from a URL', async () => {
        const out = new PassThrough();
        let logged = '';
        out.on('data', (chunk: Buffer) => (logged += chunk.toString()));
        const app = express();
        app.use(
            pinoHttp({
                logger: pino({ redact: REDACTED_PATHS }, out),
                serializers: { req: loggedRequest },
            }),
        );
        app.use((_req, res) => {
            res.setHeader('set-cookie', 'burrow_rt=SECRET-SETCOOKIE');
            res.end('ok');
        });
        const listening = app.listen(0);
        const port = String((listening.address() as AddressInfo).port);
        await fetch(
            `http://127.0.0.1:${port}/api/s/SECRET-SHARE/files?ticket=SECRET-TICKET&code=SECRET-CODE`,
            {
                headers: {
                    authorization: 'Bearer SECRET-ACCESS',
                    cookie: 'burrow_rt=SECRET-REFRESH',
                    referer: 'https://burrow.example/s/SECRET-REFERER',
                },
            },
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        listening.close();
        assert.match(logged, /\/api\/s\/\[token\]\/files/);
        assert.doesNotMatch(logged, /SECRET-/);
    });
});

describe('metrics', () => {
    it('does not make a series out of an address nobody serves', async () => {
        await api('GET', '/api/nothing-here-4711');
        const metrics = await api('GET', '/metrics');
        assert.match(String(metrics.json), /route="unmatched"/);
        assert.doesNotMatch(String(metrics.json), /nothing-here-4711/);
    });
});

describe('OAuth sign-in', () => {
    beforeEach(resetDatabase);

    const begin = async (): Promise<{ state: string; cookie: string; setCookie: string }> => {
        const start = await fetch(`${base}/api/auth/github`, { redirect: 'manual' });
        const setCookie = start.headers.getSetCookie().find((c) => c.startsWith('burrow_oauth='));
        const state = new URL(start.headers.get('location') ?? '').searchParams.get('state');
        return {
            state: state ?? '',
            cookie: (setCookie ?? '').split(';')[0] ?? '',
            setCookie: setCookie ?? '',
        };
    };
    const callback = (state: string, cookie?: string): Promise<Response> =>
        realFetch(`${base}/api/auth/github/callback?code=abc&state=${state}`, {
            redirect: 'manual',
            headers: cookie ? { cookie } : {},
        });

    it('finishes only in the browser that started it', async () => {
        const restore = stubProvider({
            'https://github.com/login/oauth/access_token': { access_token: 't' },
            'https://api.github.com/user': { id: 1, login: 'wolf' },
            'https://api.github.com/user/emails': [
                { email: 'wolf@example.org', primary: true, verified: true },
            ],
        });
        try {
            const mine = await begin();
            assert.match(mine.setCookie, /HttpOnly/);
            assert.match(mine.setCookie, /SameSite=Lax/);
            const theirs = await begin();
            for (const cookie of [undefined, theirs.cookie]) {
                const refused = await callback(mine.state, cookie);
                assert.match(refused.headers.get('location') ?? '', /\/login\?error=/);
                assert.ok(!refused.headers.getSetCookie().some((c) => c.startsWith('burrow_rt=')));
            }
            const done = await callback(mine.state, mine.cookie);
            assert.match(done.headers.get('location') ?? '', /\/oauth\/callback$/);
            assert.ok(done.headers.getSetCookie().some((c) => c.startsWith('burrow_rt=')));
        } finally {
            restore();
        }
    });

    it('does not believe the email of a work tenant at Microsoft', async () => {
        const restore = stubProvider({
            'https://graph.microsoft.com/oidc/userinfo': { sub: 'm1', email: 'victim@example.org' },
        });
        const token = (claims: object): string =>
            `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`;
        const verified = async (idToken?: string): Promise<boolean> =>
            (
                await getProvider('microsoft').fetchProfile({
                    accessToken: 't',
                    ...(idToken ? { idToken } : {}),
                })
            ).emailVerified;
        try {
            assert.equal(await verified(), false);
            assert.equal(await verified('garbage'), false);
            assert.equal(await verified(token({ tid: 'some-companys-tenant' })), false);
            assert.equal(await verified(token({ tid: 't', xms_edov: true })), true);
            assert.equal(
                await verified(token({ tid: '9188040d-6c67-4c5b-b112-36a304b66dad' })),
                true,
            );
        } finally {
            restore();
        }
    });
});

describe('share links', () => {
    beforeEach(resetDatabase);

    async function folderShare(body: object): Promise<{
        owner: Awaited<ReturnType<typeof registerOwner>>;
        share: { token: string; users: unknown[] };
    }> {
        const owner = await registerOwner();
        const folder = (
            await api('POST', '/api/categories', { token: owner.token, body: { name: 'Trips' } })
        ).json.id as string;
        const made = await api('POST', '/api/shares', {
            token: owner.token,
            body: { categoryId: folder, ...body },
        });
        assert.equal(made.status, 201);
        return { owner, share: made.json.share as { token: string; users: unknown[] } };
    }

    it('does not name the other invited people to a visitor', async () => {
        const friend = await registerOwner('friend');
        const { share } = await folderShare({ access: 'link', userIds: [friend.id] });
        assert.equal(share.users.length, 1);
        const anonymous = await api('GET', `/api/s/${share.token}`);
        assert.equal(anonymous.status, 200);
        assert.deepEqual(anonymous.json.share.users, []);
        assert.doesNotMatch(JSON.stringify(anonymous.json), /friend/);
    });

    it('stop working when the owner is disabled', async () => {
        const { owner, share } = await folderShare({ access: 'link' });
        await getPool().query('UPDATE users SET disabled_at = now() WHERE id = $1', [owner.id]);
        assert.equal((await api('GET', `/api/s/${share.token}`)).status, 404);
        assert.equal((await api('GET', `/api/s/${share.token}/drive`)).status, 404);
    });

    it('do not tell a visitor whether the owner already has a file', async () => {
        const { owner, share } = await folderShare({
            access: 'link',
            expiresInHours: 1,
            link: { add: true, organise: false },
        });
        await upload(owner.token, 'mine.png', await png(5));
        const form = new FormData();
        form.append('file', await png(5), 'guess.png');
        const reply = await api('POST', `/api/s/${share.token}/drive/files`, { form });
        assert.equal(reply.status, 201);
        assert.equal(reply.json.deduplicated, false);
    });
});

describe('passkeys', () => {
    beforeEach(resetDatabase);

    it('answers 404, not 500, for an id that is not one', async () => {
        const { token } = await registerOwner();
        assert.equal((await api('DELETE', '/api/auth/passkeys/nonsense', { token })).status, 404);
    });
});
