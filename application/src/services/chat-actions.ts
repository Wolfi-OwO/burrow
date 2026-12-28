import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { config } from '../config/index.ts';
import { ConflictError } from '../lib/errors.ts';
import { logger } from '../lib/logger.ts';
import { visionClient } from '../lib/vision-client.ts';
import type { Category } from '../models/category.model.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import type { ChatAction, ChatActionType } from '../repository/chat.repository.ts';
import { chatRepository } from '../repository/chat.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { categoryService, plainName } from './category-service.ts';
import { cleanFileName, fileService } from './file-service.ts';
import { storageService } from './storage-service.ts';
import { clean, find, plural } from './chat-text.ts';

export interface RawAction {
    type: ChatActionType;
    name: string;
    parent: string;
    phrase: string;
    /** The text of a file for create_file; empty for every other action. */
    content: string;
}

/**
 * An action that changes or removes what is already there is not done at once: it becomes a card with the exact
 * consequence, and waits for the person's yes (`confirmAction`).
 */
export async function propose(
    userId: string,
    type: ChatActionType,
    name: string,
    pool: Category[],
    done: (action: ChatAction) => ChatAction,
): Promise<ChatAction> {
    if (type === 'unsort_all') {
        const n = await fileRepository.filedCount(userId);
        return done(
            n === 0
                ? {
                      type,
                      status: 'skipped',
                      label: 'Unsort everything',
                      detail: 'Nothing is filed.',
                  }
                : {
                      type,
                      status: 'pending',
                      label: 'Unsort everything',
                      detail: `${plural(n, 'file goes', 'files go')} back to Unsorted. The folders stay.`,
                  },
        );
    }
    if (type === 'remove_all_categories') {
        return done(
            pool.length === 0
                ? {
                      type,
                      status: 'skipped',
                      label: 'Remove all folders',
                      detail: 'There are none.',
                  }
                : {
                      type,
                      status: 'pending',
                      label: 'Remove all folders',
                      detail: `${plural(pool.length, 'folder', 'folders')} removed, no file is deleted.`,
                  },
        );
    }
    const target = find(pool, name);
    if (!target)
        return done({
            type,
            status: 'skipped',
            label: name,
            detail: `There is no folder called ${name}.`,
        });
    const files = await categoryRepository.countFilesInSubtree(userId, target.id);
    if (type === 'unsort_category') {
        return done(
            files === 0
                ? {
                      type,
                      status: 'skipped',
                      label: target.name,
                      detail: 'It holds no files.',
                      categoryId: target.id,
                  }
                : {
                      type,
                      status: 'pending',
                      label: target.name,
                      detail: `${plural(files, 'file goes', 'files go')} back to Unsorted. The folder stays.`,
                      categoryId: target.id,
                  },
        );
    }
    const below = pool.filter((c) => c.path.startsWith(`${target.path}.`)).length;
    return done({
        type: 'remove_category',
        status: 'pending',
        label: target.name,
        detail: `The folder${below > 0 ? ` and its ${plural(below, 'subfolder', 'subfolders')} are` : ' is'} removed. The ${plural(files, 'file', 'files')} in ${below > 0 ? 'them' : 'it'} move up one level. No file is deleted.`,
        categoryId: target.id,
    });
}

/**
 * Finds the pictures that look like a description (a CLIP text embedding against the stored picture embeddings) and
 * offers to file them in a folder. Nothing moves until the person confirms; the exact pictures found are kept on the
 * card so the yes moves those and not whatever a later search would return.
 */
export async function proposeMatching(
    userId: string,
    raw: RawAction,
    name: string,
    pool: Category[],
    done: (action: ChatAction) => ChatAction,
): Promise<ChatAction> {
    const phrase = clean(raw.phrase, 120);
    const label = plainName(name);
    const skip = (detail: string): ChatAction =>
        done({ type: 'add_matching', status: 'skipped', label, detail });
    if (phrase.length < 3) return skip('It was not clear what the pictures should show.');
    let vector: number[];
    try {
        vector = await visionClient.embedText(phrase);
    } catch (error) {
        logger.warn({ err: error }, 'picture search is not available');
        return skip('The picture search is not available right now.');
    }
    const target = find(pool, name);
    const found = await fileRepository.nearest(userId, vector, target?.id ?? null, config.find.max);
    const best = found[0]?.similarity ?? 0;
    const floor = Math.max(config.find.minSimilarity, best - config.find.window);
    const hits = found.filter((f) => f.similarity >= floor);
    if (hits.length === 0) return skip(`No picture looks like "${phrase}".`);

    let categoryId = target?.id;
    let made = false;
    if (categoryId === undefined) {
        const created = await perform(
            userId,
            { type: 'create_category', name, parent: raw.parent, phrase: '', content: '' },
            pool,
            () => undefined,
        );
        if (created.categoryId === undefined)
            return skip(created.detail ?? 'The folder could not be made.');
        categoryId = created.categoryId;
        made = created.status === 'done';
    }
    const fresh = hits.filter((f) => f.categoryId === null).length;
    const elsewhere = hits.length - fresh;
    return done({
        type: 'add_matching',
        status: 'pending',
        label: target?.name ?? label,
        detail: `${plural(hits.length, 'picture', 'pictures')} that look like "${phrase}" go into it${
            elsewhere > 0
                ? ` (${String(fresh)} from Unsorted, ${String(elsewhere)} from other folders)`
                : ''
        }.${made ? ' The folder was made.' : ''}`,
        categoryId,
        fileIds: hits.map((f) => f.id),
    });
}

/**
 * The same search, but the matches are offered for deletion. It never touches a folder, and a folder that was named
 * but does not exist stops the search: widening it to the whole drive would offer far more than was asked for.
 */
export async function proposeDeletion(
    userId: string,
    raw: RawAction,
    name: string,
    pool: Category[],
    done: (action: ChatAction) => ChatAction,
): Promise<ChatAction> {
    const phrase = clean(raw.phrase, 120);
    const target = name === '' ? undefined : find(pool, name);
    const label = target?.name ?? (name === '' ? 'Whole drive' : name);
    const skip = (detail: string): ChatAction =>
        done({ type: 'delete_matching', status: 'skipped', label, detail });
    if (phrase.length < 3) return skip('It was not clear what the pictures should show.');
    if (name !== '' && !target) return skip(`There is no folder called ${name}.`);
    let vector: number[];
    try {
        vector = await visionClient.embedText(phrase);
    } catch (error) {
        logger.warn({ err: error }, 'picture search is not available');
        return skip('The picture search is not available right now.');
    }
    const found = await fileRepository.nearest(
        userId,
        vector,
        null,
        config.find.max,
        target?.id ?? null,
    );
    const floor = Math.max(
        config.find.minSimilarity,
        (found[0]?.similarity ?? 0) - config.find.window,
    );
    const hits = found.filter((f) => f.similarity >= floor);
    if (hits.length === 0) return skip(`No picture looks like "${phrase}".`);
    return done({
        type: 'delete_matching',
        status: 'pending',
        label,
        detail: `${plural(hits.length, 'picture', 'pictures')} that look like "${phrase}". Deleting cannot be undone, so untick any you want to keep.`,
        fileIds: hits.map((f) => f.id),
    });
}

/**
 * Carries out a confirmed action, on the asking person's own data only.
 *
 * @param chosen - For delete_matching: the pictures still ticked. Only ids the card offered count.
 */
export async function execute(
    userId: string,
    action: ChatAction,
    chosen?: string[],
): Promise<ChatAction> {
    switch (action.type) {
        case 'delete_matching': {
            const offered = action.fileIds ?? [];
            const ticked = chosen === undefined ? undefined : new Set(chosen);
            const ids = ticked === undefined ? offered : offered.filter((id) => ticked.has(id));
            const n = await fileService.removeMany(userId, ids);
            return {
                ...action,
                status: 'done',
                detail: `${plural(n, 'picture', 'pictures')} deleted.`,
                fileIds: [],
            };
        }
        case 'unsort_all': {
            const n = await fileRepository.unsortAll(userId);
            return {
                ...action,
                status: 'done',
                detail: `${plural(n, 'file', 'files')} back in Unsorted.`,
            };
        }
        case 'add_matching': {
            if (
                action.categoryId === undefined ||
                !(await categoryRepository.findById(userId, action.categoryId))
            )
                return { ...action, status: 'skipped', detail: 'The folder is gone.' };
            if (action.copy) {
                const copied = await fileService.copyMany(
                    userId,
                    action.fileIds ?? [],
                    action.categoryId,
                );
                return {
                    ...action,
                    status: 'done',
                    detail: `${plural(copied, 'picture', 'pictures')} copied.`,
                };
            }
            const n = await fileRepository.setCategoryMany(
                userId,
                action.fileIds ?? [],
                action.categoryId,
            );
            return {
                ...action,
                status: 'done',
                detail: `${plural(n, 'picture', 'pictures')} filed.`,
            };
        }
        case 'unsort_category': {
            if (
                action.categoryId === undefined ||
                !(await categoryRepository.findById(userId, action.categoryId))
            )
                return { ...action, status: 'skipped', detail: 'The folder is gone.' };
            const n = await fileRepository.requeueCategory(userId, action.categoryId);
            return {
                ...action,
                status: 'done',
                detail: `${plural(n, 'file', 'files')} back in Unsorted.`,
            };
        }
        case 'remove_category': {
            if (
                action.categoryId === undefined ||
                !(await categoryRepository.findById(userId, action.categoryId))
            )
                return { ...action, status: 'skipped', detail: 'The folder is gone.' };
            const removed = await categoryService.removeTree(userId, [action.categoryId]);
            return {
                ...action,
                status: 'done',
                detail: `${plural(removed.categories, 'folder', 'folders')} removed, ${plural(removed.files, 'file', 'files')} moved up.`,
            };
        }
        case 'remove_all_categories': {
            const all = await categoryRepository.listAll(userId);
            const removed = await categoryService.removeTree(
                userId,
                all.filter((c) => c.parentId === null).map((c) => c.id),
            );
            return {
                ...action,
                status: 'done',
                detail: `${plural(removed.categories, 'folder', 'folders')} removed, ${plural(removed.files, 'file', 'files')} are in Unsorted.`,
            };
        }
        default:
            return { ...action, status: 'skipped', detail: 'Nothing to confirm.' };
    }
}

/** What the assistant may write, and the type each gets. Nothing a browser would run (no .html, no scripts). */
export const WRITABLE: Record<string, string> = {
    md: 'text/markdown',
    markdown: 'text/markdown',
    txt: 'text/plain',
    csv: 'text/csv',
    svg: 'image/svg+xml',
    puml: 'text/plain',
    plantuml: 'text/plain',
    mmd: 'text/plain',
    dot: 'text/plain',
};

/**
 * @returns Why this SVG may not be saved, or null. The file is served in a sandbox without scripts anyway; this keeps
 *   active content and outside references out of the drive in the first place.
 */
export function svgProblem(svg: string): string | null {
    const text = svg.trim().replace(/^<\?xml[^>]*\?>\s*/i, '');
    if (!/^<svg[\s>]/i.test(text) || !/<\/svg>\s*$/i.test(text)) return 'It is not a complete SVG.';
    if (/<\s*(script|foreignObject|iframe|object|embed|use|animate|set|style)\b/i.test(text))
        return 'It contains elements that are not allowed in a drawing.';
    if (
        /\son[a-z]+\s*=/i.test(text) ||
        /javascript:/i.test(text) ||
        /<!(DOCTYPE|ENTITY)/i.test(text)
    )
        return 'It contains active content.';
    if (/(href|src)\s*=\s*(?!["']?\s*(data:image\/(png|jpeg|gif|webp);base64,|#))/i.test(text))
        return 'It refers to something outside the drawing.';
    return null;
}

export async function writeFileAction(
    userId: string,
    raw: RawAction,
    name: string,
    pool: Category[],
    done: (action: ChatAction) => ChatAction,
): Promise<ChatAction> {
    const fileName = cleanFileName(name);
    const extension = fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() : undefined;
    const mime = extension ? WRITABLE[extension] : undefined;
    const fail = (detail: string): ChatAction =>
        done({ type: 'create_file', status: 'skipped', label: fileName, detail });
    if (!mime)
        return fail(
            `Files of that kind cannot be written. Allowed: ${Object.keys(WRITABLE).join(', ')}.`,
        );
    const content = raw.content.replace(/\r\n/g, '\n');
    if (content.trim().length < 3) return fail('There was nothing to write.');
    if (mime === 'image/svg+xml') {
        const problem = svgProblem(content);
        if (problem) return fail(problem);
    }
    const parentName = clean(raw.parent, 60);
    const folder = parentName === '' ? null : find(pool, parentName);
    if (parentName !== '' && !folder) return fail(`There is no folder called ${parentName}.`);

    await storageService.assertRoom(userId, Buffer.byteLength(content));
    const staging = join(config.storage.dir, 'tmp');
    await mkdir(staging, { recursive: true });
    const path = join(staging, `chat-${randomUUID()}`);
    await writeFile(path, content, 'utf8');
    // The same path as any upload: hashed, deduplicated, and queued for the sorter like the rest.
    const { file } = await fileService.upload(
        userId,
        path,
        Buffer.byteLength(content),
        fileName,
        mime,
    );
    if (folder) await fileRepository.setCategory(userId, file.id, folder.id);
    return done({
        type: 'create_file',
        status: 'done',
        label: fileName,
        detail: folder ? `Saved in ${folder.name}.` : 'Saved in Unsorted.',
        fileId: file.id,
        mime: file.mime,
        ...(folder ? { categoryId: folder.id } : {}),
    });
}

/** Does what one action asks, if it is valid and the person's own data allows it. Never throws for bad input. */
export async function perform(
    userId: string,
    raw: RawAction,
    pool: Category[],
    emit: (action: ChatAction) => void = () => undefined,
): Promise<ChatAction> {
    const name = clean(raw.name, 60);
    const done = (action: ChatAction): ChatAction => {
        emit(action);
        return action;
    };
    const needsName = !['unsort_all', 'remove_all_categories', 'delete_matching'].includes(
        raw.type,
    );
    if (name === '' && needsName)
        return done({
            type: raw.type,
            status: 'skipped',
            label: 'Nothing named',
            detail: 'No name.',
        });

    if (raw.type === 'create_category') {
        const parts = name
            .split('>')
            .map((part) => part.trim())
            .filter(Boolean);
        const shown = parts.pop() ?? name;
        // "Nature > Alps" means Alps inside Nature; the path is never part of the name.
        const parentName = clean(raw.parent, 60) || parts.join(' > ');
        const parent = parentName === '' ? null : find(pool, parentName);
        if (parentName !== '' && !parent)
            return done({
                type: 'create_category',
                status: 'skipped',
                label: shown,
                detail: `There is no folder called ${parentName}.`,
            });
        const existing = pool.find(
            (c) =>
                c.parentId === (parent?.id ?? null) && c.name.toLowerCase() === shown.toLowerCase(),
        );
        if (existing)
            return done({
                type: 'create_category',
                status: 'exists',
                label: shown,
                detail: parent ? `Already inside ${parent.name}.` : 'Already there.',
                categoryId: existing.id,
            });
        try {
            const made = await categoryService.create(userId, parent?.id ?? null, shown);
            pool.push(made);
            return done({
                type: 'create_category',
                status: 'done',
                label: shown,
                detail: parent ? `Inside ${parent.name}.` : 'Top level.',
                categoryId: made.id,
            });
        } catch (error) {
            if (error instanceof ConflictError)
                return done({ type: 'create_category', status: 'exists', label: shown });
            throw error;
        }
    }

    if (raw.type === 'rename_category') {
        const target = find(pool, name);
        const next = plainName(clean(raw.phrase, 60));
        if (!target || next === '')
            return done({
                type: 'rename_category',
                status: 'skipped',
                label: name,
                detail: !target ? `There is no folder called ${name}.` : 'No new name was given.',
            });
        if (target.name === next)
            return done({
                type: 'rename_category',
                status: 'exists',
                label: next,
                categoryId: target.id,
            });
        try {
            const renamed = await categoryService.rename(userId, target.id, next);
            const slot = pool.findIndex((c) => c.id === renamed.id);
            if (slot >= 0) pool[slot] = { ...pool[slot], name: renamed.name } as Category;
            return done({
                type: 'rename_category',
                status: 'done',
                label: renamed.name,
                detail: `Was ${target.name}.`,
                categoryId: renamed.id,
            });
        } catch (error) {
            if (error instanceof ConflictError)
                return done({
                    type: 'rename_category',
                    status: 'skipped',
                    label: next,
                    detail: 'A folder with that name is already next to it.',
                });
            throw error;
        }
    }

    if (raw.type === 'delete_matching') return proposeDeletion(userId, raw, name, pool, done);
    if (raw.type === 'add_matching') return proposeMatching(userId, raw, name, pool, done);
    if (raw.type === 'create_file')
        return writeFileAction(userId, raw, clean(raw.name, 120), pool, done);
    if (raw.type !== 'add_hint') return propose(userId, raw.type, name, pool, done);

    const target = find(pool, name);
    const phrase = clean(raw.phrase, 120);
    if (!target || phrase.length < 3)
        return done({
            type: 'add_hint',
            status: 'skipped',
            label: name,
            detail: !target ? `There is no folder called ${name}.` : 'The phrase was too short.',
        });
    const result = await chatRepository.addHint(userId, target.id, phrase);
    return done({
        type: 'add_hint',
        status: result === 'added' ? 'done' : result === 'exists' ? 'exists' : 'skipped',
        label: `${target.name}: ${phrase}`,
        detail:
            result === 'full'
                ? 'This folder has learned enough phrases already.'
                : result === 'exists'
                  ? 'Already learned.'
                  : 'The sorter scores pictures against this too from now on.',
        categoryId: target.id,
    });
}
