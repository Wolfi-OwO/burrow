import type { Category } from '../models/category.model.ts';
import { claimFolder, folderExt, pictureAllowed } from './category-rules.ts';
import type { CategoryRule } from './category-rules.ts';
import { typeOfFile } from './file-types.ts';
import type { FileType } from './file-types.ts';

/** Folder names that mean a whole kind of file, in lower case. */
const KIND_NAMES: Partial<Record<FileType, string[]>> = {
    document: ['document', 'documents', 'docs', 'text', 'texts'],
    spreadsheet: ['spreadsheet', 'spreadsheets', 'excel', 'tables'],
    presentation: ['presentation', 'presentations', 'slides', 'powerpoint'],
    code: ['code', 'source', 'sources', 'source code', 'scripts', 'programming'],
    route: ['route', 'routes', 'gps', 'tracks', 'maps', 'trails'],
    archive: ['archive', 'archives', 'zip', 'zips', 'compressed'],
    audio: ['audio', 'music', 'sounds', 'songs'],
    video: ['video', 'videos', 'movies', 'clips'],
    other: ['other', 'misc', 'miscellaneous', 'various'],
};

/**
 * The folder a file belongs to by its type alone, when the user made one for it: a folder named after the extension
 * (DOCX, GPX) wins over one named after the kind (Documents, Routes); the deeper folder wins a tie. Pictures are only
 * filed by an extension folder, because what is in them is the picture model's job. Null when nothing matches.
 */
/** The folder name offered for a kind that has none yet. */
export const KIND_FOLDER_NAME: Record<FileType, string> = {
    image: 'Pictures',
    document: 'Documents',
    spreadsheet: 'Spreadsheets',
    presentation: 'Presentations',
    code: 'Code',
    route: 'Routes',
    archive: 'Archives',
    audio: 'Audio',
    video: 'Video',
    other: 'Other',
};

export function folderForFile(
    file: { name: string; mime: string },
    categories: Category[],
    rules: Map<number, CategoryRule> = new Map(),
): Category | null {
    return claimFolder(file, categories, rules);
}

/** Kinds of folder a picture never belongs in, whatever the picture model thinks the folder name looks like. */
const NOT_FOR_PICTURES: FileType[] = ['video', 'audio', 'archive', 'route'];

/** "Media" and friends mean moving pictures and sound too, which KIND_NAMES keeps under video and audio. */
const MOVING_OR_SOUND_EXT = new Set(
    'mp4 mov mkv avi webm m4v wmv flv mpg mpeg 3gp mp3 wav flac ogg m4a aac opus wma'.split(' '),
);

const MEDIA_NAMES = ['media', 'film', 'films', 'footage', 'recordings', 'movie', 'tv', 'shows'];

/**
 * False for a folder that holds another kind of file: Video, Movies, Media, Audio, Archives, Routes, or one named
 * after such an extension (MP4, ZIP, GPX). The picture model scores a folder by its name, so a JPG of a film poster
 * could win "Movies"; the sorter leaves those folders out of the choice for pictures.
 */
export function acceptsPictures(category: Category, rule?: CategoryRule | null): boolean {
    return pictureAllowed(category, rule, acceptsPicturesByName);
}

/** The answer a folder without a type rule has always had: decided by its name alone. */
function acceptsPicturesByName(category: Category): boolean {
    const name = category.name.trim().toLowerCase();
    if (MEDIA_NAMES.includes(name)) return false;
    for (const kind of NOT_FOR_PICTURES) if (KIND_NAMES[kind]?.includes(name)) return false;
    const ext = folderExt(name);
    if (!/^[a-z0-9]{2,5}$/.test(ext)) return true;
    return !MOVING_OR_SOUND_EXT.has(ext) && !NOT_FOR_PICTURES.includes(typeOfFile(`x.${ext}`, ''));
}
