import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { answerFileQuestion, parseFileQuestion, readable } from '../../src/lib/file-question.ts';

describe('file questions', () => {
    it('reads the messages that went wrong for a real user', () => {
        for (const text of [
            "What's the biggest image I have?",
            "What's the biggest image I have of size",
        ]) {
            const q = parseFileQuestion(text);
            assert.equal(q?.kind, 'rank');
            assert.equal(q?.order, 'size_desc');
            assert.equal(q?.type, 'image');
        }
    });

    it('knows smallest, newest, oldest, a count, a type, and German', () => {
        assert.equal(parseFileQuestion('smallest video?')?.order, 'size_asc');
        assert.equal(parseFileQuestion('my newest files')?.order, 'new');
        assert.equal(parseFileQuestion('oldest pdf')?.type, 'document');
        assert.equal(parseFileQuestion('top 5 biggest photos')?.limit, 5);
        const de = parseFileQuestion('Was ist mein größtes Bild?');
        assert.equal(de?.order, 'size_desc');
        assert.equal(de?.german, true);
    });

    it('finds a file by name', () => {
        assert.equal(parseFileQuestion('where is my passport scan')?.terms, 'passport scan');
        assert.equal(
            parseFileQuestion('do I have a file named invoice 2024?')?.terms,
            'invoice 2024',
        );
    });

    it('leaves everything else to the other handlers and the model', () => {
        for (const text of [
            'make a folder Cars',
            'what is the biggest folder',
            'how many pictures do I have',
            'put the pictures of dogs into Pets',
            'hello',
        ])
            assert.equal(parseFileQuestion(text), null, text);
    });

    it('answers from the rows it is given and never invents one', () => {
        const q = parseFileQuestion("What's the biggest image I have?")!;
        const row = {
            name: 'trip.png',
            size: 4_404_019,
            mime: 'image/png',
            folder: 'Travel > Italy',
            place: null,
            createdAt: new Date('2026-01-02T00:00:00Z'),
        };
        const text = answerFileQuestion(q, [row, { ...row, name: 'b.png', size: 100 }]);
        assert.match(text, /^Your biggest image is trip\.png \(4\.2 MB, Travel > Italy\)/);
        assert.match(text, /2\. b\.png: 100 B/);
        assert.match(answerFileQuestion(q, []), /no image/);
        assert.equal(readable(1536), '1.5 KB');
    });
});
