import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { KNOWN_ROUTES } from '../../src/lib/known-routes.ts';
import { PAGES, SEO_ALIASES } from '../../src/seo/pages.ts';
import { renderIndex } from '../../src/seo/render.ts';

const SHELL = readFileSync(new URL('../../../frontend/index.html', import.meta.url), 'utf8');

describe('route heads', () => {
    it('states the product and publisher as structured data on the home page only', () => {
        const home = renderIndex(SHELL, '/');
        const json = /<script type="application\/ld\+json">(.*?)<\/script>/.exec(home)![1]!;
        const types = (JSON.parse(json)['@graph'] as { '@type': string }[]).map((g) => g['@type']);
        assert.deepEqual(types, ['WebSite', 'Organization', 'SoftwareApplication']);
        assert.ok(!renderIndex(SHELL, '/privacy').includes('ld+json'));
    });

    it('gives every public page its own title, description and canonical', () => {
        const seen = new Set<string>();
        for (const [route, page] of Object.entries(PAGES)) {
            const html = renderIndex(SHELL, route);
            assert.ok(html.includes(`<title>${page.title}</title>`), route);
            assert.ok(
                html.includes(
                    `<link rel="canonical" href="https://burrow.woofi-developments.at${route}" />`,
                ),
                route,
            );
            assert.equal((html.match(/<h1>/g) ?? []).length, 1, `${route} has one h1`);
            assert.ok(page.title.length <= 65, `${route} title fits a result line`);
            assert.ok(
                page.description.length >= 70 && page.description.length <= 165,
                `${route} description length`,
            );
            assert.ok(!seen.has(page.title), `${route} title is unique`);
            seen.add(page.title);
        }
    });

    it('lists the same pages as the sitemap and only known routes', () => {
        const sitemap = readFileSync(
            new URL('../../../frontend/public/sitemap.xml', import.meta.url),
            'utf8',
        );
        const listed = [...sitemap.matchAll(/<loc>https:\/\/[^/]+(\/[^<]*)<\/loc>/g)].map(
            (m) => m[1]!,
        );
        assert.deepEqual([...listed].sort(), Object.keys(PAGES).sort());
        for (const route of Object.keys(PAGES)) assert.ok(KNOWN_ROUTES.has(route));
    });

    it('gives /login the front page head: it is where the root leads, so it must be indexable', () => {
        for (const [alias, target] of Object.entries(SEO_ALIASES)) {
            assert.ok(PAGES[target], `${alias} points at a page that exists`);
            assert.ok(KNOWN_ROUTES.has(alias));
        }
        assert.equal(SEO_ALIASES['/login'], '/');
        assert.ok(
            renderIndex(SHELL, '/').includes(
                'rel="canonical" href="https://burrow.woofi-developments.at/"',
            ),
        );
    });

    it('treats a trailing slash as the same page and leaves other paths alone', () => {
        assert.equal(renderIndex(SHELL, '/demo/'), renderIndex(SHELL, '/demo'));
        assert.equal(renderIndex(SHELL, '/search'), SHELL);
        assert.equal(renderIndex(SHELL, '/<script>'), SHELL);
    });
});
