import type { Category } from '../models/category.model.ts';
import { FILE_TYPES, typeOfFile } from './file-types.ts';
import type { FileType } from './file-types.ts';

/**
 * What a folder takes in beyond its name: the person's own filters (table category_rules). All of the decisions about
 * which file may enter which folder live here as plain functions, so they can be tested without a database or a model.
 */
export interface CategoryRule {
    categoryId: string;
    /** Lower case, no dot ("docx", "tar.gz"). */
    extensions: string[];
    kinds: FileType[];
    /** True: only files of the listed types may enter, whatever the picture model thinks of the name. */
    strict: boolean;
    /** Lower case words of a file name that put a file here. */
    nameContains: string[];
    description: string;
    lookFor: string[];
    avoid: string[];
    minConfidence: number | null;
    catchAll: boolean;
}

/** A rule as the person edits it: everything but the id of the folder it belongs to. */
export type RuleInput = Omit<CategoryRule, 'categoryId'>;

export const EMPTY_RULE: RuleInput = {
    extensions: [],
    kinds: [],
    strict: true,
    nameContains: [],
    description: '',
    lookFor: [],
    avoid: [],
    minConfidence: null,
    catchAll: false,
};

const SAME_EXT: Record<string, string> = { jpeg: 'jpg', htm: 'html', yml: 'yaml', markdown: 'md' };

/** "jpeg" and "jpg" are one extension. */
export const canonExt = (ext: string): string => SAME_EXT[ext] ?? ext;

/** The last extension of a file name, lower case, or '' when it has none ("report.final.DOCX" → "docx"). */
export function extensionOf(name: string): string {
    return canonExt(/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '');
}

/** ".DOCX", "*.docx" and " docx " all name the extension docx; anything that cannot be one is dropped. */
export function normaliseExtensions(list: readonly string[]): string[] {
    const seen = new Set<string>();
    for (const raw of list) {
        const ext = canonExt(
            raw
                .trim()
                .toLowerCase()
                .replace(/^\*?\./, ''),
        );
        if (/^[a-z0-9][a-z0-9._-]{0,15}$/.test(ext) && !ext.endsWith('.')) seen.add(ext);
    }
    return [...seen];
}

/** Lower case, trimmed, no empty entries and no duplicates: how words and phrases are stored. */
export function normaliseWords(list: readonly string[], maxLength = 80): string[] {
    const seen = new Set<string>();
    for (const raw of list) {
        const word = raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, maxLength);
        if (word.length > 0) seen.add(word);
    }
    return [...seen];
}

/** True when the file name ends in the extension; "tar.gz" is matched as a whole, "jpg" also as "jpeg". */
export function hasExtension(fileName: string, ext: string): boolean {
    const name = fileName.toLowerCase();
    if (ext.includes('.')) return name.endsWith(`.${ext}`);
    return extensionOf(name) === canonExt(ext);
}

/** The kinds of file a folder is named after ("Word" takes Word files). `strict`: pictures never go in by their looks. */
interface Preset {
    names: string[];
    extensions?: string[];
    kinds?: FileType[];
    strict: boolean;
}

const PRESETS: Preset[] = [
    {
        names: ['word', 'word documents', 'word-dokumente', 'word dokumente', 'winword'],
        extensions: ['docx', 'docm', 'doc', 'dot', 'dotx', 'odt', 'rtf'],
        strict: true,
    },
    {
        names: [
            'excel',
            'excel sheets',
            'tabellen',
            'tabellenkalkulation',
            'spreadsheet',
            'spreadsheets',
            'tables',
        ],
        extensions: ['xlsx', 'xlsm', 'xls', 'xlt', 'ods', 'csv', 'tsv'],
        strict: true,
    },
    {
        names: [
            'powerpoint',
            'presentation',
            'presentations',
            'präsentationen',
            'slides',
            'folien',
        ],
        extensions: ['pptx', 'pptm', 'ppt', 'pps', 'odp'],
        strict: true,
    },
    { names: ['pdf', 'pdfs'], extensions: ['pdf'], strict: true },
    {
        names: ['video', 'videos', 'movies', 'clips', 'filme', 'films', 'footage'],
        kinds: ['video'],
        strict: true,
    },
    {
        names: ['audio', 'music', 'musik', 'sounds', 'songs', 'podcasts'],
        kinds: ['audio'],
        strict: true,
    },
    {
        names: ['archive', 'archives', 'archiv', 'zip', 'zips', 'compressed'],
        kinds: ['archive'],
        strict: true,
    },
    {
        names: ['route', 'routes', 'gps', 'tracks', 'maps', 'trails'],
        kinds: ['route'],
        strict: true,
    },
    // "Documents" and "Code" keep what they always did: the type pass files documents and code there, and a photo of a
    // paper document can still be scored into Documents by what it shows.
    {
        names: ['document', 'documents', 'docs', 'text', 'texts', 'dokumente'],
        kinds: ['document'],
        strict: false,
    },
    {
        names: ['code', 'source', 'sources', 'source code', 'scripts', 'programming'],
        kinds: ['code'],
        strict: false,
    },
    {
        names: ['other', 'misc', 'miscellaneous', 'various', 'sonstiges'],
        kinds: ['other'],
        strict: false,
    },
];

/** "DOCX", ".docx", "docx files" and "DOCX-Files" all name the extension docx. */
export const folderExt = (name: string): string =>
    canonExt(
        name
            .trim()
            .toLowerCase()
            .replace(/^\./, '')
            .replace(/[\s_-]*(files?|dateien)$/, ''),
    );

/** Where a folder's type constraint came from: the person's rule, or only its name. */
export interface Gate {
    extensions: string[];
    kinds: FileType[];
    strict: boolean;
    source: 'rule' | 'name';
}

const presetFor = (name: string): Preset | undefined => {
    const key = name.trim().toLowerCase();
    return PRESETS.find((p) => p.names.includes(key));
};

/**
 * The type constraint of a folder: its rule when that lists types, otherwise what the name implies (Word, Excel, Video,
 * a folder called DOCX), otherwise none. Null means the folder takes anything its name and the picture model fit.
 */
export function gateFor(category: Pick<Category, 'name'>, rule?: CategoryRule | null): Gate | null {
    if (rule && (rule.extensions.length > 0 || rule.kinds.length > 0))
        return {
            extensions: rule.extensions,
            kinds: rule.kinds,
            strict: rule.strict,
            source: 'rule',
        };
    const preset = presetFor(category.name);
    if (preset)
        return {
            extensions: preset.extensions ?? [],
            kinds: preset.kinds ?? [],
            strict: preset.strict,
            source: 'name',
        };
    return null;
}

/** True when the file is one of the types the gate lists. */
export function matchesGate(file: { name: string; mime: string }, gate: Gate): boolean {
    if (gate.extensions.some((ext) => hasExtension(file.name, ext))) return true;
    return gate.kinds.includes(typeOfFile(file.name, file.mime));
}

const IMAGE_EXTENSIONS = new Set('jpg png gif webp bmp tif tiff heic heif avif svg ico'.split(' '));

/**
 * Whether the picture model may score a picture into this folder. A strict, type-bound folder takes pictures only when
 * pictures are among its types; a folder without a rule keeps the name-based answer it always had.
 */
export function pictureAllowed(
    category: Category,
    rule: CategoryRule | null | undefined,
    byName: (category: Category) => boolean,
): boolean {
    const gate = gateFor(category, rule);
    if (gate?.strict) {
        return gate.kinds.includes('image') || gate.extensions.some((e) => IMAGE_EXTENSIONS.has(e));
    }
    return byName(category);
}

const depthOf = (c: Category): number => c.path.split('.').length;

/** How strongly a folder claims a file; higher wins. A name word beats an extension beats a kind. */
const CLAIM = {
    pin: 5,
    ruleExtension: 4,
    nameFolderExtension: 3,
    ruleKind: 2,
    presetExtension: 2,
    presetKind: 1,
};

/**
 * The folder a file belongs to by type and file name alone, before any picture is looked at, or null. The strongest
 * claim wins; among equals the deeper folder, then the older one. A folder whose gate does not list the file's type
 * never claims it, not even by a name word.
 */
export function claimFolder(
    file: { name: string; mime: string },
    categories: Category[],
    rules: Map<string, CategoryRule>,
): Category | null {
    const lowerName = file.name.toLowerCase();
    const ext = extensionOf(file.name);
    let best: { category: Category; strength: number } | null = null;
    const consider = (category: Category, strength: number): void => {
        if (
            !best ||
            strength > best.strength ||
            (strength === best.strength &&
                (depthOf(category) > depthOf(best.category) ||
                    (depthOf(category) === depthOf(best.category) &&
                        category.name < best.category.name)))
        )
            best = { category, strength };
    };

    for (const category of categories) {
        const rule = rules.get(category.id) ?? null;
        const gate = gateFor(category, rule);
        const passes = gate === null || !gate.strict || matchesGate(file, gate);
        if (!passes) continue;

        if (rule?.nameContains.some((word) => lowerName.includes(word))) {
            consider(category, CLAIM.pin);
            continue;
        }
        if (gate?.source === 'rule') {
            if (gate.extensions.some((e) => hasExtension(file.name, e)))
                consider(category, CLAIM.ruleExtension);
            else if (gate.kinds.includes(typeOfFile(file.name, file.mime)))
                consider(category, CLAIM.ruleKind);
            continue;
        }
        // A folder named after an extension ("DOCX", "Dateien-PDF") takes that extension.
        if (ext && folderExt(category.name) === ext) {
            consider(category, CLAIM.nameFolderExtension);
            continue;
        }
        if (gate?.source === 'name') {
            const kind = typeOfFile(file.name, file.mime);
            // Pictures are never filed by the kind of a folder name, only by what they show.
            if (kind === 'image') continue;
            if (gate.extensions.some((e) => hasExtension(file.name, e)))
                consider(category, CLAIM.presetExtension);
            else if (gate.kinds.includes(kind)) consider(category, CLAIM.presetKind);
        }
    }
    return (best as { category: Category } | null)?.category ?? null;
}

/**
 * The folder that takes a file nothing else claimed and the picture model could not place: the person's catch-all, if it
 * accepts the file's type.
 */
export function catchAllFor(
    file: { name: string; mime: string },
    categories: Category[],
    rules: Map<string, CategoryRule>,
): Category | null {
    for (const category of categories) {
        const rule = rules.get(category.id);
        if (!rule?.catchAll) continue;
        const gate = gateFor(category, rule);
        if (gate && gate.strict && !matchesGate(file, gate)) continue;
        return category;
    }
    return null;
}

/** How far a folder's "avoid" phrases cut its score: every probability they take is worth this many. */
export const AVOID_WEIGHT = 2;

/** 1 when nothing the person wants avoided shows up, 0 when avoided things clearly dominate. */
export function avoidFactor(avoidScores: readonly number[]): number {
    const taken = avoidScores.reduce((sum, s) => sum + s, 0);
    return Math.max(0, 1 - AVOID_WEIGHT * taken);
}

/** Every phrase a folder's picture score is summed over: name, aliases, hints, then the rule's own words. */
export function ruleLabels(rule: CategoryRule | null | undefined): string[] {
    if (!rule) return [];
    return [...(rule.description.trim() ? [rule.description.trim()] : []), ...rule.lookFor];
}

export function isFileType(value: string): value is FileType {
    return (FILE_TYPES as readonly string[]).includes(value);
}
