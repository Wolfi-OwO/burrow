import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseRange, parseRequest } from '../../src/lib/chat-request.ts';

const folders = ['Pictures', 'Trips', 'Nature', 'Dogs', 'Chats'];

/** The steps as short strings: kind, subject, then where from and where to. */
const read = (text: string): string[] | null =>
    parseRequest(text, folders)?.steps.map((s) =>
        'topic' in s
            ? [
                  s.kind,
                  s.topic?.label ?? (s.range ? '' : 'them'),
                  s.range?.label,
                  s.folder ? `in:${s.folder}` : '',
                  s.target ? `to:${s.target}` : '',
              ]
                  .filter(Boolean)
                  .join(' ')
            : s.kind,
    ) ?? null;

const EXPECTED: [string, string[]][] = [
    ['Can you please check how much pictures include chats?', ['count chats']],
    [
        'No I mean analyse the pictures and find out how many images have chats/messages.',
        ['count chats'],
    ],
    ['how many of my screenshots show conversations', ['count chats']],
    ['count the whatsapp screenshots', ['count chats']],
    ['how many pictures of dogs do I have?', ['count dogs']],
    ['show me photos with cats', ['show cats']],
    ['find all receipts', ['show receipts']],
    ['search for pictures of a red bicycle', ['show red bicycle']],
    ['how many pictures show my garden?', ['count garden']],
    ['show me pictures of mountains in Trips', ['show mountains in:Trips']],
    ['delete all screenshots with chat messages', ['delete chats']],
    ['please get rid of the memes', ['delete memes']],
    ['find the screenshots with chats and delete them', ['delete chats']],
    ['delete the receipts in Nature', ['delete receipts in:Nature']],
    ['delete them', ['delete them']],
    ['move those into Chats', ['move them to:Chats']],
    ['move all cat pictures to a new folder called Cats', ['move cats to:Cats']],
    ['put the beach photos into Holidays', ['move the beach to:Holidays']],
    [
        'move the mountain pictures into Alps and then delete the memes',
        ['move mountains to:Alps', 'delete memes'],
    ],
    [
        'how many pictures have food, and show me the selfies; also count the pictures of documents',
        ['count food', 'show selfies', 'count documents'],
    ],
    ['how many pictures are from 2024?', ['count 2024']],
    ['show me dog photos from last year', ['show dogs last year']],
    ['delete the screenshots from March 2025', ['delete screenshots March 2025']],
    ['how much storage do I use?', ['storage']],
    ['how many videos and pdfs do I have?', ['types']],
    ['which places are in my pictures?', ['places']],
    ['what did I share?', ['shares']],
    ['do I have duplicate pictures?', ['duplicates']],
    ['can you undo the delete?', ['undo']],
    ['What can you do?', ['help']],
    ['Wie viele Bilder enthalten Chats?', ['count chats']],
    ['Zeig mir Fotos von Hunden', ['show dogs']],
    ['Lösche alle Screenshots mit Chatnachrichten', ['delete chats']],
    ['Verschiebe die Bergfotos und Berge nach Alpen', ['move mountains to:Alpen']],
    ['Kannst du bitte die Rechnungen löschen?', ['delete receipts']],
];

/** Everything that is about folders, files by name or plain talk stays with the other parsers and the model. */
const LEFT_ALONE = [
    'how many pictures are in review?',
    'how many pictures do I have?',
    'how many pictures are in Dogs?',
    'how many files are in Pictures?',
    'how many unsorted pictures do I have',
    'remove the folder Chats',
    'delete all folders',
    'delete the Dogs category',
    'Make a folder Cars with Audi and BMW inside.',
    'Unsort everything and then remove all folders.',
    'Pets is for my dog Rex, a brown labrador.',
    'what is my biggest screenshot?',
    'Draw a diagram of how chats work',
    'write a list of dog names',
    'How does sorting work?',
    'show me the structure of Trips',
    'find chats and make me a sandwich then rename Trips to Travel',
    'Hi there',
];

describe('what the assistant understands without the model', () => {
    for (const [text, steps] of EXPECTED) it(text, () => assert.deepEqual(read(text), steps));
    for (const text of LEFT_ALONE)
        it(`leaves alone: ${text}`, () => assert.equal(read(text), null));
    it('reads dates relative to today', () => {
        const now = new Date('2026-01-15T00:00:00Z');
        assert.equal(parseRange('from last month', now)?.from.toISOString().slice(0, 7), '2025-12');
        assert.equal(parseRange('photos in December', now)?.label, 'December 2025');
        assert.equal(parseRange('I may delete some', now), null);
    });
});

/** subject as people write it, German form, and the label it must be read as */
const SUBJECTS: [string, string, string][] = [
    ['chats', 'Chats', 'chats'],
    ['receipts', 'Rechnungen', 'receipts'],
    ['memes', 'Memes', 'memes'],
    ['selfies', 'Selfies', 'selfies'],
    ['dogs', 'Hunden', 'dogs'],
    ['cats', 'Katzen', 'cats'],
    ['cars', 'Autos', 'cars'],
    ['food', 'Essen', 'food'],
    ['mountains', 'Bergen', 'mountains'],
    ['snow', 'Schnee', 'snow'],
    ['sunsets', 'Sonnenuntergängen', 'sunsets'],
    ['flowers', 'Blumen', 'flowers'],
    ['people', 'Menschen', 'people'],
    ['documents', 'Dokumenten', 'documents'],
];

const PHRASINGS: [kind: string, build: (english: string, german: string) => string][] = [
    ['count', (s) => `how many pictures of ${s} do I have?`],
    ['count', (s) => `how much pictures include ${s}`],
    ['count', (s) => `Can you please check how many images have ${s}?`],
    ['count', (s) => `count the photos with ${s}`],
    ['count', (_s, g) => `Wie viele Bilder mit ${g} habe ich?`],
    ['show', (s) => `show me pictures of ${s}`],
    ['show', (s) => `find all photos with ${s}`],
    ['show', (s) => `could you search for images showing ${s}?`],
    ['show', (_s, g) => `Zeig mir Fotos mit ${g}`],
    ['delete', (s) => `delete all pictures of ${s}`],
    ['delete', (s) => `please remove the images with ${s}`],
    ['delete', (s) => `find photos of ${s} and delete them`],
    ['delete', (_s, g) => `Lösche alle Bilder mit ${g}`],
];

describe('every way of asking, for every subject', () => {
    for (const [english, german, label] of SUBJECTS)
        for (const [kind, build] of PHRASINGS) {
            const text = build(english, german);
            it(text, () => assert.deepEqual(read(text), [`${kind} ${label}`]));
        }
    for (const [english, , label] of SUBJECTS) {
        const move = `move the pictures of ${english} into Keep`;
        it(move, () => assert.deepEqual(read(move), [`move ${label} to:Keep`]));
        const scoped = `how many pictures of ${english} are in Trips?`;
        it(scoped, () => assert.deepEqual(read(scoped), [`count ${label} in:Trips`]));
        const two = `show me pictures of ${english} and then delete the memes`;
        it(two, () => assert.deepEqual(read(two), [`show ${label}`, 'delete memes']));
    }
    // Small talk, folder work and questions about single files must never turn into a search or a deletion.
    for (const [english] of SUBJECTS)
        for (const text of [
            `${english} are great`,
            `make a folder for ${english}`,
            `teach Nature that ${english} belong there`,
            `remove the folder ${english}`,
            `draw a diagram about ${english}`,
        ])
            it(`leaves alone: ${text}`, () => assert.equal(read(text), null));
    for (const [english, german, label] of SUBJECTS) {
        for (const text of [
            `copy the pictures of ${english} into Keep`,
            `copy my ${english} photos to Keep`,
            `kopiere die Bilder von ${german} nach Keep`,
        ])
            it(text, () => {
                const [step] = parseRequest(text, folders)?.steps ?? [];
                assert.ok(step && 'topic' in step);
                assert.deepEqual(
                    [step.kind, step.topic?.label, step.target, step.copy],
                    ['move', label, 'Keep', true],
                );
            });
        it(`move is not a copy: ${english}`, () => {
            const [step] = parseRequest(
                `move the pictures of ${english} into Keep`,
                folders,
            )!.steps;
            assert.ok(step && 'topic' in step && step.copy === undefined);
        });
    }
});
