// Every path apps/frontend/src/App.tsx answers. index.html is the reply for any URL, but only these are a 200: a
// made-up address gets the same shell with a 404 status, so crawlers drop it and the client renders its not-found
// page. A route added to App.tsx has to be added here too (tests/known-routes.test.ts checks the two agree).
export const KNOWN_ROUTES: ReadonlySet<string> = new Set([
    '/',
    '/demo',
    '/impressum',
    '/privacy',
    '/terms',
    '/login',
    '/oauth/callback',
    '/search',
    '/review',
    '/assistant',
    '/duplicates',
    '/shared',
    '/profile',
    '/admin',
]);

/** A share link is /s/<token>; the token is anything, the route is one segment deep. */
const SHARE_LINK = /^\/s\/[^/]+$/;

export function isKnownRoute(pathname: string): boolean {
    const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    return KNOWN_ROUTES.has(path) || SHARE_LINK.test(path);
}
