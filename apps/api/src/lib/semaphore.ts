/** Lets `limit` callers in at a time; the rest wait their turn. */
export function semaphore(limit: number): () => Promise<() => void> {
    let free = limit;
    const waiting: (() => void)[] = [];
    const release = (): void => {
        const next = waiting.shift();
        if (next) next();
        else free++;
    };
    return async () => {
        if (free > 0) free--;
        else await new Promise<void>((resolve) => waiting.push(resolve));
        return release;
    };
}
