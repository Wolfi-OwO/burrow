import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles, ScanSearch, X } from 'lucide-react';
import { useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

import { api } from '../lib/api.ts';
import { FILE_KINDS } from '../lib/types.ts';
import type { CategoryRule, FileItem } from '../lib/types.ts';
import { Dialog, ProtectedImage, Spinner, useToast } from './ui.tsx';

const EMPTY: CategoryRule = {
    extensions: [],
    kinds: [],
    strict: true,
    nameContains: [],
    description: '',
    lookFor: [],
    avoid: [],
    minConfidence: null,
    catchAll: false,
};

interface RuleReply {
    rule: CategoryRule | null;
    /** What the folder's name alone already makes it: "Word" takes Word files, "Video" takes videos. */
    impliedByName: { extensions: string[]; kinds: string[]; strict: boolean } | null;
}
interface Candidate {
    file: FileItem;
    similarity: number;
}

/** A list of short phrases typed one at a time: Enter or a comma adds, the x removes. */
function Phrases({
    label,
    hint,
    value,
    onChange,
    placeholder,
}: {
    label: string;
    hint: string;
    value: string[];
    onChange: (next: string[]) => void;
    placeholder: string;
}): ReactNode {
    const [draft, setDraft] = useState('');
    const add = (): void => {
        const word = draft.trim().replace(/,$/, '');
        if (word && !value.includes(word)) onChange([...value, word]);
        setDraft('');
    };
    return (
        <label className="rule-field">
            <span className="rule-label">{label}</span>
            <span className="muted small">{hint}</span>
            {value.length > 0 ? (
                <ul className="chips">
                    {value.map((word) => (
                        <li className="chip" key={word}>
                            {word}
                            <button
                                type="button"
                                aria-label={`Remove ${word}`}
                                onClick={() => onChange(value.filter((w) => w !== word))}
                            >
                                <X size={12} />
                            </button>
                        </li>
                    ))}
                </ul>
            ) : null}
            <input
                value={draft}
                placeholder={placeholder}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={add}
                onKeyDown={(e: KeyboardEvent) => {
                    if (e.key === 'Enter' || e.key === ',') {
                        e.preventDefault();
                        add();
                    }
                }}
            />
        </label>
    );
}

/**
 * What a folder takes in beyond its name: file types, words in the name, what the picture model should look for and
 * avoid, how sure it must be, and the "find more like these" pass over pictures that are still unsorted.
 */
export function CategoryRulesDialog({
    id,
    name,
    onClose,
}: {
    id: number;
    name: string;
    onClose: () => void;
}): ReactNode {
    const toast = useToast();
    const client = useQueryClient();
    const [draft, setDraft] = useState<CategoryRule | null>(null);
    const [source, setSource] = useState<'model' | 'name' | null>(null);
    const loaded = useQuery({
        queryKey: ['rule', id],
        queryFn: () => api<RuleReply>('GET', `/api/categories/${String(id)}/rule`),
    });
    const rule = draft ?? loaded.data?.rule ?? EMPTY;
    const set = (patch: Partial<CategoryRule>): void => setDraft({ ...rule, ...patch });
    const implied = loaded.data?.impliedByName ?? null;

    const refresh = (): void => {
        for (const key of ['rule', 'files', 'tree', 'review', 'sorting', 'types'])
            void client.invalidateQueries({ queryKey: [key] });
    };
    const save = useMutation({
        mutationFn: () => {
            // The rule that came back from the server carries the folder's id; the save route takes the editable fields only.
            // Sending the id too made the server answer "Validation failed." for every folder that already had filters.
            const { categoryId: _folder, ...editable } = rule as CategoryRule & {
                categoryId?: number;
            };
            return api('PUT', `/api/categories/${String(id)}/rule`, editable);
        },
        onSuccess: () => {
            refresh();
            toast.say('Filters saved. "Sort all now" looks at unsorted files again with them.');
            onClose();
        },
        onError: (e: Error) => toast.say(e.message),
    });
    const clear = useMutation({
        mutationFn: () => api('DELETE', `/api/categories/${String(id)}/rule`),
        onSuccess: () => {
            setDraft(null);
            refresh();
            toast.say('Filters removed. The folder is sorted by its name again.');
            onClose();
        },
        onError: (e: Error) => toast.say(e.message),
    });
    const analyse = useMutation({
        mutationFn: () =>
            api<{ proposal: CategoryRule & { source: 'model' | 'name' } }>(
                'POST',
                `/api/categories/${String(id)}/analyse`,
            ),
        onSuccess: ({ proposal }) => {
            // Only the descriptive parts are taken over; the person's own limits and bar stay as they are.
            set({
                description: proposal.description || rule.description,
                lookFor: [...new Set([...rule.lookFor, ...proposal.lookFor])],
                avoid: [...new Set([...rule.avoid, ...proposal.avoid])],
                extensions: [...new Set([...rule.extensions, ...proposal.extensions])],
                nameContains: [...new Set([...rule.nameContains, ...proposal.nameContains])],
            });
            setSource(proposal.source);
        },
        onError: (e: Error) => toast.say(e.message),
    });

    const similar = useQuery({
        queryKey: ['similar', id],
        queryFn: () =>
            api<{ candidates: Candidate[] }>('GET', `/api/categories/${String(id)}/similar`),
        enabled: false,
    });
    const [chosen, setChosen] = useState<Set<string>>(new Set());
    const accept = useMutation({
        mutationFn: () =>
            api<{ filed: number }>('POST', `/api/categories/${String(id)}/similar`, {
                ids: [...chosen],
            }),
        onSuccess: ({ filed }) => {
            toast.say(
                `${String(filed)} file${filed === 1 ? '' : 's'} filed here. The sorter learned from them.`,
            );
            setChosen(new Set());
            refresh();
            void similar.refetch();
        },
        onError: (e: Error) => toast.say(e.message),
    });
    const candidates = similar.data?.candidates ?? [];
    const toggle = (fileId: string): void =>
        setChosen((prev) => {
            const next = new Set(prev);
            if (next.has(fileId)) next.delete(fileId);
            else next.add(fileId);
            return next;
        });
    const bar = rule.minConfidence;

    return (
        <Dialog title={`Filters for "${name}"`} onClose={onClose}>
            <div className="rules">
                <div className="rule-ai">
                    <button
                        className="btn"
                        disabled={analyse.isPending}
                        onClick={() => analyse.mutate()}
                    >
                        {analyse.isPending ? <Spinner /> : <ScanSearch size={16} />}
                        Let the AI look at this folder
                    </button>
                    <span className="muted small">
                        {source === 'model'
                            ? 'Filled in from the folder. Change anything, then save.'
                            : source === 'name'
                              ? 'No language model answered, so only the name was used.'
                              : 'It reads the name, the folders around it and the files inside, and proposes the words below.'}
                    </span>
                </div>

                <fieldset className="rule-group">
                    <legend>Which files may enter</legend>
                    {implied && !loaded.data?.rule ? (
                        <p className="muted small">
                            By its name this folder already takes only{' '}
                            {[...implied.extensions, ...implied.kinds].slice(0, 8).join(', ') ||
                                'its own kind'}
                            {implied.extensions.length + implied.kinds.length > 8 ? ' …' : ''}.
                        </p>
                    ) : null}
                    <Phrases
                        label="File endings"
                        hint="Like docx, xlsx, mp4. Only these endings go in."
                        value={rule.extensions}
                        onChange={(extensions) => set({ extensions })}
                        placeholder="docx, xlsx …"
                    />
                    <div className="rule-field">
                        <span className="rule-label">Kinds of file</span>
                        <div className="kind-picks" role="group" aria-label="Kinds of file">
                            {FILE_KINDS.map((k) => (
                                <label key={k.key} className="kind-pick">
                                    <input
                                        type="checkbox"
                                        checked={rule.kinds.includes(k.key)}
                                        onChange={(e) =>
                                            set({
                                                kinds: e.target.checked
                                                    ? [...rule.kinds, k.key]
                                                    : rule.kinds.filter((x) => x !== k.key),
                                            })
                                        }
                                    />
                                    {k.label}
                                </label>
                            ))}
                        </div>
                    </div>
                    <label className="rule-check">
                        <input
                            type="checkbox"
                            checked={rule.strict}
                            onChange={(e) => set({ strict: e.target.checked })}
                        />
                        <span>
                            Only these.{' '}
                            <span className="muted small">
                                Anything else stays out, even if the picture model thinks it fits.
                                Turn off to let pictures in by what they show.
                            </span>
                        </span>
                    </label>
                    <Phrases
                        label="Words in the file name"
                        hint="A file with one of these in its name goes here, e.g. invoice or rechnung."
                        value={rule.nameContains}
                        onChange={(nameContains) => set({ nameContains })}
                        placeholder="invoice …"
                    />
                </fieldset>

                <fieldset className="rule-group">
                    <legend>What the AI looks for in pictures</legend>
                    <label className="rule-field">
                        <span className="rule-label">Describe the folder</span>
                        <textarea
                            rows={2}
                            maxLength={500}
                            value={rule.description}
                            placeholder="Wolves in snow, any breed, photographs and drawings"
                            onChange={(e) => set({ description: e.target.value })}
                        />
                    </label>
                    <Phrases
                        label="Look for"
                        hint="What a picture in this folder shows. Each phrase counts."
                        value={rule.lookFor}
                        onChange={(lookFor) => set({ lookFor })}
                        placeholder="a wolf howling at the moon …"
                    />
                    <Phrases
                        label="Do not take"
                        hint="Things that look similar but do not belong. A picture that shows these scores lower here."
                        value={rule.avoid}
                        onChange={(avoid) => set({ avoid })}
                        placeholder="a husky, a plush toy …"
                    />
                    <label className="rule-field">
                        <span className="rule-label">
                            How sure it must be{' '}
                            <strong>
                                {bar === null ? 'standard' : `${String(Math.round(bar * 100))} %`}
                            </strong>
                        </span>
                        <span className="rule-bar">
                            <input
                                type="range"
                                min={20}
                                max={95}
                                step={5}
                                value={Math.round((bar ?? 0.6) * 100)}
                                onChange={(e) =>
                                    set({ minConfidence: Number(e.target.value) / 100 })
                                }
                            />
                            <button
                                type="button"
                                className="btn sm ghost"
                                disabled={bar === null}
                                onClick={() => set({ minConfidence: null })}
                            >
                                Standard
                            </button>
                        </span>
                        <span className="muted small">
                            Higher: fewer pictures, fewer mistakes. Lower: more pictures, some wrong
                            ones to review.
                        </span>
                    </label>
                </fieldset>

                <label className="rule-check">
                    <input
                        type="checkbox"
                        checked={rule.catchAll}
                        onChange={(e) => set({ catchAll: e.target.checked })}
                    />
                    <span>
                        Everything else goes here.{' '}
                        <span className="muted small">
                            Files no other folder claims land in this one instead of staying
                            unsorted. Only one folder can be this.
                        </span>
                    </span>
                </label>

                <fieldset className="rule-group">
                    <legend>Learn from the pictures already in this folder</legend>
                    <div className="rule-ai">
                        <button
                            className="btn ghost"
                            disabled={similar.isFetching}
                            onClick={() => void similar.refetch()}
                        >
                            {similar.isFetching ? <Spinner /> : <Sparkles size={16} />}
                            Find more like these
                        </button>
                        <span className="muted small">
                            Looks through your unsorted pictures for ones that resemble what is
                            filed here.
                        </span>
                    </div>
                    {similar.isFetched && candidates.length === 0 ? (
                        <p className="muted small">Nothing else looks like these yet.</p>
                    ) : null}
                    {candidates.length > 0 ? (
                        <>
                            <ul className="similar-grid">
                                {candidates.map(({ file, similarity }) => (
                                    <li key={file.id}>
                                        <label className={chosen.has(file.id) ? 'on' : ''}>
                                            <input
                                                type="checkbox"
                                                checked={chosen.has(file.id)}
                                                onChange={() => toggle(file.id)}
                                            />
                                            <ProtectedImage
                                                path={`/api/files/${file.id}/thumbnail`}
                                                alt={file.name}
                                            />
                                            <span>{Math.round(similarity * 100)} %</span>
                                        </label>
                                    </li>
                                ))}
                            </ul>
                            <div className="row">
                                <button
                                    className="btn sm ghost"
                                    onClick={() =>
                                        setChosen(new Set(candidates.map((c) => c.file.id)))
                                    }
                                >
                                    Select all {candidates.length}
                                </button>
                                <button
                                    className="btn sm"
                                    disabled={chosen.size === 0 || accept.isPending}
                                    onClick={() => accept.mutate()}
                                >
                                    {accept.isPending ? <Spinner /> : null}
                                    File {chosen.size || ''} here
                                </button>
                            </div>
                        </>
                    ) : null}
                </fieldset>

                <div className="modal-actions">
                    {loaded.data?.rule ? (
                        <button
                            className="btn ghost"
                            style={{ color: 'var(--danger)' }}
                            disabled={clear.isPending}
                            onClick={() => clear.mutate()}
                        >
                            Remove filters
                        </button>
                    ) : null}
                    <span className="grow" />
                    <button className="btn ghost" onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        className="btn"
                        disabled={save.isPending || loaded.isLoading}
                        onClick={() => save.mutate()}
                    >
                        {save.isPending ? <Spinner /> : null}Save filters
                    </button>
                </div>
            </div>
        </Dialog>
    );
}
