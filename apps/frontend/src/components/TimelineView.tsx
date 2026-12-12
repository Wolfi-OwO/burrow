import { useInfiniteQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
    onOpen,
    onToggle,
}: {
    category: string;
    granularity: Granularity;
    withSubfolders: boolean;
    openId: string | null;
    picked: Set<string>;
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
    });
    const files = useMemo(() => query.data?.pages.flatMap((p) => p.files) ?? [], [query.data]);
    const buckets = query.data?.pages[0]?.buckets ?? [];
    const sections = useMemo(() => groupByBucket(files, granularity), [files, granularity]);
    // The line's height in pixels decides how many month marks fit; it changes with the window.
    const lineEl = useRef<HTMLElement | null>(null);
    const [lineHeight, setLineHeight] = useState(0);
    const ticks = useMemo(
        () => scrubberTicks(buckets, granularity, lineHeight || undefined),
        [buckets, granularity, lineHeight],
    );

    // The mark of the period at the top of the screen is lit, so the line says where the page is.
    const [active, setActive] = useState<string | null>(null);
    const sectionEls = useRef(new Map<string, HTMLElement>());
    useEffect(() => {
        const seen = new Map<string, number>();
        const observer = new IntersectionObserver(
            (entries) => {
                for (const e of entries)
                    seen.set((e.target as HTMLElement).dataset.key ?? '', e.boundingClientRect.top);
                const top = [...seen].filter(([, y]) => y <= 160).sort((a, b) => b[1] - a[1])[0];
                setActive(top?.[0] ?? sections[0]?.key ?? null);
            },
            { rootMargin: '-80px 0px -60% 0px', threshold: [0, 1] },
        );
        for (const el of sectionEls.current.values()) observer.observe(el);
        return () => observer.disconnect();
    }, [sections]);

    const hasFiles = files.length > 0;
    useEffect(() => {
        const el = lineEl.current;
        if (!el) return;
        const measure = (): void => setLineHeight(Math.round(el.clientHeight));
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
            { rootMargin: '600px 0px' },
        );
        observer.observe(el);
        return () => observer.disconnect();
    }, [hasNextPage, isFetchingNextPage, fetchNextPage, files.length]);

    const jump = useCallback(
        async (tickKey: string): Promise<void> => {
            let found = sectionForTick(sections, tickKey);
            let next = query.hasNextPage;
            // The period may be on a page that is not loaded yet; load until it is, or until there is no more.
            let loaded = sections;
            while (!found && next) {
                const result = await query.fetchNextPage();
                next = result.hasNextPage;
                loaded = groupByBucket(
                    result.data?.pages.flatMap((p) => p.files) ?? [],
                    granularity,
                );
                found = sectionForTick(loaded, tickKey);
            }
            if (!found) return;
            // A jump over thousands of pixels must not animate: the page grows while pictures load and a smooth
            // scroll gives up half way. Go there at once, then correct for the layout shifts of the next second.
            const key = found.key;
            const align = (): void =>
                sectionEls.current
                    .get(key)
                    ?.scrollIntoView({ behavior: 'instant', block: 'start' });
            requestAnimationFrame(align);
            let stop = false;
            const cancel = (): void => {
                stop = true;
            };
            window.addEventListener('wheel', cancel, { once: true, passive: true });
            window.addEventListener('touchstart', cancel, { once: true, passive: true });
            for (const delay of [150, 400, 800, 1400])
                setTimeout(() => {
                    if (!stop) align();
                }, delay);
            setTimeout(() => {
                window.removeEventListener('wheel', cancel);
                window.removeEventListener('touchstart', cancel);
            }, 1500);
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
        <div className="timeline">
            <div className="tl-body">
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
                                {section.items.length} file{section.items.length === 1 ? '' : 's'}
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
                                className={`tl-tick${tick.major ? ' major' : ''}${active?.startsWith(tick.key) ? ' on' : ''}`}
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
