import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { Mark } from '../components/Masthead.tsx';

/** The mark's own burrow arch, drawn large and with nothing inside it: this address leads to an empty hole. */
function EmptyBurrow(): ReactNode {
    return (
        <svg className="not-found-art" viewBox="0 0 160 120" aria-hidden="true">
            <path
                d="M20 108c0-52 25-92 60-92s60 40 60 92"
                fill="none"
                stroke="var(--accent)"
                strokeWidth="6"
                strokeLinecap="round"
            />
            <ellipse
                cx="80"
                cy="108"
                rx="60"
                ry="9"
                fill="none"
                stroke="var(--line-strong)"
                strokeWidth="2"
                strokeDasharray="4 6"
                strokeLinecap="round"
            />
        </svg>
    );
}

/** Any address the app has no page for. RouteSeo already marks every non-public path noindex. */
export function NotFoundPage(): ReactNode {
    return (
        <div className="legal">
            <header className="row" style={{ justifyContent: 'space-between' }}>
                <Link to="/" className="brand">
                    <Mark />
                    burrow
                </Link>
            </header>
            <main id="main" className="prose not-found">
                <EmptyBurrow />
                <div>
                    <p className="not-found-code">404</p>
                    <h1>Page not found</h1>
                    <p>
                        There is no page at this address. The link may be mistyped, or the page may
                        have moved.
                    </p>
                    <p className="row" style={{ gap: 10 }}>
                        <Link to="/" className="btn">
                            Back to your files
                        </Link>
                        <Link to="/search" className="btn ghost">
                            Search
                        </Link>
                    </p>
                </div>
            </main>
        </div>
    );
}
