import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { getPool } from '../../src/database/connection.ts';
import { listen } from '../../src/lib/cluster.ts';
import {
    forgetSessions,
    SESSION_CHANNEL,
    sessionRepository,
} from '../../src/repository/session.repository.ts';
import { closeServer } from '../helpers.ts';

after(closeServer);

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('remembered sessions', () => {
    test('a session ended by another replica stops counting as soon as its notification arrives', async () => {
        const { rows } = await getPool().query<{ id: string }>(
            "INSERT INTO users (username, password_hash, display_name) VALUES ('memory-test', 'x', 'x') RETURNING id",
        );
        const userId = rows[0]!.id;
        const stop = listen(SESSION_CHANNEL, forgetSessions);
        const { session } = await sessionRepository.create(userId, 1, null);
        assert.ok(await sessionRepository.findLive(session.id));
        await wait(200);

        // What another replica does: change the row, then tell everyone. Nothing is cleared here directly.
        await getPool().query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [session.id]);
        assert.ok(
            await sessionRepository.findLive(session.id),
            'still remembered before the notification',
        );
        await getPool().query('SELECT pg_notify($1, $2)', [SESSION_CHANNEL, 'all']);
        await wait(300);
        assert.equal(await sessionRepository.findLive(session.id), null);

        stop();
        await getPool().query('DELETE FROM users WHERE id = $1', [userId]);
    });
});
