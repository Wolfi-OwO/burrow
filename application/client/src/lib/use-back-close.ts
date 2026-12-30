import { useEffect, useRef } from 'react';

interface Layer {
    id: number;
    close: () => void;
}

const depth = (): number => (history.state as { layer?: number } | null)?.layer ?? 0;

const layers: Layer[] = [];
/** Entries whose surface is already gone; they are stepped over. */
const closed = new Set<number>();
/** Numbering goes on from the current entry, so that after a reload new layers still sit above the old entries. */
let last = typeof window === 'undefined' ? 0 : depth();
let unwinding = false;

function unwind(): void {
    if (unwinding || !closed.has(depth())) return;
    unwinding = true;
    history.back();
}

if (typeof window !== 'undefined')
    window.addEventListener('popstate', () => {
        unwinding = false;
        // Everything opened above the entry we landed on is closed, newest first.
        while ((layers.at(-1)?.id ?? 0) > depth()) layers.pop()?.close();
        unwind();
    });

/**
 * Makes Back (the phone's gesture or the browser button) close a panel, preview or dialog instead of leaving the page:
 * opening it adds a history entry, and closing it any other way takes that entry off again.
 */
export function useBackClose(onClose: () => void): void {
    const close = useRef(onClose);
    close.current = onClose;
    useEffect(() => {
        const layer: Layer = { id: ++last, close: () => close.current() };
        layers.push(layer);
        history.pushState({ ...(history.state as object | null), layer: layer.id }, '');
        return () => {
            const at = layers.indexOf(layer);
            if (at >= 0) layers.splice(at, 1);
            closed.add(layer.id);
            // Later, so that a surface closing in order to navigate has already done so: then its entry is no longer
            // the current one and stays, rather than undoing that navigation.
            window.setTimeout(unwind, 0);
        };
    }, []);
}
