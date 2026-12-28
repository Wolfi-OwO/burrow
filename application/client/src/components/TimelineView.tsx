import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { api } from '../lib/api.ts';
import { groupByBucket, scrubberTicks, sectionForTick } from '../lib/timeline.ts';
import type { FileItem, Granularity, TimelineBucket } from '../lib/types.ts';
import { FileCard } from './FileCard.tsx';
import { CardSkeletons, Spinner } from './ui.tsx';

interface TimelinePage {
    granularity: Granularity;
    buckets: TimelineBucket[];
    files: FileItem[];
}

const PAGE = 200;

/**
 * One folder by date, newest first, like the photo apps on a phone: a sticky heading per day, month or year and, at the
 * edge, a line of date marks spaced by how many files each period holds. Pressing a mark scrolls to that period.
 */
export function TimelineView({
    category,
    granularity,
    withSubfolders,
    openId,
    picked,
    selecting,
    onOpen,
    onToggle,
}: {
    category: string;
    granularity: Granularity;
    withSubfolders: boolean;
    openId: string | null;
    picked: Set<string>;
    selecting: boolean;
    onOpen: (file: FileItem) => void;
    onToggle: (file: FileItem) => void;
}): ReactNode {
    const query = useInfiniteQuery({
        queryKey: ['files', 'timeline', category, granularity, withSubfolders],
        initialPageParam: 0,
        queryFn: ({ pageParam }) =>
            api<TimelinePage>(
                'GET',
                `/api/categories/${String(category)}/timeline?granularity=${granularity}&subtree=${String(withSubfolders)}&limit=${String(PAGE)}&offset=${String(pageParam)}`,
            ),
        getNextPageParam: (last, pages) =>
            last.files.length < PAGE ? undefined : pages.length * PAGE,
        // Days, months and years show the same files. Without this, switching emptied the pane and the page jumped.
        placeholderData: keepPreviousData,
    });
    const files = useMemo(() => query.data?.pages.flatMap((p) => p.files) ?? [], [query.data]);
    const buckets = query.data?.pages[0]?.buckets ?? [];
    const sections = useMemo(() => groupByBucket(files, granularity), [files, granularity]);
    // The line's height in pixels decides how many month marks fit; it changes with the window.
    const lineEl = useRef<HTMLElement | null>(null);
    const frame = useRef<HTMLDivElement | null>(null);
    const [paneH, setPaneH] = useState<number | null>(null);
    const [lineHeight, setLineHeight] = useState(0);
    const ticks = useMemo(
        () => scrubberTicks(buckets, granularity, lineHeight || undefined),
        [buckets, granularity, lineHeight],
    );

    // The mark of the period at the top of the screen is lit, so the line says where the page is.
    const [active, setActive] = useState<string | null>(null);
    const sectionEls = useRef(new Map<string, HTMLElement>());
    // The pictures scroll in their own pane, so the page around it stays where it is.
    const scroller = useRef<HTMLDivElement | null>(null);
    // Read from where the headings are now, on each scroll. An observer only reports when a section crosses its
    // threshold, so inside a month longer than the pane it kept an old answer.
    const readActive = useCallback((): void => {
        const pane = scroller.current;
        if (!pane) return;
        const line = pane.getBoundingClientRect().top + 48;
        let current = sections[0]?.key ?? null;
        for (const { key } of sections) {
            const el = sectionEls.current.get(key);
            if (!el || el.getBoundingClientRect().top > line) break;
            current = key;
        }
        setActive(current);
    }, [sections]);
    useEffect(readActive, [readActive]);
    // A month can run over the end of a loaded page; its heading counts the whole period, not what is here so far.
    const counts = useMemo(() => new Map(buckets.map((b) => [b.key, b.count])), [buckets]);

    const hasFiles = files.length > 0;
    // The pane takes the rest of the window below it. On first show the page is scrolled once so the pane starts just
    // under the view switch and has room to be useful; after that the page stays where the person puts it.
    const placed = useRef(false);
    useLayoutEffect(() => {
        const el = frame.current;
        if (!el) return;
        if (!placed.current) {
            placed.current = true;
            const top = el.getBoundingClientRect().top;
            if (top > 160) window.scrollBy({ top: top - 160, behavior: 'smooth' });
        }
        const size = (): void => setPaneH(Math.max(320, Math.round(window.innerHeight - 160 - 56)));
        size();
        window.addEventListener('resize', size);
        return () => window.removeEventListener('resize', size);
    }, [hasFiles]);
    useEffect(() => {
        const el = lineEl.current;
        if (!el) return;
        const measure = (): void => setLineHeight(Math.round(el.clientHeight - 20));
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [hasFiles]);

    // Older files load by themselves when the end of the page comes into view, so scrolling never stops at a button.
    const sentinel = useRef<HTMLDivElement | null>(null);
    const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
    useEffect(() => {
        const el = sentinel.current;
        if (!el || !hasNextPage) return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage)
                    void fetchNextPage();
            },
            { root: scroller.current, rootMargin: '600px 0px' },
        );
        observer.observe(el);
        return () => observer.disconnect();
    }, [hasNextPage, isFetchingNextPage, fetchNextPage, files.length]);

    // The mark being travelled to: it pulses while the pictures down to it load.
    const [travelling, setTravelling] = useState<string | null>(null);
    const jump = useCallback(
        async (tickKey: string): Promise<void> => {
            const pane = scroller.current;
            if (!pane) return;
            const topOf = (el: HTMLElement): number =>
                el.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
            let found = sectionForTick(sections, tickKey);
            let next = query.hasNextPage;
            setTravelling(tickKey);
            try {
                // The period may be on a page that is not loaded yet: load until it is. The mark pulses meanwhile.
                while (!found && next) {
                    const result = await query.fetchNextPage();
                    next = result.hasNextPage;
                    found = sectionForTick(
                        groupByBucket(
                            result.data?.pages.flatMap((p) => p.files) ?? [],
                            granularity,
                        ),
                        tickKey,
                    );
                    // The new sections are in the page after the next paint.
                    await new Promise((resolve) => requestAnimationFrame(resolve));
                }
                if (!found) return;
                const key = found.key;
                const target = sectionEls.current.get(key);
                if (!target) return;
                // Glide only to somewhere near. Over a whole year the pictures streamed past and the pane then
                // snapped two more times to correct itself.
                const near = Math.abs(topOf(target) - pane.scrollTop) < pane.clientHeight * 2;
                pane.scrollTo({ top: topOf(target), behavior: near ? 'smooth' : 'instant' });
            } finally {
                setTravelling(null);
            }
        },
        [sections, query, granularity],
    );

    if (query.isLoading) return <CardSkeletons />;
    if (files.length === 0)
        return (
            <div className="empty">
                <h2>No dated files here yet</h2>
                <p>
                    Files filed in this folder show up on a date line, by the day they were taken.
                </p>
            </div>
        );

    let before = 0;
    return (
        <div className="timeline" ref={frame} style={paneH ? { height: paneH } : undefined}>
            <div className="tl-body" ref={scroller} tabIndex={-1} onScroll={readActive}>
                {sections.map((section) => (
                    <section
                        key={section.key}
                        data-key={section.key}
                        className="tl-section"
                        ref={(el) => {
                            if (el) sectionEls.current.set(section.key, el);
                            else sectionEls.current.delete(section.key);
                        }}
                    >
                        <h2 className="tl-heading">
                            <span>{section.label}</span>
                            <small>
                                {counts.get(section.key) ?? section.items.length} file
                                {(counts.get(section.key) ?? section.items.length) === 1 ? '' : 's'}
                            </small>
                        </h2>
                        <div className="grid tl-grid">
                            {section.items.map((file) => (
                                <FileCard
                                    key={file.id}
                                    accession={(before += 1)}
                                    lead={false}
                                    file={file}
                                    selected={file.id === openId}
                                    checked={picked.has(file.id)}
                                    dragIds={() => (picked.has(file.id) ? [...picked] : [file.id])}
                                    onPick={() => onToggle(file)}
                                    onOpen={(event) => {
                                        if (
                                            event.shiftKey ||
                                            event.ctrlKey ||
                                            event.metaKey ||
                                            selecting ||
                                            picked.size > 0
                                        )
                                            onToggle(file);
                                        else onOpen(file);
                                    }}
                                />
                            ))}
                        </div>
                    </section>
                ))}
                {query.hasNextPage ? (
                    <div
                        ref={sentinel}
                        className="row"
                        style={{ justifyContent: 'center', margin: '20px 0' }}
                    >
                        <button
                            className="btn"
                            disabled={query.isFetchingNextPage}
                            onClick={() => void query.fetchNextPage()}
                        >
                            {query.isFetchingNextPage ? <Spinner /> : null}Load older
                        </button>
                    </div>
                ) : null}
            </div>
            <nav
                className="tl-line"
                aria-label="Date line"
                ref={(el) => {
                    lineEl.current = el;
                }}
            >
                <ol>
                    {ticks.map((tick) => (
                        <li
                            key={`${tick.key}-${tick.label}`}
                            style={{ top: `${String(tick.offset)}%` }}
                        >
                            <button
                                className={`tl-tick${tick.major ? ' major' : ''}${active?.startsWith(tick.key) ? ' on' : ''}${travelling === tick.key ? ' busy' : ''}`}
                                onClick={() => void jump(tick.key)}
                                title={`${tick.label}: ${String(tick.count)} file${tick.count === 1 ? '' : 's'}`}
                            >
                                <span>{tick.label}</span>
                                <i aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ol>
            </nav>
        </div>
    );
}
