import { useQuery } from '@tanstack/react-query';
import { FolderTree } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import type { ReactNode } from 'react';
import { Outlet, useLocation, useNavigate, useSearchParams } from 'react-router';

import { api } from '../lib/api.ts';
import { isId } from '../lib/ids.ts';
import { DuplicateCleanProvider } from '../lib/duplicate-clean.tsx';
import { SortRunProvider } from '../lib/sort-run.tsx';
import type { FileItem } from '../lib/types.ts';
import { DuplicateBar } from './DuplicateBar.tsx';
import { Tour } from './Tour.tsx';
import { Masthead } from './Masthead.tsx';
import { SortBar } from './SortBar.tsx';
import { PHONE, useMediaQuery } from '../lib/useMediaQuery.ts';
import { FolderSheet } from './FolderSheet.tsx';
import { Tree } from './Tree.tsx';
import { UploadTray } from './UploadTray.tsx';

const RAIL_MIN = 200;
const RAIL_MAX = 560;
const RAIL_DEFAULT = 300;
/** Widths are kept in pixels at the normal root font size, so the rail grows with the text on very large screens. */
const ROOT_PX = 15;

function savedRailWidth(): number {
    try {
        const saved = Number(localStorage.getItem('railWidth'));
        return saved >= RAIL_MIN && saved <= RAIL_MAX ? saved : RAIL_DEFAULT;
    } catch {
        return RAIL_DEFAULT;
    }
}

/** The left rail's width, draggable by its edge (pointer or arrow keys), remembered between visits. */
function useRailWidth(): {
    width: number;
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
    reset: () => void;
} {
    const [width, setWidth] = useState(savedRailWidth);
    const apply = useCallback((next: number) => {
        const clamped = Math.min(RAIL_MAX, Math.max(RAIL_MIN, Math.round(next)));
        setWidth(clamped);
        try {
            localStorage.setItem('railWidth', String(clamped));
        } catch {
            // Storage blocked: the width lasts until the page is closed.
        }
    }, []);
    return {
        width,
        onPointerDown: (event) => event.currentTarget.setPointerCapture(event.pointerId),
        onPointerMove: (event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
                apply((event.clientX * ROOT_PX) / root);
            }
        },
        onKeyDown: (event) => {
            if (event.key === 'ArrowLeft') apply(width - 16);
            else if (event.key === 'ArrowRight') apply(width + 16);
            else if (event.key === 'Home') apply(RAIL_DEFAULT);
            else return;
            event.preventDefault();
        },
        reset: () => apply(RAIL_DEFAULT),
    };
}

/** Left rail on every page: navigation, then the category tree that is the heart of the drive. */
/** What a page inside the shell can ask of it. */
export interface ShellContext {
    openFolders: () => void;
}

export function Shell(): ReactNode {
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const raw = params.get('c');
    const selected = raw === 'unsorted' ? 'unsorted' : isId(raw) ? raw : null;
    const review = useQuery({
        queryKey: ['review'],
        queryFn: () => api<{ files: FileItem[] }>('GET', '/api/review'),
        refetchInterval: 60_000,
    });
    const waiting = review.data?.files.length ?? 0;
    // Only matters below 880px, where the folders sit in a sheet instead of filling the first screen.
    const [treeOpen, setTreeOpen] = useState(false);
    const phone = useMediaQuery(PHONE);
    const onDrive = useLocation().pathname === '/';

    // The other pages are not inside any folder, so none is marked there, not even Everything.
    const marked = onDrive ? selected : '';

    const rail = useRailWidth();
    const open = (value: string | null): void => {
        navigate(value === null ? '/' : `/?c=${value}`);
    };

    return (
        <SortRunProvider>
            <DuplicateCleanProvider>
                <div
                    className="shell"
                    style={{ '--rail-w': `${String(rail.width / ROOT_PX)}rem` } as CSSProperties}
                >
                    <Masthead
                        waiting={waiting}
                        folder={
                            typeof selected === 'string' && selected !== 'unsorted'
                                ? selected
                                : undefined
                        }
                    />
                    {phone ? (
                        // On the drive page the folder name is the switcher; elsewhere this button is.
                        onDrive ? null : (
                            <aside className="rail">
                                <button
                                    className="btn ghost sm folders-button"
                                    aria-haspopup="dialog"
                                    onClick={() => setTreeOpen(true)}
                                >
                                    <FolderTree size={15} />
                                    Categories
                                </button>
                            </aside>
                        )
                    ) : (
                        <aside className="rail">
                            <div
                                className="rail-resizer"
                                role="separator"
                                aria-orientation="vertical"
                                aria-label="Resize the index"
                                aria-valuemin={RAIL_MIN}
                                aria-valuemax={RAIL_MAX}
                                aria-valuenow={rail.width}
                                tabIndex={0}
                                onPointerDown={rail.onPointerDown}
                                onPointerMove={rail.onPointerMove}
                                onKeyDown={rail.onKeyDown}
                                onDoubleClick={rail.reset}
                                title="Drag to resize, double-click to reset"
                            />
                            <p className="rail-title">Categories</p>
                            <div className="tree-wrap">
                                <Tree selected={marked} onSelect={open} />
                            </div>
                        </aside>
                    )}
                    {phone && treeOpen ? (
                        <FolderSheet onClose={() => setTreeOpen(false)}>
                            {(close) => (
                                <Tree
                                    drill
                                    selected={marked}
                                    onSelect={(value) => {
                                        open(value);
                                        close();
                                    }}
                                />
                            )}
                        </FolderSheet>
                    ) : null}
                    <main id="main" className="main">
                        <SortBar />
                        <DuplicateBar />
                        <Outlet
                            context={
                                { openFolders: () => setTreeOpen(true) } satisfies ShellContext
                            }
                        />
                        <UploadTray />
                    </main>
                    <Tour />
                </div>
            </DuplicateCleanProvider>
        </SortRunProvider>
    );
}
