// The `state` parameter OAuth's Authorization Code flow requires for CSRF
// protection (RFC 6749 §10.12) — without it, an attacker can trick a
// victim's browser into completing an OAuth flow the attacker initiated,
// linking the attacker's provider account to the victim's session. Signed
// with the same JWT secret as access tokens but a distinct, short expiry and
// its own `purpose` claim, so a state token can never be replayed as (or
// confused with) a real session token even though they share a signer.

import { createHash, randomBytes } from 'node:crypto';

import jwt from 'jsonwebtoken';

import { config } from '../config/index.ts';
import type { Provider as OAuthProviderName } from '../models/user.model.ts';

const STATE_EXPIRES_IN = '10m'; // generous enough for a slow provider login, short enough to limit replay

/** Pinned for the same reason lib/jwt.ts pins it — see the note there. */
const ALGORITHM = 'HS256';

interface OAuthStatePayload {
    purpose: 'oauth_state';
    provider: OAuthProviderName;
    /** Hash of the value the starting browser holds in a cookie. */
    browser: string;
    /** Set when a signed-in user is linking another provider (FR-009) instead of logging in. */
    linkUserId?: string;
}

/**
 * @param provider - The provider the browser is being sent to.
 * @param linkUserId - The signed-in user when this round trip links a provider to an existing account.
 * @returns A short-lived signed state, the request's CSRF protection.
 */
const hashOf = (value: string): string => createHash('sha256').update(value).digest('base64url');

export const newBrowserKey = (): string => randomBytes(24).toString('base64url');

export function signOAuthState(
    provider: OAuthProviderName,
    browserKey: string,
    linkUserId?: string,
): string {
    const payload: OAuthStatePayload = {
        purpose: 'oauth_state',
        provider,
        browser: hashOf(browserKey),
        ...(linkUserId ? { linkUserId } : {}),
    };
    return jwt.sign(payload, config.jwtSecret as string, {
        algorithm: ALGORITHM,
        expiresIn: STATE_EXPIRES_IN,
    });
}

/**
 * @param state - The raw `state` query parameter from the callback request.
 * @param expectedProvider - The provider named in the callback URL itself
 *   (`:provider` route param) — must match what's embedded in the state, so
 *   a state minted for `github` can't be replayed against `/auth/google/callback`.
 * @returns The user being linked, or null for a plain login.
 * @throws {Error} If the state is missing, expired, malformed, or was
 *   minted for a different provider.
 */
export function verifyOAuthState(
    state: string | undefined,
    expectedProvider: OAuthProviderName,
    browserKey: string | undefined,
): { linkUserId: string | null } {
    if (!state) {
        throw new Error('Missing OAuth state parameter.');
    }
    const decoded = jwt.verify(state, config.jwtSecret as string, { algorithms: [ALGORITHM] });
    if (
        typeof decoded === 'string' ||
        decoded.purpose !== 'oauth_state' ||
        decoded.provider !== expectedProvider
    ) {
        throw new Error('OAuth state does not match the expected provider.');
    }
    // A signature alone proves only that burrow issued the state, not that this browser asked for it: without this
    // an attacker could finish their own flow in someone else's browser, signing that person into the attacker's
    // account or linking their provider account to it.
    if (!browserKey || decoded.browser !== hashOf(browserKey)) {
        throw new Error('OAuth state belongs to another browser.');
    }
    return { linkUserId: typeof decoded.linkUserId === 'string' ? decoded.linkUserId : null };
}
