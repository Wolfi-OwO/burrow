import { MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { useExit } from '../lib/use-exit.ts';

/**
 * The actions of one folder behind a single button. Six buttons laid over the row covered the name, so a click on a
 * folder landed on whichever of them was in the middle.
 */
export function RowMenu({ label, children }: { label: string; children: ReactNode }): ReactNode {
    const [at, setAt] = useState<DOMRect | null>(null);
    const button = useRef<HTMLButtonElement>(null);
    return (
        <>
            <button
                ref={button}
                type="button"
                className="tool"
                aria-label={label}
                title={label}
                aria-haspopup="dialog"
                aria-expanded={at !== null}
                onClick={() => setAt(button.current?.getBoundingClientRect() ?? null)}
                // Enter and Space on the button must not also open the folder underneath.
                onKeyDown={(event) => event.stopPropagation()}
            >
                <MoreHorizontal size={15} />
            </button>
            {at ? (
                <Menu at={at} label={label} close={() => setAt(null)} opener={button.current}>
                    {children}
                </Menu>
            ) : null}
        </>
    );
}

/** Rows lower than this open their menu upwards, so it never runs off the bottom of the window. */
const ROOM_NEEDED = 260;

function Menu(props: {
    at: DOMRect;
    label: string;
    close: () => void;
    opener: HTMLElement | null;
    children: ReactNode;
}): ReactNode {
    const ref = useExit<HTMLDivElement>('scale(0.97)');
    const { at, close, opener } = props;
    const up = window.innerHeight - at.bottom < ROOM_NEEDED;

    useEffect(() => {
        ref.current?.querySelector('button')?.focus();
        const dismiss = (): void => close();
        window.addEventListener('resize', dismiss);
        document.addEventListener('scroll', dismiss, true);
        return () => {
            window.removeEventListener('resize', dismiss);
            document.removeEventListener('scroll', dismiss, true);
        };
    }, []);

    const keys = (event: KeyboardEvent): void => {
        event.stopPropagation();
        const items = [...(ref.current?.querySelectorAll('button') ?? [])];
        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (step) {
            event.preventDefault();
            const now = items.indexOf(document.activeElement as HTMLButtonElement);
            items[(now + step + items.length) % items.length]?.focus();
        } else if (event.key === 'Escape' || event.key === 'Tab') {
            event.preventDefault();
            close();
            opener?.focus();
        }
    };

    return createPortal(
        // The portal still bubbles through React to the folder row, which must not read these clicks as its own.
        <div
            className="row-menu-bg"
            onClick={(event) => {
                event.stopPropagation();
                close();
                // An item's dialog returns focus to whatever had it, so give it something that stays.
                opener?.focus();
            }}
        >
            <div
                ref={ref}
                className={`row-menu${up ? ' up' : ''}`}
                role="dialog"
                aria-label={props.label}
                style={{
                    left: Math.max(8, at.left),
                    top: up ? undefined : at.bottom + 4,
                    bottom: up ? window.innerHeight - at.top + 4 : undefined,
                }}
                onKeyDown={keys}
            >
                {props.children}
            </div>
        </div>,
        document.body,
    );
}
