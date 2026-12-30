import { useEffect, useState, type ReactNode } from 'react';

const EVERY_MS = 30 * 60_000;

async function running(): Promise<string | null> {
    try {
        const reply = await fetch('/api/version', { cache: 'no-store' });
        if (!reply.ok) return null;
        const body = (await reply.json()) as { version?: string; revision?: string };
        return `${body.version ?? ''} ${body.revision ?? ''}`;
    } catch {
        return null;
    }
}

/** A tab left open keeps the old build: this says so once the server runs a newer one, and reloads on request. */
export function UpdateNotice(): ReactNode {
    const [stale, setStale] = useState(false);
    useEffect(() => {
        let first: string | null = null;
        const check = async (): Promise<void> => {
            const now = await running();
            if (now === null) return;
            if (first === null) first = now;
            else if (now !== first) setStale(true);
        };
        const onShow = (): void => {
            if (document.visibilityState === 'visible') void check();
        };
        void check();
        const timer = window.setInterval(() => void check(), EVERY_MS);
        document.addEventListener('visibilitychange', onShow);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onShow);
        };
    }, []);

    const [offline, setOffline] = useState(!navigator.onLine);
    useEffect(() => {
        const update = (): void => setOffline(!navigator.onLine);
        window.addEventListener('online', update);
        window.addEventListener('offline', update);
        return () => {
            window.removeEventListener('online', update);
            window.removeEventListener('offline', update);
        };
    }, []);

    // Without a connection the sign-in page appears, which reads as being signed out; say what is really going on.
    if (offline)
        return (
            <div className="update-notice" role="status">
                <span>You are offline. burrow carries on once the connection is back.</span>
            </div>
        );
    if (!stale) return null;
    return (
        <div className="update-notice" role="status">
            <span>A new version of burrow is ready.</span>
            <button type="button" className="btn" onClick={() => window.location.reload()}>
                Reload
            </button>
        </div>
    );
}
