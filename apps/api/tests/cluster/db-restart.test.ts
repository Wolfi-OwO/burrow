import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { getPool } from '../../src/database/connection.ts';

describe('losing the database connection', () => {
    // A database restart closes every connection, also the ones a lock or the leader role is holding on to.
    test('a connection held by the app may be closed by the server without ending the process', async () => {
        const held = await getPool().connect();
        const { rows } = await held.query('SELECT pg_backend_pid() AS pid');
        await getPool().query('SELECT pg_terminate_backend($1)', [rows[0]!.pid]);
        await new Promise((resolve) => setTimeout(resolve, 300));
        held.release(true);
        assert.equal(await getPool().isReachable(), true);
    });
});
