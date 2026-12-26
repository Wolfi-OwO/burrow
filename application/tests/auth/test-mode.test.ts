import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, describe, it } from 'node:test';

import { config, validateConfig } from '../../src/config/index.ts';
import { api, closeServer, CSRF, resetDatabase } from '../helpers.ts';

after(closeServer);

// config is read at start-up in production; here the flag is flipped per test and always put back.
afterEach(() => {
    config.testMode = false;
    config.nodeEnv = 'test';
});
beforeEach(resetDatabase);

describe('test mode', () => {
    it('signs everybody in as the one test user, without any credentials', async () => {
        config.testMode = true;
        const first = await api('POST', '/api/auth/refresh', { headers: CSRF });
        assert.equal(first.status, 200);
        assert.equal(first.json.user.username, 'test-user');
        const me = await api('GET', '/api/me', { token: first.json.accessToken });
        assert.equal(me.status, 200);
        assert.equal(me.json.username, 'test-user');
        const second = await api('POST', '/api/auth/refresh', { headers: CSRF });
        assert.equal(second.json.user.id, first.json.user.id, 'the same account every time');
    });

    it('switches registration and password sign-in off', async () => {
        config.testMode = true;
        const body = { username: 'someone', password: 'x'.repeat(40) };
        assert.equal((await api('POST', '/api/auth/register', { body })).status, 403);
        assert.equal((await api('POST', '/api/auth/login', { body })).status, 403);
    });

    it('says so on /api/info, and only then', async () => {
        assert.equal((await api('GET', '/api/info')).json.testMode, undefined);
        config.testMode = true;
        assert.equal((await api('GET', '/api/info')).json.testMode, true);
    });

    it('is refused at start-up in production, so it can never open a real deployment', () => {
        config.testMode = true;
        config.nodeEnv = 'production';
        assert.throws(() => validateConfig(), /TEST_MODE=true is not allowed in production/);
    });

    it('does nothing while it is off: a refresh without a session hands out no token', async () => {
        const answer = await api('POST', '/api/auth/refresh', { headers: CSRF });
        assert.equal(answer.status, 200);
        assert.equal(answer.json.accessToken, null);
    });
});
