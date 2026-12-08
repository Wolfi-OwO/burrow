import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

import {
    acquireSlot,
    isHeld,
    listen,
    notify,
    tryLock,
    trySlot,
    whileLeader,
} from '../../src/lib/cluster.ts';
import { closeServer } from '../helpers.ts';

after(closeServer);

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('cluster locks', () => {
    it('lets one holder in at a time and frees the lock on release', async () => {
        const first = await tryLock('test:one');
        assert.ok(first, 'first holder gets it');
        assert.equal(await tryLock('test:one'), null, 'second holder is refused');
        assert.equal(await isHeld('test:one'), true);
        await first();
        assert.equal(await isHeld('test:one'), false);
        const again = await tryLock('test:one');
        assert.ok(again, 'free again');
        await again();
    });

    it('keeps different names apart', async () => {
        const a = await tryLock('test:a');
        const b = await tryLock('test:b');
        assert.ok(a && b);
        await a();
        await b();
    });

    it('hands out at most N slots', async () => {
        const held = [await trySlot('test:slots', 2), await trySlot('test:slots', 2)];
        assert.ok(held[0] && held[1]);
        assert.equal(await trySlot('test:slots', 2), null);
        await held[0]();
        const next = await trySlot('test:slots', 2);
        assert.ok(next, 'a freed place is taken by the next');
        await next();
        await held[1]();
    });

    it('queues a waiter until a place frees, and tells it once', async () => {
        const holder = await trySlot('test:queue', 1);
        assert.ok(holder);
        let told = 0;
        const waiting = acquireSlot(
            'test:queue',
            1,
            () => told++,
            new AbortController().signal,
            30,
        );
        await wait(150);
        assert.equal(told, 1, 'told exactly once');
        await holder();
        const got = await waiting;
        await got();
    });

    it('stops waiting when aborted', async () => {
        const holder = await trySlot('test:abort', 1);
        assert.ok(holder);
        const stop = new AbortController();
        const waiting = acquireSlot('test:abort', 1, () => undefined, stop.signal, 30);
        setTimeout(() => stop.abort(), 80);
        await assert.rejects(waiting, /aborted/);
        await holder();
    });
});

describe('cluster leader', () => {
    it('runs the work on exactly one of two replicas and hands over when the leader stops', async () => {
        const log: string[] = [];
        const stopA = whileLeader(
            'test:leader',
            () => (log.push('A start'), () => log.push('A stop')),
            40,
        );
        await wait(120);
        const stopB = whileLeader(
            'test:leader',
            () => (log.push('B start'), () => log.push('B stop')),
            40,
        );
        await wait(200);
        assert.deepEqual(log, ['A start'], 'only the first one leads');
        stopA();
        await wait(250);
        assert.deepEqual(log, ['A start', 'A stop', 'B start'], 'the second takes over');
        stopB();
    });
});

describe('cluster notifications', () => {
    it('delivers a notification to a listener', async () => {
        const got: string[] = [];
        const stop = listen('test_channel', (p) => got.push(p));
        await wait(300);
        await notify('test_channel', 'hello');
        await wait(300);
        stop();
        assert.deepEqual(got, ['hello']);
    });
});
