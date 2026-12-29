/**
 * What must never reach a log: the access token, the refresh cookie (30 days of sign-in), and the secrets that
 * travel inside a URL (share tokens, the export ticket, the OAuth code and state). Anyone who can read the logs
 * could otherwise use them as their owner.
 */
export const REDACTED_PATHS = [
    'req.headers.authorization',
    'req.headers.cookie',
    'req.headers["x-internal-service-token"]',
    'res.headers["set-cookie"]',
];

export function hideSecrets(url: string): string {
    return url
        .replace(/(\/s\/)[^/?#]+/gi, '$1[token]')
        .replace(/([?&](?:ticket|code|state)=)[^&#]*/gi, '$1[hidden]');
}

interface LoggedRequest {
    url?: string;
    query?: unknown;
    params?: unknown;
    headers?: Record<string, unknown>;
}

/** Runs on the already serialised request; `query` and `params` repeat what the URL holds, so they are dropped. */
export function loggedRequest<T extends LoggedRequest>(req: T): T {
    const { referer } = req.headers ?? {};
    return {
        ...req,
        url: hideSecrets(req.url ?? ''),
        query: undefined,
        params: undefined,
        headers: {
            ...req.headers,
            ...(typeof referer === 'string' ? { referer: hideSecrets(referer) } : {}),
        },
    };
}
