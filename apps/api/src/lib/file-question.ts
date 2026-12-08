import { FILE_TYPES } from './file-types.ts';
import type { FileType } from './file-types.ts';

/**
 * "What's the biggest image I have?" asks for facts about single files, which the model is never shown: it only sees
 * counts, so it made up a size and a screenshot. These questions are answered from the database instead, like the
 * count questions. Anything that is not clearly one of them still goes to the model.
 */
export interface FileQuestion {
    kind: 'rank' | 'where';
    order: 'size_desc' | 'size_asc' | 'new' | 'old';
    type: FileType | null;
    /** How many to list. */
    limit: number;
    /** For `where`: the words to look for in names and recognised places. */
    terms: string;
    german: boolean;
}

const BIG =
    /\b(biggest|largest|heaviest|most (?:space|memory)|gr[öo]e?[sß]te[nrms]?|schwerste[nrms]?)\b/i;
const SMALL = /\b(smallest|tiniest|lightest|kleinste[nrms]?|leichteste[nrms]?)\b/i;
const NEW = /\b(newest|latest|most recent|last (?:uploaded|added)|neueste[nrms]?|zuletzt)\b/i;
const OLD = /\b(oldest|first (?:uploaded|added)|[äa]lteste[nrms]?|aelteste[nrms]?)\b/i;
const FOLDERISH = /\b(folders?|categor(?:y|ies)|ordner|kategorie[n]?)\b/i;
const TOP = /\b(?:top\s+)?(\d{1,2})\b/;
const GERMAN =
    /\b(gr[öo]e?[sß]te\w*|schwerste\w*|kleinste\w*|neueste\w*|[äa]lteste\w*|welche[sr]?|habe|mein\w*|bild\w*|datei\w*|wo ist)\b/i;

const TYPE_WORDS: [RegExp, FileType][] = [
    [/\b(images?|pictures?|photos?|screenshots?|bild\w*|foto\w*)\b/i, 'image'],
    [/\b(videos?|movies?|clips?|filme?)\b/i, 'video'],
    [/\b(audio|songs?|music|musik|sounds?)\b/i, 'audio'],
    [/\b(pdfs?|documents?|dokumente?|texts?)\b/i, 'document'],
    [/\b(spreadsheets?|excel|csv|tabellen?)\b/i, 'spreadsheet'],
    [/\b(presentations?|slides?|powerpoints?|pr[äa]sentationen?)\b/i, 'presentation'],
    [/\b(archives?|zips?|archive?)\b/i, 'archive'],
    [/\b(code|scripts?|source)\b/i, 'code'],
];
const FILEISH = /\b(files?|dateien|datei)\b/i;

const WHERE_NAMED =
    /\b(?:files?|datei)\s+(?:named|called|namens|mit dem namen)\s+["“']?([^"”'?]{2,80})/i;
const WHERE_IS =
    /^\s*(?:where(?: is|'s| are)|wo (?:ist|sind)|do i have)\s+(?:my |the |a |an |mein\w* )?["“']?([^"”'?]{2,80})/i;

/** @returns The question, or null when the message is not clearly about one file's size, age or whereabouts. */
export function parseFileQuestion(text: string): FileQuestion | null {
    const german = GERMAN.test(text);
    if (FOLDERISH.test(text)) return null;
    const order = BIG.test(text)
        ? 'size_desc'
        : SMALL.test(text)
          ? 'size_asc'
          : NEW.test(text)
            ? 'new'
            : OLD.test(text)
              ? 'old'
              : null;
    if (order) {
        const type = TYPE_WORDS.find(([re]) => re.test(text))?.[1] ?? null;
        if (!type && !FILEISH.test(text)) return null;
        const n = Number(TOP.exec(text)?.[1] ?? 0);
        const limit = n >= 1 && n <= 10 ? n : 3;
        return { kind: 'rank', order, type, limit, terms: '', german };
    }
    const named = WHERE_NAMED.exec(text)?.[1] ?? WHERE_IS.exec(text)?.[1];
    if (named && named.trim().length > 1)
        return { kind: 'where', order: 'new', type: null, limit: 8, terms: named.trim(), german };
    return null;
}

export interface FoundFile {
    name: string;
    size: number;
    mime: string;
    folder: string;
    place: string | null;
    createdAt: Date;
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
export function readable(bytes: number): string {
    let v = bytes;
    let i = 0;
    while (v >= 1024 && i < UNITS.length - 1) {
        v /= 1024;
        i++;
    }
    return `${v >= 100 || i === 0 ? String(Math.round(v)) : v.toFixed(1)} ${UNITS[i]!}`;
}

const TYPE_EN: Record<string, [string, string]> = {
    image: ['image', 'images'],
    video: ['video', 'videos'],
    audio: ['audio file', 'audio files'],
    document: ['document', 'documents'],
    spreadsheet: ['spreadsheet', 'spreadsheets'],
    presentation: ['presentation', 'presentations'],
    archive: ['archive', 'archives'],
    code: ['code file', 'code files'],
};
const TYPE_DE: Record<string, [string, string]> = {
    image: ['Bild', 'Bilder'],
    video: ['Video', 'Videos'],
    audio: ['Audiodatei', 'Audiodateien'],
    document: ['Dokument', 'Dokumente'],
    spreadsheet: ['Tabelle', 'Tabellen'],
    presentation: ['Präsentation', 'Präsentationen'],
    archive: ['Archiv', 'Archive'],
    code: ['Codedatei', 'Codedateien'],
};

const line = (f: FoundFile, i: number): string =>
    `${String(i + 1)}. ${f.name}: ${readable(f.size)}, ${f.folder === '' ? 'not in a folder' : f.folder}`;

/** The answer, in the language of the question. */
export function answerFileQuestion(q: FileQuestion, found: FoundFile[]): string {
    const de = q.german;
    const kind = q.type ? (de ? TYPE_DE : TYPE_EN)[q.type] : null;
    const one = kind?.[0] ?? (de ? 'Datei' : 'file');
    const many = kind?.[1] ?? (de ? 'Dateien' : 'files');
    if (q.kind === 'where') {
        if (found.length === 0)
            return de
                ? `Ich finde keine Datei mit „${q.terms}“ im Namen oder als erkannten Ort.`
                : `I find nothing called or recognised as "${q.terms}" in your drive.`;
        const head = de ? `Das passt zu „${q.terms}“:` : `These match "${q.terms}":`;
        return `${head}\n${found.map(line).join('\n')}`;
    }
    if (found.length === 0)
        return de
            ? `Du hast noch kein ${one} in der Ablage.`
            : `You have no ${one} in the drive yet.`;
    const first = found[0]!;
    const word = {
        size_desc: de ? 'größte' : 'biggest',
        size_asc: de ? 'kleinste' : 'smallest',
        new: de ? 'neueste' : 'newest',
        old: de ? 'älteste' : 'oldest',
    }[q.order];
    const date = first.createdAt.toISOString().slice(0, 10);
    const lead = de
        ? `Dein ${word}s ${one} ist ${first.name} (${readable(first.size)}, ${first.folder || 'in keinem Ordner'}).`
        : `Your ${word} ${one} is ${first.name} (${readable(first.size)}, ${first.folder || 'not in a folder'}).`;
    const dated = q.order === 'new' || q.order === 'old' ? ` ${date}.` : '';
    if (found.length === 1) return `${lead}${dated}`;
    return `${lead}${dated}\n\n${de ? `Die ersten ${String(found.length)} ${many}:` : `Top ${String(found.length)} ${many}:`}\n${found.map(line).join('\n')}`;
}

export const KNOWN_FILE_TYPES: readonly string[] = FILE_TYPES;
