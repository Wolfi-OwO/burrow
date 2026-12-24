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
}

interface Step {
    id: string;
    /** The element to light up (`data-tour` value); without one the card sits in the middle. */
    target?: string;
    title: string;
    body: string;
    /** What the person does to finish the step. When it becomes true the tour moves on by itself. */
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
        title: 'Make a folder',
        body: 'Folders are yours. Name one after something you keep, like Holidays or Invoices. A folder can sit inside another one.',
        goal: {
            hint: 'Make a folder and this moves on by itself.',
            met: (now, start) => now.folders > start.folders,
        },
    },
    {
        id: 'sorter',
        target: 'drop',
        title: 'The sorter does the filing',
        body: 'New files are looked at and put into the folder that fits. Pictures are judged by what they show, other files by their type and name. Move one by hand and it remembers.',
    },
    {
        id: 'review',
        target: 'nav-review',
        title: 'Unsure files wait in Review',
        body: 'When the sorter is not sure, it suggests a folder here and you decide. Your answer teaches it.',
    },
    {
        id: 'date',
        target: 'view',
        title: 'Browse by date',
        body: 'Open a folder and switch to By date. Files line up by the day they were taken, and the line at the edge jumps to any year or month.',
    },
    {
        id: 'assistant',
        target: 'nav-assistant',
        title: 'Ask in plain words',
        body: 'Tell the assistant what you want, for example "make a folder for holidays". It asks before it changes anything.',
    },
    {
        id: 'search',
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
const find = (target: string | undefined): HTMLElement | null => {
    if (!target) return null;
    const shown = [...document.querySelectorAll<HTMLElement>(`[data-tour="${target}"]`)].filter(
        (el) => el.getClientRects().length > 0,
    );
    return shown.at(-1) ?? (target === 'drop' ? find('upload') : null);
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

    const [open, setOpen] = useState(false);
    const [index, setIndex] = useState(0);
    const [flash, setFlash] = useState(false);
    const [rect, setRect] = useState<DOMRect | null>(null);
    const [cardH, setCardH] = useState(240);
    const card = useRef<HTMLElement | null>(null);

    const now: Context = useMemo(
        () => ({
            uploaded: uploads.filter((u) => u.state === 'new' || u.state === 'duplicate').length,
            folders: tree.data?.categories.length ?? 0,
        }),
        [uploads, tree.data],
    );
    const start = useRef<Context>(now);
    const nowRef = useRef(now);
    nowRef.current = now;
    const ready = tree.data !== undefined;
    const step = STEPS[index] as Step;

    const finish = useCallback((): void => {
        if (key)
            try {
                localStorage.setItem(key, 'done');
            } catch {
                /* it just offers itself again next visit */
            }
        setOpen(false);
    }, [key]);

    const go = useCallback((to: number): void => {
        setFlash(false);
        start.current = nowRef.current;
        setIndex(Math.min(STEPS.length - 1, Math.max(0, to)));
    }, []);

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
        const el = find(step.target);
        el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        const measure = (): void => {
            const target = find(step.target);
            setRect(target ? target.getBoundingClientRect() : null);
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
    }, [open, step.target, index]);

    // A goal that is reached lights its check, then the tour moves on.
    const reached = open && step.goal !== undefined && step.goal.met(now, start.current);
    useEffect(() => {
        if (!reached) return;
        setFlash(true);
        const id = window.setTimeout(() => go(index + 1), 1100);
        return () => window.clearTimeout(id);
    }, [reached, index, go]);

    useEffect(() => {
        if (!open) return;
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') finish();
            else if (event.key === 'ArrowRight' && !(event.target instanceof HTMLInputElement))
                go(index + 1);
            else if (event.key === 'ArrowLeft' && !(event.target instanceof HTMLInputElement))
                go(index - 1);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, index, go, finish]);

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
        const top =
            below + cardH + 12 <= window.innerHeight ? below : Math.max(12, hole.top - 14 - cardH);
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
                className="tour-card"
                style={cardStyle}
                role="dialog"
                aria-label="Guided tour"
                aria-live="polite"
            >
                <div
                    className="tour-bar"
                    role="progressbar"
                    aria-valuemin={1}
                    aria-valuemax={STEPS.length}
                    aria-valuenow={index + 1}
                    aria-label="Tour progress"
                >
                    <i style={{ width: `${String(((index + 1) / STEPS.length) * 100)}%` }} />
                </div>
                <header>
                    <span className="tour-count">
                        {index + 1} of {STEPS.length}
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
                <h2>{step.title}</h2>
                <p>{step.body}</p>
                {step.goal ? (
                    <p className={`tour-goal${flash ? ' met' : ''}`}>
                        {flash ? (
                            <Check size={15} aria-hidden="true" />
                        ) : (
                            <span className="tour-dot" />
                        )}
                        {flash ? 'Done' : step.goal.hint}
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
                    ) : (
                        <button className="btn sm" type="button" onClick={() => go(index + 1)}>
                            {step.goal && !flash ? 'Skip' : 'Next'}{' '}
                            <ArrowRight size={15} aria-hidden="true" />
                        </button>
                    )}
                </footer>
            </section>
        </div>
    );
}
