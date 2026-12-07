import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { Mark } from '../components/Masthead.tsx';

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
            <main className="prose">
                <h1>Page not found</h1>
                <p>
                    There is no page at this address. The link may be mistyped, or the page may have
                    moved.
                </p>
                <p>
                    <Link to="/">Back to the start</Link>
                </p>
            </main>
        </div>
    );
}
