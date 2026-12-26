import type { RequestHandler } from 'express';
import type { Request, Response } from 'express';

import { asyncHandler, ForbiddenError } from '../lib/errors.ts';
import { config } from '../config/index.ts';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from '../lib/refresh-cookie.ts';
import { toAccount } from '../lib/account-view.ts';
import { configuredProviders } from '../lib/oauth-providers.ts';
import { authService } from '../services/auth-service.ts';
import type { SessionTokens } from '../services/auth-service.ts';

function respond(res: Response, tokens: SessionTokens, status = 200): void {
    setRefreshCookie(res, tokens.refreshToken);
    // The refresh token travels only in the HttpOnly cookie, never in the body.
    res.status(status).json({ accessToken: tokens.accessToken, user: toAccount(tokens.user) });
}

const agent = (req: Request): string | null => req.header('user-agent')?.slice(0, 200) ?? null;

/** Test mode has no accounts to create or sign into: the session below is the only way in. */
function refuseInTestMode(): void {
    if (config.testMode) throw new ForbiddenError('Sign-in is switched off in test mode.');
}

export const register = asyncHandler(async (req, res) => {
    refuseInTestMode();
    const { username, password, displayName } = req.body as {
        username: string;
        password: string;
        displayName?: string;
    };
    respond(
        res,
        await authService.register(username, password, displayName ?? username, agent(req)),
        201,
    );
});

export const login = asyncHandler(async (req, res) => {
    refuseInTestMode();
    const { username, password, legacyPassword } = req.body as {
        username: string;
        password: string;
        legacyPassword?: string;
    };
    respond(res, await authService.login(username, password, legacyPassword, agent(req)));
});

export const refresh = asyncHandler(async (req, res) => {
    // The page asks for a session on every load; in test mode that is always the test user, cookie or not.
    if (config.testMode) {
        respond(res, await authService.startTestSession(agent(req)));
        return;
    }
    const token = readRefreshCookie(req);
    if (!token) {
        // The page asks on every load, also for visitors who never signed in. A 401 here shows up as a red console
        // error on the public pages (and costs Lighthouse best-practices points); "no session" is a normal answer.
        res.status(200).json({ accessToken: null, user: null });
        return;
    }
    try {
        respond(res, await authService.refresh(token));
    } catch (error) {
        clearRefreshCookie(res);
        throw error;
    }
});

export const logout = asyncHandler(async (req, res) => {
    if (req.user) await authService.logout(req.user.sid);
    clearRefreshCookie(res);
    res.status(204).end();
});

export const changePassword = asyncHandler(async (req, res) => {
    const { currentPassword, currentLegacyPassword, newPassword } = req.body as {
        currentPassword?: string;
        currentLegacyPassword?: string;
        newPassword: string;
    };
    await authService.changePassword(
        (req.user as { sub: string }).sub,
        currentPassword ?? null,
        currentLegacyPassword,
        newPassword,
    );
    clearRefreshCookie(res);
    res.status(204).end();
});

/** Which "log in with ..." buttons the login page should show. */
export const providers: RequestHandler = (_req, res) => {
    res.json({ providers: configuredProviders() });
};
