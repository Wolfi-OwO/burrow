import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Check, ImageOff, Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import type { ReactNode } from 'react';

import { api } from '../lib/api.ts';
import type { CategoryNode, FileItem } from '../lib/types.ts';
import { CategorySelect } from './CategorySelect.tsx';
import { Dialog, ProtectedImage, Spinner } from './ui.tsx';

const PAGE = 60;

/**
 * Chooses a profile picture from the drive: find it by folder or name, see it as the round picture it will become, then
 * confirm. A double click confirms at once.
 */
export function DrivePicker({
    onPick,
    onClose,
    busy = false,
}: {
    onPick: (fileId: string) => void;
    onClose: () => void;
    busy?: boolean;
}): ReactNode {
    const [folder, setFolder] = useState('');
    const [typed, setTyped] = useState('');
    const name = useDeferredValue(typed.trim());
    const [chosen, setChosen] = useState<FileItem | null>(null);
    const tree = useQuery({
        queryKey: ['tree'],
        queryFn: () => api<{ categories: CategoryNode[] }>('GET', '/api/categories'),
    });
    // Only pictures are asked for, page by page: a drive of documents must not push the photos out of the first page.
    const listed = useInfiniteQuery({
        queryKey: ['files', 'picker', folder, name],
        initialPageParam: 0,
        queryFn: ({ pageParam }) => {
            const wanted = new URLSearchParams({
                type: 'image',
                limit: String(PAGE),
                offset: String(pageParam),
                ...(folder === '' ? {} : { category: folder, subtree: 'true' }),
                ...(name === '' ? {} : { name }),
            });
            return api<{ files: FileItem[] }>('GET', `/api/files?${wanted.toString()}`);
        },
        getNextPageParam: (last, pages) =>
            last.files.length < PAGE ? undefined : pages.length * PAGE,
    });
    const images = listed.data?.pages.flatMap((page) => page.files) ?? [];

    return (
        <Dialog title="Choose a profile picture" onClose={onClose}>
            <div className="picker">
                <div className="picker-tools">
                    <label className="picker-search">
                        <Search size={16} aria-hidden="true" />
                        <input
                            className="input"
                            type="search"
                            placeholder="Search by name"
                            aria-label="Search pictures by name"
                            value={typed}
                            onChange={(event) => setTyped(event.target.value)}
                        />
                    </label>
                    <CategorySelect
                        id="picker-folder"
                        label="Folder"
                        value={folder}
                        onChange={setFolder}
                        categories={tree.data?.categories ?? []}
                        emptyLabel="All folders"
                        width="13rem"
                    />
                </div>

                <div className="picker-scroll">
                    {listed.isLoading ? (
                        <div className="picker-grid" role="status" aria-label="Loading pictures">
                            {Array.from({ length: 12 }, (_, i) => (
                                <span key={i} className="picker-item skeleton" />
                            ))}
                        </div>
                    ) : images.length === 0 ? (
                        <div className="picker-empty">
                            <ImageOff size={28} aria-hidden="true" />
                            <p>
                                {listed.isError
                                    ? 'The pictures could not be loaded. Close this and try again.'
                                    : name !== ''
                                      ? `No picture has “${name}” in its name.`
                                      : folder !== ''
                                        ? 'There are no pictures in this folder.'
                                        : 'There are no pictures in your drive yet. Upload one first.'}
                            </p>
                        </div>
                    ) : (
                        <div className="picker-grid">
                            {images.map((f) => (
                                <button
                                    key={f.id}
                                    type="button"
                                    className="picker-item"
                                    disabled={busy}
                                    aria-pressed={chosen?.id === f.id}
                                    aria-label={f.name}
                                    title={f.name}
                                    onClick={() => setChosen(f)}
                                    onDoubleClick={() => onPick(f.id)}
                                >
                                    <ProtectedImage path={`/api/files/${f.id}/thumbnail`} alt="" />
                                    <span className="picker-tick" aria-hidden="true">
                                        <Check size={14} strokeWidth={3} />
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}
                    {listed.hasNextPage ? (
                        <button
                            type="button"
                            className="btn ghost sm picker-more"
                            disabled={listed.isFetchingNextPage}
                            onClick={() => void listed.fetchNextPage()}
                        >
                            {listed.isFetchingNextPage ? <Spinner /> : null}
                            Show more pictures
                        </button>
                    ) : null}
                </div>

                <div className="picker-foot">
                    <span className="picker-face">
                        {chosen ? (
                            <ProtectedImage
                                key={chosen.id}
                                path={`/api/files/${chosen.id}/thumbnail`}
                                alt=""
                            />
                        ) : null}
                    </span>
                    <span className="picker-name" aria-live="polite">
                        {chosen ? chosen.name : 'Nothing picked yet'}
                    </span>
                    <button type="button" className="btn ghost" onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="btn"
                        disabled={!chosen || busy}
                        onClick={() => chosen && onPick(chosen.id)}
                    >
                        {busy ? <Spinner /> : null}
                        Use picture
                    </button>
                </div>
            </div>
        </Dialog>
    );
}
