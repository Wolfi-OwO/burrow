import type { Neighbour } from './learned-sorting.ts';

/** How many pictures of one day, at least, say anything about where that day's pictures go. */
const MIN_DAY = 3;
/** The share of a day's filed pictures one folder must hold before the day counts as that folder's. */
const MIN_PURITY = 0.8;
/** A day's evidence counts like this many near-identical examples at most, so it nudges and never decides alone. */
const MAX_VOTES = 3;
/** The similarity a day's vote is given: strong, but below a picture that really looks the same. */
const VOTE_SIMILARITY = 0.93;

/**
 * What the day a picture was taken says. Pictures of one outing, one party or one hike land in one folder, even when
 * nothing in them looks alike (a mountain top and a lunch table). When a day's filed pictures nearly all sit in one
 * folder, a new picture of that day gets a few extra votes for it; a day spread over many folders (screenshots of every
 * kind) says nothing.
 *
 * @param byFolder - How many of the person's filed pictures of that day sit in each folder.
 * @returns Votes to add to the examples the picture looks like, or none.
 */
export function dayVotes(byFolder: { categoryId: number; count: number }[]): Neighbour[] {
    const total = byFolder.reduce((sum, f) => sum + f.count, 0);
    const top = [...byFolder].sort((a, b) => b.count - a.count)[0];
    if (!top || total < MIN_DAY || top.count / total < MIN_PURITY) return [];
    const votes = Math.min(MAX_VOTES, Math.floor(top.count / 2));
    return Array.from({ length: votes }, () => ({
        categoryId: top.categoryId,
        similarity: VOTE_SIMILARITY,
    }));
}
