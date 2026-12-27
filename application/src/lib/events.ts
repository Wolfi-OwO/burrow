import { randomUUID } from 'node:crypto';

import type { Request, Response } from 'express';

import { listen, notify } from './cluster.ts';
import { logger } from './logger.ts';

/** What the server tells a signed-in user about, as it happens. */
export interface UserEvent {
    type:
        | 'upload.progress'
        | 'upload.done'
        | 'upload.failed'
        | 'job.progress'
        | 'import.progress'
        | 'import.done'
        | 'import.failed'
        | 'sorting.done'
        | 'sorting.progress'
        | 'duplicates.progress'
        | 'duplicates.checked'
        | 'chat.answered';
    data: Record<string, unknown>;
}

const HEARTBEAT_MS = 25_000;
const CHANNEL = 'burrow_events';
/** PostgreSQL refuses a notification payload of 8000 bytes or more. */
const MAX_PAYLOAD = 7500;
/** This process, so its own notifications are not delivered twice. */
const ORIGIN = randomUUID();
const streams = new Map<string, Set<Response>>();

function deliver(userId: string, event: UserEvent): void {
    const line = `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
    for (const res of streams.get(userId) ?? []) res.write(line);
}

/**
 * Sends an event to every open page of one user, on whichever replica that page is connected to: it is delivered to
 * this replica's pages at once and broadcast to the others through the database.
 */
export function publish(userId: string, event: UserEvent): void {
    deliver(userId, event);
    const payload = JSON.stringify({ o: ORIGIN, u: userId, e: event });
    if (payload.length > MAX_PAYLOAD) {
        logger.warn(
            { type: event.type },
            'event too large to broadcast, delivered on this replica only',
        );
        return;
    }
    notify(CHANNEL, payload).catch((error: unknown) => {
        logger.warn({ err: error }, 'could not broadcast an event');
    });
}

/** Starts hearing the other replicas' events. @returns A function that stops it. */
export function startEventBus(): () => void {
    return listen(CHANNEL, (payload) => {
        try {
            const m = JSON.parse(payload) as { o: string; u: string; e: UserEvent };
            if (m.o !== ORIGIN) deliver(m.u, m.e);
        } catch {
            logger.warn('ignored an unreadable event');
        }
    });
}

/** Ends every open stream of this replica; the browser opens a new one, which lands elsewhere. */
export function closeStreams(): void {
    for (const set of streams.values()) for (const res of set) res.end();
}

/** Server-sent events for the signed-in user; the page keeps one open and shows what arrives. */
export function openStream(userId: string, req: Request, res: Response): void {
    res.set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        // Tell a proxy in front (Caddy, nginx) not to hold the stream back.
        'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    const set = streams.get(userId) ?? new Set<Response>();
    set.add(res);
    streams.set(userId, set);
    const beat = setInterval(() => res.write(': keep-alive\n\n'), HEARTBEAT_MS);
    req.on('close', () => {
        clearInterval(beat);
        set.delete(res);
        if (set.size === 0) streams.delete(userId);
    });
}
