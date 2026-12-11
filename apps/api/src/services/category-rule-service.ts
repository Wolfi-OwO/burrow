import { config } from '../config/index.ts';
import { BadRequestError, ConflictError, NotFoundError } from '../lib/errors.ts';
import {
    gateFor,
    normaliseExtensions,
    normaliseWords,
    pictureAllowed,
} from '../lib/category-rules.ts';
import type { CategoryRule, RuleInput } from '../lib/category-rules.ts';
import { completeJson } from '../lib/llm-client.ts';
import { acceptsPictures } from '../lib/type-folders.ts';
import type { Category } from '../models/category.model.ts';
import type { FileView } from '../models/file.model.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import { categoryRuleRepository } from '../repository/category-rule.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';

export type Granularity = 'day' | 'month' | 'year';

/** What the analyser proposes; the person looks at it and saves it or not. */
export interface RuleProposal extends RuleInput {
    /** Where the proposal came from: the language model, or the folder's name and file types alone. */
    source: 'model' | 'name';
}

const PROPOSAL_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['description', 'lookFor', 'avoid', 'extensions', 'nameContains'],
    properties: {
        description: { type: 'string' },
        lookFor: { type: 'array', items: { type: 'string' } },
        avoid: { type: 'array', items: { type: 'string' } },
        extensions: { type: 'array', items: { type: 'string' } },
        nameContains: { type: 'array', items: { type: 'string' } },
    },
};

async function owned(userId: string, id: number): Promise<Category> {
    const category = await categoryRepository.findById(userId, id);
    if (!category) throw new NotFoundError();
    return category;
}

/** Cleans what the person typed into the shape the sorter reads; the same function runs for saved and proposed rules. */
export function cleanRule(input: RuleInput): RuleInput {
    return {
        ...input,
        extensions: normaliseExtensions(input.extensions),
        nameContains: normaliseWords(input.nameContains),
        description: input.description.trim().slice(0, 500),
        lookFor: normaliseWords(input.lookFor, 120),
        avoid: normaliseWords(input.avoid, 120),
    };
}

export const categoryRuleService = {
    /** The rule of a folder, plus what its name alone already implies, so the editor can show both. */
    async get(
        userId: string,
        id: number,
    ): Promise<{ rule: CategoryRule | null; impliedByName: ReturnType<typeof gateFor> }> {
        const category = await owned(userId, id);
        const rule = await categoryRuleRepository.find(userId, id);
        const implied = gateFor(category, null);
        return { rule, impliedByName: implied };
    },

    async save(userId: string, id: number, input: RuleInput): Promise<CategoryRule> {
        await owned(userId, id);
        const rule = cleanRule(input);
        if (rule.catchAll) {
            const other = await categoryRuleRepository.catchAllOf(userId);
            if (other !== null && other !== id)
                throw new ConflictError(
                    'Another folder already takes everything else. Turn that off first.',
                );
        }
        return categoryRuleRepository.save(userId, id, rule);
    },

    async remove(userId: string, id: number): Promise<void> {
        await owned(userId, id);
        await categoryRuleRepository.remove(userId, id);
    },

    /**
     * The files of a folder by date, with the number of files per day, month or year over the whole folder so the
     * page can draw its date line without loading everything.
     */
    async timeline(
        userId: string,
        id: number,
        granularity: Granularity,
        subtree: boolean,
        limit: number,
        offset: number,
    ): Promise<{
        granularity: Granularity;
        buckets: { key: string; start: string; count: number }[];
        files: (FileView & { date: string })[];
    }> {
        await owned(userId, id);
        const [buckets, files] = await Promise.all([
            fileRepository.timelineBuckets(userId, id, granularity, subtree),
            fileRepository.timelineFiles(userId, id, subtree, limit, offset),
        ]);
        return {
            granularity,
            buckets: buckets.map((b) => ({
                key: bucketKey(b.start, granularity),
                start: b.start.toISOString(),
                count: b.count,
            })),
            files: files.map((f) => ({ ...f, date: (f.takenAt ?? f.createdAt).toISOString() })),
        };
    },

    /**
     * "Find more like these": pictures outside the folder, unsorted or in review, that look like what the folder holds.
     * A folder that only takes other kinds of file (Word, Video ...) has no pictures to find.
     */
    async similar(
        userId: string,
        id: number,
        limit: number,
    ): Promise<{ file: FileView; similarity: number }[]> {
        const category = await owned(userId, id);
        const rule = await categoryRuleRepository.find(userId, id);
        if (!acceptsPictures(category, rule)) return [];
        return fileRepository.similarToFolder(userId, id, config.sorting.learnMinSimilarity, limit);
    },

    /** Files the chosen candidates under the folder as hand-filed examples, so the sorter learns from them. */
    async acceptSimilar(userId: string, id: number, fileIds: string[]): Promise<number> {
        const category = await owned(userId, id);
        const rule = await categoryRuleRepository.find(userId, id);
        if (!pictureAllowed(category, rule, acceptsPictures))
            throw new BadRequestError('This folder does not take pictures.');
        return fileRepository.setCategoryMany(userId, [...new Set(fileIds)], id);
    },

    /**
     * Looks at the folder (its name, where it sits, the names of what is in it) and proposes what to look for and what
     * to avoid. Without a language model the proposal is made from the name alone, so the button always answers.
     */
    async analyse(userId: string, id: number): Promise<RuleProposal> {
        const category = await owned(userId, id);
        const gate = gateFor(category, null);
        const base: RuleInput = {
            extensions: gate?.extensions ?? [],
            kinds: gate?.kinds ?? [],
            strict: gate?.strict ?? true,
            nameContains: [],
            description: '',
            lookFor: [],
            avoid: [],
            minConfidence: null,
            catchAll: false,
        };
        const tree = await categoryRepository.listTree(userId);
        const here = tree.find((c) => c.id === id);
        const parents = tree
            .filter((c) => here && c.id !== id && here.path.startsWith(`${c.path}.`))
            .map((c) => c.name);
        const siblings = tree
            .filter((c) => c.id !== id && c.parentId === category.parentId)
            .map((c) => c.name);
        const names = await fileRepository.namesIn(userId, id, 25);

        const answer = await completeJson<{
            description: string;
            lookFor: string[];
            avoid: string[];
            extensions: string[];
            nameContains: string[];
        }>(
            [
                {
                    role: 'system',
                    content:
                        'You help sort a personal file drive. Given a folder, answer with: a one-sentence description of ' +
                        'what belongs in it; up to 6 short English phrases describing what a picture in it shows ' +
                        '(lookFor); up to 4 phrases of things that look similar but do NOT belong (avoid), chosen ' +
                        'from what the sibling folders are about; file extensions only if the folder is about a ' +
                        'kind of file, otherwise none; and file-name words only if the examples show them. Be concrete.',
                },
                {
                    role: 'user',
                    content: JSON.stringify({
                        folder: category.name,
                        insideOf: parents,
                        siblings,
                        exampleFileNames: names,
                    }),
                },
            ],
            PROPOSAL_SCHEMA,
        );
        if (!answer) {
            return {
                ...base,
                description: `Files that belong in "${category.name}".`,
                source: 'name',
            };
        }
        const cleaned = cleanRule({
            ...base,
            description: answer.description,
            lookFor: answer.lookFor.slice(0, 6),
            avoid: answer.avoid.slice(0, 4),
            extensions: [...new Set([...base.extensions, ...answer.extensions])].slice(0, 40),
            nameContains: answer.nameContains.slice(0, 10),
        });
        return { ...cleaned, source: 'model' };
    },
};

/** "2026-03-14", "2026-03" or "2026": the same key the page groups by. */
export function bucketKey(start: Date, granularity: Granularity): string {
    const iso = start.toISOString();
    return granularity === 'day'
        ? iso.slice(0, 10)
        : granularity === 'month'
          ? iso.slice(0, 7)
          : iso.slice(0, 4);
}
