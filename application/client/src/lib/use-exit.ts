import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** How long a surface takes to leave; shorter than its entrance, because nobody waits for a goodbye. */
const LEAVE_MS = 160;

/**
 * Lets a surface leave instead of vanishing. React removes it at once, so a lifeless copy is put where it stood and
 * animated away: no caller has to hold its state open, and nothing can be clicked while it goes.
 *
 * @param away - The `transform` it leaves towards; opacity fades with it.
 */
export function useExit<T extends HTMLElement>(away: string): RefObject<T | null> {
    const ref = useRef<T>(null);
    useLayoutEffect(() => {
        const node = ref.current;
        return () => {
            if (!node || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            const ghost = node.cloneNode(true) as HTMLElement;
            // Looked at after React has finished: in development it runs this cleanup once while the node stays.
            queueMicrotask(() => {
                if (node.isConnected) return;
                ghost.inert = true;
                ghost.setAttribute('aria-hidden', 'true');
                ghost.removeAttribute('role');
                ghost.classList.add('leaving');
                document.body.append(ghost);
                ghost
                    .animate(
                        { opacity: [1, 0], transform: ['none', away] },
                        {
                            duration: LEAVE_MS,
                            easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
                            fill: 'forwards',
                        },
                    )
                    .finished.finally(() => ghost.remove());
            });
        };
    }, [away]);
    return ref;
}
