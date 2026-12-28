import { config } from '../config/index.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { visionClient } from './vision-client.ts';

/**
 * What a picture can be instead of the thing searched for. A picture matches when it is closer to the description than
 * to all of these, which works across libraries where one fixed similarity number does not.
 */
export const OTHERS = [
    'a photograph of people',
    'a photo of a landscape',
    'a photo of an animal',
    'a photo of food on a plate',
    'a photo of an object indoors',
    'a screenshot of a website',
    'a screenshot of a video game',
    'a scanned text document on white paper',
    'a drawing or illustration',
    'a screenshot of an app settings menu',
    'a screenshot of a photo gallery app',
];

const MOST = 5000;

/** @returns The ids of the person's pictures that match, the best first; by date alone when no phrase is given. */
export async function findPictures(
    userId: string,
    query: { phrase: string | null; under: string | null; range: { from: Date; to: Date } | null },
): Promise<string[]> {
    if (query.phrase === null)
        return fileRepository.picturesTaken(userId, query.range, query.under, MOST);
    const [target, ...others] = await Promise.all(
        [query.phrase, ...OTHERS.filter((o) => o !== query.phrase)].map((text) =>
            visionClient.embedText(text),
        ),
    );
    return fileRepository.matching(userId, target as number[], others, {
        floor: config.find.minSimilarity,
        under: query.under,
        range: query.range,
        limit: MOST,
    });
}
