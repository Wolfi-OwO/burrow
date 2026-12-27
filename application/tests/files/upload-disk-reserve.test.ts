import assert from 'node:assert/strict';
import { after, beforeEach, describe, it, mock } from 'node:test';

import { config } from '../../src/config/index.ts';
import { chunkedUpload } from '../../src/lib/chunked-upload.ts';
import { storageService } from '../../src/services/storage-service.ts';
import { api, closeServer, resetDatabase } from '../common.ts';

after(closeServer);
beforeEach(resetDatabase);

const person = async (username: string): Promise<string> => {
    const answer = await api('POST', '/api/auth/register', {
        body: { username, password: 'correct horse battery' },
    });
    return (answer.json as { accessToken: string }).accessToken;
};

describe('announced uploads and the free disk', () => {
    it('counts what every account has announced, also when they start at the same moment', async () => {
        const tokens = [];
        for (const name of ['anna', 'bert', 'cleo', 'dora', 'emil'])
            tokens.push(await person(name));
        const reserve = config.quota.diskReserveBytes;
        config.quota.diskReserveBytes = 0;
        // Sessions that earlier test files left behind count too, so the free disk starts above them.
        const free = (await chunkedUpload.promisedBytes()) + 10_000;
        mock.method(storageService, 'diskFree', () => Promise.resolve(free));
        try {
            const answers = await Promise.all(
                tokens.map((token) =>
                    api('POST', '/api/uploads', { token, body: { name: 'big.zip', size: 4000 } }),
                ),
            );
            assert.deepEqual(answers.map((a) => a.status).sort(), [201, 201, 507, 507, 507]);
        } finally {
            mock.restoreAll();
            config.quota.diskReserveBytes = reserve;
        }
    });
});
