/**
 * What people ask the assistant about their pictures, recognised by code. A small language model picks the wrong action
 * for these often (asked how many pictures show chats, it reported the size of a folder), so anything recognised here
 * never reaches it. Anything not clearly recognised still does: returning null is the safe answer.
 */
export interface Topic {
    /** How the answer names it. */
    label: string;
    /** The English description the picture search compares against. */
    phrase: string;
}

export interface DateRange {
    label: string;
    from: Date;
    to: Date;
}

export type Request =
    | {
          kind: 'count' | 'show' | 'delete' | 'move';
          /** Null when the request points back at the pictures already listed ("delete them"). */
          topic: Topic | null;
          range: DateRange | null;
          /** An existing folder to search in. */
          folder: string | null;
          /** For `move`: where the pictures go. */
          target: string | null;
          copy?: boolean;
      }
    | { kind: 'help' | 'storage' | 'types' | 'places' | 'shares' | 'duplicates' | 'undo' };

export interface Parsed {
    steps: Request[];
    german: boolean;
}

/** Order matters: the first match wins, so the narrower subject comes first. */
const TOPICS: [RegExp, string, string][] = [
    [
        /\b(chats?|chat ?verl[äa]uf\w*|chatnachricht\w*|messages?|nachrichten|conversations?|whats ?app\w*|dms?)\b/i,
        'chats',
        'a screenshot of a chat conversation with message bubbles',
    ],
    [
        /\b(receipts?|invoices?|bills?|rechnung\w*|quittung\w*|kassenbon\w*)\b/i,
        'receipts',
        'a photo of a paper receipt or invoice',
    ],
    [/\b(memes?)\b/i, 'memes', 'an internet meme, a picture with large caption text'],
    [/\b(selfies?)\b/i, 'selfies', 'a selfie of a person taken at arm length'],
    [/\b(qr[- ]?codes?|barcodes?)\b/i, 'QR codes', 'a picture of a QR code'],
    [
        /\b(id cards?|passports?|driving licen[cs]es?|ausweis\w*|reisepass\w*|f[üu]hrerschein\w*)\b/i,
        'ID documents',
        'a photo of an identity card or passport',
    ],
    [
        /\b(documents?|letters?|scans?|paperwork|dokument\w*|briefe?)\b/i,
        'documents',
        'a scanned text document on white paper',
    ],
    [/\b(maps?|landkarten?|stadtpl[aä]n\w*)\b/i, 'maps', 'a map'],
    [
        /\b(video ?games?|gaming|game screenshots?|spiele?screenshots?)\b/i,
        'games',
        'a screenshot of a video game',
    ],
    [
        /\b(drawings?|sketch\w*|illustrations?|zeichnung\w*)\b/i,
        'drawings',
        'a drawing or illustration',
    ],
    [/\b(dogs?|pupp(?:y|ies)|hunde?n?|welpen?)\b/i, 'dogs', 'a photo of a dog'],
    [/\b(cats?|kittens?|katzen?|k[äa]tzchen)\b/i, 'cats', 'a photo of a cat'],
    [/\b(cars?|autos?|vehicles?)\b/i, 'cars', 'a photo of a car'],
    [/\b(food|meals?|dishes|essen|gerichte?)\b/i, 'food', 'a photo of food on a plate'],
    [/\b(beach\w*|sea|ocean|str[äa]nd\w*|meer)\b/i, 'the beach', 'a photo of a beach by the sea'],
    [/\b(mountains?|alps|berge?n?|alpen|gebirge)\b/i, 'mountains', 'a photo of mountains'],
    [/\b(snow\w*|schnee)\b/i, 'snow', 'a snowy winter scene'],
    [/\b(sunsets?|sunrises?|sonnenunterg[aä]ng\w*)\b/i, 'sunsets', 'a photo of a sunset sky'],
    [/\b(flowers?|blumen?)\b/i, 'flowers', 'a close photo of flowers'],
    [/\b(bab(?:y|ies)|children|kids?|kinder\w*)\b/i, 'children', 'a photo of a young child'],
    [/\b(wedding\w*|hochzeit\w*)\b/i, 'weddings', 'a wedding with bride and groom'],
    [/\b(people|persons?|faces?|menschen|leute|personen)\b/i, 'people', 'a photograph of people'],
    [
        /\b(screen ?shots?|bildschirmfotos?|bildschirmaufnahmen?)\b/i,
        'screenshots',
        'a screenshot of a phone or computer screen',
    ],
];

const THINGS =
    /\b(pictures?|photos?|pics?|images?|screen ?shots?|files?|bilder\w*|bild|fotos?|dateien)\b/i;
const COUNT = /\b(how many|how much|number of|count|wie ?viele|wieviele?|anzahl|z[äa]hle?)\b/i;
const DELETE = /\b(delete|remove|erase|trash|get rid of|l[öo]sche?n?|entferne?n?)\b/i;
const MOVE =
    /\b(move|put|file|sort|collect|gather|group|verschieb\w*|sortier\w*|sammle?n?|pack\w*)\b/i;
/** A move that leaves the originals where they are. */
const COPY = /\b(copy|copies|kopier\w*)\b/i;
const SHOW =
    /\b(show|find|search|look (?:for|up)|list|display|analy[sz]e|check|which|do i have|zeig\w*|finde\w*|such\w*|welche)\b/i;
const THEM = /\b(them|those|these|all of (?:them|those)|die(?:se)?|sie)\b/i;
const SUPERLATIVE =
    /\b(biggest|largest|smallest|newest|latest|oldest|gr[öo]e?[sß]te\w*|kleinste\w*|neueste\w*|[äa]lteste\w*)\b/i;
const MAKING = /\b(draw|write|diagram|svg|zeichne|schreib\w*)\b/i;
const FOLDER_ITSELF =
    /\b(?:delete|remove|erase|l[öo]sche?|entferne?)\s+(?:the |my |all |every |den |die |alle |meine )*(?:\S+ )?(?:folders?|categor(?:y|ies)|ordner|kategorien?)\b/i;
const GERMAN =
    /\b(wie|viele|zeig\w*|l[öo]sch\w*|bilder\w*|fotos|meine?n?|kannst|bitte|und|dann|ordner|mit|von|ich|habe|wo|welche|was)\b/i;
const POLITE =
    /^\s*(?:(?:hey|hi|hello|ok(?:ay)?|no|nein|so|also|now|bitte|please|pls)\b[\s,!.]*|(?:i mean|i meant|ich meine)\b[\s,]*|(?:can|could|would|will) you\b\s*|(?:kannst|k[öo]nntest) du\b\s*|i (?:want|need|would like) (?:you )?to\b\s*)+/i;

const HELP =
    /^\s*(?:help|hilfe|what (?:else )?(?:can|do) you do(?: for me)?|what are you able to do|was kannst du(?: alles)?(?: tun| machen)?)\s*[?!.]*\s*$/i;

const MONTHS = [
    'january|januar|j[äa]nner',
    'february|februar',
    'march|m[äa]rz',
    'april',
    'may|mai',
    'june|juni',
    'july|juli',
    'august',
    'september',
    'october|oktober',
    'november',
    'december|dezember',
];

const utc = (y: number, m: number): Date => new Date(Date.UTC(y, m, 1));

/** "from 2024", "in March 2025", "last month": the only dates understood. */
export function parseRange(text: string, now = new Date()): DateRange | null {
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth();
    const span = (label: string, from: Date, to: Date): DateRange => ({ label, from, to });
    if (/\b(last month|letzten? monat)\b/i.test(text))
        return span('last month', utc(y, m - 1), utc(y, m));
    if (/\b(this month|diesen? monat)\b/i.test(text))
        return span('this month', utc(y, m), utc(y, m + 1));
    if (/\b(last year|letzte[sn]? jahr|vorige[sn]? jahr)\b/i.test(text))
        return span('last year', utc(y - 1, 0), utc(y, 0));
    if (/\b(this year|diese[sm] jahr|heuer)\b/i.test(text))
        return span('this year', utc(y, 0), utc(y + 1, 0));
    for (const [index, names] of MONTHS.entries()) {
        const found = new RegExp(
            `\\b(?:(?:from|in|of|since|von|im|aus|vom) (?:${names})(?: (20\\d\\d))?|(?:${names}) (20\\d\\d))(?![\\p{L}\\d])`,
            'iu',
        ).exec(text);
        if (!found) continue;
        const year = Number(found[1] ?? found[2] ?? (index > m ? y - 1 : y));
        return span(
            `${utc(year, index).toLocaleString('en', { month: 'long', timeZone: 'UTC' })} ${String(year)}`,
            utc(year, index),
            utc(year, index + 1),
        );
    }
    const year = /\b(?:from|in|of|von|aus|vom jahr|im jahr)\s+(20\d\d|19\d\d)\b/i.exec(text)?.[1];
    return year ? span(year, utc(Number(year), 0), utc(Number(year) + 1, 0)) : null;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Takes "in Nature" or "from the Trips folder" out of the text, so a folder's name is not read as a subject. */
function scope(text: string, folders: string[]): { folder: string | null; rest: string } {
    for (const name of [...folders].sort((a, b) => b.length - a.length)) {
        const found = new RegExp(
            `\\b(?:in|from|inside|within|aus|im)\\s+(?:(?:the|my|den|dem|der|meinem|meinen)\\s+)?(?:(?:folder|category|ordner)\\s+)?["“']?${escape(name)}["”']?(?:\\s+(?:folder|category|ordner))?(?![\\p{L}\\d])`,
            'iu',
        ).exec(text);
        if (found) return { folder: name, rest: text.replace(found[0], ' ') };
    }
    return { folder: null, rest: text };
}

const TARGET =
    /\b(?:into|to|nach|in)\s+(?:(?:a|an|the|my|one|den|die|einen|meinen)\s+)?(?:new\s+|neuen\s+)?(?:(?:folder|category|ordner)\s+)?(?:(?:called|named|namens)\s+)?["“']?([^"”'?!.,]{1,60}?)["”']?(?:\s+(?:folder|category|ordner))?\s*(?:please|bitte)?\s*[?!.]*$/i;

const FREE =
    /\b(?:pictures?|photos?|pics?|images?|screen ?shots?|files?)\s+(?:(?:that|which)\s+)?(?:of|with|showing|shows?|containing|contains?|includes?|including|has|have|having|depicting|about)\s+(.+)$/i;

/** A subject the list does not know, in the person's own English words. */
function freeTopic(text: string): Topic | null {
    let words = FREE.exec(text)?.[1] ?? '';
    words = words
        .replace(/[?!.]+\s*$/, '')
        .replace(/\s+(?:do i have|are there|i have|please|in total)\b.*$/i, '')
        .replace(/\s+(?:into|to)\s+.*$/i, '')
        .replace(/^(?:a|an|the|some|my)\s+/i, '')
        .trim();
    if (words.length < 3 || words.length > 60) return null;
    if (/^(?:i|we|you|been|in|on|so|more|less|no)\b/i.test(words)) return null;
    return { label: words, phrase: `a photo of ${words}` };
}

function parseStep(raw: string, folders: string[]): Request | null {
    const text = raw.replace(POLITE, '').trim();
    if (!text) return null;
    if (HELP.test(text) || HELP.test(raw)) return { kind: 'help' };
    if (MAKING.test(text) || SUPERLATIVE.test(text)) return null;
    if (
        /\b(undo|restore|get (?:them |it )?back|recover|r[üu]ckg[äa]ngig|wiederherstell\w*)\b/i.test(
            text,
        )
    )
        return { kind: 'undo' };
    if (/\b(duplicates?|doubles|same picture twice|duplikate?|doppelte\w*)\b/i.test(text))
        return DELETE.test(text) || COUNT.test(text) || SHOW.test(text)
            ? { kind: 'duplicates' }
            : null;
    if (/\b(storage|disk space|how much space|speicher\w*|speicherplatz)\b/i.test(text))
        return { kind: 'storage' };
    if (
        /\b(what|which|welche|was)\b.*\b(shared|share links?|geteilt|freigegeben|freigaben?)\b|\bdid i share\b|\bam i sharing\b|\bmy (?:share )?links\b|\bmeine (?:links|freigaben)\b/i.test(
            text,
        )
    )
        return { kind: 'shares' };
    if (
        /\b(which|what|welche[nr]?)\b.*\b(places|locations|countries|cities|orte|l[äa]nder|st[äa]dte)\b|\bwhere (?:were|was) .*\b(taken|shot)\b|\bwo wurden\b/i.test(
            text,
        )
    )
        return { kind: 'places' };
    if (
        /\b(?:types?|kinds?) of files\b|\bwelche dateitypen\b/i.test(text) ||
        (COUNT.test(text) &&
            /\b(videos?|movies?|pdfs?|songs?|audios?|spreadsheets?|zips?|archives?)\b/i.test(text))
    )
        return { kind: 'types' };
    if (FOLDER_ITSELF.test(text)) return null;

    const { folder, rest } = scope(text, folders);
    const kind = DELETE.test(rest)
        ? 'delete'
        : COUNT.test(rest)
          ? 'count'
          : MOVE.test(rest) || COPY.test(rest)
            ? 'move'
            : SHOW.test(rest)
              ? 'show'
              : null;
    if (!kind) return null;

    let target: string | null = null;
    let subject = rest;
    if (kind === 'move') {
        const to = TARGET.exec(rest.trim());
        if (!to?.[1]) return null;
        target = to[1].trim();
        subject = rest.slice(0, to.index);
    }
    const copying = kind === 'move' && COPY.test(rest) ? { copy: true } : {};
    const range = parseRange(subject);
    const known = TOPICS.find(([re]) => re.test(subject));
    // "chats" may stand alone; an everyday word like "cars" only counts when pictures are what is asked about.
    const topic: Topic | null = known ? { label: known[1], phrase: known[2] } : freeTopic(subject);
    if (
        topic &&
        !THINGS.test(subject) &&
        !['chats', 'receipts', 'memes', 'selfies', 'screenshots'].includes(topic.label)
    )
        return null;
    if (!topic && !range) {
        const points = THEM.test(subject) && kind !== 'count';
        return points ? { kind, topic: null, range: null, folder, target, ...copying } : null;
    }
    return { kind, topic, range, folder, target, ...copying };
}

const NEXT =
    /\s*(?:;|,?\s*\b(?:and then|then|after that|und dann|danach|anschlie[sß]end)\b|[.!?]\s+(?=\p{Lu})|,?\s*\b(?:and|und)\b(?=\s+(?:also\s+)?(?:delete|remove|erase|move|put|copy|show|find|count|how|kopier\w*|l[öo]sch\w*|entfern\w*|verschieb\w*|zeig\w*)\b))\s*/iu;

/** "Analyse the pictures and find out how many …" asks one thing; the lead-in would read as a step of its own. */
const LEAD_IN =
    /\b(?:analy[sz]e|check|look (?:at|through)|go through|scan)\s+(?:all\s+)?(?:(?:the|my)\s+)?(?:pictures|photos|images|screenshots)\s+and\s+(?:then\s+)?|\bfind out\s+/gi;

/** German glues the subject to the word for picture ("Bergfotos"); apart, both are recognised. */
const COMPOUND = /\b(?!bildschirm)(\p{L}{3,}?)(fotos?|bildern?)\b/giu;

/** @returns The steps of a message, or null when any part of it is not understood: the model then gets all of it. */
export function parseRequest(text: string, folders: string[]): Parsed | null {
    if (text.length > 400 || text.includes('\n')) return null;
    const parts = text
        .replace(LEAD_IN, '')
        .replace(COMPOUND, '$1 $2')
        .split(NEXT)
        .map((p) => p.replace(POLITE, '').trim())
        .filter((p) => p.length > 1);
    const steps: Request[] = [];
    for (const part of parts.length > 0 ? parts : [text]) {
        const step = parseStep(part, folders);
        if (!step) return null;
        steps.push(step);
    }
    // "Find the chats and delete them" is one request: the search belongs to what is done with the result.
    const merged: Request[] = [];
    for (const step of steps) {
        const before = merged[merged.length - 1];
        if (
            (step.kind === 'delete' || step.kind === 'move') &&
            !step.topic &&
            !step.range &&
            before &&
            (before.kind === 'show' || before.kind === 'count') &&
            (before.topic || before.range)
        )
            merged[merged.length - 1] = {
                ...step,
                topic: before.topic,
                range: before.range,
                folder: before.folder,
            };
        else merged.push(step);
    }
    return merged.length > 0 ? { steps: merged, german: GERMAN.test(text) } : null;
}
