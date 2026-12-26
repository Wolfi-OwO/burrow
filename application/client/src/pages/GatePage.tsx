import { useQuery } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import type { FormEvent, ReactNode } from 'react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { BurrowScene } from '../components/BurrowScene.tsx';
import type { RoomState } from '../components/BurrowScene.tsx';
import { BrandIcon } from '../components/BrandIcon.tsx';
import { ThemeToggle } from '../components/ThemeToggle.tsx';
import { Mark } from '../components/Masthead.tsx';
import { Spinner } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useAuth } from '../lib/auth.tsx';
import { passkeysSupported } from '../lib/passkeys.ts';
import { useMediaQuery } from '../lib/useMediaQuery.ts';

const LABELS: Record<string, string> = {
    github: 'GitHub',
    microsoft: 'Microsoft',
    google: 'Google',
};

const PROVIDERS = ['github', 'microsoft', 'google'];

/** Sign in, or create an account: registration is open to everyone. */
export function GatePage(): ReactNode {
    const { login, register, loginWithPasskey } = useAuth();
    const [params] = useSearchParams();
    const [mode, setMode] = useState<'login' | 'register'>('login');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(params.get('error'));
    const providers = useQuery({
        queryKey: ['providers'],
        queryFn: () => api<{ providers: string[] }>('GET', '/api/auth/providers'),
    });

    // The picture follows the form: your tunnel lights once there is something to send.
    const phone = useMediaQuery('(max-width: 979px), (max-height: 600px)');
    const sendable = username.length >= 3 && password.length >= (mode === 'register' ? 12 : 1);
    const room: RoomState = busy ? 'busy' : error ? 'error' : sendable ? 'ready' : 'idle';

    const submit = async (event: FormEvent): Promise<void> => {
        event.preventDefault();
        setError(null);
        // The server only ever sees a derived proof of the password, so the length rule is checked here.
        if (mode === 'register' && password.length < 12) {
            setError('Use at least 12 characters.');
            return;
        }
        setBusy(true);
        try {
            if (mode === 'login') await login(username, password);
            else await register(username, password, username);
        } catch (e) {
            setError(
                e instanceof ApiError
                    ? (e.issues[0]?.message ?? e.message)
                    : 'Could not reach the server.',
            );
        } finally {
            setBusy(false);
        }
    };

    const passkey = async (): Promise<void> => {
        setBusy(true);
        setError(null);
        try {
            await loginWithPasskey();
        } catch (e) {
            // Closing the browser's own prompt is not an error worth showing.
            const cancelled = e instanceof DOMException && e.name === 'NotAllowedError';
            if (!cancelled)
                setError(e instanceof ApiError ? e.message : 'That passkey could not be used.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="gate">
            <header className="gate-brand">
                <Mark size={34} />
                <span className="brand-name">burrow</span>
            </header>
            <ThemeToggle className="gate-theme" />
            {phone ? null : <BurrowScene side="left" state={room} />}
            <main id="main" className="gate-pane">
                <div className="gate-card2">
                    <div className="gate-intro">
                        <p className="gate-tag">Your files, sorted while you sleep.</p>
                        <p className="gate-about">
                            A private drive. You dig the rooms, an AI model on your own server files
                            things into them.
                        </p>
                    </div>
                    <div className="gate-title">
                        <h1>{mode === 'login' ? 'Sign in' : 'Dig your first room'}</h1>
                        {username.length >= 3 ? (
                            <p className="gate-room" aria-hidden="true">
                                Room for <b>{username}</b>
                            </p>
                        ) : (
                            <p className="gate-room">
                                {mode === 'register'
                                    ? 'Free, and it takes a few seconds.'
                                    : 'Your rooms are where you left them.'}
                            </p>
                        )}
                    </div>
                    <form
                        onSubmit={(event) => void submit(event)}
                        style={{ display: 'grid', gap: 14 }}
                    >
                        <div className="field">
                            <label htmlFor="u">Username</label>
                            <input
                                id="u"
                                className="input"
                                autoComplete="username"
                                required
                                minLength={3}
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="p">
                                Password{mode === 'register' ? ' (12 characters or more)' : ''}
                            </label>
                            <input
                                id="p"
                                className="input"
                                type="password"
                                autoComplete={
                                    mode === 'login' ? 'current-password' : 'new-password'
                                }
                                required
                                minLength={mode === 'register' ? 12 : 1}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                            />
                        </div>
                        {error ? (
                            <p className="error" role="alert">
                                {error}
                            </p>
                        ) : null}
                        <button
                            className="btn"
                            type="submit"
                            disabled={busy}
                            style={{ justifyContent: 'center' }}
                        >
                            {busy ? <Spinner /> : null}
                            {mode === 'login' ? 'Sign in' : 'Create account'}
                        </button>
                    </form>
                    <div className="divider">or continue with</div>
                    <div className="provider-row">
                        {mode === 'login' && passkeysSupported() ? (
                            <button
                                className="provider passkey"
                                type="button"
                                disabled={busy}
                                aria-label="Sign in with a passkey"
                                title="Sign in with a passkey"
                                onClick={() => void passkey()}
                            >
                                <KeyRound size={18} aria-hidden="true" />
                                Passkey
                            </button>
                        ) : null}
                        {PROVIDERS.map((p) => {
                            const label = `Continue with ${LABELS[p] ?? p}`;
                            const ready = providers.data?.providers.includes(p) === true;
                            return ready ? (
                                <a
                                    key={p}
                                    className="provider"
                                    href={`/api/auth/${p}`}
                                    aria-label={label}
                                    title={label}
                                    data-tip={label}
                                >
                                    <BrandIcon provider={p} />
                                </a>
                            ) : (
                                <span
                                    key={p}
                                    className="provider"
                                    role="img"
                                    aria-disabled="true"
                                    aria-label={`${LABELS[p] ?? p} is not set up on this server`}
                                    data-tip={`${LABELS[p] ?? p}: not set up yet`}
                                    tabIndex={0}
                                >
                                    <BrandIcon provider={p} />
                                </span>
                            );
                        })}
                    </div>
                    <div className="gate-links">
                        <button
                            type="button"
                            onClick={() => {
                                setMode(mode === 'login' ? 'register' : 'login');
                                setError(null);
                            }}
                        >
                            {mode === 'login' ? 'Create an account' : 'I already have an account'}
                        </button>
                        <Link to="/demo">See how sorting works</Link>
                    </div>
                </div>
            </main>
            {phone ? null : <BurrowScene side="right" state={room} />}
        </div>
    );
}
