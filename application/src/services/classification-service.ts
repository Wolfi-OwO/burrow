import { avoidFactor, catchAllFor, ruleLabels } from '../lib/category-rules.ts';
import type { CategoryRule } from '../lib/category-rules.ts';
import { sniffMime } from '../lib/sniff.ts';
import { acceptsPictures, folderForFile } from '../lib/type-folders.ts';
import { config } from '../config/index.ts';
import { blobStore } from '../lib/blob-store.ts';
import { thumbnailPath } from '../lib/thumbnail.ts';
import { logger } from '../lib/logger.ts';
import { PLACE_MIN_SCORE, PLACES } from '../lib/places.ts';
import { blend, learnedShare, rejectionFactors, type Learned } from '../lib/learned-sorting.ts';
import { ratingOf } from '../lib/rating.ts';
import { dayVotes } from '../lib/same-day.ts';
import { visionClient } from '../lib/vision-client.ts';
import type { Category } from '../models/category.model.ts';
import type { FileRecord } from '../models/file.model.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import { categoryRuleRepository } from '../repository/category-rule.repository.ts';
import { chatRepository } from '../repository/chat.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { userRepository } from '../repository/user.repository.ts';

/**
 * Competitor labels at every level, so a category cannot win just by being one of the few the user has made
 * (probabilities sum to 1): a thermometer must not become "Furry" because nothing else was on offer. A competitor
 * whose wording contains one of the user's own category names is left out, so "Food" is not outvoted by "food".
 */
const COMPETITORS = [
    'something else',
    'an everyday object',
    'a person',
    'a screenshot',
    'a text document',
    'food',
    'a room or building',
];

/**
 * Words the picture model reads poorly on their own, with phrasings it knows. Matched against a folder's name in
 * lower case; every folder also gets two generic phrasings (an artwork of it, an illustration of it), because much of
 * what people file is drawn, not photographed.
 */
const ALIASES: Record<string, string[]> = {
    furry: [
        'an anthropomorphic animal character',
        'furry fandom artwork',
        'a fursona character with fur and a tail',
    ],
    wolf: ['a wolf', 'an anthropomorphic wolf character'],
    fox: ['a fox', 'an anthropomorphic fox character'],
    dragon: ['a dragon', 'an anthropomorphic dragon character'],
    anime: ['an anime character', 'manga artwork'],
    cartoon: ['a cartoon character', 'a comic strip'],
    meme: ['an internet meme image with text', 'a funny image macro'],
    screenshot: ['a screenshot of an app or a website'],
    nature: [
        'a landscape with trees and plants',
        'wildlife in nature',
        'a mountain landscape',
        'a hiker on a mountain summit',
        'a view over mountains and valleys',
        'a photo taken outdoors in nature',
    ],
    documents: ['a photo or scan of a paper document', 'a page of text, a form or a table'],
    food: ['a plate of food', 'a meal on a table'],
};

/** Every phrasing a folder is scored under; its score is the sum over them, as they all say the same thing. */
export function labelsFor(name: string, hints: string[] = []): string[] {
    const aliases = ALIASES[name.trim().toLowerCase()] ?? [];
    // Hints are what the person taught through the chat: their own words for what the folder holds.
    return [name, `${name} artwork`, `an illustration of ${name}`, ...aliases, ...hints];
}

function competitorsFor(candidates: Category[]): string[] {
    const names = candidates.map((c) => c.name.toLowerCase().replace(/s$/, ''));
    return COMPETITORS.filter((label) => !names.some((n) => n.length > 2 && label.includes(n)));
}

/** What the descent decided for one file. */
export type UnsortedReason =
    /** A picture whose best folder scored too low to even suggest. */
    | 'weak'
    /** A picture whose rating (SFW / NSFW) has no folder to go to. */
    | 'rating'
    /** The person has made no folders yet. */
    | 'no-folders'
    /** Not a picture, and no folder for its type. */
    | 'not-a-picture';

export interface Decision {
    status: 'sorted' | 'review' | 'unsorted';
    category: Category | null;
    confidence: number | null;
    /** Why an unsorted file is unsorted. */
    reason?: UnsortedReason;
}

/**
 * The descent of FR-038/FR-039, separated from I/O so it can be tested with a fake scorer.
 *
 * Level by level: score the children against each other and "something else"; descend into the winner while
 * it clears the threshold, and stop at the current level when no child does. If not even a top-level category
 * clears it, the best guess goes to review (FR-043).
 *
 * @param children - Returns the direct children of a node (null = top level).
 * @param score - Returns each label's probability for the file.
 * @param threshold - The named auto-file threshold (FR-035).
 * @param nsfw - The NSFW classifier's probability. A level whose children are all ratings (SFW / NSFW) is decided by
 *   it, not by the zero-shot labels; a score in the grey zone between the two goes to review instead of being guessed.
 * @param reviewFloor - A best guess below this is not worth a review item: the file simply stays unsorted.
 * @param hints - What the person taught through the chat, per folder.
 * @param learned - The pictures the person filed themselves that look like this one. With them, a folder's score is
 *   its zero-shot score weighted against how many of them sit in it; without them nothing changes.
 * @param rules - The person's own filters per folder: extra words to look for, phrases to avoid, a stricter or looser
 *   bar. A folder without a rule is scored exactly as before.
 */
export async function descend(
    children: (parentId: string | null) => Promise<Category[]>,
    score: (labels: string[]) => Promise<{ label: string; score: number }[]>,
    threshold: number,
    nsfw: number | null = null,
    reviewFloor = 0.3,
    hints: Map<string, string[]> = new Map(),
    learned: Learned | null = null,
    rules: Map<string, CategoryRule> = new Map(),
): Promise<Decision> {
    let current: Category | null = null;
    let confidence: number | null = null;
    let parentId: string | null = null;
    let reason: UnsortedReason = 'weak';

    for (;;) {
        const candidates = await children(parentId);
        if (candidates.length === 0) {
            if (current === null) reason = 'no-folders';
            break;
        }

        if (nsfw !== null && candidates.every((c) => ratingOf(c.name) !== null)) {
            const wanted = nsfw >= 0.5 ? 'explicit' : 'safe';
            const match = candidates.find((c) => ratingOf(c.name) === wanted);
            const sure = wanted === 'explicit' ? nsfw : 1 - nsfw;
            // No category for this rating (only "SFW" exists, the file is explicit): stop here rather than mis-file it.
            if (!match) {
                reason = 'rating';
                break;
            }
            if (sure < threshold) {
                if (current === null)
                    return { status: 'review', category: match, confidence: sure };
                break;
            }
            // The rating is settled; anything below it (SFW > Wolves) is still decided by the labels.
            current = match;
            confidence = sure;
            parentId = match.id;
            continue;
        }

        const labelsOf = (c: Category): string[] =>
            labelsFor(c.name, [...(hints.get(c.id) ?? []), ...ruleLabels(rules.get(c.id))]);
        const avoidOf = (c: Category): string[] => rules.get(c.id)?.avoid ?? [];
        const scores = await score([
            ...new Set([
                ...candidates.flatMap(labelsOf),
                ...candidates.flatMap(avoidOf),
                ...competitorsFor(candidates),
            ]),
        ]);
        const vote = learned ? learnedShare(learned, candidates) : null;
        const refused = learned ? rejectionFactors(learned, candidates) : null;
        const best = candidates
            .map((c) => {
                const zeroShot = Math.min(
                    1,
                    labelsOf(c).reduce(
                        (sum, label) => sum + (scores.find((s) => s.label === label)?.score ?? 0),
                        0,
                    ),
                );
                const learnedScore = vote
                    ? blend(zeroShot, vote.share.get(c.id) ?? 0, vote.strength)
                    : zeroShot;
                // What the person said the folder must not take counts against it, in proportion to how much the
                // picture looks like it.
                const unwanted = avoidFactor(
                    avoidOf(c).map((a) => scores.find((s) => s.label === a)?.score ?? 0),
                );
                return {
                    category: c,
                    score: learnedScore * (refused?.get(c.id) ?? 1) * unwanted,
                };
            })
            .sort((a, b) => b.score - a.score)[0];
        if (!best) break;

        const bar = rules.get(best.category.id)?.minConfidence ?? threshold;
        if (best.score < bar) {
            // A top-level folder that only holds other folders ("Private" with everything inside) says nothing about
            // a picture, so none of the labels ever scores and every file stays unsorted. Look through such folders
            // for a deeper one that fits before giving up on the file.
            if (current === null) {
                const through = await lookThrough(
                    candidates,
                    children,
                    score,
                    threshold,
                    nsfw,
                    reviewFloor,
                    hints,
                    learned,
                    rules,
                );
                if (through) return through;
            }
            // Close enough to be worth a look: review. Far off, nothing the user made fits: it stays in Unsorted.
            if (current === null && best.score >= reviewFloor)
                return { status: 'review', category: best.category, confidence: best.score };
            break;
        }
        current = best.category;
        confidence = best.score;
        parentId = best.category.id;
    }

    return current
        ? { status: 'sorted', category: current, confidence }
        : { status: 'unsorted', category: null, confidence: null, reason };
}

/**
 * Tries each folder that has folders inside as if the picture were already in it, and keeps the best deeper match:
 * a filed result over a review one, then the higher confidence. Only a folder level that decided something counts,
 * so a picture that fits nowhere inside still comes back as null.
 */
async function lookThrough(
    candidates: Category[],
    children: (parentId: string | null) => Promise<Category[]>,
    score: (labels: string[]) => Promise<{ label: string; score: number }[]>,
    threshold: number,
    nsfw: number | null,
    reviewFloor: number,
    hints: Map<string, string[]>,
    learned: Learned | null,
    rules: Map<string, CategoryRule>,
): Promise<Decision | null> {
    let best: Decision | null = null;
    for (const container of candidates) {
        if ((await children(container.id)).length === 0) continue;
        // The container's own children become the top level of a descent of their own.
        const inner = await descend(
            (parentId) => children(parentId === null ? container.id : parentId),
            score,
            threshold,
            nsfw,
            reviewFloor,
            hints,
            learned,
            rules,
        );
        if (inner.status === 'unsorted') continue;
        const rank = (d: Decision): number =>
            (d.status === 'sorted' ? 1 : 0) + (d.confidence ?? 0) / 10;
        if (best === null || rank(inner) > rank(best)) best = inner;
    }
    return best;
}

/** The most likely landmark or kind of scene, or no guess when nothing on the list clearly wins. */
async function guessPlace(path: string): Promise<{ place: string | null; score: number | null }> {
    try {
        const scores = await visionClient.classify(
            path,
            PLACES.map((p) => p.prompt),
        );
        const best = [...scores].sort((a, b) => b.score - a.score)[0];
        const known = PLACES.find((p) => p.prompt === best?.label);
        return known && best && best.score >= PLACE_MIN_SCORE
            ? { place: known.place, score: best.score }
            : { place: null, score: null };
    } catch (error) {
        // A failed guess must not fail the sorting itself.
        logger.warn({ err: error }, 'place guess failed');
        return { place: null, score: null };
    }
}

/**
 * A folder named after a place ("Paris", "Beach") takes a picture the sorter recognised there, unless the subject
 * descent already filed it deeper than that.
 */
export function placeDecision(
    decision: Decision,
    place: string | null,
    placeScore: number | null,
    categories: Category[],
): Decision {
    if (!place || placeScore === null || decision.status === 'sorted') return decision;
    const haystack = place.toLowerCase();
    const match = categories.find(
        (c) => c.name.length > 2 && haystack.includes(c.name.toLowerCase()),
    );
    return match ? { status: 'sorted', category: match, confidence: placeScore } : decision;
}

export const classificationService = {
    /**
     * Classifies one file against its owner's live category tree and records the outcome. Failure
     * to reach the vision service leaves the file untouched, so the next run retries it.
     *
     * @returns The decision, or null when the file could not be processed this time.
     */
    async classify(file: FileRecord): Promise<Decision | null> {
        // A folder named after the file's type (DOCX, Documents, GPX) takes it before anything is looked at.
        const categories = await categoryRepository.listAll(file.userId);
        const rules = await categoryRuleRepository.listByUser(file.userId);
        let mime = file.mime;
        if (mime === 'application/octet-stream') {
            // "media-5" with no extension and no type: the first bytes usually say what it is.
            mime =
                (await sniffMime(await blobStore.ensureLocal(file.blobSha256)).catch(() => null)) ??
                mime;
        }
        const byType = folderForFile({ name: file.name, mime }, categories, rules);
        if (byType || !mime.startsWith('image/')) {
            // Not claimed by any type or name rule and not a picture: the catch-all takes it, if the person made one.
            const fallback = byType ?? catchAllFor({ name: file.name, mime }, categories, rules);
            const decision: Decision = fallback
                ? { status: 'sorted', category: fallback, confidence: 1 }
                : {
                      status: 'unsorted',
                      category: null,
                      confidence: null,
                      reason: 'not-a-picture',
                  };
            // Nothing to look at otherwise: mark it seen so it is not retried forever.
            await fileRepository.setClassification(file.id, {
                status: decision.status,
                categoryId: fallback?.id ?? null,
                suggestedCategoryId: null,
                confidence: decision.confidence,
                nsfwScore: null,
                embedding: null,
                unsortedReason: decision.reason ?? null,
            });
            return decision;
        }

        try {
            const original = await blobStore.ensureLocal(file.blobSha256);
            // The vision service refuses very big pictures. The models look at a few hundred pixels anyway, so the
            // thumbnail stands in; without this such a file failed every time and was never sorted.
            const path =
                file.size > config.vision.maxBytes
                    ? ((await thumbnailPath(file.blobSha256)) ?? original)
                    : original;
            // The NSFW pass can be special-category data (Art 9 DSGVO), so it only runs for accounts that opted in.
            const optedIn = (await userRepository.findById(file.userId))?.nsfwOptIn ?? false;
            const [embedding, nsfw] = await Promise.all([
                visionClient.embed(path),
                optedIn ? visionClient.nsfw(path) : Promise.resolve(null),
            ]);
            // Explicit pictures are not worth a landmark guess.
            const { place, score: placeScore } =
                nsfw !== null && nsfw >= 0.5
                    ? { place: null, score: null }
                    : await guessPlace(path);
            // What the person filed by hand and that looks like this picture: their corrections, remembered.
            const examples = await fileRepository.nearestExamples(
                file.userId,
                embedding,
                config.sorting.learnNeighbours,
            );
            const rejected = await fileRepository.nearestRejections(
                file.userId,
                embedding,
                config.sorting.learnNeighbours,
            );
            // Other pictures of the same day that the person filed: one outing goes into one folder.
            const sameDay = file.takenAt
                ? dayVotes(await fileRepository.filedOnDay(file.userId, file.takenAt, file.id))
                : [];
            const evidence = [...examples, ...sameDay];
            const learned: Learned | null =
                evidence.length > 0 || rejected.length > 0
                    ? {
                          neighbours: evidence,
                          rejected,
                          parentOf: new Map(categories.map((c) => [c.id, c.parentId])),
                      }
                    : null;
            const placed = placeDecision(
                await descend(
                    async (parentId) =>
                        (await categoryRepository.listChildren(file.userId, parentId)).filter((c) =>
                            acceptsPictures(c, rules.get(c.id)),
                        ),
                    (labels) => visionClient.classify(path, labels),
                    config.sorting.autoFileThreshold,
                    nsfw,
                    config.sorting.reviewFloor,
                    await chatRepository.hintsByCategory(file.userId),
                    learned,
                    rules,
                ),
                place,
                placeScore,
                categories.filter((c) => acceptsPictures(c, rules.get(c.id))),
            );
            // A picture the model could not place goes to the person's catch-all folder instead of staying unsorted.
            const decided: Decision =
                placed.status === 'unsorted'
                    ? (() => {
                          const fallback = catchAllFor(
                              { name: file.name, mime },
                              categories,
                              rules,
                          );
                          return fallback
                              ? { status: 'sorted', category: fallback, confidence: 1 }
                              : placed;
                      })()
                    : placed;

            // FR-037: an NSFW file never auto-files into a category that may sit behind a preview link. Without a
            // score (the account did not opt in) nothing can vouch for the picture, so those files go to review too.
            const gated =
                decided.status === 'sorted' &&
                (nsfw === null || nsfw >= config.sorting.nsfwThreshold) &&
                decided.category?.publicPreview === true;
            const final: Decision = gated
                ? { status: 'review', category: decided.category, confidence: decided.confidence }
                : decided;

            await fileRepository.setClassification(file.id, {
                status: final.status,
                categoryId: final.status === 'sorted' ? (final.category?.id ?? null) : null,
                suggestedCategoryId:
                    final.status === 'review' ? (final.category?.id ?? null) : null,
                confidence: final.confidence,
                nsfwScore: nsfw,
                embedding,
                place,
                placeScore,
                unsortedReason: final.status === 'unsorted' ? (final.reason ?? 'weak') : null,
            });
            return final;
        } catch (error) {
            logger.warn(
                { err: error, fileId: file.id },
                'classification failed; will retry next run',
            );
            return null;
        }
    },
};
