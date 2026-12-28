import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Ellipsis,
    Folder,
    FolderOpen,
    Layers,
    Check,
    CheckSquare,
    FolderInput,
    Inbox,
    Pencil,
    Plus,
    RotateCcw,
    Share2,
    Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { DragEvent, MouseEvent, ReactNode } from 'react';

import { api } from '../lib/api.ts';
import type { CategoryNode } from '../lib/types.ts';
import { CategorySelect } from './CategorySelect.tsx';
import { RowMenu } from './RowMenu.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { Dialog, PromptDialog, useToast } from './ui.tsx';
import { TourStop } from './TourStop.tsx';

export const DRAG_FILE = 'application/x-burrow-file';
/** A JSON list of file ids: everything a ticked selection carries when it is dragged. */
export const DRAG_FILES = 'application/x-burrow-files';
export const DRAG_CATEGORY = 'application/x-burrow-category';

interface Props {
    selected: string | 'unsorted' | null;
    onSelect: (value: string | 'unsorted' | null) => void;
    /** Phone: one level at a time with the row actions behind one button, instead of the indented tree. */
    drill?: boolean;
}

type Modal =
    | { kind: 'create'; parent: CategoryNode | null }
    | { kind: 'rename'; node: CategoryNode }
    | { kind: 'delete'; node: CategoryNode }
    | { kind: 'deleteMany' }
    | { kind: 'share'; node: CategoryNode }
    | { kind: 'resort'; node: CategoryNode }
    | { kind: 'move'; node: CategoryNode };

/** The category tree, rendered straight from the server's path order (FR-013): a parent always precedes its children. */
export function Tree({ selected, onSelect, drill = false }: Props): ReactNode {
    const client = useQueryClient();
    const toast = useToast();
    const tree = useQuery({
        queryKey: ['tree'],
        queryFn: () => api<{ categories: CategoryNode[] }>('GET', '/api/categories'),
    });
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const [opened, setOpened] = useState<string | null | undefined>(undefined);
    const [slide, setSlide] = useState<'in' | 'out' | null>(null);
    const [menu, setMenu] = useState<string | null>(null);
    const [over, setOver] = useState<string | 'unsorted' | null>(null);
    const [modal, setModal] = useState<Modal | null>(null);

    const nodes = tree.data?.categories ?? [];
    const hasChildren = useMemo(
        () => new Set(nodes.filter((n) => n.parentId !== null).map((n) => n.parentId)),
        [nodes],
    );
    // Hide the subtree of any collapsed node without rebuilding structure: skip rows whose path starts with a collapsed one.
    const visible = nodes.filter(
        (n) =>
            ![...collapsed].some((id) => {
                const hidden = nodes.find((c) => c.id === id);
                return hidden !== undefined && n.path.startsWith(`${hidden.path}.`);
            }),
    );

    // Select mode: tick several folders (shift-click takes a range of the visible rows) and delete them together.
    const [selecting, setSelecting] = useState(false);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [anchor, setAnchor] = useState<string | null>(null);
    /** The folders that go when `ids` are deleted: each with everything below it. */
    const impact = (
        ids: Iterable<string>,
    ): { tops: CategoryNode[]; folders: number; files: number } => {
        const wanted = new Set(ids);
        const chosen = nodes.filter((n) => wanted.has(n.id));
        const tops = chosen.filter(
            (n) => !chosen.some((o) => o.id !== n.id && n.path.startsWith(`${o.path}.`)),
        );
        const going = nodes.filter((n) =>
            tops.some((t) => n.id === t.id || n.path.startsWith(`${t.path}.`)),
        );
        return {
            tops,
            folders: going.length,
            files: going.reduce((sum, n) => sum + n.fileCount, 0),
        };
    };
    const pick = (node: CategoryNode, event: { shiftKey: boolean }): void => {
        const next = new Set(picked);
        const from = anchor === null ? -1 : visible.findIndex((n) => n.id === anchor);
        const to = visible.findIndex((n) => n.id === node.id);
        if (event.shiftKey && from !== -1 && to !== -1) {
            const [lo, hi] = from < to ? [from, to] : [to, from];
            for (const n of visible.slice(lo, hi + 1)) next.add(n.id);
        } else {
            if (next.has(node.id)) next.delete(node.id);
            else next.add(node.id);
            setAnchor(node.id);
        }
        setPicked(next);
    };
    const stopSelecting = (): void => {
        setSelecting(false);
        setPicked(new Set());
        setAnchor(null);
    };
    /** True for a row whose folder is not ticked itself but goes with a ticked folder above it. */
    const impliedByPick = (node: CategoryNode): boolean =>
        !picked.has(node.id) &&
        nodes.some((o) => picked.has(o.id) && node.path.startsWith(`${o.path}.`));

    // Every list that is built from where files sit. 'types' (the kind counts) and 'sorting' (what is still
    // unplaced) were missing here, so after a single drag they showed the old folder until the 15 s stale time ran out.
    const refresh = (): void => {
        for (const key of ['tree', 'files', 'review', 'types', 'sorting'])
            void client.invalidateQueries({ queryKey: [key] });
    };
    const fail = (error: Error): void => toast.say(error.message);

    const create = useMutation({
        mutationFn: (v: { name: string; parentId: string | null }) =>
            api('POST', '/api/categories', v),
        onSuccess: refresh,
        onError: fail,
    });
    const rename = useMutation({
        mutationFn: (v: { id: string; name: string }) =>
            api('PATCH', `/api/categories/${String(v.id)}`, { name: v.name }),
        onSuccess: refresh,
        onError: fail,
    });
    const resort = useMutation({
        mutationFn: (n: CategoryNode) =>
            api<{ queued: number }>('POST', '/api/sorting/resort', { categoryId: n.id }),
        onSuccess: (r) => {
            refresh();
            toast.say(
                `${String(r.queued)} file${r.queued === 1 ? '' : 's'} sent back. Open Unsorted and press Sort all now.`,
            );
        },
        onError: (e: Error) => toast.say(e.message),
    });
    const move = useMutation({
        mutationFn: (v: { id: string; parentId: string | null }) =>
            api('POST', `/api/categories/${String(v.id)}/move`, { parentId: v.parentId }),
        onSuccess: refresh,
        onError: fail,
    });
    const removed = (r: { categories: number; files: number }): void => {
        toast.say(
            `Deleted ${String(r.categories)} categor${r.categories === 1 ? 'y' : 'ies'}. ${
                r.files > 0
                    ? `${String(r.files)} file${r.files === 1 ? '' : 's'} moved up, none deleted.`
                    : 'No files were in them.'
            }`,
        );
    };
    const remove = useMutation({
        mutationFn: (node: CategoryNode) =>
            api<{ categories: number; files: number }>(
                'DELETE',
                `/api/categories/${String(node.id)}?onNonEmpty=subtree`,
            ),
        onSuccess: (r, node) => {
            refresh();
            setModal(null);
            removed(r);
            if (selected === node.id) onSelect(null);
        },
        onError: fail,
    });
    const removeMany = useMutation({
        mutationFn: (ids: string[]) =>
            api<{ categories: number; files: number }>('POST', '/api/categories/delete', { ids }),
        onSuccess: (r, ids) => {
            refresh();
            setModal(null);
            stopSelecting();
            removed(r);
            if (
                typeof selected === 'string' &&
                selected !== 'unsorted' &&
                impact(ids).tops.length > 0
            ) {
                const gone = new Set(impact(ids).tops.map((t) => t.path));
                const current = nodes.find((n) => n.id === selected);
                if (
                    current &&
                    [...gone].some((p) => current.path === p || current.path.startsWith(`${p}.`))
                )
                    onSelect(null);
            }
        },
        onError: fail,
    });
    const refile = useMutation({
        mutationFn: (v: { fileId: string; categoryId: string | null }) =>
            api('PATCH', `/api/files/${v.fileId}`, { categoryId: v.categoryId }),
        onSuccess: () => {
            refresh();
            toast.say('Filed.');
        },
        onError: fail,
    });

    const refileMany = useMutation({
        mutationFn: (v: { ids: string[]; categoryId: string | null }) =>
            api<{ moved: number }>('POST', '/api/files/move', v),
        onSuccess: (result) => {
            refresh();
            void client.invalidateQueries({ queryKey: ['types'] });
            // The drive page drops its selection: what was ticked has been moved.
            window.dispatchEvent(new Event('burrow:files-moved'));
            toast.say(result.moved === 1 ? 'Filed.' : `Filed ${String(result.moved)} files.`);
        },
        onError: fail,
    });

    const drop = (event: DragEvent, target: string | 'unsorted'): void => {
        event.preventDefault();
        setOver(null);
        const many = event.dataTransfer.getData(DRAG_FILES);
        if (many) {
            let ids: unknown;
            try {
                ids = JSON.parse(many);
            } catch {
                return;
            }
            if (Array.isArray(ids) && ids.length > 0 && ids.every((i) => typeof i === 'string'))
                refileMany.mutate({
                    ids: ids as string[],
                    categoryId: target === 'unsorted' ? null : target,
                });
            return;
        }
        const fileId = event.dataTransfer.getData(DRAG_FILE);
        const categoryId = event.dataTransfer.getData(DRAG_CATEGORY);
        if (fileId) refile.mutate({ fileId, categoryId: target === 'unsorted' ? null : target });
        else if (categoryId && target !== 'unsorted')
            move.mutate({ id: categoryId, parentId: target });
    };
    const dropProps = (target: string | 'unsorted') => ({
        onDragOver: (event: DragEvent) => {
            event.preventDefault();
            setOver(target);
        },
        onDragLeave: () => setOver((current) => (current === target ? null : current)),
        onDrop: (event: DragEvent) => drop(event, target),
    });

    const actions = (node: CategoryNode, labelled: boolean): ReactNode => (
        <>
            <button
                className="tool"
                aria-label={`Add a subcategory to ${node.name}`}
                title={`Add a subcategory to ${node.name}`}
                onClick={() => setModal({ kind: 'create', parent: node })}
            >
                <Plus size={14} />
                {labelled ? <span>New subfolder</span> : null}
            </button>
            <button
                className="tool"
                aria-label={`Rename ${node.name}`}
                title={`Rename ${node.name}`}
                onClick={() => setModal({ kind: 'rename', node })}
            >
                <Pencil size={14} />
                {labelled ? <span>Rename</span> : null}
            </button>
            <button
                className="tool"
                aria-label={`Move ${node.name}`}
                title={`Move ${node.name}`}
                onClick={() => setModal({ kind: 'move', node })}
            >
                <FolderInput size={14} />
                {labelled ? <span>Move</span> : null}
            </button>
            <button
                className="tool"
                aria-label={`Re-sort ${node.name}`}
                title={`Re-sort ${node.name}`}
                onClick={() => setModal({ kind: 'resort', node })}
            >
                <RotateCcw size={14} />
                {labelled ? <span>Re-sort</span> : null}
            </button>
            <button
                className="tool"
                aria-label={`Share ${node.name}`}
                title={`Share ${node.name}`}
                onClick={() => setModal({ kind: 'share', node })}
            >
                <Share2 size={14} />
                {labelled ? <span>Share</span> : null}
            </button>
            <button
                className="tool"
                aria-label={`Delete ${node.name}`}
                title={`Delete ${node.name}`}
                onClick={() => setModal({ kind: 'delete', node })}
            >
                <Trash2 size={14} />
                {labelled ? <span>Delete</span> : null}
            </button>
        </>
    );

    // Where the phone list stands: inside the current folder if it has folders of its own, else beside it.
    const current = nodes.find((n) => n.id === selected);
    // A level that has just been deleted falls back to the default instead of leaving an empty list.
    const known = opened === null || nodes.some((n) => n.id === opened);
    const level =
        opened !== undefined && known
            ? opened
            : current
              ? hasChildren.has(current.id)
                  ? current.id
                  : current.parentId
              : null;
    // What "All" ticks: only what is on the screen, so a bulk delete never reaches folders nobody saw.
    const listed = drill ? nodes.filter((n) => n.parentId === level) : visible;
    const allListed = listed.length > 0 && listed.every((n) => picked.has(n.id));
    const here = nodes.find((n) => n.id === level);
    const go = (to: string | null, direction: 'in' | 'out'): void => {
        setSlide(direction);
        setOpened(to);
        setMenu(null);
        setPicked(new Set());
    };

    const list = (
        <nav className="drill" aria-label="Categories">
            {here ? (
                <button className="drill-back" onClick={() => go(here.parentId, 'out')}>
                    <ChevronLeft size={18} />
                    {nodes.find((n) => n.id === here.parentId)?.name ?? 'All folders'}
                </button>
            ) : null}
            <ul key={level ?? 'root'} className={slide ? `slide-${slide}` : undefined}>
                {here ? (
                    <li>
                        <div className={`drill-row${selected === here.id ? ' active' : ''}`}>
                            <button
                                className="drill-open"
                                disabled={selecting}
                                onClick={() => onSelect(here.id)}
                            >
                                <FolderOpen size={20} />
                                <span className="name">{here.name}</span>
                                <span className="n">{here.fileCount || ''}</span>
                            </button>
                            {selecting ? null : (
                                <button
                                    className="tool"
                                    aria-label={`Actions for ${here.name}`}
                                    aria-expanded={menu === here.id}
                                    onClick={() => setMenu(menu === here.id ? null : here.id)}
                                >
                                    <Ellipsis size={18} />
                                </button>
                            )}
                            <span className="tool-gap" />
                        </div>
                        {menu === here.id && !selecting ? (
                            <div className="drill-acts">{actions(here, true)}</div>
                        ) : null}
                    </li>
                ) : (
                    <>
                        <li>
                            <div className={`drill-row${selected === null ? ' active' : ''}`}>
                                <button
                                    className="drill-open"
                                    disabled={selecting}
                                    onClick={() => onSelect(null)}
                                >
                                    <Layers size={20} />
                                    <span className="name">Everything</span>
                                </button>
                            </div>
                        </li>
                        <li>
                            <div className={`drill-row${selected === 'unsorted' ? ' active' : ''}`}>
                                <button
                                    className="drill-open"
                                    disabled={selecting}
                                    onClick={() => onSelect('unsorted')}
                                >
                                    <Inbox size={20} />
                                    <span className="name">Unsorted</span>
                                </button>
                            </div>
                        </li>
                    </>
                )}
                {nodes
                    .filter((n) => n.parentId === level)
                    .map((node) => (
                        <li key={node.id} className={level !== null ? 'child' : undefined}>
                            <div
                                className={`drill-row${selected === node.id ? ' active' : ''}${picked.has(node.id) ? ' picked' : ''}`}
                            >
                                {selecting ? (
                                    <input
                                        type="checkbox"
                                        className="pick-box"
                                        checked={picked.has(node.id) || impliedByPick(node)}
                                        disabled={impliedByPick(node)}
                                        aria-label={`Select ${node.name}`}
                                        onChange={() => undefined}
                                        onClick={(event) => pick(node, event)}
                                    />
                                ) : null}
                                <button
                                    className="drill-open"
                                    onClick={(event) =>
                                        selecting ? pick(node, event) : onSelect(node.id)
                                    }
                                >
                                    <Folder size={20} />
                                    <span className="name">{node.name}</span>
                                    <span className="n">{node.fileCount || ''}</span>
                                </button>
                                {selecting ? null : (
                                    <button
                                        className="tool"
                                        aria-label={`Actions for ${node.name}`}
                                        aria-expanded={menu === node.id}
                                        onClick={() => setMenu(menu === node.id ? null : node.id)}
                                    >
                                        <Ellipsis size={18} />
                                    </button>
                                )}
                                {hasChildren.has(node.id) ? (
                                    <button
                                        className="tool"
                                        aria-label={`Open the folders in ${node.name}`}
                                        onClick={() => go(node.id, 'in')}
                                    >
                                        <ChevronRight size={18} />
                                    </button>
                                ) : (
                                    <span className="tool-gap" />
                                )}
                            </div>
                            {menu === node.id && !selecting ? (
                                <div className="drill-acts">{actions(node, true)}</div>
                            ) : null}
                        </li>
                    ))}
            </ul>
        </nav>
    );

    return (
        <>
            <div className="tree-actions">
                <TourStop id="new-category">
                    <button
                        className="btn sm"
                        onClick={() =>
                            setModal({ kind: 'create', parent: drill ? (here ?? null) : null })
                        }
                    >
                        <Plus size={15} /> New category
                    </button>
                </TourStop>
                {nodes.length > 0 ? (
                    <button
                        className={`btn sm ghost${selecting ? ' on' : ''}`}
                        aria-pressed={selecting}
                        onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
                    >
                        <CheckSquare size={15} /> {selecting ? 'Done' : 'Select'}
                    </button>
                ) : null}
            </div>
            {selecting ? (
                <div className="tree-bulk" role="toolbar" aria-label="Selected categories">
                    <span className={`small${picked.size === 0 ? ' hint' : ''}`}>
                        {picked.size === 0
                            ? drill
                                ? 'Tick the folders.'
                                : 'Click folders; shift-click takes a range.'
                            : `${String(picked.size)} selected`}
                    </span>
                    <button
                        className="btn sm ghost"
                        onClick={() =>
                            setPicked(allListed ? new Set() : new Set(listed.map((n) => n.id)))
                        }
                    >
                        {allListed ? 'None' : 'All'}
                    </button>
                    <button
                        className="btn sm danger"
                        disabled={picked.size === 0}
                        onClick={() => setModal({ kind: 'deleteMany' })}
                    >
                        <Trash2 size={14} /> Delete
                    </button>
                </div>
            ) : null}
            {drill ? (
                list
            ) : (
                <nav className="tree" aria-label="Categories">
                    <button
                        className={`room ${selected === null ? 'active' : ''}`}
                        onClick={() => onSelect(null)}
                        aria-current={selected === null}
                    >
                        <span className="name">Everything</span>
                    </button>
                    <button
                        className={`room ${selected === 'unsorted' ? 'active' : ''} ${over === 'unsorted' ? 'drop' : ''}`}
                        onClick={() => onSelect('unsorted')}
                        {...dropProps('unsorted')}
                    >
                        <Inbox size={16} />
                        <span className="name">Unsorted</span>
                    </button>
                    {tree.isLoading ? (
                        <p className="muted small" style={{ padding: 10 }}>
                            Loading the tree...
                        </p>
                    ) : null}
                    {visible.map((node) => (
                        <div
                            key={node.id}
                            style={{ marginLeft: node.depth * 14 }}
                            className={node.depth > 0 ? 'tunnel' : undefined}
                        >
                            <div
                                className={`room ${selected === node.id ? 'active' : ''} ${over === node.id ? 'drop' : ''}${picked.has(node.id) ? ' picked' : ''}${impliedByPick(node) ? ' implied' : ''}`}
                                draggable={!selecting}
                                onDragStart={(event) =>
                                    event.dataTransfer.setData(DRAG_CATEGORY, String(node.id))
                                }
                                {...dropProps(node.id)}
                                onClick={(event: MouseEvent) => {
                                    // Ctrl/cmd-click starts selecting without the Select button.
                                    if (selecting || event.ctrlKey || event.metaKey) {
                                        setSelecting(true);
                                        pick(node, event);
                                    } else onSelect(node.id);
                                }}
                                onMouseDown={(event) => {
                                    // No text selection while shift-clicking a range.
                                    if (selecting && event.shiftKey) event.preventDefault();
                                }}
                                role="button"
                                tabIndex={0}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter' || event.key === ' ') {
                                        event.preventDefault();
                                        if (selecting) pick(node, event);
                                        else onSelect(node.id);
                                    }
                                }}
                                aria-current={selected === node.id}
                                aria-pressed={
                                    selecting
                                        ? picked.has(node.id) || impliedByPick(node)
                                        : undefined
                                }
                            >
                                {hasChildren.has(node.id) ? (
                                    <span
                                        role="button"
                                        tabIndex={-1}
                                        aria-label={collapsed.has(node.id) ? 'Expand' : 'Collapse'}
                                        title={collapsed.has(node.id) ? 'Expand' : 'Collapse'}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            setCollapsed((s) => {
                                                const next = new Set(s);
                                                if (!next.delete(node.id)) next.add(node.id);
                                                return next;
                                            });
                                        }}
                                    >
                                        {collapsed.has(node.id) ? (
                                            <ChevronRight size={15} />
                                        ) : (
                                            <ChevronDown size={15} />
                                        )}
                                    </span>
                                ) : (
                                    <span className="fold-space" />
                                )}
                                <span className="name">{node.name}</span>
                                {selecting ? null : (
                                    <span
                                        className="acts"
                                        onClick={(event) => event.stopPropagation()}
                                    >
                                        <RowMenu label={`Actions for ${node.name}`}>
                                            {actions(node, true)}
                                        </RowMenu>
                                    </span>
                                )}
                                {selecting ? (
                                    // The tick takes the count's place, so no row moves or grows.
                                    <span className="tree-tick" aria-hidden="true">
                                        <Check size={11} strokeWidth={3.5} />
                                    </span>
                                ) : (
                                    <span className="n">{node.fileCount || ''}</span>
                                )}
                            </div>
                        </div>
                    ))}
                </nav>
            )}

            {modal?.kind === 'resort' ? (
                <Dialog title={`Re-sort "${modal.node.name}"?`} onClose={() => setModal(null)}>
                    <p>
                        Every file in this folder and below it goes back to Unsorted and the sorter
                        decides again with your current folders. Pictures that fit nowhere stay in
                        Unsorted.
                    </p>
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                        <button className="btn ghost" onClick={() => setModal(null)}>
                            Cancel
                        </button>
                        <button
                            className="btn"
                            onClick={() => {
                                resort.mutate(modal.node);
                                setModal(null);
                            }}
                        >
                            Send back to the sorter
                        </button>
                    </div>
                </Dialog>
            ) : null}
            {modal?.kind === 'share' ? (
                <ShareDialog
                    target={{ kind: 'category', id: modal.node.id, name: modal.node.name }}
                    onClose={() => setModal(null)}
                />
            ) : null}
            {modal?.kind === 'create' ? (
                <PromptDialog
                    title={modal.parent ? `New category in "${modal.parent.name}"` : 'New category'}
                    label="Name"
                    confirm="Create"
                    tour="name-folder"
                    onClose={() => setModal(null)}
                    onSubmit={(name) => {
                        create.mutate({ name, parentId: modal.parent?.id ?? null });
                        setModal(null);
                    }}
                />
            ) : null}
            {modal?.kind === 'rename' ? (
                <PromptDialog
                    title="Rename category"
                    label="Name"
                    initial={modal.node.name}
                    confirm="Rename"
                    onClose={() => setModal(null)}
                    onSubmit={(name) => {
                        rename.mutate({ id: modal.node.id, name });
                        setModal(null);
                    }}
                />
            ) : null}
            {modal?.kind === 'move' ? (
                <MoveDialog
                    node={modal.node}
                    nodes={nodes}
                    onClose={() => setModal(null)}
                    onMove={(parentId) => {
                        move.mutate({ id: modal.node.id, parentId });
                        setModal(null);
                    }}
                />
            ) : null}
            {modal?.kind === 'delete' ? (
                <DeleteDialog
                    title={`Delete "${modal.node.name}"?`}
                    impact={impact([modal.node.id])}
                    parentName={nodes.find((n) => n.id === modal.node.parentId)?.name ?? null}
                    busy={remove.isPending}
                    confirmLabel={
                        impact([modal.node.id]).folders > 1 ? 'Delete with subcategories' : 'Delete'
                    }
                    onCancel={() => setModal(null)}
                    onConfirm={() => remove.mutate(modal.node)}
                />
            ) : null}
            {modal?.kind === 'deleteMany' ? (
                <DeleteDialog
                    title={`Delete ${String(picked.size)} categor${picked.size === 1 ? 'y' : 'ies'}?`}
                    impact={impact(picked)}
                    parentName={null}
                    busy={removeMany.isPending}
                    confirmLabel="Delete them"
                    onCancel={() => setModal(null)}
                    onConfirm={() => removeMany.mutate([...picked])}
                />
            ) : null}
        </>
    );
}

/** Picks the new parent for a move; the node's own subtree is not offered (the server refuses it too). */
function MoveDialog(props: {
    node: CategoryNode;
    nodes: CategoryNode[];
    onClose: () => void;
    onMove: (parentId: string | null) => void;
}): ReactNode {
    const [target, setTarget] = useState<string>('');
    const options = props.nodes.filter(
        (n) => n.path !== props.node.path && !n.path.startsWith(`${props.node.path}.`),
    );
    return (
        <Dialog title={`Move "${props.node.name}"`} onClose={props.onClose}>
            <div className="field">
                <label htmlFor="move-target">
                    New parent (its subcategories and files come along)
                </label>
                <CategorySelect
                    id="move-target"
                    value={target}
                    onChange={setTarget}
                    categories={options}
                    emptyLabel="Top level"
                    width="100%"
                />
            </div>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn ghost" onClick={props.onClose}>
                    Cancel
                </button>
                <button className="btn" onClick={() => props.onMove(target === '' ? null : target)}>
                    Move
                </button>
            </div>
        </Dialog>
    );
}

/** What deleting would take with it, said before it happens: folders, and where the files go (none is deleted). */
function DeleteDialog({
    title,
    impact,
    parentName,
    busy,
    confirmLabel,
    onCancel,
    onConfirm,
}: {
    title: string;
    impact: { tops: CategoryNode[]; folders: number; files: number };
    parentName: string | null;
    busy: boolean;
    confirmLabel: string;
    onCancel: () => void;
    onConfirm: () => void;
}): ReactNode {
    const below = impact.folders - impact.tops.length;
    const single = impact.tops.length === 1 ? impact.tops[0] : undefined;
    const destination = single
        ? single.parentId === null
            ? 'Unsorted'
            : `"${parentName ?? 'the folder above'}"`
        : 'the folder above each one, or Unsorted';
    return (
        <Dialog title={title} onClose={onCancel}>
            <p>
                {impact.folders === 1
                    ? 'This folder will be deleted.'
                    : `${String(impact.folders)} folders will be deleted${
                          below > 0
                              ? `: the ${String(impact.tops.length)} you chose and the ${String(below)} subcategor${below === 1 ? 'y' : 'ies'} inside ${impact.tops.length === 1 ? 'it' : 'them'}.`
                              : '.'
                      }`}
            </p>
            <p className="muted">
                {impact.files > 0
                    ? `The ${String(impact.files)} file${impact.files === 1 ? '' : 's'} in ${impact.folders === 1 ? 'it' : 'them'} ${impact.files === 1 ? 'is' : 'are'} not deleted: ${impact.files === 1 ? 'it moves' : 'they move'} to ${destination}.`
                    : 'There are no files in it.'}
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn ghost" onClick={onCancel}>
                    Cancel
                </button>
                <button className="btn danger" disabled={busy} onClick={onConfirm}>
                    {confirmLabel}
                </button>
            </div>
        </Dialog>
    );
}
