import { Loader2 } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { useProtectedImage } from '../lib/blob.ts';
import { useExit } from '../lib/use-exit.ts';
import { useBackClose } from '../lib/use-back-close.ts';

// Pictures already shown once. They come from the cache afterwards, and fading them in again at every folder
// switch reads as flicker.
const shown = new Set<string>();

/** A thumbnail or avatar behind the bearer header: fetched as a blob, shown from an object URL. */
export function ProtectedImage({ path, alt }: { path: string | null; alt: string }): ReactNode {
    const url = useProtectedImage(path);
    if (!url || !path) return null;
    return (
        <img
            src={url}
            alt={alt}
            loading="lazy"
            className={shown.has(path) ? undefined : 'fresh'}
            onAnimationEnd={() => shown.add(path)}
        />
    );
}

export function Spinner(): ReactNode {
    return <Loader2 className="spin" size={18} aria-label="Loading" />;
}

/** Placeholder shaped like the content that is loading, so the page does not jump when it arrives. */
export function CardSkeletons({ count = 8 }: { count?: number }): ReactNode {
    return (
        <div className="grid skeleton-grid" role="status" aria-label="Loading files">
            {Array.from({ length: count }, (_, i) => (
                <div
                    className="skeleton-card"
                    key={i}
                    style={{ animationDelay: `${String(i * 40)}ms` }}
                >
                    <span className="skeleton skeleton-thumb" />
                    <span className="skeleton skeleton-line" />
                    <span className="skeleton skeleton-line short" />
                </div>
            ))}
        </div>
    );
}

export function RowSkeletons({ count = 4, label }: { count?: number; label: string }): ReactNode {
    return (
        <div className="skeleton-rows" role="status" aria-label={label}>
            {Array.from({ length: count }, (_, i) => (
                <div className="skeleton-row" key={i}>
                    <span className="skeleton skeleton-dot" />
                    <span className="skeleton skeleton-line" />
                </div>
            ))}
        </div>
    );
}

interface Toasts {
    /** `busy` keeps the message, with a spinner, until the next one replaces it. */
    say: (message: string, busy?: boolean) => void;
}
const ToastContext = createContext<Toasts>({ say: () => undefined });

/** The trace id a message ends with ("... Reference: 3f9a1c04d7e2"), if it has one. */
function referenceOf(text: string): { text: string; id: string } | null {
    const match = /\s*Reference: ([A-Za-z0-9._-]{8,64})$/.exec(text);
    return match ? { text: text.slice(0, match.index), id: match[1] as string } : null;
}

/** One transient message at a time, announced to screen readers. A message with a reference stays longer and lets it be copied. */
export function ToastProvider({ children }: { children: ReactNode }): ReactNode {
    const [message, setMessage] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [working, setWorking] = useState(false);
    const timer = useRef<number | undefined>(undefined);
    const say = useCallback((text: string, busy = false) => {
        setMessage(text);
        setWorking(busy);
        setCopied(false);
        window.clearTimeout(timer.current);
        if (busy) return;
        timer.current = window.setTimeout(
            () => setMessage(null),
            referenceOf(text) ? 15_000 : 3500,
        );
    }, []);
    const reference = message ? referenceOf(message) : null;
    return (
        <ToastContext.Provider value={{ say }}>
            {children}
            <div role="status" aria-live="polite">
                {message ? (
                    <div className="toast">
                        {working ? <Spinner /> : null}
                        {reference ? reference.text : message}
                        {reference ? (
                            <button
                                className="toast-ref"
                                onClick={() => {
                                    void navigator.clipboard
                                        .writeText(reference.id)
                                        .then(() => setCopied(true))
                                        .catch(() => undefined);
                                }}
                                title="Copy this reference and quote it when you ask what happened"
                            >
                                {copied ? 'Copied' : `Reference ${reference.id}`}
                            </button>
                        ) : null}
                    </div>
                ) : null}
            </div>
        </ToastContext.Provider>
    );
}
export const useToast = (): Toasts => useContext(ToastContext);

interface DialogProps {
    title: string;
    children: ReactNode;
    onClose: () => void;
}

/** A modal that traps Escape and returns focus; used instead of window.prompt/confirm, which block the page. */
export function Dialog({ title, children, onClose }: DialogProps): ReactNode {
    const ref = useRef<HTMLDivElement>(null);
    const back = useExit<HTMLDivElement>('none');
    // Callers pass a new arrow function on every render, and the page behind a dialog re-renders whenever the sorter's
    // status is fetched. With onClose as a dependency the effect below ran again each time: it moved the focus to the
    // first button and the dialog jumped back to the top while someone was in the middle of it.
    const closeRef = useRef(onClose);
    closeRef.current = onClose;
    useBackClose(() => closeRef.current());
    useEffect(() => {
        const previous = document.activeElement as HTMLElement | null;
        ref.current?.querySelector<HTMLElement>('input, select, button')?.focus();
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') closeRef.current();
        };
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('keydown', onKey);
            previous?.focus();
        };
    }, []);
    // Portalled to <body>: rendered inside the sticky sidebar it would live in that element's stacking
    // context, and the page content next to it would paint over the dialog.
    return createPortal(
        <div
            ref={back}
            className="modal-bg"
            onMouseDown={(event) => event.target === event.currentTarget && onClose()}
        >
            <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
                <h2>{title}</h2>
                {children}
            </div>
        </div>,
        document.body,
    );
}

/** Asks for one line of text. */
export function PromptDialog(props: {
    title: string;
    label: string;
    initial?: string;
    confirm: string;
    /** Lets the guided tour point at this form. */
    tour?: string;
    onSubmit: (value: string) => void;
    onClose: () => void;
}): ReactNode {
    const [value, setValue] = useState(props.initial ?? '');
    const submit = (event: FormEvent): void => {
        event.preventDefault();
        if (value.trim()) props.onSubmit(value.trim());
    };
    return (
        <Dialog title={props.title} onClose={props.onClose}>
            <form onSubmit={submit} className="field" data-tour={props.tour}>
                <label htmlFor="prompt-input">{props.label}</label>
                <input
                    id="prompt-input"
                    className="input"
                    value={value}
                    maxLength={120}
                    onChange={(event) => setValue(event.target.value)}
                />
                <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
                    <button type="button" className="btn ghost" onClick={props.onClose}>
                        Cancel
                    </button>
                    <button type="submit" className="btn" disabled={!value.trim()}>
                        {props.confirm}
                    </button>
                </div>
            </form>
        </Dialog>
    );
}
