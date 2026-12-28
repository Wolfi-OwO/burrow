import { config } from '../config/index.ts';
import { BadRequestError, NotFoundError, ServiceUnavailableError } from '../lib/errors.ts';
import { llmHealthy, streamCompletion } from '../lib/llm-client.ts';
import type { LlmMessage } from '../lib/llm-client.ts';
import { logger } from '../lib/logger.ts';
import { ReplyStream } from '../lib/reply-stream.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import type { ChatAction, ChatMessage } from '../repository/chat.repository.ts';
import { chatRepository } from '../repository/chat.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';
import { parseRequest } from '../lib/chat-request.ts';
import { answerCount, parseCountQuestion } from '../lib/count-question.ts';
import { answerFileQuestion, parseFileQuestion } from '../lib/file-question.ts';
import { parseOutline } from '../lib/outline.ts';
import { finalReply, yesOrNo } from './chat-text.ts';
import { HISTORY, TURN_SCHEMA, systemPrompt } from './chat-prompt.ts';
import type { DriveSummary } from './chat-prompt.ts';
import { execute, perform } from './chat-actions.ts';
import { answerRequest } from './chat-requests.ts';
import type { RawAction } from './chat-actions.ts';
import { acquire } from './chat-queue.ts';

/** What the page is told while an answer is being made. */
export type ChatEvent =
    | { type: 'queued'; position: number }
    | { type: 'delta'; text: string }
    | { type: 'action'; action: ChatAction }
    | { type: 'done'; message: ChatMessage };

export const chatService = {
    async status(): Promise<{ enabled: boolean; ready: boolean }> {
        return { enabled: Boolean(config.llm.url), ready: await llmHealthy() };
    },

    /** The person's yes or no to one waiting action of one message. @returns The action as it stands afterwards. */
    async resolveAction(
        userId: string,
        messageId: string,
        index: number,
        decision: 'confirm' | 'decline',
        ids?: string[],
    ): Promise<ChatAction> {
        const message = await chatRepository.find(userId, messageId);
        const action = message?.actions[index];
        if (!message || !action) throw new NotFoundError('That action does not exist.');
        if (action.status !== 'pending')
            throw new BadRequestError('That action was already answered.');
        const result: ChatAction =
            decision === 'confirm'
                ? await execute(userId, action, ids)
                : { ...action, status: 'declined', detail: 'Left as it was.' };
        await chatRepository.setActions(
            userId,
            messageId,
            message.actions.map((a, i) => (i === index ? result : a)),
        );
        return result;
    },

    history(userId: string): Promise<ChatMessage[]> {
        return chatRepository.recent(userId, 60);
    },

    clear(userId: string): Promise<void> {
        return chatRepository.clear(userId);
    },

    /**
     * One turn: the person's message goes in, the answer streams out through `emit`, and whatever the assistant
     * decided to do (new folders, learned phrases) is done and reported as cards.
     */
    async turn(
        userId: string,
        text: string,
        signal: AbortSignal,
        emit: (event: ChatEvent) => void,
    ): Promise<void> {
        // A bare yes or no answers the cards that wait for one, without asking the model what it means.
        const decision = yesOrNo(text);
        if (decision) {
            const recent = await chatRepository.recent(userId, 12);
            const last = [...recent].reverse().find((m) => m.role === 'assistant');
            const waiting = (last?.actions ?? [])
                .map((a, index) => ({ a, index }))
                .filter(({ a }) => a.status === 'pending')
                // Deleting cannot be undone: a typed "yes" is not enough, it takes the button under the pictures.
                .filter(({ a }) => decision === 'decline' || a.type !== 'delete_matching');
            await chatRepository.add(userId, 'user', text);
            const results: ChatAction[] = [];
            if (last)
                for (const { index } of waiting) {
                    const result = await chatService.resolveAction(
                        userId,
                        last.id,
                        index,
                        decision,
                    );
                    results.push(result);
                    emit({ type: 'action', action: result });
                }
            const reply =
                waiting.length === 0
                    ? 'Nothing is waiting for a yes right now.'
                    : decision === 'confirm'
                      ? 'Done.'
                      : 'Left as it is.';
            emit({ type: 'delta', text: reply });
            emit({
                type: 'done',
                message: await chatRepository.add(userId, 'assistant', reply, results),
            });
            return;
        }
        // Questions about what is in the pictures are understood by code: the small model gets them wrong too often.
        const names = (await categoryRepository.listAll(userId)).map((c) => c.name);
        const request = parseRequest(text, names);
        if (request) {
            await chatRepository.add(userId, 'user', text);
            const answer = await answerRequest(userId, request, (action) =>
                emit({ type: 'action', action }),
            );
            emit({ type: 'delta', text: answer.reply });
            emit({
                type: 'done',
                message: await chatRepository.add(
                    userId,
                    'assistant',
                    answer.reply,
                    answer.actions,
                ),
            });
            return;
        }
        // "How many pictures are in review?" is answered from the database, with or without the model running.
        const counting = parseCountQuestion(text, names);
        if (counting) {
            const tree = await categoryRepository.listTree(userId);
            const total = (await fileRepository.typeCounts(userId)).all ?? 0;
            const reply = answerCount(counting, {
                total,
                unsorted: total - (await fileRepository.filedCount(userId)),
                review: await fileRepository.reviewCount(userId),
                folders: new Map(tree.map((c) => [c.name.toLowerCase(), c.fileCount])),
                tree: tree.map((c) => ({ name: c.name, depth: c.depth, count: c.fileCount })),
            });
            await chatRepository.add(userId, 'user', text);
            emit({ type: 'delta', text: reply });
            emit({
                type: 'done',
                message: await chatRepository.add(userId, 'assistant', reply, []),
            });
            return;
        }
        // "What's my biggest image?" is about single files, which the model never sees: answered from the database.
        const asking = parseFileQuestion(text);
        if (asking) {
            const rows =
                asking.kind === 'rank'
                    ? await fileRepository.ranked(userId, asking.order, asking.type, asking.limit)
                    : await fileRepository.search(userId, asking.terms, asking.limit);
            const reply = answerFileQuestion(
                asking,
                rows.map((f) => ({
                    name: f.name,
                    size: f.size,
                    mime: f.mime,
                    folder: f.categoryPath.join(' > '),
                    place: f.place ?? null,
                    createdAt: f.createdAt,
                })),
            );
            await chatRepository.add(userId, 'user', text);
            emit({ type: 'delta', text: reply });
            emit({
                type: 'done',
                message: await chatRepository.add(userId, 'assistant', reply, []),
            });
            return;
        }
        const outline = parseOutline(text);
        const needsModel = !outline || outline.question !== '';
        if (needsModel && (!config.llm.url || !(await llmHealthy())))
            throw new ServiceUnavailableError('The assistant is not running right now.');
        await chatRepository.add(userId, 'user', text);

        const built: ChatAction[] = [];
        if (outline) {
            // A drawn tree is built exactly as drawn, without asking the model to retype it.
            const pool = await categoryRepository.listAll(userId);
            for (const folder of outline.folders)
                built.push(
                    await perform(
                        userId,
                        {
                            type: 'create_category',
                            name: folder.name,
                            parent: folder.parent,
                            phrase: '',
                            content: '',
                        },
                        pool,
                        (action) => emit({ type: 'action', action }),
                    ),
                );
            if (outline.question === '') {
                const made = built.filter((r) => r.status === 'done').length;
                const reply =
                    made === 0
                        ? 'Everything in that tree was already there.'
                        : `I built your tree: ${String(made)} new folder${made === 1 ? '' : 's'}.`;
                emit({ type: 'delta', text: reply });
                emit({
                    type: 'done',
                    message: await chatRepository.add(userId, 'assistant', reply, built),
                });
                return;
            }
        }

        // Which place in the line is not known across replicas; the page only needs to know it has to wait.
        const release = await acquire(() => emit({ type: 'queued', position: 1 }), signal);
        try {
            const pool = await categoryRepository.listAll(userId);
            const hints = await chatRepository.hintsByCategory(userId);
            const tree = await categoryRepository.listTree(userId);
            const total = (await fileRepository.typeCounts(userId)).all ?? 0;
            const drive: DriveSummary = {
                counts: new Map(tree.map((c) => [c.id, c.fileCount])),
                total,
                unsorted: total - (await fileRepository.filedCount(userId)),
                review: await fileRepository.reviewCount(userId),
                places: await fileRepository.topPlaces(userId, 12),
            };
            const history = await chatRepository.recent(userId, HISTORY);
            // The tree is already built; the model only answers what was asked next to it.
            if (outline && history.length > 0)
                history[history.length - 1] = {
                    ...history[history.length - 1],
                    content: `${outline.question} (My folder tree is already made.)`,
                } as (typeof history)[number];
            const messages: LlmMessage[] = [
                { role: 'system', content: systemPrompt(pool, hints, drive) },
                ...history.map((m) => ({ role: m.role, content: m.content })),
            ];

            const reply = new ReplyStream();
            let json = '';
            for await (const piece of streamCompletion(messages, TURN_SCHEMA, signal)) {
                json += piece;
                const shown = reply.push(piece);
                if (shown !== '') emit({ type: 'delta', text: shown });
            }

            let turn: { reply: string; actions: RawAction[] };
            try {
                turn = JSON.parse(json) as { reply: string; actions: RawAction[] };
            } catch {
                // Cut off by the length limit: keep what was said, do nothing.
                logger.warn('assistant answer did not parse; no actions taken');
                turn = { reply: '', actions: [] };
            }
            const results: ChatAction[] = [...built];
            for (const raw of turn.actions.slice(0, 8))
                results.push(
                    await perform(userId, raw, pool, (action) => emit({ type: 'action', action })),
                );

            const message = await chatRepository.add(
                userId,
                'assistant',
                finalReply(turn.reply, results),
                results,
            );
            emit({ type: 'done', message });
        } finally {
            await release();
        }
    },
};
