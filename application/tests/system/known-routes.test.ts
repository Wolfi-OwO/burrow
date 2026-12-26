import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { KNOWN_ROUTES, isKnownRoute } from '../../src/lib/known-routes.ts';

// The server answers any URL outside KNOWN_ROUTES with 404, so a route added to the client and forgotten here would
// work in the browser while telling crawlers the page does not exist.
describe('known routes', () => {
    it('lists the paths apps/frontend/src/App.tsx declares', () => {
        const source = readFileSync(new URL('../../client/src/App.tsx', import.meta.url), 'utf8');
        const declared = new Set<string>(['/']); // the index route of the drive
        for (const m of source.matchAll(/<Route path="(\/[^"*:]*)"/g)) declared.add(m[1]!);
        for (const m of source.matchAll(/PRIVATE_PATHS = \[([^\]]+)\]/g)) {
            for (const p of m[1]!.matchAll(/'([^']+)'/g)) declared.add(p[1]!);
        }
        for (const m of source.matchAll(/<Route path="([a-z]+)" element=/g))
            declared.add(`/${m[1]}`);
        assert.deepEqual([...declared].sort(), [...KNOWN_ROUTES].sort());
    });

    it('accepts share links and a trailing slash, rejects made-up paths', () => {
        assert.equal(isKnownRoute('/s/abc123'), true);
        assert.equal(isKnownRoute('/search/'), true);
        assert.equal(isKnownRoute('/s/abc/extra'), false);
        assert.equal(isKnownRoute('/definitely/not/here'), false);
        assert.equal(isKnownRoute('/.env'), false);
    });
});
