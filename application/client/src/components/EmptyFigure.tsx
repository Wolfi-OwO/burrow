import { Cabinet, Loupe, Plug, Riffle, Sieve } from '@lucasmarkes/hairline/react';
import type { ReactNode } from 'react';

const FIGURES = {
    drive: [Cabinet, 'A cabinet with a few blades pulled out'],
    shares: [Plug, 'A plug drawn toward a socket'],
    search: [Loupe, 'A loupe moving over a blank ruled sheet'],
    duplicates: [Riffle, 'A tray of cards, one standing up'],
    review: [Sieve, 'Three sieves stacked over a pan'],
} as const;

/** The picture on an empty page: one Hairline figure per page, so each empty state reads as its own place. */
export function EmptyFigure({ kind }: { kind: keyof typeof FIGURES }): ReactNode {
    const [Figure, label] = FIGURES[kind];
    return (
        <div className="empty-figure">
            <Figure label={label} />
        </div>
    );
}
