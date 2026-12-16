import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { displayName } from './format.ts';

const base = { mime: 'image/jpeg', createdAt: '2026-12-12T10:00:00Z' };

describe('displayName', () => {
    it('keeps a human name', () => {
        assert.equal(displayName({ ...base, name: 'holiday.jpg' }), 'holiday.jpg');
    });
    it('replaces a uuid name with the suggested name', () => {
        assert.equal(
            displayName({
                ...base,
                name: '32e739a5-54c2-42df-a32e-d0aa11bb22cc.jpg',
                suggestedName: 'Mountain hut',
            }),
            'Mountain hut',
        );
    });
    it('falls back to kind and day', () => {
        assert.equal(
            displayName({ ...base, name: '32e739a5-54c2-42df-a32e-d0aa11bb22cc.jpg' }),
            'Picture · 12 Dec 2026',
        );
    });
});
