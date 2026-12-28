import type { ReactNode } from 'react';

import { Dialog, Spinner } from './ui.tsx';

const SHOWN = 4;

/** Deleting files cannot be undone, so it names them and counts them before it happens. */
export function DeleteFilesDialog(props: {
    count: number;
    names: string[];
    busy: boolean;
    onCancel: () => void;
    onConfirm: () => void;
}): ReactNode {
    const { count, names, busy } = props;
    const what = count === 1 ? '1 file' : `${String(count)} files`;
    const more = count - Math.min(names.length, SHOWN);
    return (
        <Dialog title={`Delete ${what}?`} onClose={props.onCancel}>
            <ul className="delete-names">
                {names.slice(0, SHOWN).map((name, i) => (
                    <li key={i}>{name}</li>
                ))}
                {more > 0 && names.length > 0 ? <li className="muted">and {more} more</li> : null}
            </ul>
            <p className="muted">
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
