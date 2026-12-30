import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBackClose } from '../lib/use-back-close.ts';

/**
 * A phone's sheet from the bottom edge, where a thumb reaches: the folder picker and the "More" actions. It
 * slides out before it unmounts, and can be pulled down by its handle.
 */
export function FolderSheet({
    children,
    onClose,
    title = 'Folders',
}: {
    children: (close: () => void) => ReactNode;
    onClose: () => void;
    title?: string;
}): ReactNode {
    const [closing, setClosing] = useState(false);
    const panel = useRef<HTMLDivElement>(null);
    const drag = useRef<{ y: number; at: number } | null>(null);
    const close = useCallback(() => setClosing(true), []);
    useBackClose(close);

    useEffect(() => {
        const previous = document.activeElement as HTMLElement | null;
        panel.current?.focus();
        document.body.style.overflow = 'hidden';
        const onKey = (event: KeyboardEvent): void => {
            // A rename or delete dialog opened from a row sits above the sheet and takes Escape first.
            if (event.key === 'Escape' && !document.querySelector('.modal-bg')) close();
            // Tab stays in the sheet. Not `inert` on the page: the tour's card lives there and must stay usable.
            if (event.key !== 'Tab' || !panel.current || document.querySelector('.modal-bg'))
                return;
            const items = panel.current.querySelectorAll<HTMLElement>('button, input');
            const first = items[0];
            const last = items[items.length - 1];
            const at = document.activeElement;
            if (event.shiftKey && (at === first || at === panel.current)) {
                event.preventDefault();
                last?.focus();
            } else if (!event.shiftKey && at === last) {
                event.preventDefault();
                first?.focus();
            }
        };
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('keydown', onKey);
            document.body.style.overflow = '';
            // A row may have opened a dialog; handing focus back now would pull it out of that dialog.
            if (!document.querySelector('.modal-bg')) previous?.focus();
        };
    }, [close]);

    // transitionend does not fire when the tab is hidden, and the sheet must not stay behind.
    useEffect(() => {
        if (!closing) return;
        const timer = window.setTimeout(onClose, 260);
        return () => window.clearTimeout(timer);
    }, [closing, onClose]);

    const down = (event: PointerEvent<HTMLElement>): void => {
        if ((event.target as HTMLElement).closest('button')) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { y: event.clientY, at: event.timeStamp };
    };
    const move = (event: PointerEvent): void => {
        const sheet = panel.current;
        if (!drag.current || !sheet) return;
        sheet.style.transition = 'none';
        sheet.style.transform = `translateY(${String(Math.max(0, event.clientY - drag.current.y))}px)`;
    };
    const up = (event: PointerEvent): void => {
        const sheet = panel.current;
        const start = drag.current;
        drag.current = null;
        if (!start || !sheet) return;
        const pulled = event.clientY - start.y;
        const speed = pulled / Math.max(1, event.timeStamp - start.at);
        sheet.style.transition = '';
        sheet.style.transform = '';
        if (pulled > 120 || (pulled > 24 && speed > 0.4)) close();
    };

    return createPortal(
        <div
            className={`sheet-bg${closing ? ' closing' : ''}`}
            onClick={(event) => event.target === event.currentTarget && close()}
        >
            <div
                className="sheet"
                role="dialog"
                aria-modal="true"
                aria-label={title}
                tabIndex={-1}
                ref={panel}
            >
                <div
                    className="sheet-grip"
                    onPointerDown={down}
                    onPointerMove={move}
                    onPointerUp={up}
                    onPointerCancel={up}
                >
                    <span aria-hidden="true" />
                    <h2>{title}</h2>
                    <button className="tool" aria-label="Close" onClick={close}>
                        <X size={18} />
                    </button>
                </div>
                {children(close)}
            </div>
        </div>,
        document.body,
    );
}
