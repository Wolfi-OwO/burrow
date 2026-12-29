import type { Request, Response } from 'express';

import { config, isProduction } from '../config/index.ts';

const NAME = 'burrow_rt';
/** Only the auth routes ever need the cookie. */
const PATH = '/api/auth';

/** Stores the refresh token where scripts cannot read it: HttpOnly, SameSite=Strict, Secure in production. */
export function setRefreshCookie(res: Response, token: string): void {
    res.cookie(NAME, token, {
        httpOnly: true,
        sameSite: 'strict',
        secure: isProduction,
        path: PATH,
        maxAge: config.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
    });
}

export function clearRefreshCookie(res: Response): void {
    res.clearCookie(NAME, { httpOnly: true, sameSite: 'strict', secure: isProduction, path: PATH });
}

/** @returns The refresh token from the request's Cookie header, or undefined. */
function readCookie(req: Request, name: string): string | undefined {
    for (const part of (req.header('cookie') ?? '').split(';')) {
        const [key, ...rest] = part.trim().split('=');
        if (key === name) return rest.join('=');
    }
    return undefined;
}

export function readRefreshCookie(req: Request): string | undefined {
    const value = readCookie(req, NAME);
    return value === undefined ? undefined : decodeURIComponent(value);
}

const OAUTH_NAME = 'burrow_oauth';

// Lax, not Strict: the provider sends the browser back here from another site, and Strict would withhold it.
export function setOAuthCookie(res: Response, key: string): void {
    res.cookie(OAUTH_NAME, key, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProduction,
        path: PATH,
        maxAge: 10 * 60 * 1000,
    });
}

export const readOAuthCookie = (req: Request): string | undefined => readCookie(req, OAUTH_NAME);
