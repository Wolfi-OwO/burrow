import { ORIGIN, PAGES } from './pages.ts';

const escape = (text: string): string =>
    text.replace(
        /[&<>"]/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string,
    );

/** `/demo/` and `/demo` are one page. */
const normalise = (pathname: string): string =>
    pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

const REPO_URL = 'https://github.com/Wolfi-OwO/burrow';

/** The product and its publisher, stated once on the home page so a search for the bare name can tell it apart. */
function homeJsonLd(description: string): string {
    const graph = [
        {
            '@type': 'WebSite',
            '@id': `${ORIGIN}/#website`,
            name: 'burrow',
            url: `${ORIGIN}/`,
            inLanguage: 'en',
            publisher: { '@id': `${ORIGIN}/#publisher` },
        },
        {
            '@type': 'Organization',
            '@id': `${ORIGIN}/#publisher`,
            name: 'Woofi Developments',
            url: 'https://www.woofi-developments.at/',
            sameAs: [REPO_URL],
        },
        {
            '@type': 'SoftwareApplication',
            name: 'burrow',
            url: `${ORIGIN}/`,
            applicationCategory: 'UtilitiesApplication',
            operatingSystem: 'Any (runs in the browser)',
            description,
            offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
            publisher: { '@id': `${ORIGIN}/#publisher` },
            sameAs: [REPO_URL],
        },
    ];
    // "<" is escaped so no text in the data can close the script element.
    const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(
        /</g,
        '\\u003c',
    );
    return `<script type="application/ld+json">${json}</script>`;
}

/** Visually hidden: the real page replaces it as soon as the app mounts; a crawler reads it as the page text. */
function snapshot(heading: string, intro: string): string {
    return `<div data-prerender style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap"><h1>${escape(heading)}</h1><p>${escape(intro)}</p></div>`;
}

function setAttr(html: string, pattern: RegExp, value: string): string {
    return html.replace(pattern, (_m, a: string, b: string) => `${a}${value}${b}`);
}

/**
 * Fills title, description, canonical and share tags of the built index.html for one public route and puts the route's
 * heading into the empty root. Every other path gets the file unchanged. The key used is the matching entry of our own
 * table, never the request's text, so nothing a visitor sends can end up in the page.
 */
export function renderIndex(template: string, rawPath: string): string {
    const requested = normalise(rawPath);
    const key = Object.keys(PAGES).find((route) => route === requested);
    const page = key === undefined ? undefined : PAGES[key];
    if (key === undefined || !page) return template;
    const url = `${ORIGIN}${key}`;
    const title = escape(page.title);
    const description = escape(page.description);
    let html = template.replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`);
    html = setAttr(html, /(<meta\s+name="description"\s+content=")[^"]*(")/, description);
    html = setAttr(html, /(<link\s+rel="canonical"\s+href=")[^"]*(")/, url);
    html = setAttr(html, /(<meta\s+property="og:title"\s+content=")[^"]*(")/, title);
    html = setAttr(html, /(<meta\s+property="og:description"\s+content=")[^"]*(")/, description);
    html = setAttr(html, /(<meta\s+property="og:url"\s+content=")[^"]*(")/, url);
    if (key === '/') html = html.replace('</head>', () => `${homeJsonLd(page.description)}</head>`);
    return html.replace(
        '<div id="root"></div>',
        () => `<div id="root">${snapshot(page.heading, page.intro)}</div>`,
    );
}

/** The share tags of a pasted link. Without a picture the site's standard image stays. */
export function renderShare(
    template: string,
    token: string,
    name: string,
    picture: boolean,
): string {
    const title = escape(`${name} · shared with burrow`);
    let html = template.replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`);
    html = setAttr(html, /(<meta\s+property="og:title"\s+content=")[^"]*(")/, title);
    html = setAttr(
        html,
        /(<meta\s+property="og:description"\s+content=")[^"]*(")/,
        'Open the link to see what was shared.',
    );
    html = setAttr(
        html,
        /(<meta\s+property="og:url"\s+content=")[^"]*(")/,
        `${ORIGIN}/s/${encodeURIComponent(token)}`,
    );
    if (!picture) return html;
    html = setAttr(
        html,
        /(<meta\s+property="og:image"\s+content=")[^"]*(")/,
        `${ORIGIN}/api/s/${encodeURIComponent(token)}/preview`,
    );
    html = setAttr(html, /(<meta\s+property="og:image:width"\s+content=")[^"]*(")/, '320');
    html = setAttr(html, /(<meta\s+property="og:image:height"\s+content=")[^"]*(")/, '320');
    return setAttr(html, /(<meta\s+property="og:image:alt"\s+content=")[^"]*(")/, title);
}
