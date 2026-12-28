import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, FolderInput, FolderPlus, Pencil, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { api, uploadWithProgress } from '../lib/api.ts';
import type { ShareRights } from '../lib/types.ts';
import { CategorySelect } from './CategorySelect.tsx';
import { RowMenu } from './RowMenu.tsx';
import { Dialog, PromptDialog, Spinner, useToast } from './ui.tsx';

interface DriveFolder {
    id: string;
    name: string;
    parentId: string | null;
    depth: number;
    fileCount: number;
}

interface Drive {
    owner: string;
    rights: ShareRights;
    canCopy: boolean;
    /** The shared folder; null when the whole drive is shared. */
    root: string | null;
    folders: DriveFolder[];
}

export interface Item {
    kind: 'file' | 'folder';
    id: string;
    name: string;
}

type Task = { what: 'new-folder' } | { what: 'rename' | 'move' | 'copy' | 'delete'; item: Item };

export interface SharedDrive {
    /** Nothing at all when this visitor may only look. */
    bar: ReactNode;
    menu: (item: Item) => ReactNode;
    drop: (files: FileList) => void;
    canAdd: boolean;
}

/**
 * What a visitor with rights can do in a shared drive: add, rename, move, copy and delete, each shown only when the
 * owner allows it. The server checks every request again, so hiding a button is for clarity, not for safety.
 */
export function useSharedDrive(
    token: string,
    enabled: boolean,
    folder: string | null,
): SharedDrive {
    const toast = useToast();
    const client = useQueryClient();
    const base = `/api/s/${token}/drive`;
    const drive = useQuery({
        queryKey: ['share-drive', token],
        queryFn: () => api<Drive>('GET', base),
        enabled,
        retry: false,
    });
    const [task, setTask] = useState<Task | null>(null);
    const [sending, setSending] = useState<{ done: number; of: number } | null>(null);
    const refresh = (): void => {
        void client.invalidateQueries({ queryKey: ['share', token] });
        void client.invalidateQueries({ queryKey: ['share-drive', token] });
    };
    const run = useMutation({
        mutationFn: (change: { method: string; path: string; body?: unknown; done: string }) =>
            api(change.method, `${base}${change.path}`, change.body),
        onSuccess: (_reply, change) => {
            refresh();
            toast.say(change.done);
            setTask(null);
        },
        onError: (error: Error) => toast.say(error.message),
    });

    const rights = drive.data?.rights ?? { add: false, organise: false, delete: false };

    // One after another, so a big pile does not arrive all at once and one refusal does not stop the rest.
    const upload = async (files: FileList): Promise<void> => {
        const list = [...files];
        let failed = 0;
        for (const [done, file] of list.entries()) {
            setSending({ done, of: list.length });
            try {
                await uploadWithProgress(
                    `${base}/files`,
                    file,
                    () => undefined,
                    folder ? { folderId: folder } : {},
                );
            } catch (error) {
                failed += 1;
                toast.say(`${file.name}: ${(error as Error).message}`);
            }
        }
        setSending(null);
        refresh();
        const stored = list.length - failed;
        if (stored > 0) toast.say(`Added ${String(stored)} file${stored === 1 ? '' : 's'}.`);
    };
    const drop = (files: FileList): void => {
        if (rights.add && !sending && files.length > 0) void upload(files);
    };

    const bar =
        rights.add || rights.organise || rights.delete ? (
            <div className="drive-bar">
                <p>
                    You can{' '}
                    {new Intl.ListFormat('en').format(
                        [
                            rights.add ? 'add files' : '',
                            rights.organise ? 'organise' : '',
                            rights.delete ? 'delete' : '',
                        ].filter(Boolean),
                    )}{' '}
                    in {drive.data?.owner}&rsquo;s drive.
                </p>
                <div className="row">
                    {rights.organise ? (
                        <button
                            type="button"
                            className="btn ghost"
                            onClick={() => setTask({ what: 'new-folder' })}
                        >
                            <FolderPlus size={16} />
                            New folder
                        </button>
                    ) : null}
                    {rights.add ? (
                        <label className="btn" aria-busy={sending !== null}>
                            {sending ? <Spinner /> : <Upload size={16} />}
                            {sending
                                ? `Adding ${String(sending.done + 1)} of ${String(sending.of)}`
                                : 'Add files'}
                            <input
                                type="file"
                                multiple
                                disabled={sending !== null}
                                onChange={(event) => {
                                    if (event.target.files) drop(event.target.files);
                                }}
                            />
                        </label>
                    ) : null}
                </div>
                {task ? (
                    <TaskDialog
                        task={task}
                        drive={drive.data as Drive}
                        folder={folder}
                        busy={run.isPending}
                        send={(change) => run.mutate(change)}
                        onClose={() => setTask(null)}
                    />
                ) : null}
            </div>
        ) : null;

    const menu = (item: Item): ReactNode => {
        const copies = item.kind === 'file' && drive.data?.canCopy === true;
        if (!rights.organise && !rights.delete) return null;
        return (
            <RowMenu label={`Actions for ${item.name}`}>
                {rights.organise ? (
                    <>
                        <button
                            type="button"
                            className="tool"
                            onClick={() => setTask({ what: 'rename', item })}
                        >
                            <Pencil size={15} />
                            Rename
                        </button>
                        <button
                            type="button"
                            className="tool"
                            onClick={() => setTask({ what: 'move', item })}
                        >
                            <FolderInput size={15} />
                            Move
                        </button>
                    </>
                ) : null}
                {copies ? (
                    <button
                        type="button"
                        className="tool"
                        onClick={() => setTask({ what: 'copy', item })}
                    >
                        <Copy size={15} />
                        Copy
                    </button>
                ) : null}
                {rights.delete ? (
                    <button
                        type="button"
                        className="tool danger"
                        onClick={() => setTask({ what: 'delete', item })}
                    >
                        <Trash2 size={15} />
                        Delete
                    </button>
                ) : null}
            </RowMenu>
        );
    };

    return { bar, menu, drop, canAdd: rights.add };
}

function TaskDialog({
    task,
    drive,
    folder,
    busy,
    send,
    onClose,
}: {
    task: Task;
    drive: Drive;
    folder: string | null;
    busy: boolean;
    send: (change: { method: string; path: string; body?: unknown; done: string }) => void;
    onClose: () => void;
}): ReactNode {
    const [target, setTarget] = useState('');
    if (task.what === 'new-folder')
        return (
            <PromptDialog
                title="New folder"
                label="Name"
                confirm="Make folder"
                onClose={onClose}
                onSubmit={(name) =>
                    send({
                        method: 'POST',
                        path: '/folders',
                        body: { name, parentId: folder },
                        done: `Made ${name}.`,
                    })
                }
            />
        );
    const { item, what } = task;
    const isFile = item.kind === 'file';
    if (what === 'rename')
        return (
            <PromptDialog
                title={`Rename ${item.name}`}
                label="New name"
                initial={item.name}
                confirm="Rename"
                onClose={onClose}
                onSubmit={(name) =>
                    send({
                        method: 'PATCH',
                        path: `/${isFile ? 'files' : 'folders'}/${item.id}`,
                        body: { name },
                        done: `Renamed to ${name}.`,
                    })
                }
            />
        );
    if (what === 'delete')
        return (
            <Dialog title={`Delete ${item.name}?`} onClose={onClose}>
                <p>
                    {isFile
                        ? `This removes it from ${drive.owner}’s drive for good.`
                        : 'The folder goes; the files in it move up one level and are kept.'}
                </p>
                <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
                    <button type="button" className="btn ghost" onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="btn danger"
                        disabled={busy}
                        onClick={() =>
                            send(
                                isFile
                                    ? {
                                          method: 'POST',
                                          path: '/files/delete',
                                          body: { ids: [item.id] },
                                          done: `Deleted ${item.name}.`,
                                      }
                                    : {
                                          method: 'DELETE',
                                          path: `/folders/${item.id}`,
                                          done: `Removed ${item.name}.`,
                                      },
                            )
                        }
                    >
                        {busy ? <Spinner /> : null}Delete
                    </button>
                </div>
            </Dialog>
        );
    // A shared folder is the top for this visitor: the empty choice stands for it, and nothing above it is offered.
    const top = drive.folders.find((f) => f.id === drive.root);
    const own = drive.folders.find((f) => f.id === item.id);
    const choices = drive.folders.filter((f) => f.id !== drive.root && f.id !== own?.id);
    const destination = target === '' ? drive.root : target;
    const verb = what === 'copy' ? 'Copy' : 'Move';
    return (
        <Dialog title={`${verb} ${item.name}`} onClose={onClose}>
            <div className="field">
                <span className="small muted">{verb} it to</span>
                <CategorySelect
                    value={target}
                    onChange={setTarget}
                    categories={choices.map((f) => ({
                        id: f.id,
                        name: f.name,
                        depth: top ? f.depth - 1 : f.depth,
                    }))}
                    emptyLabel={top ? top.name : isFile ? 'Unsorted' : 'Top level'}
                    label={`${verb} it to`}
                    width="100%"
                />
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
                <button type="button" className="btn ghost" onClick={onClose}>
                    Cancel
                </button>
                <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                        send(
                            isFile
                                ? {
                                      method: 'POST',
                                      path: `/files/${what === 'copy' ? 'copy' : 'move'}`,
                                      body: { ids: [item.id], categoryId: destination },
                                      done: `${what === 'copy' ? 'Copied' : 'Moved'} ${item.name}.`,
                                  }
                                : {
                                      method: 'POST',
                                      path: `/folders/${item.id}/move`,
                                      body: { parentId: destination },
                                      done: `Moved ${item.name}.`,
                                  },
                        )
                    }
                >
                    {busy ? <Spinner /> : null}
                    {verb}
                </button>
            </div>
        </Dialog>
    );
}
