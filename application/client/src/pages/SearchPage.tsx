import { useQuery } from '@tanstack/react-query';
import type { FormEvent, ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { ProtectedImage, RowSkeletons } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { isId } from '../lib/ids.ts';
import { formatBytes } from '../lib/format.ts';
import type { CategoryNode, FileItem } from '../lib/types.ts';
import { EmptyFigure } from '../components/EmptyFigure.tsx';

/** Ranked results as a list, each with where it sits in the tree (FR-020 to FR-022). */
export function SearchPage(): ReactNode {
    const [params] = useSearchParams();
    const q = params.get('q') ?? '';
    const folderParam = params.get('c') ?? '';
    const folderId = isId(folderParam) ? folderParam : null;
    const tree = useQuery({
        queryKey: ['tree'],
        queryFn: () => api<{ categories: CategoryNode[] }>('GET', '/api/categories'),
    });
    const folderName = tree.data?.categories.find((c) => c.id === folderId)?.name;
    const result = useQuery({
        queryKey: ['search', q, folderId ?? 'all'],
        enabled: q.length > 0,
        queryFn: () =>
            api<{
                total: number;
                empty: boolean;
                files: (FileItem & { categoryId: string | null })[];
            }>(
                'GET',
                `/api/search?q=${encodeURIComponent(q)}${folderId === null ? '' : `&category=${String(folderId)}`}`,
            ),
    });
    const navigate = useNavigate();
    const submit = (event: FormEvent<HTMLFormElement>): void => {
        event.preventDefault();
        const text = String(new FormData(event.currentTarget).get('q') ?? '').trim();
        if (text) {
            navigate(
                `/search?q=${encodeURIComponent(text)}${folderId === null ? '' : `&c=${folderId}`}`,
            );
        }
    };
    const best = Math.max(...(result.data?.files.map((f) => f.rank ?? 0) ?? [0]), 0.0001);

    return (
        <>
            <header className="page-head">
                <div>
                    <h1>Search</h1>
                    <p>
                        {q ? (
                            <>
                                Results for <b>&ldquo;{q}&rdquo;</b>
                                {folderId !== null ? (
                                    <>
                                        {' '}
                                        in <b>{folderName ?? 'this folder'}</b> and the folders
                                        below it
                                        {' · '}
                                        <Link to={`/search?q=${encodeURIComponent(q)}`}>
                                            Search everywhere
                                        </Link>
                                    </>
                                ) : null}
                                , best match first.
                            </>
                        ) : (
                            'Search looks at file names across your whole drive.'
                        )}
                    </p>
                </div>
            </header>
            {/* The page has its own box: on a phone the one in the top bar is folded away, and this was a dead end. */}
            <form className="search-box" role="search" onSubmit={submit} key={q}>
                <input
                    className="input"
                    type="search"
                    name="q"
                    aria-label="File name"
                    placeholder="File name…"
                    autoComplete="off"
                    defaultValue={q}
                />
                <button className="btn" type="submit">
                    Search
                </button>
            </form>
            {result.isLoading ? <RowSkeletons label="Searching" /> : null}
            {result.data?.empty ? (
                <div className="empty">
                    <EmptyFigure kind="search" />
                    <h2>Nothing matches &ldquo;{q}&rdquo;</h2>
                    <p>Search looks at file names, word by word. Try fewer or different words.</p>
                </div>
            ) : null}
            <ol className="review-list" style={{ listStyle: 'none', padding: 0 }}>
                {result.data?.files.map((file) => (
                    <li key={file.id} className="review-item search-item">
                        <span className="thumb">
                            {file.mime.startsWith('image/') ? (
                                <ProtectedImage path={`/api/files/${file.id}/thumbnail`} alt="" />
                            ) : null}
                        </span>
                        <span>
                            <strong>{file.name}</strong>
                            <span className="crumbs" style={{ display: 'flex' }}>
                                {file.categoryPath.length > 0 ? (
                                    file.categoryPath.map((p, i) => (
                                        <span key={i}>
                                            {i > 0 ? '/ ' : ''}
                                            {p}
                                        </span>
                                    ))
                                ) : (
                                    <span>Unsorted</span>
                                )}
                                <span>&middot; {formatBytes(file.size)}</span>
                            </span>
                        </span>
                        <span className="search-aside">
                            <span
                                className="meter"
                                role="img"
                                title="relevance"
                                aria-label="relevance"
                            >
                                <i
                                    style={{
                                        width: `${String(Math.max(8, Math.round(((file.rank ?? 0) / best) * 100)))}%`,
                                    }}
                                />
                            </span>
                            <Link
                                className="btn sm ghost"
                                to={
                                    file.categoryId === null
                                        ? '/?c=unsorted'
                                        : `/?c=${String(file.categoryId)}`
                                }
                            >
                                Show in tree
                            </Link>
                        </span>
                    </li>
                ))}
            </ol>
        </>
    );
}
