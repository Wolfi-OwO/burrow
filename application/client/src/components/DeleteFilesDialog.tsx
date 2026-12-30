import type { ReactNode } from 'react';

import type { FileItem } from '../lib/types.ts';
import { TypeIcon } from './TypeIcon.tsx';
import { Dialog, ProtectedImage, Spinner } from './ui.tsx';

const SHOWN = 5;

/**
 * Deleting files cannot be undone, so it shows what goes: the pictures themselves, because a list of camera file names
 * says nothing about which ones were ticked.
 */
export function DeleteFilesDialog(props: {
    count: number;
    files: FileItem[];
    busy: boolean;
    onCancel: () => void;
    onConfirm: () => void;
}): ReactNode {
    const { count, files, busy } = props;
    const what = count === 1 ? '1 file' : `${String(count)} files`;
    // Six tiles fill the row: five files and the number of the rest, or six files when that is all there is.
    const shown = files.slice(0, count > SHOWN + 1 ? SHOWN : SHOWN + 1);
    const more = count - shown.length;
    return (
        <Dialog title={`Delete ${what}?`} onClose={props.onCancel}>
            <ul className="delete-tiles">
                {shown.map((file) => (
                    <li key={file.id} title={file.name}>
                        {file.mime.startsWith('image/') ? (
                            <ProtectedImage
                                path={`/api/files/${file.id}/thumbnail`}
                                alt={file.name}
                            />
                        ) : (
                            <TypeIcon size={30} name={file.name} mime={file.mime} />
                        )}
                    </li>
                ))}
                {more > 0 ? <li className="more">+{more}</li> : null}
            </ul>
            <p className="muted">
                {count === 1 && files[0] ? `${files[0].name} is removed for good. ` : ''}
                This cannot be undone. Share links to {count === 1 ? 'it' : 'them'} stop working.
            </p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn ghost" onClick={props.onCancel}>
                    Cancel
                </button>
                <button className="btn danger" disabled={busy} onClick={props.onConfirm}>
                    {busy ? <Spinner /> : null}
                    Delete {what}
                </button>
            </div>
        </Dialog>
    );
}
