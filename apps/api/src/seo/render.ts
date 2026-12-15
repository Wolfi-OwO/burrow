import { ORIGIN, PAGES } from './pages.ts';

const escape = (text: string): string =>
    text.replace(
        /[&<>"]/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string,
    );

/** `/demo/` and `/demo` are one page. */
const normalise = (pathname: string): string =>
    pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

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
    return html.replace(
        '<div id="root"></div>',
        () => `<div id="root">${snapshot(page.heading, page.intro)}</div>`,
    );
}
