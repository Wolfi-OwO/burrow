import { join, resolve, sep } from 'node:path';

import { config } from '../config/index.ts';

/** The path, or an error if it leads out of `root`: these names start as ids a caller sent. */
export function inside(root: string, path: string): string {
    const full = resolve(path);
    if (!full.startsWith(resolve(root) + sep)) throw new Error('Path is outside its folder.');
    return full;
}

/** Where a job keeps the files it needs until it is finished. */
export const jobDir = (id: string): string => {
    const root = join(config.storage.dir, 'tmp', 'jobs');
    return inside(root, join(root, id));
};
