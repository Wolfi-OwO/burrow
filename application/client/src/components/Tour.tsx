import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

import { api } from '../lib/api.ts';
import { useAuth } from '../lib/auth.tsx';
import type { CategoryNode } from '../lib/types.ts';
import { useUploads } from '../lib/uploads.tsx';

/** Anything can start the tour by dispatching this on `window`; the account menu does. */
export const START_TOUR = 'burrow:start-tour';

interface Context {
    uploaded: number;
    folders: number;
    /** The new-folder dialog is on screen. */
    naming: boolean;
}

interface Step {
    id: string;
    /** The element to light up (`data-tour` value); without one the card sits in the middle. */
    target?: string;
    /** Lit instead when the target is not on screen: on a phone much sits behind something else. */
    or?: string;
    title: string;
    body: string;
    /** What the person does to finish the step. When it becomes true the tour moves on by itself. */
    /** The lit thing is there to be pressed, so pressing it is how the tour moves on. */
    press?: boolean;
    goal?: { hint: string; met: (now: Context, start: Context) => boolean };
    last?: boolean;
}

const STEPS: Step[] = [
    {
        id: 'welcome',
        title: 'Welcome to Burrow',
        body: 'Burrow keeps your files and files them for you. This tour takes about a minute. You can leave at any time and start it again from the account menu.',
    },
    {
        id: 'upload',
        target: 'upload',
        title: 'Add your first files',
        body: 'Press Upload, or drop files anywhere on the page. Pictures, documents and zip files all work; a zip is unpacked.',
        goal: {
            hint: 'Add a file and this moves on by itself.',
            met: (now, start) => now.uploaded > start.uploaded,
        },
    },
    {
        id: 'folder',
        target: 'new-category',
        or: 'open-folders',
        title: 'Make a folder',
        body: 'Folders are yours, and one can sit inside another. Press New folder to make your first.',
        goal: {
            hint: 'Press the button and this moves on by itself.',
            met: (now, start) => now.naming || now.folders > start.folders,
        },
    },
    {
        id: 'name',
        target: 'name-folder',
        title: 'Name your folder',
        body: 'Enter your preferred name for the folder, like Holidays or Invoices, then press Create.',
        goal: {
            hint: 'Create it and this moves on by itself.',
            met: (now, start) => now.folders > start.folders,
        },
    },
    {
        id: 'sorter',
        target: 'drop',
        or: 'upload',
        title: 'The sorter does the filing',
        body: 'New files are looked at and put into the folder that fits. Pictures are judged by what they show, other files by their type and name. Move one by hand and it remembers.',
    },
    {
        id: 'review',
        press: true,
        target: 'nav-review',
        title: 'Unsure files wait in Review',
        body: 'When the sorter is not sure, it suggests a folder here and you decide. Your answer teaches it.',
    },
    {
        id: 'date',
        press: true,
        target: 'view',
        title: 'Browse by date',
        body: 'Open a folder and switch to By date. Files line up by the day they were taken, and the line at the edge jumps to any year or month.',
    },
    {
        id: 'assistant',
        press: true,
        target: 'nav-assistant',
        title: 'Ask in plain words',
        body: 'Tell the assistant what you want, for example "make a folder for holidays". It asks before it changes anything.',
    },
    {
        id: 'search',
        press: true,
        target: 'search',
        title: 'Find anything',
        body: 'Search by name from any page. Press / to jump to the box.',
    },
    {
        id: 'done',
        title: 'That is all',
        body: 'Drop files in and Burrow does the rest. You can take this tour again from the account menu.',
        last: true,
    },
];

const PAD = 8;
const CARD_W = 360;

// The last one that is actually on screen: a phone hides some targets and opens copies of others in a sheet.
// Without a drop zone (phones) the upload button does the same job.
interface Lit {
    el: HTMLElement;
    title?: string;
    body?: string;
}

/** The last one on screen: a sheet or dialog is portalled in after the page behind it. */
const find = (target: string | undefined, or?: string): Lit | null => {
    if (!target) return null;
    const shown = [...document.querySelectorAll<HTMLElement>(`[data-tour="${target}"]`)].flatMap(
        (mark) => {
            const el = mark.classList.contains('tour-stop') ? mark.firstElementChild : mark;
            return el instanceof HTMLElement && el.getClientRects().length > 0
                ? [{ el, title: mark.dataset.tourTitle, body: mark.dataset.tourBody }]
                : [];
        },
    );
    return shown.at(-1) ?? (or ? find(or) : null);
};

/**
 * A guided tour: one step at a time, the part of the page it talks about lit while the rest is dimmed, a bar for how
 * far along it is, and Back and Next. A step with a goal (add a file, make a folder) moves on by itself when the
 * person does it; the page stays fully usable underneath, so the goal can be done for real.
 */
export function Tour(): ReactNode {
    const { user } = useAuth();
    const { uploads } = useUploads();
    const key = user ? `burrow.tour.${user.id}` : null;
    const tree = useQuery({
        queryKey: ['tree'],
        queryFn: () => api<{ categories: CategoryNode[] }>('GET', '/api/categories'),
        enabled: key !== null,
    });

    // The assistant step is left out where no model is set up, so the tour never points at something that cannot work.
    const chat = useQuery({
        queryKey: ['chat-enabled'],
        queryFn: () => api<{ enabled: boolean }>('GET', '/api/chat'),
        enabled: key !== null,
    });
    const assistant = chat.data?.enabled === true;
    const steps = useMemo(
        () => STEPS.filter((s) => s.id !== 'assistant' || assistant),
        [assistant],
    );

    const [open, setOpen] = useState(false);
    const [index, setIndex] = useState(0);
    const [flash, setFlash] = useState(false);
    const [rect, setRect] = useState<DOMRect | null>(null);
    const [naming, setNaming] = useState(false);
    const [words, setWords] = useState<{ title?: string; body?: string }>({});
    const [cardH, setCardH] = useState(240);
    const card = useRef<HTMLElement | null>(null);

    const now: Context = useMemo(
        () => ({
            uploaded: uploads.filter(
                (u) =>
                    u.state === 'new' ||
                    u.state === 'duplicate' ||
                    (u.state === 'processing' && u.step !== 'store'),
            ).length,
            folders: tree.data?.categories.length ?? 0,
            naming,
        }),
        [uploads, tree.data, naming],
    );
    const start = useRef<Context>(now);
    const nowRef = useRef(now);
    nowRef.current = now;
    const ready = tree.data !== undefined;
    const step = steps[index] as Step;

    const finish = useCallback((): void => {
        if (key)
            try {
                localStorage.setItem(key, 'done');
            } catch {
                /* it just offers itself again next visit */
            }
        setOpen(false);
    }, [key]);

    const go = useCallback(
        (to: number): void => {
            setFlash(false);
            start.current = nowRef.current;
            setIndex(Math.min(steps.length - 1, Math.max(0, to)));
        },
        [steps],
    );

    // First visit of an account: it offers itself once the page has settled. Later visits stay quiet.
    useEffect(() => {
        if (!key || !ready) return;
        let seen: string | null = null;
        try {
            seen = localStorage.getItem(key);
        } catch {
            seen = 'done';
        }
        if (seen !== null) return;
        const id = window.setTimeout(() => {
            start.current = nowRef.current;
            setIndex(0);
            setOpen(true);
        }, 900);
        return () => window.clearTimeout(id);
    }, [key, ready]);

    useEffect(() => {
        const begin = (): void => {
            start.current = nowRef.current;
            setIndex(0);
            setFlash(false);
            setOpen(true);
        };
        window.addEventListener(START_TOUR, begin);
        return () => window.removeEventListener(START_TOUR, begin);
    }, []);

    // The lit box follows its element: layout changes, scrolling and a window resize all move it.
    useLayoutEffect(() => {
        if (!open) return;
        const el = find(step.target, step.or)?.el;
        el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        const measure = (): void => {
            const lit = find(step.target, step.or);
            setRect(lit ? lit.el.getBoundingClientRect() : null);
            setWords((was) =>
                was.title === lit?.title && was.body === lit?.body
                    ? was
                    : { title: lit?.title, body: lit?.body },
            );
            setNaming(find('name-folder') !== null);
            if (card.current) setCardH(card.current.offsetHeight);
        };
        measure();
        const timer = window.setInterval(measure, 250);
        window.addEventListener('resize', measure);
        window.addEventListener('scroll', measure, true);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener('resize', measure);
            window.removeEventListener('scroll', measure, true);
        };
    }, [open, step.target, step.or, index]);

    // Past the folder steps a sheet left open would hide what the next step points at.
    useEffect(() => {
        if (!open || step.id === 'folder' || step.id === 'name') return;
        const panel = document.querySelector('.sheet');
        panel?.querySelector<HTMLButtonElement>('button[aria-label^="Close"]')?.click();
    }, [open, step.id]);

    // With something to press on screen there is no Next: pressing it is the way on. A target that is not
    // on this screen keeps Next, or the tour would have no way forward.
    const byHand = rect !== null && (step.press === true || step.goal !== undefined);

    useEffect(() => {
        if (!open || !step.press) return;
        let id: number | undefined;
        const onPress = (event: MouseEvent): void => {
            if (!find(step.target, step.or)?.el.contains(event.target as Node)) return;
            id = window.setTimeout(() => go(index + 1), 400);
        };
        document.addEventListener('click', onPress, true);
        return () => {
            document.removeEventListener('click', onPress, true);
            window.clearTimeout(id);
        };
    }, [open, step.press, step.target, step.or, index, go]);

    // A goal that is reached lights its check, then the tour moves on.
    const reached = open && step.goal !== undefined && step.goal.met(now, start.current);
    useEffect(() => {
        if (!reached) return;
        setFlash(true);
        const id = window.setTimeout(() => go(index + 1), 1100);
        return () => window.clearTimeout(id);
    }, [reached, index, go]);

    // The dialog was cancelled: go back to the button that opens it. The wait covers the moment between
    // Create closing the dialog and the new folder arriving from the server.
    const cancelled = open && step.id === 'name' && !naming && !reached;
    useEffect(() => {
        if (!cancelled) return;
        const id = window.setTimeout(() => go(index - 1), 1500);
        return () => window.clearTimeout(id);
    }, [cancelled, index, go]);

    useEffect(() => {
        if (!open) return;
        const onKey = (event: KeyboardEvent): void => {
            // Escape in a dialog closes the dialog, not the tour.
            if (event.key === 'Escape') {
                if (!document.querySelector('.modal-bg')) finish();
            } else if (
                event.key === 'ArrowRight' &&
                !byHand &&
                !(event.target instanceof HTMLInputElement)
            )
                go(index + 1);
            else if (event.key === 'ArrowLeft' && !(event.target instanceof HTMLInputElement))
                go(index - 1);
        };
        // Capture: asked before the dialog's own handler has removed the dialog.
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [open, index, go, finish, byHand]);

    if (!open) return null;

    const hole = rect
        ? {
              top: rect.top - PAD,
              left: rect.left - PAD,
              width: rect.width + PAD * 2,
              height: rect.height + PAD * 2,
          }
        : null;
    // Under the lit box when there is room, above it when not, always inside the window.
    let cardStyle: CSSProperties;
    if (hole) {
        const below = hole.top + hole.height + 14;
        const wanted = below + cardH + 12 <= window.innerHeight ? below : hole.top - 14 - cardH;
        // A lit thing near or past an edge must not take the card with it.
        const top = Math.max(12, Math.min(wanted, window.innerHeight - cardH - 12));
        const left = Math.min(
            Math.max(12, hole.left),
            Math.max(12, window.innerWidth - CARD_W - 12),
        );
        cardStyle = { '--tx': `${String(left)}px`, '--ty': `${String(top)}px` } as CSSProperties;
    } else {
        cardStyle = {
            '--tx': `${String(Math.max(12, (window.innerWidth - CARD_W) / 2))}px`,
            '--ty': `${String(Math.max(12, (window.innerHeight - cardH) / 2))}px`,
        } as CSSProperties;
    }

    return (
        <div className="tour" role="presentation">
            {hole ? (
                <div
                    className="tour-hole"
                    style={{
                        top: hole.top,
                        left: hole.left,
                        width: hole.width,
                        height: hole.height,
                    }}
                />
            ) : (
                <div className="tour-dim" />
            )}
            <section
                ref={card}
                // On a phone the card sits at the bottom, unless that is where the lit thing is.
                className={`tour-card${hole && hole.top + hole.height / 2 > window.innerHeight * 0.55 ? ' up' : ''}`}
                style={cardStyle}
                role="dialog"
                aria-label="Guided tour"
                aria-live="polite"
            >
                <div
                    className="tour-bar"
                    role="progressbar"
                    aria-valuemin={1}
                    aria-valuemax={steps.length}
                    aria-valuenow={index + 1}
                    aria-label="Tour progress"
                >
                    <i style={{ width: `${String(((index + 1) / steps.length) * 100)}%` }} />
                </div>
                <header>
                    <span className="tour-count">
                        {index + 1} of {steps.length}
                    </span>
                    <button
                        className="tool"
                        type="button"
                        aria-label="Close the tour"
                        onClick={finish}
                    >
                        <X size={16} aria-hidden="true" />
                    </button>
                </header>
                <h2>{words.title ?? step.title}</h2>
                <p>{words.body ?? step.body}</p>
                {step.goal || byHand ? (
                    <p className={`tour-goal${flash ? ' met' : ''}`}>
                        {flash ? (
                            <Check size={15} aria-hidden="true" />
                        ) : (
                            <span className="tour-dot" />
                        )}
                        {flash ? 'Done' : (step.goal?.hint ?? 'Press it and this moves on.')}
                    </p>
                ) : null}
                <footer>
                    <button
                        className="btn sm ghost"
                        type="button"
                        disabled={index === 0}
                        onClick={() => go(index - 1)}
                    >
                        <ArrowLeft size={15} aria-hidden="true" /> Back
                    </button>
                    {step.last ? (
                        <button className="btn sm" type="button" onClick={finish}>
                            Finish
                        </button>
                    ) : byHand ? (
                        // A step that waits for the person must not trap one who does not want to do it now.
                        <button
                            className="btn sm ghost"
                            type="button"
                            onClick={() => go(index + 1)}
                        >
                            Skip
                        </button>
                    ) : (
                        <button className="btn sm" type="button" onClick={() => go(index + 1)}>
                            Next <ArrowRight size={15} aria-hidden="true" />
                        </button>
                    )}
                </footer>
            </section>
        </div>
    );
}
