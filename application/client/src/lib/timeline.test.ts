import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    bucketKey,
    spreadTicks,
    bucketLabel,
    dateOf,
    groupByBucket,
    layoutTicks,
    scrubberTicks,
    sectionForTick,
} from './timeline.ts';

const file = (name: string, takenAt: string | null, createdAt: string) => ({
    name,
    takenAt,
    createdAt,
});

describe('dates', () => {
    it('uses the day the picture was taken before the day it was uploaded', () => {
        assert.equal(
            dateOf(file('a', '2025-12-24T10:00:00Z', '2026-12-01T00:00:00Z')),
            '2025-12-24T10:00:00Z',
        );
        assert.equal(dateOf(file('a', null, '2026-12-01T00:00:00Z')), '2026-12-01T00:00:00Z');
    });
    it('keys a moment by day, month and year in UTC', () => {
        assert.equal(bucketKey('2026-03-14T23:59:59Z', 'day'), '2026-03-14');
        assert.equal(bucketKey('2026-03-14T23:59:59Z', 'month'), '2026-03');
        assert.equal(bucketKey('2026-03-14T23:59:59Z', 'year'), '2026');
        assert.equal(bucketKey('2026-01-01T00:00:00Z', 'day'), '2026-01-01');
    });
    it('labels buckets like a phone gallery', () => {
        assert.equal(bucketLabel('2026-03-04', 'day'), '4 March 2026');
        assert.equal(bucketLabel('2026-12', 'month'), 'December 2026');
        assert.equal(bucketLabel('2025', 'year'), '2025');
    });
});

describe('grouping', () => {
    const files = [
        file('d', null, '2026-12-05T12:00:00Z'),
        file('c', '2026-03-02T08:00:00Z', '2026-12-01T00:00:00Z'),
        file('b', '2025-12-24T18:30:00Z', '2026-12-01T00:00:00Z'),
        file('a', '2025-12-24T10:00:00Z', '2026-12-01T00:00:00Z'),
    ];
    it('makes one section per day, in the order given', () => {
        const sections = groupByBucket(files, 'day');
        assert.deepEqual(
            sections.map((s) => [s.key, s.items.map((f) => f.name)]),
            [
                ['2026-12-05', ['d']],
                ['2026-03-02', ['c']],
                ['2025-12-24', ['b', 'a']],
            ],
        );
    });
    it('merges the days of a month and the months of a year when zoomed out', () => {
        assert.deepEqual(
            groupByBucket(files, 'month').map((s) => [s.label, s.items.length]),
            [
                ['December 2026', 1],
                ['March 2026', 1],
                ['December 2025', 2],
            ],
        );
        assert.deepEqual(
            groupByBucket(files, 'year').map((s) => [s.label, s.items.length]),
            [
                ['2026', 2],
                ['2025', 2],
            ],
        );
    });
    it('returns nothing for nothing', () => {
        assert.deepEqual(groupByBucket([], 'day'), []);
    });
});

describe('date line', () => {
    const buckets = [
        { key: '2026-12-05', count: 1 },
        { key: '2026-03-02', count: 1 },
        { key: '2026-03-01', count: 3 },
        { key: '2025-12-24', count: 2 },
    ];
    it('marks every year and, under it, the months that have room for their name', () => {
        assert.deepEqual(
            scrubberTicks(buckets, 'day').map((t) => [t.label, t.major, t.count]),
            [
                ['2026', true, 5],
                ['Mar', false, 4],
                ['2025', true, 2],
            ],
        );
    });
    it('spaces the marks by how many files are newer, so the line matches the scroll length', () => {
        assert.deepEqual(
            scrubberTicks(buckets, 'day').map((t) => [t.label, t.offset]),
            [
                ['2026', 0],
                ['Mar', 14.3],
                ['2025', 71.4],
            ],
        );
        assert.deepEqual(scrubberTicks([], 'day'), []);
    });
    it('never prints two marks on top of each other', () => {
        const t = (label: string, major: boolean, offset: number) => ({
            key: label,
            label,
            major,
            count: 1,
            offset,
        });
        assert.deepEqual(
            spreadTicks([
                t('2026', true, 0),
                t('Dec', false, 0),
                t('Nov', false, 2),
                t('Aug', false, 9),
                t('2025', true, 10),
            ]).map((x) => x.label),
            ['2026', '2025'],
            'Dec sits under its year, Nov is too close, Aug is too close to the next year and is replaced by it',
        );
    });
    it('marks only years when the view is by year', () => {
        assert.deepEqual(
            scrubberTicks(
                [
                    { key: '2026', count: 2 },
                    { key: '2025', count: 2 },
                ],
                'year',
            ).map((t) => t.label),
            ['2026', '2025'],
        );
    });
    it('finds the section a mark points at', () => {
        const sections = groupByBucket(
            [file('x', '2026-03-02T00:00:00Z', 'z'), file('y', '2025-12-24T00:00:00Z', 'z')],
            'day',
        );
        assert.equal(sectionForTick(sections, '2025')?.key, '2025-12-24');
        assert.equal(sectionForTick(sections, '2026-03')?.key, '2026-03-02');
        assert.equal(sectionForTick(sections, '2024'), undefined);
    });
});

describe('date line layout', () => {
    const t = (label: string, major: boolean, offset: number) => ({
        key: label,
        label,
        major,
        count: 1,
        offset,
    });
    it('keeps every month that has files when they all fit, pushed apart', () => {
        const out = layoutTicks(
            [t('2026', true, 0), t('Dec', false, 0.5), t('Nov', false, 1), t('2025', true, 60)],
            400,
        );
        assert.deepEqual(
            out.map((x) => x.label),
            ['2026', 'Dec', 'Nov', '2025'],
        );
        for (let i = 1; i < out.length; i++)
            assert.ok(((out[i]?.offset ?? 0) - (out[i - 1]?.offset ?? 0)) * 4 >= 16 - 0.5);
    });
    it('stays inside the line when the marks crowd the bottom', () => {
        const out = layoutTicks(
            [t('2020', true, 98), t('Jan', false, 99), t('Feb', false, 100)],
            200,
        );
        assert.ok(out.every((x) => x.offset >= 0 && x.offset <= 100));
        assert.equal(out.length, 3);
    });
    it('drops crowded months only when the line is too short for all of them', () => {
        const ticks = [
            t('2026', true, 0),
            t('Dec', false, 0),
            t('Nov', false, 2),
            t('2025', true, 50),
        ];
        assert.deepEqual(
            layoutTicks(ticks, 40).map((x) => x.label),
            ['2026', '2025'],
        );
    });
    it('keeps every year of a long folder even when the old ones hold a few files each', () => {
        const years = Array.from({ length: 17 }, (_, i) =>
            t(String(2026 - i), true, i < 5 ? i * 8 : 95 + (i - 5) * 0.2),
        );
        const months = [t('Dec', false, 1), t('Nov', false, 2), t('Mar', false, 50)];
        const out = layoutTicks([...years, ...months], 300);
        for (const y of years)
            assert.ok(
                out.some((o) => o.label === y.label),
                y.label,
            );
        for (let i = 1; i < out.length; i++)
            assert.ok(((out[i]?.offset ?? 0) - (out[i - 1]?.offset ?? 0)) * 3 >= 15.5);
    });
});
