import { config } from '../config/index.ts';

// The model runs on the server's own CPU, so only a few answers are made at once and the rest wait their turn.
let running = 0;
const waiting: (() => void)[] = [];

export async function acquire(
    onPosition: (position: number) => void,
    signal: AbortSignal,
): Promise<void> {
    if (running < config.llm.concurrency) {
        running += 1;
        return;
    }
    await new Promise<void>((resolve, reject) => {
        const turn = (): void => resolve();
        waiting.push(turn);
        onPosition(waiting.length);
        signal.addEventListener(
            'abort',
            () => {
                const at = waiting.indexOf(turn);
                if (at !== -1) waiting.splice(at, 1);
                reject(new Error('aborted'));
            },
            { once: true },
        );
    });
}

export function release(): void {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
}
