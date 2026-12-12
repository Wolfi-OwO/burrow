/**
 * The date a file's own name carries: phone cameras and screenshot tools write it ("20260828_222841.jpg",
 * "Screenshot_20260827_105434_App.jpg", "IMG-20260827-WA0001.jpg", "Screenshot 2026-08-27 at 10.54.34.png").
 * Used when a picture has no metadata of its own: messengers and screenshots strip it, the name keeps it.
 *
 * Only a plausible date is taken (2000 up to tomorrow), so a long number that merely looks like one is ignored.
 *
 * @param name - The file name.
 * @param now - Today, for the upper bound.
 * @returns The date (UTC, with the time when the name has one), or null.
 */
function yearFirstDate(name: string, now: Date): Date | null {
    const match =
        /(?<![0-9])((?:19|20)\d{2})[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])(?:[-_. ]?(?:at[ ])?([01]\d|2[0-3])[-_.: ]?([0-5]\d)[-_.: ]?([0-5]\d))?(?![0-9])/.exec(
            name,
        );
    if (!match) return null;
    const [, year, month, day, hour = '0', minute = '0', second = '0'] = match;
    const date = new Date(
        Date.UTC(
            Number(year),
            Number(month) - 1,
            Number(day),
            Number(hour),
            Number(minute),
            Number(second),
        ),
    );
    if (date.getUTCMonth() !== Number(month) - 1) return null;
    const earliest = Date.UTC(2000, 0, 1);
    const latest = now.getTime() + 24 * 3_600_000;
    return date.getTime() >= earliest && date.getTime() <= latest ? date : null;
}

const MONTHS: Record<string, number> = {
    jan: 1,
    feb: 2,
    mar: 3,
    mär: 3,
    apr: 4,
    may: 5,
    mai: 5,
    jun: 6,
    jul: 7,
    aug: 8,
    sep: 9,
    oct: 10,
    okt: 10,
    nov: 11,
    dec: 12,
    dez: 12,
};

function inRange(date: Date, now: Date): boolean {
    return (
        date.getTime() >= Date.UTC(2000, 0, 1) && date.getTime() <= now.getTime() + 24 * 3_600_000
    );
}

/** Day, month, year as the text gave them; null when the day does not exist in that month. */
function calendarDate(year: number, month: number, day: number): Date | null {
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

/** "15.01.2023", "15-01-2023", "15_1_2023": the German and English day-first way. */
function dayFirstDate(name: string, now: Date): Date | null {
    const m =
        /(?<![0-9])(0?[1-9]|[12]\d|3[01])[-_. ](0?[1-9]|1[0-2])[-_. ]((?:19|20)\d{2})(?![0-9])/.exec(
            name,
        );
    const date = m ? calendarDate(Number(m[3]), Number(m[2]), Number(m[1])) : null;
    return date && inRange(date, now) ? date : null;
}

/** "15 Jan 2023", "15. Januar 2023", "Jan 15, 2023", "January-15-2023": the month spelled out, English or German. */
function monthNameDate(name: string, now: Date): Date | null {
    const word = '(jan|feb|mar|mär|apr|may|mai|jun|jul|aug|sep|oct|okt|nov|dec|dez)[a-zä]*';
    const dayMonth = new RegExp(
        `(?<![0-9])(0?[1-9]|[12]\\d|3[01])[-_. ]*${word}[-_. ,]*((?:19|20)\\d{2})(?![0-9])`,
        'i',
    ).exec(name);
    const monthDay = new RegExp(
        `${word}[-_. ]*(0?[1-9]|[12]\\d|3[01])[-_. ,]+((?:19|20)\\d{2})(?![0-9])`,
        'i',
    ).exec(name);
    const date = dayMonth
        ? calendarDate(
              Number(dayMonth[3]),
              MONTHS[(dayMonth[2] ?? '').toLowerCase()] ?? 0,
              Number(dayMonth[1]),
          )
        : monthDay
          ? calendarDate(
                Number(monthDay[3]),
                MONTHS[(monthDay[1] ?? '').toLowerCase()] ?? 0,
                Number(monthDay[2]),
            )
          : null;
    return date && inRange(date, now) ? date : null;
}

/**
 * A Unix time in the name ("1710799558.jpg", "1673781234567.png"): ten digits are seconds, thirteen milliseconds.
 * Only from the end of 2008 on, so the running numbers Android gives pictures ("1000010776.jpg") are not read as one.
 */
function unixTimeDate(name: string, now: Date): Date | null {
    const m = /(?<![0-9])(\d{10}|\d{13})(?![0-9])/.exec(name);
    if (!m) return null;
    const value = Number(m[1]);
    const date = new Date(m[1]?.length === 13 ? value : value * 1000);
    return date.getTime() >= Date.UTC(2008, 11, 1) && inRange(date, now) ? date : null;
}

/**
 * The date a file's name carries, in whatever way it is written: year first ("20230115_113854", "2023-01-15",
 * "IMG-20230109-WA0008"), day first ("15.01.2023"), with the month spelled out ("15 Jan 2023", "15. Januar 2023"), or
 * as a Unix time ("1710799558"). The first way that gives a real date wins.
 *
 * @returns The date (UTC, with the time when the name has one), or null.
 */
export function dateFromName(name: string, now: Date = new Date()): Date | null {
    return (
        yearFirstDate(name, now) ??
        dayFirstDate(name, now) ??
        monthNameDate(name, now) ??
        unixTimeDate(name, now)
    );
}

/** A date from the device or the picture is only believed when it is a real one: 2000 up to tomorrow. */
function plausible(date: Date | null | undefined, now: Date): Date | null {
    if (!date || Number.isNaN(date.getTime())) return null;
    return date.getTime() >= Date.UTC(2000, 0, 1) &&
        date.getTime() <= now.getTime() + 24 * 3_600_000
        ? date
        : null;
}

/**
 * The date a file belongs to on a timeline, from the most to the least deliberate source: what its own name says (the
 * person or the camera app put it there), then the metadata inside the picture, then the modified time the device
 * reported for the upload. Each is skipped when it is missing or not plausible.
 *
 * @returns The date and where it came from, or null when nothing says.
 */
export function pickDate(
    name: string,
    metadata: Date | null | undefined,
    modified: Date | null | undefined,
    now: Date = new Date(),
): { date: Date; source: 'name' | 'metadata' | 'modified' } | null {
    const fromName = dateFromName(name, now);
    if (fromName) return { date: fromName, source: 'name' };
    const fromMetadata = plausible(metadata, now);
    if (fromMetadata) return { date: fromMetadata, source: 'metadata' };
    const fromModified = plausible(modified, now);
    return fromModified ? { date: fromModified, source: 'modified' } : null;
}
