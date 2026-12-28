import type { Category } from '../models/category.model.ts';
import type { ChatAction } from '../repository/chat.repository.ts';

/** The model's text becomes a folder name or a scored phrase: no control characters, one line, bounded. */
export function clean(text: string, max: number): string {
    return text.replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Finds a folder by name, or by "A > B" path (the last part decides), shallowest first. */
export function find(pool: Category[], wanted: string): Category | null {
    const whole = wanted.trim().toLowerCase();
    if (whole.includes('>')) {
        const byId = new Map(pool.map((c) => [c.id, c]));
        const full = pool.find((c) => {
            const names: string[] = [];
            for (
                let n: Category | undefined = c;
                n;
                n = n.parentId === null ? undefined : byId.get(n.parentId)
            )
                names.unshift(n.name.toLowerCase());
            return (
                names.join(' > ') ===
                whole
                    .split('>')
                    .map((p) => p.trim())
                    .join(' > ')
            );
        });
        if (full) return full;
    }
    const literal = pool.find((c) => c.name.toLowerCase() === whole);
    if (literal) return literal;
    const last = wanted.split('>').pop()?.trim().toLowerCase();
    if (!last) return null;
    return (
        pool
            .filter((c) => c.name.toLowerCase() === last)
            .sort((a, b) => a.path.length - b.path.length)[0] ?? null
    );
}

export const plural = (n: number, one: string, many: string): string =>
    `${String(n)} ${n === 1 ? one : many}`;

/**
 * What the assistant says in the end. The model writes its sentence before anything is searched, so for a picture search
 * it can only guess ("I found 66 pictures and moved them"). The sentence is therefore the server's own, built from what
 * the search actually found and from the fact that nothing has moved yet.
 */
export const YES =
    /^\s*(yes|yep|yeah|yup|sure|ok|okay|do it|go ahead|confirm|please do|ja|klar|mach es|mach|passt)[\s.!]*$/i;
export const NO =
    /^\s*(no|nope|nah|cancel|stop|keep it|keep them|keep it as it is|nein|lass es|lass)[\s.!]*$/i;

/** @returns Whether a message is nothing but a yes or a no, which answers the cards that wait for one. */
export function yesOrNo(text: string): 'confirm' | 'decline' | null {
    if (YES.test(text)) return 'confirm';
    if (NO.test(text)) return 'decline';
    return null;
}

/** The model sometimes says it did something without listing any action; nothing happened then, so it is not repeated. */
export const CLAIM =
    /\b(I|I've|I have)\b[^.?!]*\b(moved|created|filed|removed|deleted|renamed|unsorted|made|added|found \d+)\b|\b(have been|has been|was|were) (moved|created|filed|removed|deleted|renamed)\b/i;

export function finalReply(modelReply: string, results: ChatAction[]): string {
    if (results.length === 0 && CLAIM.test(modelReply))
        return 'I have not changed anything yet. Tell me what to do, for example "put the pictures of snowy mountains into Nature", and I will show you what I found to confirm.';
    const deleting = results.find((r) => r.type === 'delete_matching' && r.status === 'pending');
    if (deleting)
        return `I found ${plural(deleting.fileIds?.length ?? 0, 'picture', 'pictures')}. Check them below, untick what should stay, then delete; nothing is deleted yet.`;
    const matching = results.filter((r) => r.type === 'add_matching');
    if (matching.length === 0) return modelReply.trim() === '' ? 'Done.' : modelReply.trim();
    const pending = matching.filter((r) => r.status === 'pending');
    if (pending.length === 0) return 'I could not find pictures for that. The card below says why.';
    const counts = pending.map(
        (r) => `${plural(r.fileIds?.length ?? 0, 'picture', 'pictures')} for ${r.label}`,
    );
    return `I found ${counts.join(' and ')}. Look at them below and confirm to file them; nothing has moved yet.`;
}
