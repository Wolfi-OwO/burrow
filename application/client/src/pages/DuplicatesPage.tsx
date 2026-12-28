import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, FileText, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { ProtectedImage, Spinner, useToast } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { useDuplicateClean } from '../lib/duplicate-clean.tsx';
import { useServerEvents } from '../lib/events.tsx';
import { formatBytes } from '../lib/format.ts';
import type { DuplicateGroup } from '../lib/types.ts';
import { EmptyFigure } from '../components/EmptyFigure.tsx';

type Mode = 'exact' | 'similar';

/** Copies of the same picture: byte-identical files, or the same picture saved again at another size or quality. */
export function DuplicatesPage(): ReactNode {
    const client = useQueryClient();
    const toast = useToast();
    const [mode, setMode] = useState<Mode>('exact');
    // The keeper the owner picked per group; groups left alone use the suggested one.
    const [keeper, setKeeper] = useState<Record<string, string>>({});
    const [confirmAll, setConfirmAll] = useState(false);
    // Off: the same picture in two folders is there on purpose.
    const [across, setAcross] = useState(false);
    const groups = useQuery({
        queryKey: ['duplicates', mode, across],
        queryFn: () =>
            api<{ groups: DuplicateGroup[]; progress?: { checked: number; pending: number } }>(
                'GET',
                `/api/duplicates?mode=${mode}&across=${String(across)}`,
            ),
        // The events below keep the list live; this only covers a dropped connection.
        refetchInterval: (query) =>
            mode === 'similar' && (query.state.data?.progress?.pending ?? 0) > 0 ? 30_000 : false,
    });
    const run = useDuplicateClean();
    // The comparison moved on, or files arrived or went: the list is refreshed as it happens, not when asked.
    useServerEvents((event) => {
        if (
            ['duplicates.checked', 'sorting.done', 'upload.done', 'import.done'].includes(
                event.type,
            )
        )
            void client.invalidateQueries({ queryKey: ['duplicates'] });
    });
    const progress = groups.data?.progress;
    const refresh = (): void => {
        for (const key of ['duplicates', 'files', 'tree', 'review'])
            void client.invalidateQueries({ queryKey: [key] });
    };
    const resolve = useMutation({
        mutationFn: (g: DuplicateGroup) => {
            const keepId = keeper[g.id] ?? g.keepId;
            return api<{ removed: number }>('POST', '/api/duplicates/resolve', {
                keepId,
                removeIds: g.files.filter((f) => f.id !== keepId).map((f) => f.id),
            });
        },
        onSuccess: (r) => {
            refresh();
            toast.say(`Removed ${String(r.removed)} ${r.removed === 1 ? 'copy' : 'copies'}.`);
        },
        onError: (e: Error) => toast.say(e.message),
    });
    const list = groups.data?.groups ?? [];
    const extra = list.reduce((n, g) => n + g.files.length - 1, 0);

    return (
        <>
            <header className="page-head">
                <div>
                    <h1>Duplicates</h1>
                    <p>
                        Find copies of the same picture in a folder and keep one. The biggest one is
                        kept by default. A picture you filed in two folders stays in both.
                    </p>
                </div>
                {extra > 0 && !run.running ? (
                    confirmAll ? (
                        <div className="row">
                            <span className="small">Delete {extra} files for good?</span>
                            <button
                                className="btn danger sm"
                                onClick={() => {
                                    setConfirmAll(false);
                                    run.start(mode, across);
                                }}
                            >
                                <Trash2 size={14} />
                                Yes, remove them
                            </button>
                            <button className="btn ghost sm" onClick={() => setConfirmAll(false)}>
                                Cancel
                            </button>
                        </div>
                    ) : (
                        <button className="btn" onClick={() => setConfirmAll(true)}>
                            <Trash2 size={16} />
                            Remove{' '}
                            {extra === 1 ? 'the duplicate' : `all ${String(extra)} duplicates`}
                        </button>
                    )
                ) : null}
            </header>

            <div
                className="segmented"
                role="tablist"
                aria-label="Kind of duplicate"
                style={{ maxWidth: '28rem', marginBottom: 20 }}
            >
                <button
                    role="tab"
                    type="button"
                    aria-checked={mode === 'exact'}
                    aria-selected={mode === 'exact'}
                    onClick={() => setMode('exact')}
                >
                    Identical files
                </button>
                <button
                    role="tab"
                    type="button"
                    aria-checked={mode === 'similar'}
                    aria-selected={mode === 'similar'}
                    onClick={() => setMode('similar')}
                >
                    Same picture, other size
                </button>
            </div>
            <label className="dup-across small">
                <input
                    type="checkbox"
                    checked={across}
                    onChange={(e) => {
                        setAcross(e.target.checked);
                        setConfirmAll(false);
                        setKeeper({});
                    }}
                />
                Also compare across folders
            </label>
            {mode === 'similar' ? (
                <div className="dup-progress" role="status">
                    <p className="muted small">
                        The comparison runs by itself in the background, a few hundred pictures at a
                        time, so there is nothing to start. It uses what the sorter saw in each
                        picture, so it only covers pictures the sorter has already looked at. Check
                        each group before removing.
                    </p>
                    {progress && progress.pending > 0 ? (
                        <p className="small">
                            <progress
                                value={progress.checked}
                                max={Math.max(1, progress.checked + progress.pending)}
                                aria-label="Pictures compared"
                            />{' '}
                            {progress.checked.toLocaleString()} of{' '}
                            {(progress.checked + progress.pending).toLocaleString()} pictures
                            compared, the rest follows. Results appear here as they are found.
                        </p>
                    ) : progress && progress.checked > 0 ? (
                        <p className="small muted">
                            All {progress.checked.toLocaleString()} pictures are compared. New ones
                            are added automatically.
                        </p>
                    ) : null}
                </div>
            ) : null}

            {groups.isLoading ? (
                <p className="muted">
                    <Spinner /> Looking for copies
                </p>
            ) : null}
            {groups.data && list.length === 0 ? (
                <div className="empty">
                    <EmptyFigure kind="duplicates" />
                    <h2>No duplicates</h2>
                    <p>
                        {across
                            ? 'Every picture in here is there once.'
                            : 'No folder holds the same picture twice.'}
                    </p>
                </div>
            ) : null}
            <div className="dup-list">
                {list.map((g) => {
                    const keepId = keeper[g.id] ?? g.keepId;
                    return (
                        <section
                            className="dup-group"
                            key={g.id}
                            aria-label={`${String(g.files.length)} copies`}
                        >
                            <div className="dup-files">
                                {g.files.map((f) => (
                                    <div
                                        key={f.id}
                                        className={`dup-file ${f.id === keepId ? 'keep' : ''}`}
                                    >
                                        <span className="thumb">
                                            {f.mime.startsWith('image/') ? (
                                                <ProtectedImage
                                                    path={`/api/files/${f.id}/thumbnail`}
                                                    alt=""
                                                />
                                            ) : (
                                                <FileText size={30} aria-hidden="true" />
                                            )}
                                        </span>
                                        <span className="fname" title={f.name}>
                                            {f.name}
                                        </span>
                                        <span className="meta muted small">
                                            {formatBytes(f.size)}
                                            {f.categoryPath.length > 0
                                                ? ` · ${f.categoryPath.join(' / ')}`
                                                : ' · Unsorted'}
                                        </span>
                                        {f.id === keepId ? (
                                            <span className="chip live">
                                                <Check size={12} /> Keeping
                                            </span>
                                        ) : (
                                            <button
                                                className="btn ghost sm"
                                                onClick={() =>
                                                    setKeeper((k) => ({ ...k, [g.id]: f.id }))
                                                }
                                            >
                                                Keep this one
                                            </button>
                                        )}
                                    </div>
                                ))}
                            </div>
                            <div className="row">
                                <button
                                    className="btn sm"
                                    onClick={() => resolve.mutate(g)}
                                    disabled={resolve.isPending}
                                >
                                    <Trash2 size={14} />
                                    Remove the other {g.files.length - 1}
                                </button>
                            </div>
                        </section>
                    );
                })}
            </div>
        </>
    );
}
