import { Drawer } from '@lucasmarkes/hairline/react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { Mark } from '../components/Masthead.tsx';

/** Any address the app has no page for. RouteSeo already marks every non-public path noindex. */
export function NotFoundPage({ inShell = false }: { inShell?: boolean }): ReactNode {
    // The shell already has the page's main landmark and its skip link's target.
    const Frame = inShell ? 'div' : 'main';
    return (
        <div className="legal">
            {inShell ? null : (
                <header className="row" style={{ justifyContent: 'space-between' }}>
                    <Link to="/" className="brand">
                        <Mark />
                        burrow
                    </Link>
                </header>
            )}
            <Frame {...(inShell ? {} : { id: 'main' })} className="prose not-found">
                {/* A drawer that slides out with nothing in it: this address leads to an empty slot. */}
                <div className="not-found-art">
                    <Drawer label="A cabinet drawer sliding out, empty" />
                </div>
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
            </Frame>
        </div>
    );
}
