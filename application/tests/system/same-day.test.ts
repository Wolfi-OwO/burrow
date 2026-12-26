import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { dayVotes } from '../../src/lib/same-day.ts';

describe('what the day of a picture says', () => {
    it('gives a day whose filed pictures sit in one folder a few votes for it', () => {
        const votes = dayVotes([
            { categoryId: '7', count: 9 },
            { categoryId: '2', count: 1 },
        ]);
        assert.equal(votes.length, 3);
        assert.ok(votes.every((v) => v.categoryId === '7' && v.similarity < 1));
    });

    it('says nothing for a day spread over several folders, or with too few pictures', () => {
        assert.deepEqual(
            dayVotes([
                { categoryId: '1', count: 5 },
                { categoryId: '2', count: 4 },
            ]),
            [],
        );
        assert.deepEqual(dayVotes([{ categoryId: '1', count: 2 }]), []);
        assert.deepEqual(dayVotes([]), []);
    });

    it('counts a small but clear day for less than a big one', () => {
        assert.equal(dayVotes([{ categoryId: '4', count: 3 }]).length, 1);
        assert.equal(dayVotes([{ categoryId: '4', count: 6 }]).length, 3);
    });
});
