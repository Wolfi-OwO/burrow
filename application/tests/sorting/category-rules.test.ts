import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    AVOID_WEIGHT,
    avoidFactor,
    catchAllFor,
    claimFolder,
    EMPTY_RULE,
    extensionOf,
    gateFor,
    hasExtension,
    normaliseExtensions,
    normaliseWords,
} from '../../src/lib/category-rules.ts';
import type { CategoryRule, RuleInput } from '../../src/lib/category-rules.ts';
import { acceptsPictures } from '../../src/lib/type-folders.ts';
import type { Category } from '../../src/models/category.model.ts';
import { descend } from '../../src/services/classification-service.ts';

const cat = (
    id: string,
    name: string,
    parentId: string | null = null,
    path = String(id),
): Category => ({
    id,
    userId: 'u',
    parentId,
    name,
    path,
    publicPreview: false,
});
const rule = (categoryId: string, over: Partial<RuleInput> = {}): CategoryRule => ({
    categoryId,
    ...EMPTY_RULE,
    ...over,
});
const rules = (...list: CategoryRule[]): Map<string, CategoryRule> =>
    new Map(list.map((r) => [r.categoryId, r]));

const file = (name: string, mime = 'application/octet-stream'): { name: string; mime: string } => ({
    name,
    mime,
});

describe('extensions', () => {
    it('reads the last extension, in any case, and nothing for a name without one', () => {
        assert.equal(extensionOf('report.final.DOCX'), 'docx');
        assert.equal(extensionOf('photo.JPEG'), 'jpg');
        assert.equal(extensionOf('Makefile'), '');
        assert.equal(extensionOf('.hidden'), 'hidden');
    });
    it('cleans what the person types: dots, stars, case, spaces, duplicates, nonsense', () => {
        assert.deepEqual(
            normaliseExtensions([
                '.DOCX',
                '*.docx',
                ' doc ',
                'tar.gz',
                'a b',
                '',
                '...',
                'x'.repeat(40),
            ]),
            ['docx', 'doc', 'tar.gz'],
        );
    });
    it('matches multi-part extensions as a whole and jpeg as jpg', () => {
        assert.equal(hasExtension('backup.TAR.GZ', 'tar.gz'), true);
        assert.equal(hasExtension('backup.gz', 'tar.gz'), false);
        assert.equal(hasExtension('a.jpeg', 'jpg'), true);
        assert.equal(hasExtension('a.jpg', 'jpeg'), true);
    });
    it('cleans word lists', () => {
        assert.deepEqual(normaliseWords(['  Rechnung ', 'rechnung', 'Invoice  2026', '']), [
            'rechnung',
            'invoice 2026',
        ]);
    });
});

describe('folders named after an office program or a kind of file only take that kind', () => {
    const tree = [
        cat('1', 'Word'),
        cat('2', 'Excel'),
        cat('3', 'Video'),
        cat('4', 'Audio'),
        cat('5', 'Documents'),
        cat('6', 'PowerPoint'),
        cat('7', 'PDF'),
    ];
    const pick = (name: string, mime?: string): string | null =>
        claimFolder(file(name, mime), tree, new Map())?.id ?? null;

    it('files the Word family under Word, not under Documents', () => {
        for (const n of ['a.docx', 'a.DOC', 'a.docm', 'a.odt', 'a.rtf', 'letter.final.v2.docx'])
            assert.equal(pick(n), '1', n);
    });
    it('files the Excel family, including csv, under Excel', () => {
        for (const n of ['a.xlsx', 'a.xls', 'a.ods', 'data.csv', 'data.TSV'])
            assert.equal(pick(n), '2', n);
    });
    it('files video and audio by their type, whatever the extension', () => {
        assert.equal(pick('clip.mp4', 'video/mp4'), '3');
        assert.equal(pick('clip.weird', 'video/x-matroska'), '3');
        assert.equal(pick('song.flac', 'audio/flac'), '4');
        assert.equal(pick('voice', 'audio/ogg'), '4');
    });
    it('files PowerPoint and PDF by their own extensions', () => {
        assert.equal(pick('deck.pptx'), '6');
        assert.equal(pick('paper.pdf', 'application/pdf'), '7');
    });
    it('leaves everything else for somewhere else', () => {
        assert.equal(
            pick('notes.txt', 'text/plain'),
            '5',
            'a plain document still finds Documents',
        );
        assert.equal(
            pick('photo.jpg', 'image/jpeg'),
            null,
            'a picture is never filed by a folder name',
        );
        assert.equal(pick('archive.zip', 'application/zip'), null);
        assert.equal(pick('mystery.bin'), null);
    });
    it('never offers pictures to those folders', () => {
        for (const c of tree.filter((c) => c.id !== '5'))
            assert.equal(acceptsPictures(c), false, c.name);
        assert.equal(acceptsPictures(tree[4] as Category), true, 'Documents keeps scoring scans');
    });
    it('knows the German names too', () => {
        const de = [
            cat('1', 'Tabellen'),
            cat('2', 'Word-Dokumente'),
            cat('3', 'Filme'),
            cat('4', 'Musik'),
        ];
        assert.equal(claimFolder(file('a.xlsx'), de, new Map())?.id, '1');
        assert.equal(claimFolder(file('a.docx'), de, new Map())?.id, '2');
        assert.equal(claimFolder(file('a.mkv', 'video/x-matroska'), de, new Map())?.id, '3');
        assert.equal(claimFolder(file('a.mp3', 'audio/mpeg'), de, new Map())?.id, '4');
    });
});

describe('a folder with its own rule', () => {
    it('takes exactly the extensions it lists and refuses the rest, even when its name fits', () => {
        const tree = [cat('1', 'Contracts'), cat('2', 'Word')];
        const r = rules(rule('1', { extensions: ['pdf', 'docx'] }));
        assert.equal(claimFolder(file('deal.pdf', 'application/pdf'), tree, r)?.id, '1');
        assert.equal(
            claimFolder(file('deal.docx'), tree, r)?.id,
            '1',
            'the more specific rule beats the preset',
        );
        assert.equal(claimFolder(file('deal.xlsx'), tree, r), null);
    });
    it('takes a kind of file by type, not by name', () => {
        const tree = [cat('1', 'Holiday films')];
        const r = rules(rule('1', { kinds: ['video'] }));
        assert.equal(claimFolder(file('x.mov', 'video/quicktime'), tree, r)?.id, '1');
        assert.equal(claimFolder(file('x.jpg', 'image/jpeg'), tree, r), null);
    });
    it('lets a file-name word put a file in the folder, whatever its type', () => {
        const tree = [cat('1', 'Invoices')];
        const r = rules(rule('1', { nameContains: ['invoice', 'rechnung'] }));
        assert.equal(
            claimFolder(file('Rechnung_2026-03.pdf', 'application/pdf'), tree, r)?.id,
            '1',
        );
        assert.equal(claimFolder(file('scan-invoice.jpg', 'image/jpeg'), tree, r)?.id, '1');
        assert.equal(claimFolder(file('holiday.jpg', 'image/jpeg'), tree, r), null);
    });
    it('does not let a name word override the folder’s own type limit', () => {
        const tree = [cat('1', 'Invoices')];
        const r = rules(rule('1', { nameContains: ['invoice'], extensions: ['pdf'] }));
        assert.equal(claimFolder(file('invoice.pdf', 'application/pdf'), tree, r)?.id, '1');
        assert.equal(claimFolder(file('invoice.png', 'image/png'), tree, r), null);
    });
    it('lets a non-strict type folder still take what its words say', () => {
        const tree = [cat('1', 'Scans')];
        const r = rules(rule('1', { extensions: ['pdf'], strict: false, nameContains: ['scan'] }));
        assert.equal(claimFolder(file('scan-001.jpg', 'image/jpeg'), tree, r)?.id, '1');
    });
    it('prefers a name word over an extension, an extension over a kind, and the deeper folder on a tie', () => {
        const tree = [
            cat('1', 'Office', null, '1'),
            cat('2', 'Word', '1', '1.2'),
            cat('3', 'Reports', '2', '1.2.3'),
            cat('4', 'Everything text', null, '4'),
        ];
        const r = rules(
            rule('3', { nameContains: ['report'] }),
            rule('4', { kinds: ['document'] }),
            rule('1', { extensions: ['docx'] }),
        );
        assert.equal(
            claimFolder(file('annual-report.docx'), tree, r)?.id,
            '3',
            'the name word wins',
        );
        assert.equal(
            claimFolder(file('plan.docx'), tree, r)?.id,
            '1',
            'a rule extension beats a preset and a kind',
        );
        assert.equal(claimFolder(file('plan.txt', 'text/plain'), tree, r)?.id, '4');
    });
    it('is case-blind in names and words', () => {
        const tree = [cat('1', 'Taxes')];
        const r = rules(rule('1', { nameContains: ['steuer'] }));
        assert.equal(claimFolder(file('STEUERBESCHEID.PDF', 'application/pdf'), tree, r)?.id, '1');
    });
    it('treats a folder named after an extension like before, and a rule over it', () => {
        const tree = [cat('1', 'DOCX'), cat('2', 'Word')];
        assert.equal(
            claimFolder(file('a.docx'), tree, new Map())?.id,
            '1',
            'the extension folder is more exact',
        );
    });
    it('ignores a rule with nothing in it', () => {
        const tree = [cat('1', 'Random')];
        assert.equal(claimFolder(file('a.docx'), tree, rules(rule('1'))), null);
        assert.equal(gateFor(cat('1', 'Random'), rule('1')), null);
    });
});

describe('the folder for everything else', () => {
    it('takes what nobody claimed, if it accepts the type', () => {
        const tree = [cat('1', 'Misc'), cat('2', 'Word')];
        const r = rules(rule('1', { catchAll: true }));
        assert.equal(catchAllFor(file('x.bin'), tree, r)?.id, '1');
    });
    it('does not take a type its own gate refuses', () => {
        const tree = [cat('1', 'Leftovers')];
        const r = rules(rule('1', { catchAll: true, extensions: ['txt'] }));
        assert.equal(catchAllFor(file('x.bin'), tree, r), null);
        assert.equal(catchAllFor(file('x.txt', 'text/plain'), tree, r)?.id, '1');
    });
    it('is null when the person made none', () => {
        assert.equal(catchAllFor(file('x.bin'), [cat('1', 'Misc')], new Map()), null);
    });
});

describe('pictures and type-bound folders', () => {
    it('a strict folder only takes pictures when pictures are among its types', () => {
        const strictDocs = rule('1', { extensions: ['pdf'] });
        const withImages = rule('1', { kinds: ['image'] });
        const png = rule('1', { extensions: ['png'] });
        const loose = rule('1', { extensions: ['pdf'], strict: false });
        const c = cat('1', 'Anything');
        assert.equal(acceptsPictures(c, strictDocs), false);
        assert.equal(acceptsPictures(c, withImages), true);
        assert.equal(acceptsPictures(c, png), true);
        assert.equal(acceptsPictures(c, loose), true);
        assert.equal(
            acceptsPictures(c, null),
            true,
            'without a rule the name alone decides, as before',
        );
    });
});

describe('the words the picture model is told about', () => {
    const tree = [cat('1', 'Cats'), cat('2', 'Dogs')];
    const children = (parentId: string | null): Promise<Category[]> =>
        Promise.resolve(tree.filter((c) => c.parentId === parentId));
    const scorer = (known: Record<string, number>) => (labels: string[]) =>
        Promise.resolve(labels.map((label) => ({ label, score: known[label] ?? 0 })));

    it('counts a described phrase for the folder it was written for', async () => {
        const r = rules(rule('1', { lookFor: ['a tabby on a sofa'] }));
        const d = await descend(
            children,
            scorer({ 'a tabby on a sofa': 0.8 }),
            0.6,
            null,
            0.3,
            new Map(),
            null,
            r,
        );
        assert.equal(d.category?.name, 'Cats');
        const without = await descend(children, scorer({ 'a tabby on a sofa': 0.8 }), 0.6);
        assert.equal(without.status, 'unsorted', 'the phrase means nothing without the rule');
    });
    it('uses the description as one more phrase', async () => {
        const r = rules(rule('2', { description: 'friendly four-legged pets that bark' }));
        const d = await descend(
            children,
            scorer({ 'friendly four-legged pets that bark': 0.9 }),
            0.6,
            null,
            0.3,
            new Map(),
            null,
            r,
        );
        assert.equal(d.category?.name, 'Dogs');
    });
    it('cuts a folder’s score for what the person said to avoid', async () => {
        const r = rules(rule('1', { avoid: ['a stuffed toy'] }));
        const plain = await descend(children, scorer({ Cats: 0.7 }), 0.6);
        assert.equal(plain.category?.name, 'Cats');
        const avoided = await descend(
            children,
            scorer({ Cats: 0.7, 'a stuffed toy': 0.3 }),
            0.6,
            null,
            0.3,
            new Map(),
            null,
            r,
        );
        assert.notEqual(
            avoided.category?.name,
            'Cats',
            'a picture of a toy cat is not filed as a cat',
        );
    });
    it('uses the folder’s own confidence bar instead of the global one', async () => {
        const strict = rules(rule('1', { minConfidence: 0.9 }));
        const loose = rules(rule('1', { minConfidence: 0.4 }));
        const known = scorer({ Cats: 0.5 });
        const global = await descend(children, known, 0.6);
        assert.notEqual(global.status, 'sorted');
        const lowered = await descend(children, known, 0.6, null, 0.3, new Map(), null, loose);
        assert.equal(lowered.category?.name, 'Cats');
        const high = await descend(
            children,
            scorer({ Cats: 0.8 }),
            0.6,
            null,
            0.3,
            new Map(),
            null,
            strict,
        );
        assert.notEqual(high.status, 'sorted', 'a stricter folder wants more than 0.8');
    });
    it('leaves a folder without a rule exactly as it was', async () => {
        const d = await descend(
            children,
            scorer({ Dogs: 0.9 }),
            0.6,
            null,
            0.3,
            new Map(),
            null,
            new Map(),
        );
        assert.equal(d.category?.name, 'Dogs');
    });
});

describe('avoidFactor', () => {
    it('is 1 with nothing to avoid and 0 when avoided things dominate', () => {
        assert.equal(avoidFactor([]), 1);
        assert.equal(avoidFactor([0, 0]), 1);
        assert.equal(avoidFactor([1 / AVOID_WEIGHT]), 0);
        assert.equal(avoidFactor([0.9]), 0);
    });
    it('falls as more of the avoided phrases show up', () => {
        assert.ok(avoidFactor([0.1]) > avoidFactor([0.2]));
    });
});
