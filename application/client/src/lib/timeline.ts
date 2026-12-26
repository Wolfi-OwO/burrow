import type { FileItem, Granularity } from './types.ts';

/** The date a gallery shows for a file: when the picture was taken, else the day it was uploaded. */
export const dateOf = (file: Pick<FileItem, 'takenAt' | 'createdAt'>): string =>
    file.takenAt ?? file.createdAt;

/** "2026-03-14", "2026-03" or "2026". UTC, like the server's buckets, so both sides group identically. */
export function bucketKey(iso: string, granularity: Granularity): string {
    const day = new Date(iso).toISOString().slice(0, 10);
    return granularity === 'day'
        ? day
        : granularity === 'month'
          ? day.slice(0, 7)
          : day.slice(0, 4);
}

const MONTHS = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
];
export const monthName = (month: number): string => MONTHS[month - 1] ?? '';

/** "14 March 2026", "March 2026" or "2026" for a bucket key. */
export function bucketLabel(key: string, granularity: Granularity): string {
    const [year, month, day] = key.split('-');
    if (granularity === 'year') return year ?? key;
    if (granularity === 'month') return `${monthName(Number(month))} ${year ?? ''}`.trim();
    return `${String(Number(day))} ${monthName(Number(month))} ${year ?? ''}`.trim();
}

export interface Section<T> {
    key: string;
    label: string;
    items: T[];
}

/** Groups files already ordered newest first into one section per day, month or year, keeping that order. */
export function groupByBucket<T extends Pick<FileItem, 'takenAt' | 'createdAt'>>(
    files: T[],
    granularity: Granularity,
): Section<T>[] {
    const sections: Section<T>[] = [];
    for (const file of files) {
        const key = bucketKey(dateOf(file), granularity);
        const last = sections.at(-1);
        if (last?.key === key) last.items.push(file);
        else sections.push({ key, label: bucketLabel(key, granularity), items: [file] });
    }
    return sections;
}

export interface Tick {
    key: string;
    /** Printed beside the line: the year, or the month name when the line is already zoomed to months or days. */
    label: string;
    /** A year tick is drawn longer than a month tick. */
    major: boolean;
    count: number;
    /** Where the mark sits on the line, 0 (newest) to 100: the share of files that are newer than its period. */
    offset: number;
}

/**
 * The marks of the date line at the edge of the page, newest first. Years are always marked; for months and days the
 * months of a year are marked under it. One mark per bucket would be a wall of text for a folder with years of days.
 */
export function scrubberTicks(
    buckets: { key: string; count: number }[],
    granularity: Granularity,
    heightPx?: number,
): Tick[] {
    const total = buckets.reduce((n, b) => n + b.count, 0);
    const at = (newer: number): number =>
        total === 0 ? 0 : Math.round((newer / total) * 1000) / 10;
    if (granularity === 'year') {
        let newer = 0;
        return buckets.map((b) => {
            const tick = {
                key: b.key,
                label: b.key,
                major: true,
                count: b.count,
                offset: at(newer),
            };
            newer += b.count;
            return tick;
        });
    }
    const ticks: Tick[] = [];
    const years = new Map<string, Tick>();
    const months = new Map<string, Tick>();
    let newer = 0;
    for (const b of buckets) {
        const year = b.key.slice(0, 4);
        const month = b.key.slice(0, 7);
        let y = years.get(year);
        if (!y) {
            y = { key: year, label: year, major: true, count: 0, offset: at(newer) };
            years.set(year, y);
            ticks.push(y);
        }
        y.count += b.count;
        let m = months.get(month);
        if (!m) {
            m = {
                key: b.key,
                label: monthName(Number(month.slice(5))).slice(0, 3),
                major: false,
                count: 0,
                offset: at(newer),
            };
            months.set(month, m);
            ticks.push(m);
        }
        m.count += b.count;
        newer += b.count;
    }
    return heightPx ? layoutTicks(ticks, heightPx) : spreadTicks(ticks);
}

/**
 * Places the marks for a line of known height. Where every mark fits one below the other with `gapPx` between them,
 * all of them stay and the ones that sit too close are pushed apart (a month with three files in a folder of
 * thousands would otherwise vanish). Where they do not fit, all years stay and months are kept only where there is
 * room for their name.
 */
export function layoutTicks(ticks: Tick[], heightPx: number, gapPx = 16): Tick[] {
    if (ticks.length === 0 || heightPx <= 0) return ticks;
    const at = (t: Tick): number => (t.offset / 100) * heightPx;
    const toTick = (t: Tick, y: number): Tick => ({
        ...t,
        offset: Math.round((y / heightPx) * 1000) / 10,
    });
    /** Pushes marks apart down the line, then back up from the end, so none overlaps and all stay on the line. */
    const spread = (list: Tick[], gap: number): number[] => {
        const y = list.map(at);
        for (let i = 1; i < y.length; i++) y[i] = Math.max(y[i] ?? 0, (y[i - 1] ?? 0) + gap);
        const last = y.length - 1;
        y[last] = Math.min(y[last] ?? 0, heightPx);
        for (let i = last - 1; i >= 0; i--) y[i] = Math.min(y[i] ?? 0, (y[i + 1] ?? 0) - gap);
        return y;
    };
    if (ticks.length * gapPx <= heightPx) {
        const y = spread(ticks, gapPx);
        return ticks.map((t, i) => toTick(t, y[i] ?? 0));
    }
    // Not room for everything: every year stays (a folder reaching back to 2010 must show 2010), months only where
    // they fit between the marks already kept.
    const years = ticks.filter((t) => t.major);
    const gap = Math.min(gapPx, heightPx / Math.max(1, years.length));
    const yearY = new Map(years.map((t, i) => [t, spread(years, gap)[i] ?? 0]));
    const kept = new Map<Tick, number>(yearY);
    for (const t of ticks) {
        if (t.major) continue;
        const y = at(t);
        if ([...kept.values()].every((other) => Math.abs(other - y) >= gapPx)) kept.set(t, y);
    }
    return ticks.filter((t) => kept.has(t)).map((t) => toTick(t, kept.get(t) ?? 0));
}

/**
 * Drops the marks that would print on top of each other. A year always stays (it takes the place of a month that starts
 * at the same spot); a month stays only when there is room for its name after the last mark kept.
 */
export function spreadTicks(ticks: Tick[], minGap = 4): Tick[] {
    const kept: Tick[] = [];
    for (const tick of ticks) {
        const last = kept.at(-1);
        const close = last !== undefined && tick.offset - last.offset < minGap;
        if (!close) kept.push(tick);
        else if (tick.major && !last.major) kept[kept.length - 1] = tick;
    }
    return kept;
}

/** The first section whose key starts with a tick's key: where the page scrolls to when the tick is pressed. */
export function sectionForTick<T>(sections: Section<T>[], tickKey: string): Section<T> | undefined {
    return sections.find((s) => s.key.startsWith(tickKey));
}
