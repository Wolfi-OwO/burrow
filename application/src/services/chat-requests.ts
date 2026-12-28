import { config } from '../config/index.ts';
import { logger } from '../lib/logger.ts';
import { readable } from '../lib/file-question.ts';
import { findPictures } from '../lib/picture-search.ts';
import type { Parsed, Request } from '../lib/chat-request.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import type { ChatAction } from '../repository/chat.repository.ts';
import { chatRepository } from '../repository/chat.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { shareService } from './share-service.ts';
import { perform } from './chat-actions.ts';
import { plural } from './chat-text.ts';

export interface Answer {
    reply: string;
    actions: ChatAction[];
}

type Search = Extract<Request, { topic: unknown }>;

const HELP = {
    en: [
        'You can ask me things like:',
        '- "How many pictures include chats?"',
        '- "Show me photos of dogs from last year"',
        '- "Delete the receipts in Trips" (you check them first)',
        '- "Move the mountain pictures into Alps and then delete the memes"',
        '- "How much storage do I use?", "What did I share?", "Which places are in my pictures?"',
        '- Folders: create, rename, teach, unsort and remove them, or draw me a tree.',
        '- I can also write documents and diagrams as files.',
    ].join('\n'),
    de: [
        'Du kannst mich zum Beispiel fragen:',
        '- "Wie viele Bilder enthalten Chats?"',
        '- "Zeig mir Fotos von Hunden vom letzten Jahr"',
        '- "Lösche die Rechnungen" (du prüfst sie vorher)',
        '- "Verschiebe die Bergfotos nach Alpen und dann lösche die Memes"',
        '- "Wie viel Speicher brauche ich?", "Was habe ich geteilt?"',
        '- Ordner anlegen, umbenennen, trainieren, leeren und entfernen.',
    ].join('\n'),
};

/** The pictures the last answer listed, which "them" points at. */
async function listed(userId: string): Promise<string[]> {
    const recent = await chatRepository.recent(userId, 12);
    for (const message of [...recent].reverse())
        for (const action of [...message.actions].reverse())
            if (action.fileIds && action.fileIds.length > 0) return action.fileIds;
    return [];
}

async function search(
    userId: string,
    step: Search,
    german: boolean,
    emit: (action: ChatAction) => void,
): Promise<Answer> {
    const say = (en: string, de: string): Answer => ({ reply: german ? de : en, actions: [] });
    const card = (reply: string, action: ChatAction): Answer => {
        emit(action);
        return { reply, actions: [action] };
    };
    const pool = await categoryRepository.listAll(userId);
    const folder = step.folder
        ? pool.find((c) => c.name.toLowerCase() === step.folder?.toLowerCase())
        : undefined;
    const what = [step.topic?.label, step.range ? `from ${step.range.label}` : '']
        .filter(Boolean)
        .join(' ');

    let ids: string[];
    if (!step.topic && !step.range) {
        ids = await listed(userId);
        if (ids.length === 0)
            return say(
                'I have not listed any pictures yet. Tell me what they show.',
                'Ich habe noch keine Bilder aufgelistet. Sag mir, was darauf ist.',
            );
    } else {
        try {
            ids = await findPictures(userId, {
                phrase: step.topic?.phrase ?? null,
                under: folder?.id ?? null,
                range: step.range,
            });
        } catch (error) {
            logger.warn({ err: error }, 'picture search is not available');
            return say(
                'The picture search is not available right now.',
                'Die Bildersuche ist gerade nicht erreichbar.',
            );
        }
    }
    const n = ids.length;
    const where = folder ? ` in ${folder.name}` : '';
    if (n === 0) {
        const unread = await fileRepository.unreadPictures(userId);
        return say(
            `I found no pictures of ${what || 'that'}${where}.${unread > 0 ? ` ${plural(unread, 'picture has', 'pictures have')} not been looked at yet.` : ''}`,
            `Ich habe keine passenden Bilder gefunden (${what})${where}.`,
        );
    }
    const found = plural(n, 'picture', 'pictures');
    const about = what || 'your selection';
    if (step.kind === 'count' || step.kind === 'show')
        return card(
            german
                ? `Ich finde ${String(n)} Bilder (${about})${where}. Die Bildsuche schätzt, schau sie dir also kurz an. Sag "lösch sie" oder "verschiebe sie nach …".`
                : `I found ${found} that look like ${about}${where}. A picture search can be wrong, so have a look. You can say "delete them" or "move them to …".`,
            {
                type: 'find_matching',
                status: 'done',
                label: about,
                detail: found,
                fileIds: ids,
            },
        );
    if (step.kind === 'delete')
        return card(
            german
                ? 'Prüfe sie unten: erst der Knopf löscht.'
                : 'Check them below: nothing is deleted until you press the button.',
            {
                type: 'delete_matching',
                status: 'pending',
                label: folder?.name ?? 'Whole drive',
                detail: `${found} (${about}). Deleting cannot be undone, so untick any you want to keep.`,
                fileIds: ids.slice(0, config.find.max),
            },
        );
    const name = step.target ?? '';
    let target = pool.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (!target) {
        const made = await perform(
            userId,
            { type: 'create_category', name, parent: '', phrase: '', content: '' },
            pool,
        );
        if (made.categoryId === undefined) return { reply: made.detail ?? '', actions: [made] };
        emit(made);
        target = (await categoryRepository.listAll(userId)).find((c) => c.id === made.categoryId);
    }
    if (!target) return say('That folder could not be made.', 'Der Ordner ging nicht.');
    const [reply, into] = step.copy
        ? german
            ? [`Bestätige unten, dann liegen Kopien in ${target.name}.`, 'are copied into it']
            : [`Confirm below and copies go into ${target.name}.`, 'are copied into it']
        : german
          ? [`Bestätige unten, dann wandern sie nach ${target.name}.`, 'go into it']
          : [`Confirm below and they move into ${target.name}.`, 'go into it'];
    return card(reply, {
        type: 'add_matching',
        status: 'pending',
        label: target.name,
        detail: `${found} (${about}) ${into}.`,
        ...(step.copy ? { copy: true } : {}),
        categoryId: target.id,
        fileIds: ids,
    });
}

async function fact(userId: string, kind: Request['kind'], german: boolean): Promise<string> {
    switch (kind) {
        case 'help':
            return german ? HELP.de : HELP.en;
        case 'storage': {
            const bytes = readable(await fileRepository.totalSize(userId));
            return german ? `Deine Dateien brauchen ${bytes}.` : `Your files take up ${bytes}.`;
        }
        case 'types': {
            const counts = Object.entries(await fileRepository.typeCounts(userId))
                .filter(([type, n]) => type !== 'all' && n > 0)
                .map(([type, n]) => `- ${type}: ${String(n)}`);
            return counts.length > 0
                ? `${german ? 'Deine Dateien nach Art:' : 'Your files by type:'}\n${counts.join('\n')}`
                : german
                  ? 'Du hast noch keine Dateien.'
                  : 'You have no files yet.';
        }
        case 'places': {
            const places = await fileRepository.places(userId, 12);
            return places.length > 0
                ? `${german ? 'Am häufigsten in deinen Bildern:' : 'Most common in your pictures:'}\n${places.map((p) => `- ${p.place} (${String(p.count)})`).join('\n')}`
                : german
                  ? 'Ich kenne noch keine Orte in deinen Bildern.'
                  : 'I know no places in your pictures yet.';
        }
        case 'shares': {
            const live = (await shareService.listMine(userId)).filter(
                (s) => !s.revoked && !s.expired,
            );
            if (live.length === 0)
                return german ? 'Du teilst gerade nichts.' : 'You are not sharing anything.';
            return `${german ? 'Aktive Links:' : 'Your active links:'}\n${live
                .slice(0, 15)
                .map(
                    (s) =>
                        `- ${s.name} (${s.access === 'link' ? 'anyone with the link' : `${String(s.users.length)} people`})`,
                )
                .join('\n')}`;
        }
        case 'duplicates':
            return german
                ? 'Doppelte findest du auf der Seite "Duplicates": dort vergleichst du sie und entscheidest, was bleibt.'
                : 'The Duplicates page finds them: compare each pair there and decide what stays.';
        default:
            return german
                ? 'Gelöschte Dateien kann ich nicht zurückholen, Löschen ist endgültig. Verschieben lässt sich jederzeit rückgängig machen.'
                : 'I cannot bring deleted files back: deleting is final. Moving can always be reversed.';
    }
}

/** Carries out the steps in order; each "them" sees what the steps before it listed. */
export async function answerRequest(
    userId: string,
    parsed: Parsed,
    emit: (action: ChatAction) => void,
): Promise<Answer> {
    const replies: string[] = [];
    const actions: ChatAction[] = [];
    for (const step of parsed.steps.slice(0, 5)) {
        const answer =
            'topic' in step
                ? await search(userId, step, parsed.german, emit)
                : { reply: await fact(userId, step.kind, parsed.german), actions: [] };
        replies.push(answer.reply);
        actions.push(...answer.actions);
    }
    return { reply: replies.join('\n\n'), actions };
}
