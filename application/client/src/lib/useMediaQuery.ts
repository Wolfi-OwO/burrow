import { useCallback, useSyncExternalStore } from 'react';

/** The same width the stylesheet switches to the phone layout at; the two must not drift apart. */
export const PHONE = '(max-width: 880px)';

export function useMediaQuery(query: string): boolean {
    const subscribe = useCallback(
        (changed: () => void) => {
            const list = window.matchMedia(query);
            list.addEventListener('change', changed);
            return () => list.removeEventListener('change', changed);
        },
        [query],
    );
    return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}
