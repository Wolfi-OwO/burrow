import { config } from '../config/index.ts';
import { acquireSlot } from '../lib/cluster.ts';
import type { Release } from '../lib/cluster.ts';

/**
 * The model runs on the server's own CPU, so only a few answers are made at once, counted over every API replica
 * (a place is a database lock), and the rest wait their turn.
 */
export async function acquire(onWaiting: () => void, signal: AbortSignal): Promise<Release> {
    return acquireSlot('llm', config.llm.concurrency, onWaiting, signal);
}
