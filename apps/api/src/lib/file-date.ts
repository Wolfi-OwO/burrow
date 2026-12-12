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
export function dateFromName(name: string, now: Date = new Date()): Date | null {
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
