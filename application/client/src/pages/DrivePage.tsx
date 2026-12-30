import { useSortRun } from '../lib/sort-run.tsx';
import { ActionList } from '../components/ActionList.tsx';
import type { SheetAction } from '../components/ActionList.tsx';
import { FolderSheet } from '../components/FolderSheet.tsx';
import { ImportLinkDialog } from '../components/ImportLinkDialog.tsx';
import { useUploads } from '../lib/uploads.tsx';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    CalendarDays,
    CheckSquare,
    Copy,
    Download,
    Ellipsis,
    FileText,
    FolderInput,
    FolderOpen,
    Link2,
    Maximize2,
    Play,
    Search,
    Share2,
    Trash2,
    UploadCloud,
    X,
    GraduationCap,
    LayoutGrid,
    SlidersHorizontal,
    ChevronDown,
    Folder,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { useNavigate, useOutletContext, useSearchParams } from 'react-router';

import { CategoryRulesDialog } from '../components/CategoryRulesDialog.tsx';
import { FileCard } from '../components/FileCard.tsx';
import { TimelineView } from '../components/TimelineView.tsx';
import { previewable } from '../components/FilePreview.tsx';
import { Lightbox } from '../components/Lightbox.tsx';
import { UnzipDialog } from '../components/UnzipDialog.tsx';
import { ShareDialog } from '../components/ShareDialog.tsx';
import { GettingStarted } from '../components/GettingStarted.tsx';
import { useBackClose } from '../lib/use-back-close.ts';
import { Spinner, ProtectedImage, useToast, CardSkeletons } from '../components/ui.tsx';
import { DeleteFilesDialog } from '../components/DeleteFilesDialog.tsx';
import { CategorySelect } from '../components/CategorySelect.tsx';
import { api, downloadExport, fetchBlob, ApiError } from '../lib/api.ts';
import { isId } from '../lib/ids.ts';
import { formatBytes } from '../lib/format.ts';
import { FILE_KINDS } from '../lib/types.ts';
import type { CategoryNode, FileItem, Granularity } from '../lib/types.ts';
import { EmptyFigure } from '../components/EmptyFigure.tsx';
import { useExit } from '../lib/use-exit.ts';
import { PHONE, useMediaQuery } from '../lib/useMediaQuery.ts';
import type { ShellContext } from '../components/Shell.tsx';
import { TourStop } from '../components/TourStop.tsx';

function fileCountLabel(loaded: number, total: number | undefined): string {
    const word = (n: number) => `${String(n)} file${n === 1 ? '' : 's'}`;
    return total !== undefined && total > loaded
        ? `${String(loaded)} of ${word(total)}`
        : word(loaded);
}

export function DrivePage(): ReactNode {
    const [params, setParams] = useSearchParams();
    const navigate = useNavigate();
    const phone = useMediaQuery(PHONE);
    const { openFolders } = useOutletContext<ShellContext>();
    const toast = useToast();
    const exportAll = useMutation({
        mutationFn: downloadExport,
        onSuccess: () => toast.say('Your export is downloading.'),
        onError: (e: Error) => toast.say(e.message),
    });
    const raw = params.get('c');
    const category = raw === 'unsorted' ? 'unsorted' : isId(raw) ? raw : undefined;
    const kindParam = params.get('t');
    const kind = FILE_KINDS.some((k) => k.key === kindParam) ? kindParam : null;
    // Grid or date line for a folder: kept in the address so a reload or a shared link opens the same view.
    const timelineOn = params.get('v') === 'timeline';
    const granularity: Granularity =
        (['day', 'month', 'year'] as const).find((g) => g === params.get('g')) ?? 'month';
    const setView = (patch: Record<string, string | null>): void =>
        setParams(
            (p) => {
                const next = new URLSearchParams(p);
                for (const [key, value] of Object.entries(patch)) {
                    if (value === null) next.delete(key);
                    else next.set(key, value);
                }
                return next;
            },
            { replace: true },
        );
    const [editingRules, setEditingRules] = useState(false);
    // A file opened from the date line may not be in the grid's list (a different page size), so it is kept here.
    const [openedFromTimeline, setOpenedFromTimeline] = useState<FileItem | null>(null);
    const [unzipping, setUnzipping] = useState<string[] | null>(null);
    const [moreOpen, setMoreOpen] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    // Ticked files, for a bulk move (the box on a card, or ctrl/shift-click).
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const anchor = useRef(-1);
    // Select mode: a plain click ticks instead of opening. Ctrl/shift-click and the box on a card work without it.
    const [selecting, setSelecting] = useState(false);
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
    const [moveTarget, setMoveTarget] = useState('');
    const [viewId, setViewId] = useState<string | null>(null);
    const [over, setOver] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const [query, setQuery] = useState('');

    const tree = useQuery({
        queryKey: ['tree'],
        queryFn: () => api<{ categories: CategoryNode[] }>('GET', '/api/categories'),
    });
    const PAGE = 200;
    const filesQuery = useInfiniteQuery({
        queryKey: ['files', category ?? 'all', kind ?? 'any'],
        initialPageParam: 0,
        queryFn: ({ pageParam }) =>
            api<{ files: FileItem[] }>(
                'GET',
                `/api/files?limit=${String(PAGE)}&offset=${String(pageParam)}${category === undefined ? '' : `&category=${String(category)}&subtree=true`}${kind ? `&type=${kind}` : ''}`,
            ),
        getNextPageParam: (last, all) => (last.files.length < PAGE ? undefined : all.length * PAGE),
    });
    // The rest of the page reads one flat list, as it did before the list was paged.
    const files = {
        data: filesQuery.data
            ? { files: filesQuery.data.pages.flatMap((p) => p.files) }
            : undefined,
    };
    const listed = (files.data?.files ?? []).filter((f) => !leaving.has(f.id));
    const pick = (index: number, event: { shiftKey: boolean } | null): void => {
        const file = listed[index];
        if (!file) return;
        setPicked((previous) => {
            const next = new Set(previous);
            if (event?.shiftKey && anchor.current >= 0) {
                const [from, to] = [anchor.current, index].sort((a, b) => a - b) as [
                    number,
                    number,
                ];
                for (let i = from; i <= to; i += 1) next.add((listed[i] as FileItem).id);
            } else {
                if (next.has(file.id)) next.delete(file.id);
                else next.add(file.id);
                anchor.current = index;
            }
            return next;
        });
    };
    // A file that is gone from the list (moved, deleted) cannot stay ticked; a new folder or filter starts afresh.
    useEffect(() => {
        // The date line pages on its own, so a ticked file there need not be in this list.
        if (timelineOn) return;
        const present = new Set(listed.map((f) => f.id));
        setPicked((previous) => {
            const kept = [...previous].filter((id) => present.has(id));
            return kept.length === previous.size ? previous : new Set(kept);
        });
    }, [filesQuery.data, timelineOn]);
    useEffect(() => {
        setPicked(new Set());
        setSelecting(false);
        anchor.current = -1;
    }, [category, kind]);
    useEffect(() => {
        const clear = (): void => setPicked(new Set());
        const onKey = (event: KeyboardEvent): void => {
            // Escape in an open dialog closes that dialog only; the selection behind it stays.
            if (document.querySelector('[aria-modal="true"]')) return;
            if (event.key === 'Escape') {
                clear();
                setSelecting(false);
            }
            const typing = (event.target as HTMLElement).closest('input, textarea, select');
            if (event.key === 'Delete' && !typing) setConfirmingDelete(true);
        };
        window.addEventListener('burrow:files-moved', clear);
        // Capture phase: it has to look for the dialog before the dialog's own handler closes it.
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('burrow:files-moved', clear);
            window.removeEventListener('keydown', onKey, true);
        };
    }, []);
    useEffect(() => {
        if (picked.size === 0) setConfirmingDelete(false);
    }, [picked, confirmingDelete]);
    const counts = useQuery({
        queryKey: ['types', category ?? 'all'],
        queryFn: () =>
            api<{ counts: Record<string, number> }>(
                'GET',
                `/api/files/types${category === undefined ? '' : `?category=${String(category)}`}`,
            ),
    });
    const pickKind = (key: string | null): void =>
        setParams(
            (p) => {
                const next = new URLSearchParams(p);
                if (key) next.set('t', key);
                else next.delete('t');
                return next;
            },
            { replace: true },
        );
    const zipsHere = (files.data?.files ?? []).filter((f) => /\.zip$/i.test(f.name));
    // On a phone the tree is behind a sheet, so the next level down is offered on the page itself.
    const subfolders =
        category === 'unsorted'
            ? []
            : (tree.data?.categories ?? []).filter((c) => c.parentId === (category ?? null));
    const kindsRow = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const row = kindsRow.current;
        const chip = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
        if (row && chip) row.scrollLeft = chip.offsetLeft - row.offsetLeft - 16;
    }, [kind, phone]);
    const current = tree.data?.categories.find((c) => c.id === category);
    const crumbs = useMemo(() => {
        if (category === undefined) return ['Everything'];
        if (category === 'unsorted') return ['Unsorted'];
        if (!current || !tree.data) return [];
        const parts = tree.data.categories.filter(
            (c) => current.path === c.path || current.path.startsWith(`${c.path}.`),
        );
        return parts.map((c) => c.name);
    }, [category, current, tree.data]);
    const open =
        files.data?.files.find((f) => f.id === openId) ??
        (openedFromTimeline?.id === openId ? openedFromTimeline : null);
    const images = (files.data?.files ?? []).filter((f) => previewable(f.name, f.mime));
    const viewAt = images.findIndex((f) => f.id === viewId);
    const viewing = viewAt >= 0 ? (images[viewAt] as FileItem) : null;
    const downloadOriginal = async (file: FileItem): Promise<void> => {
        const url = URL.createObjectURL(await fetchBlob(`/api/files/${file.id}/content`));
        Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    };

    const { upload } = useUploads();
    const [sharingDrive, setSharingDrive] = useState(false);
    const [importing, setImporting] = useState(false);
    const teach = useMutation({
        mutationFn: (id: string) =>
            api<{ taught: number }>('POST', `/api/categories/${String(id)}/teach`),
        onSuccess: (r) =>
            toast.say(
                r.taught === 0
                    ? 'Already taught: nothing new in this folder.'
                    : `Learned from ${String(r.taught)} picture${r.taught === 1 ? '' : 's'}.`,
            ),
        onError: (e: Error) => toast.say(e.message),
    });
    const sortRun = useSortRun();
    const client = useQueryClient();
    const unplaced = useQuery({
        queryKey: ['sorting', 'unplaced'],
        queryFn: () =>
            api<{ total: number; kinds: { kind: string; name: string; count: number }[] }>(
                'GET',
                '/api/sorting/unplaced',
            ),
        enabled: category === 'unsorted',
    });
    const moveSelection = useMutation({
        mutationFn: (v: { ids: string[]; categoryId: string | null }) =>
            api<{ moved: number }>('POST', '/api/files/move', v),
        onSuccess: (result) => {
            for (const key of ['tree', 'files', 'sorting', 'types', 'review'])
                void client.invalidateQueries({ queryKey: [key] });
            toast.say(result.moved === 1 ? 'Filed.' : `Filed ${String(result.moved)} files.`);
            setPicked(new Set());
            setMoveTarget('');
        },
        onError: (e: Error) => toast.say(e.message),
    });
    const copySelection = useCopyFiles(() => {
        setPicked(new Set());
        setMoveTarget('');
    });
    const deleteSelection = useMutation({
        mutationFn: async (ids: string[]) => {
            let deleted = 0;
            // The server takes at most 1000 ids at a time.
            for (let i = 0; i < ids.length; i += 1000)
                deleted += (
                    await api<{ deleted: number }>('POST', '/api/files/delete', {
                        ids: ids.slice(i, i + 1000),
                    })
                ).deleted;
            return deleted;
        },
        // Nobody waits on a dialog: the files leave the page at once, and a second message says when they are gone.
        onMutate: (ids) => {
            setConfirmingDelete(false);
            setSelecting(false);
            setPicked(new Set());
            setLeaving(new Set(ids));
            if (openId !== null && ids.includes(openId)) setOpenId(null);
            const what = ids.length === 1 ? '1 file' : `${String(ids.length)} files`;
            toast.say(`Deleting ${what}. Carry on, you will be told when it is done.`, true);
        },
        onSuccess: (deleted) => {
            toast.say(
                deleted === 1 ? 'Done: 1 file deleted.' : `Done: ${String(deleted)} files deleted.`,
            );
        },
        onError: (e: Error) => toast.say(e.message),
        // Also after a failure: an earlier batch may already be gone.
        onSettled: async () => {
            await Promise.all(
                ['tree', 'files', 'sorting', 'types', 'review'].map((key) =>
                    client.invalidateQueries({ queryKey: [key] }),
                ),
            );
            setLeaving(new Set());
        },
    });
    const makeTypeFolders = useMutation({
        mutationFn: () => api<{ created: string[] }>('POST', '/api/sorting/type-folders'),
        onSuccess: (r) => {
            for (const key of ['tree', 'files', 'sorting', 'types'])
                void client.invalidateQueries({ queryKey: [key] });
            toast.say(
                r.created.length > 0
                    ? `Made ${r.created.join(', ')}; sorting them now.`
                    : 'Sorting them now.',
            );
        },
        onError: (e: Error) => toast.say(e.message),
    });
    const onDrop = (event: DragEvent): void => {
        event.preventDefault();
        setOver(false);
        if (event.dataTransfer.files.length > 0)
            void upload(
                [...event.dataTransfer.files],
                typeof category === 'string' && category !== 'unsorted' ? category : undefined,
            );
    };

    // Only a picture can be the large plate that opens the listing; a text file blown up to four tiles is just empty.
    const leadId =
        (files.data?.files.length ?? 0) > 4
            ? files.data?.files.find((f) => f.mime.startsWith('image/'))?.id
            : undefined;

    const unzip =
        zipsHere.length > 0 ? (
            <button
                type="button"
                className="kinds-action"
                onClick={() => setUnzipping(zipsHere.map((z) => z.id))}
            >
                <FolderOpen size={14} />
                Unzip{' '}
                {zipsHere.length === 1 ? 'this archive' : `all ${String(zipsHere.length)} archives`}
            </button>
        ) : null;

    const folder = typeof category === 'string' && category !== 'unsorted' ? category : null;
    const sheetActions: SheetAction[] = [];
    if (zipsHere.length > 0)
        sheetActions.push({
            label:
                zipsHere.length === 1
                    ? 'Unzip this archive'
                    : `Unzip all ${String(zipsHere.length)} archives`,
            hint: 'Unpack the files into your drive',
            icon: <FolderOpen size={20} />,
            tone: 'sun',
            run: () => setUnzipping(zipsHere.map((z) => z.id)),
        });
    if (listed.length > 0)
        sheetActions.push({
            label: 'Select files',
            hint: 'Move or delete several at once',
            icon: <CheckSquare size={20} />,
            tone: 'sea',
            run: () => setSelecting(true),
        });
    sheetActions.push({
        label: 'Import from a link',
        hint: 'Fetch a file from a web address',
        icon: <Link2 size={20} />,
        tone: 'sky',
        run: () => setImporting(true),
    });
    if (folder !== null)
        sheetActions.push(
            {
                label: 'Filters',
                hint: 'What this folder takes in',
                icon: <SlidersHorizontal size={20} />,
                tone: 'clay',
                run: () => setEditingRules(true),
            },
            {
                label: 'Teach the sorter',
                hint: 'File similar pictures here from now on',
                icon: <GraduationCap size={20} />,
                tone: 'sea',
                disabled: teach.isPending,
                run: () => teach.mutate(folder),
            },
        );
    if (category === undefined)
        sheetActions.push(
            {
                label: 'Export all',
                hint: 'Every file in one zip, sorted into folders',
                icon: <Download size={20} />,
                tone: 'leaf',
                disabled: exportAll.isPending,
                run: () => exportAll.mutate(),
            },
            {
                label: 'Share my drive',
                hint: 'Let someone else see your files',
                icon: <Share2 size={20} />,
                tone: 'clay',
                run: () => setSharingDrive(true),
            },
        );

    const folderTools = (
        <>
            {typeof category === 'string' && category !== 'unsorted' ? (
                <button
                    className="btn ghost"
                    title="What this folder takes in: file types, words, what the AI looks for"
                    onClick={() => setEditingRules(true)}
                >
                    <SlidersHorizontal size={16} />
                    Filters
                </button>
            ) : null}
            {typeof category === 'string' && category !== 'unsorted' ? (
                <button
                    className="btn ghost"
                    disabled={teach.isPending}
                    title="Use the pictures in this folder as examples, so the sorter files similar ones here"
                    onClick={() => teach.mutate(category)}
                >
                    {teach.isPending ? <Spinner /> : <GraduationCap size={16} />}
                    Teach the sorter from this folder
                </button>
            ) : null}
        </>
    );

    return (
        <div
            onDragOver={(event) => {
                if (event.dataTransfer.types.includes('Files')) {
                    event.preventDefault();
                    setOver(true);
                }
            }}
            onDragLeave={(event) => {
                if (event.currentTarget === event.target) setOver(false);
            }}
            onDrop={onDrop}
        >
            <header className="page-head">
                <div>
                    <h1>
                        {phone ? (
                            <TourStop
                                id="open-folders"
                                title="Open your folders"
                                body="On a phone the folders sit behind the name at the top. Tap it."
                            >
                                <button
                                    className="folder-switch"
                                    aria-haspopup="dialog"
                                    onClick={openFolders}
                                >
                                    <span>{crumbs.at(-1) ?? 'Drive'}</span>
                                    <ChevronDown size={22} aria-hidden="true" />
                                </button>
                            </TourStop>
                        ) : (
                            (crumbs.at(-1) ?? 'Drive')
                        )}
                    </h1>
                    <div className="crumbs" aria-label="Location">
                        {crumbs.slice(0, -1).map((name, i) => (
                            <span key={i}>{name} /</span>
                        ))}
                        <span>
                            {files.data
                                ? fileCountLabel(
                                      files.data.files.length,
                                      counts.data?.counts[kind ?? 'all'],
                                  )
                                : ''}
                        </span>
                    </div>
                </div>
                <div className="head-actions">
                    {phone ? null : folderTools}
                    {category === 'unsorted' ? (
                        <button
                            className="btn"
                            disabled={sortRun.running || sortRun.waiting}
                            onClick={sortRun.start}
                        >
                            {sortRun.running || sortRun.waiting ? <Spinner /> : <Play size={16} />}
                            {sortRun.running && sortRun.progress
                                ? `Sorting ${String(sortRun.progress.done)} / ${String(sortRun.progress.total)}`
                                : sortRun.waiting
                                  ? 'Waiting for your turn'
                                  : 'Sort all now'}
                        </button>
                    ) : null}
                    {phone ? (
                        <button
                            type="button"
                            className="btn ghost"
                            aria-haspopup="dialog"
                            onClick={() => setMoreOpen(true)}
                        >
                            <Ellipsis size={16} aria-hidden="true" />
                            More
                        </button>
                    ) : null}
                    <details className="more-menu" hidden={phone}>
                        <summary className="btn ghost">
                            <Ellipsis size={16} aria-hidden="true" />
                            More
                        </summary>
                        <div
                            className="more-list"
                            onClick={(event) =>
                                event.currentTarget.closest('details')?.removeAttribute('open')
                            }
                        >
                            <button className="btn ghost" onClick={() => setImporting(true)}>
                                <Link2 size={16} />
                                Import from a link
                            </button>
                            {category === undefined ? (
                                <button
                                    className="btn ghost"
                                    disabled={exportAll.isPending}
                                    title="Download every file as one zip, sorted into your folders, with the file list"
                                    onClick={() => exportAll.mutate()}
                                >
                                    {exportAll.isPending ? <Spinner /> : <Download size={16} />}
                                    Export all
                                </button>
                            ) : null}
                            {category === undefined ? (
                                <button className="btn ghost" onClick={() => setSharingDrive(true)}>
                                    <Share2 size={16} />
                                    Share my drive
                                </button>
                            ) : null}
                        </div>
                    </details>
                    <form
                        className="searchbar"
                        role="search"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (query.trim())
                                navigate(
                                    `/search?q=${encodeURIComponent(query.trim())}${typeof category === 'string' && category !== 'unsorted' ? `&c=${String(category)}` : ''}`,
                                );
                        }}
                    >
                        <Search size={18} aria-hidden="true" />
                        <label className="sr" htmlFor="search">
                            Search files
                        </label>
                        <input
                            id="search"
                            className="input"
                            placeholder="Search by name"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                    </form>
                </div>
            </header>

            {phone && subfolders.length > 0 ? (
                <nav className="subfolders" aria-label="Folders here">
                    {subfolders.map((folder) => (
                        <button key={folder.id} onClick={() => navigate(`/?c=${folder.id}`)}>
                            <Folder size={18} aria-hidden="true" />
                            <span className="name">{folder.name}</span>
                            <span className="n">{folder.fileCount || ''}</span>
                        </button>
                    ))}
                </nav>
            ) : null}
            <div className="kinds" role="group" aria-label="Show only" ref={kindsRow}>
                <button type="button" aria-pressed={kind === null} onClick={() => pickKind(null)}>
                    All
                    {counts.data ? <span className="n">{counts.data.counts.all}</span> : null}
                </button>
                {FILE_KINDS.filter(
                    (k) => (counts.data?.counts[k.key] ?? 0) > 0 || k.key === kind,
                ).map((k) => (
                    <button
                        key={k.key}
                        type="button"
                        aria-pressed={kind === k.key}
                        onClick={() => pickKind(k.key)}
                    >
                        {k.label}
                        <span className="n">{counts.data?.counts[k.key] ?? 0}</span>
                    </button>
                ))}
                {!phone && (listed.length > 0 || selecting) ? (
                    <button
                        type="button"
                        className="kinds-action"
                        aria-pressed={selecting}
                        onClick={() => {
                            if (selecting) setPicked(new Set());
                            setSelecting(!selecting);
                        }}
                    >
                        <CheckSquare size={15} aria-hidden="true" />
                        {selecting ? 'Done' : 'Select'}
                    </button>
                ) : null}
                {phone ? null : unzip}
            </div>
            <TourStop id="drop">
                <button
                    className={`hole ${over ? 'over' : ''}`}
                    onClick={() => input.current?.click()}
                >
                    <UploadCloud size={22} aria-hidden="true" />
                    <strong>{over ? 'Let go to drop it in' : 'Drop files into the burrow'}</strong>
                    <span>
                        {typeof category === 'string' && category !== 'unsorted'
                            ? `They will be filed in "${crumbs.at(-1) ?? ''}". `
                            : ''}
                        or click to choose. Zip files are unpacked. The AI sorts the rest into your
                        folders.
                    </span>
                </button>
            </TourStop>
            <input
                ref={input}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                    if (event.target.files)
                        void upload(
                            [...event.target.files],
                            typeof category === 'string' && category !== 'unsorted'
                                ? category
                                : undefined,
                        );
                    event.target.value = '';
                }}
            />
            {category === 'unsorted' && unplaced.data && unplaced.data.total > 0 ? (
                <div className="notice" role="status">
                    <div>
                        <strong>
                            {unplaced.data.total} file{unplaced.data.total === 1 ? '' : 's'} have no
                            folder for their type.
                        </strong>
                        <span className="muted small">
                            {' '}
                            {unplaced.data.kinds
                                .map((k) => `${String(k.count)} for ${k.name}`)
                                .join(', ')}
                        </span>
                    </div>
                    <button
                        className="btn primary"
                        disabled={makeTypeFolders.isPending || sortRun.running || sortRun.waiting}
                        onClick={() => makeTypeFolders.mutate()}
                    >
                        {makeTypeFolders.isPending ? <Spinner /> : <FolderOpen size={16} />}
                        Create the folders and sort
                    </button>
                </div>
            ) : null}
            {editingRules && typeof category === 'string' && category !== 'unsorted' ? (
                <CategoryRulesDialog
                    id={category}
                    name={crumbs.at(-1) ?? 'Folder'}
                    onClose={() => setEditingRules(false)}
                />
            ) : null}
            {importing ? (
                <ImportLinkDialog
                    {...(typeof category === 'string' && category !== 'unsorted'
                        ? { folder: category }
                        : {})}
                    onClose={() => setImporting(false)}
                />
            ) : null}
            {sharingDrive ? (
                <ShareDialog
                    target={{ kind: 'drive', id: 'drive', name: 'your whole drive' }}
                    onClose={() => setSharingDrive(false)}
                />
            ) : null}
            {category === undefined && tree.data ? (
                <GettingStarted
                    categories={tree.data.categories}
                    hasFiles={Object.values(counts.data?.counts ?? {}).some((n) => n > 0)}
                />
            ) : null}
            {typeof category === 'string' && category !== 'unsorted' ? (
                <div className="view-bar">
                    <TourStop id="view">
                        <div className="segmented view-switch" role="radiogroup" aria-label="View">
                            <button
                                role="radio"
                                aria-checked={!timelineOn}
                                onClick={() => setView({ v: null })}
                            >
                                <LayoutGrid size={15} />
                                Grid
                            </button>
                            <button
                                role="radio"
                                aria-checked={timelineOn}
                                onClick={() => setView({ v: 'timeline' })}
                            >
                                <CalendarDays size={15} />
                                By date
                            </button>
                        </div>
                    </TourStop>
                    {timelineOn ? (
                        <div className="segmented grain" role="radiogroup" aria-label="Group by">
                            {(['day', 'month', 'year'] as const).map((g) => (
                                <button
                                    key={g}
                                    role="radio"
                                    aria-checked={granularity === g}
                                    onClick={() => setView({ g })}
                                >
                                    {g === 'day' ? 'Days' : g === 'month' ? 'Months' : 'Years'}
                                </button>
                            ))}
                        </div>
                    ) : null}
                </div>
            ) : null}
            {filesQuery.isLoading && !timelineOn ? <CardSkeletons /> : null}
            {files.data && files.data.files.length === 0 && !timelineOn ? (
                <div className="empty">
                    {category === undefined ? <EmptyFigure kind="drive" /> : null}
                    <h2>
                        {category === undefined ? 'The burrow is empty' : 'Nothing in here yet'}
                    </h2>
                    <p>
                        {phone
                            ? 'Upload a few photos with the button at the top. Make folders under the folder name and the sorter will start filing them for you.'
                            : 'Drop a few photos above. Create folders on the left and the sorter will start filing them for you.'}
                    </p>
                </div>
            ) : null}
            {picked.size > 0 || selecting ? (
                <div className="bulk-bar selection" role="toolbar" aria-label="Selected files">
                    <strong aria-live="polite">{picked.size} selected</strong>
                    <button
                        className="btn sm ghost"
                        onClick={() => setPicked(new Set(listed.map((f) => f.id)))}
                    >
                        Select all {listed.length}
                        {filesQuery.hasNextPage ? ' loaded' : ''}
                    </button>
                    <button
                        className="btn sm ghost"
                        onClick={() => {
                            setPicked(new Set());
                            setSelecting(false);
                        }}
                    >
                        {selecting ? 'Done' : 'Clear'}
                    </button>
                    <CategorySelect
                        id="move-selection"
                        value={moveTarget}
                        onChange={setMoveTarget}
                        categories={tree.data?.categories ?? []}
                        emptyLabel="Choose a folder..."
                        width="13.5rem"
                    />
                    <button
                        className="btn sm"
                        disabled={moveTarget === '' || picked.size === 0 || moveSelection.isPending}
                        onClick={() =>
                            moveSelection.mutate({
                                ids: [...picked],
                                categoryId: moveTarget,
                            })
                        }
                    >
                        {moveSelection.isPending ? <Spinner /> : <FolderInput size={15} />}
                        Move
                    </button>
                    <button
                        className="btn sm"
                        disabled={moveTarget === '' || picked.size === 0 || copySelection.isPending}
                        onClick={() =>
                            copySelection.mutate({ ids: [...picked], categoryId: moveTarget })
                        }
                    >
                        {copySelection.isPending ? <Spinner /> : <Copy size={15} />}
                        Copy
                    </button>
                    <button
                        className="btn sm ghost"
                        disabled={picked.size === 0 || moveSelection.isPending}
                        onClick={() => moveSelection.mutate({ ids: [...picked], categoryId: null })}
                    >
                        Unsort
                    </button>
                    <button
                        className="btn sm danger"
                        disabled={picked.size === 0}
                        onClick={() => setConfirmingDelete(true)}
                    >
                        <Trash2 size={15} />
                        Delete
                    </button>
                    <span className="muted small grow drag-hint">
                        Or drag any ticked file onto a folder on the left: only the ticked ones
                        move.
                    </span>
                </div>
            ) : null}
            {timelineOn && typeof category === 'string' && category !== 'unsorted' ? (
                <TimelineView
                    category={category}
                    granularity={granularity}
                    withSubfolders
                    openId={openId}
                    picked={picked}
                    selecting={selecting}
                    onOpen={(file) => {
                        setOpenedFromTimeline(file);
                        setOpenId(file.id);
                    }}
                    onToggle={(file) =>
                        setPicked((previous) => {
                            const next = new Set(previous);
                            if (next.has(file.id)) next.delete(file.id);
                            else next.add(file.id);
                            return next;
                        })
                    }
                />
            ) : null}
            <div
                className={`grid${picked.size > 0 || selecting ? ' picking' : ''}`}
                hidden={timelineOn}
            >
                {(timelineOn ? [] : listed).map((file, index) => (
                    <FileCard
                        key={file.id}
                        accession={index + 1}
                        lead={file.id === leadId}
                        file={file}
                        selected={file.id === openId}
                        checked={picked.has(file.id)}
                        dragIds={() => (picked.has(file.id) ? [...picked] : [file.id])}
                        onPick={(event) => pick(index, event)}
                        onOpen={(event) => {
                            // With files ticked a plain click ticks too, like a file manager; ctrl/shift always tick.
                            if (
                                selecting ||
                                event.shiftKey ||
                                event.ctrlKey ||
                                event.metaKey ||
                                picked.size > 0
                            )
                                pick(index, event);
                            else setOpenId(file.id);
                        }}
                    />
                ))}
            </div>
            {filesQuery.hasNextPage && !timelineOn ? (
                <div className="row" style={{ justifyContent: 'center', margin: '20px 0' }}>
                    <button
                        className="btn"
                        disabled={filesQuery.isFetchingNextPage}
                        onClick={() => void filesQuery.fetchNextPage()}
                    >
                        {filesQuery.isFetchingNextPage ? <Spinner /> : null}Load more
                    </button>
                </div>
            ) : null}

            {moreOpen && phone ? (
                <FolderSheet title={crumbs.at(-1) ?? 'Drive'} onClose={() => setMoreOpen(false)}>
                    {(close) => <ActionList actions={sheetActions} close={close} />}
                </FolderSheet>
            ) : null}
            {confirmingDelete && picked.size > 0 ? (
                <DeleteFilesDialog
                    count={picked.size}
                    files={listed.filter((f) => picked.has(f.id))}
                    busy={deleteSelection.isPending}
                    onCancel={() => setConfirmingDelete(false)}
                    onConfirm={() => deleteSelection.mutate([...picked])}
                />
            ) : null}
            {unzipping ? <UnzipDialog ids={unzipping} onClose={() => setUnzipping(null)} /> : null}
            {viewing ? (
                <Lightbox
                    name={viewing.name}
                    mime={viewing.mime}
                    size={viewing.size}
                    path={`/api/files/${viewing.id}/content`}
                    onClose={() => setViewId(null)}
                    onDownload={() => void downloadOriginal(viewing)}
                    onPrev={
                        viewAt > 0
                            ? () => setViewId((images[viewAt - 1] as FileItem).id)
                            : undefined
                    }
                    onNext={
                        viewAt < images.length - 1
                            ? () => setViewId((images[viewAt + 1] as FileItem).id)
                            : undefined
                    }
                />
            ) : null}
            {open ? (
                <Details
                    file={open}
                    onView={() => setViewId(open.id)}
                    onUnzip={() => setUnzipping([open.id])}
                    categories={tree.data?.categories ?? []}
                    onClose={() => setOpenId(null)}
                    onGone={() => {
                        setOpenId(null);
                        toast.say('Deleted.');
                    }}
                />
            ) : null}
        </div>
    );
}

const WHEN: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };

/** Copies files into a folder and says how many arrived; the originals stay where they are. */
function useCopyFiles(done?: () => void) {
    const client = useQueryClient();
    const toast = useToast();
    return useMutation({
        mutationFn: (v: { ids: string[]; categoryId: string }) =>
            api<{ copied: number }>('POST', '/api/files/copy', v),
        onSuccess: ({ copied }) => {
            for (const key of ['tree', 'files', 'sorting', 'types'])
                void client.invalidateQueries({ queryKey: [key] });
            toast.say(
                copied === 0
                    ? 'Already in that folder.'
                    : copied === 1
                      ? 'Copied.'
                      : `Copied ${String(copied)} files.`,
            );
            done?.();
        },
        onError: (e: Error) => toast.say(e.message),
    });
}

function Details({
    file,
    onView,
    onUnzip,
    categories,
    onClose,
    onGone,
}: {
    file: FileItem;
    onView: () => void;
    onUnzip: () => void;
    categories: CategoryNode[];
    onClose: () => void;
    onGone: () => void;
}): ReactNode {
    const leaving = useExit<HTMLElement>(
        useMediaQuery(PHONE) ? 'translateY(40px)' : 'translateX(100%)',
    );
    useBackClose(onClose);
    const [deleting, setDeleting] = useState(false);
    const closing = useRef(onClose);
    closing.current = onClose;
    // The panel sits after every card in the page, so a keyboard would have to walk all of them to reach it.
    useEffect(() => {
        const panel = leaving.current;
        const from = document.activeElement as HTMLElement | null;
        panel?.focus({ preventScroll: true });
        const onKey = (event: KeyboardEvent): void => {
            // A dialog or the full-screen view above the panel takes Escape first.
            if (event.key === 'Escape' && !document.querySelector('[aria-modal="true"]'))
                closing.current();
        };
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('keydown', onKey);
            if (panel?.contains(document.activeElement) || document.activeElement === document.body)
                from?.focus();
        };
    }, [file.id, leaving]);
    const client = useQueryClient();
    const toast = useToast();
    const [name, setName] = useState(file.name);
    const [sharing, setSharing] = useState(false);
    useEffect(() => setName(file.name), [file.name]);
    const done = (): void => {
        for (const key of ['files', 'tree', 'review', 'types', 'sorting'])
            void client.invalidateQueries({ queryKey: [key] });
    };
    const patch = useMutation({
        mutationFn: (body: { name?: string; categoryId?: string | null }) =>
            api('PATCH', `/api/files/${file.id}`, body),
        onSuccess: done,
        onError: (e: Error) => {
            toast.say(e.message);
            // Deleted in another tab or on another device: the panel would keep offering a file that is gone.
            if (e instanceof ApiError && e.status === 404) {
                done();
                closing.current();
            }
        },
    });
    const remove = useMutation({
        mutationFn: () => api('DELETE', `/api/files/${file.id}`),
        onSuccess: () => {
            done();
            onGone();
        },
        onError: (e: Error) => toast.say(e.message),
    });
    const original = async (): Promise<void> => {
        const url = URL.createObjectURL(await fetchBlob(`/api/files/${file.id}/content`));
        const link = Object.assign(document.createElement('a'), { href: url, download: file.name });
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    };

    const copy = useCopyFiles();

    return (
        <aside
            ref={leaving}
            tabIndex={-1}
            className="details"
            aria-label={`Details of ${file.name}`}
        >
            <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2>Details</h2>
                <button
                    className="tool"
                    aria-label="Close details"
                    title="Close details"
                    onClick={onClose}
                >
                    <X size={18} />
                </button>
            </div>
            <div className="preview">
                {file.mime.startsWith('image/') ? (
                    <button
                        type="button"
                        className="preview-open"
                        aria-label="Open full screen"
                        title="Open full screen"
                        onClick={onView}
                    >
                        <ProtectedImage path={`/api/files/${file.id}/content`} alt={file.name} />
                        <span className="preview-hint">
                            <Maximize2 size={14} /> Full screen
                        </span>
                    </button>
                ) : previewable(file.name, file.mime) ? (
                    <button
                        type="button"
                        className="preview-open doc"
                        aria-label="Open preview"
                        title="Open preview"
                        onClick={onView}
                    >
                        <FileText size={40} aria-hidden="true" />
                        <span>Open preview</span>
                        <span className="muted small">{file.mime}</span>
                    </button>
                ) : (
                    <p className="muted">No preview for {file.mime}</p>
                )}
            </div>
            <form
                className="field"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (name.trim() && name !== file.name) patch.mutate({ name: name.trim() });
                }}
            >
                <label htmlFor="file-name">Name</label>
                <input
                    id="file-name"
                    className="input"
                    value={name}
                    maxLength={255}
                    onChange={(event) => setName(event.target.value)}
                    onBlur={() =>
                        name.trim() && name !== file.name && patch.mutate({ name: name.trim() })
                    }
                />
            </form>
            <div className="field">
                <label htmlFor="file-cat">Folder</label>
                <CategorySelect
                    id="file-cat"
                    value={file.categoryId === null ? '' : String(file.categoryId)}
                    onChange={(value) => patch.mutate({ categoryId: value === '' ? null : value })}
                    categories={categories}
                    emptyLabel="Unsorted"
                    width="100%"
                />
            </div>
            <div className="field">
                <label htmlFor="file-copy">Also put a copy in</label>
                <CategorySelect
                    id="file-copy"
                    value=""
                    onChange={(value) =>
                        value !== '' && copy.mutate({ ids: [file.id], categoryId: value })
                    }
                    categories={categories}
                    emptyLabel="Choose a folder..."
                    width="100%"
                />
            </div>
            <dl className="kv">
                <dt>Location</dt>
                <dd>{file.categoryPath.length > 0 ? file.categoryPath.join(' / ') : 'Unsorted'}</dd>
                <dt>Type</dt>
                <dd>{file.mime}</dd>
                <dt>Size</dt>
                <dd>{formatBytes(file.size)}</dd>
                <dt>Added</dt>
                <dd>{new Date(file.createdAt).toLocaleString(undefined, WHEN)}</dd>
                {file.takenAt ? (
                    <>
                        <dt>{/^(image|video)\//.test(file.mime) ? 'Taken' : 'Changed'}</dt>
                        <dd>{new Date(file.takenAt).toLocaleString(undefined, WHEN)}</dd>
                    </>
                ) : null}
                {file.place ? (
                    <>
                        <dt>Place</dt>
                        <dd>
                            {file.place}
                            {file.placeScore ? (
                                <span className="muted small">
                                    {' '}
                                    · {Math.round(file.placeScore * 100)}% sure
                                </span>
                            ) : null}
                        </dd>
                    </>
                ) : null}
                {file.latitude != null && file.longitude != null ? (
                    <>
                        <dt>GPS</dt>
                        <dd>
                            <a
                                href={`https://www.openstreetmap.org/?mlat=${String(file.latitude)}&mlon=${String(file.longitude)}#map=15/${String(file.latitude)}/${String(file.longitude)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                            >
                                {file.latitude.toFixed(4)}, {file.longitude.toFixed(4)}
                            </a>
                        </dd>
                    </>
                ) : null}
                {file.confidence !== null ? (
                    <>
                        <dt>Sorter</dt>
                        <dd>{Math.round(file.confidence * 100)}% sure</dd>
                    </>
                ) : null}
            </dl>
            <div className="row">
                <button className="btn ghost" onClick={() => void original()}>
                    <Download size={16} />
                    Download
                </button>
                {/\.zip$/i.test(file.name) ? (
                    <button className="btn ghost" onClick={onUnzip}>
                        <FolderOpen size={16} />
                        Unzip
                    </button>
                ) : null}
                <button className="btn ghost" onClick={() => setSharing(true)}>
                    <Share2 size={16} />
                    Share
                </button>
                <button className="btn danger" onClick={() => setDeleting(true)}>
                    <Trash2 size={16} />
                    Delete
                </button>
            </div>
            {deleting ? (
                <DeleteFilesDialog
                    count={1}
                    files={[file]}
                    busy={remove.isPending}
                    onCancel={() => setDeleting(false)}
                    onConfirm={() => remove.mutate()}
                />
            ) : null}
            {sharing ? (
                <ShareDialog
                    target={{ kind: 'file', id: file.id, name: file.name }}
                    onClose={() => setSharing(false)}
                />
            ) : null}
        </aside>
    );
}
