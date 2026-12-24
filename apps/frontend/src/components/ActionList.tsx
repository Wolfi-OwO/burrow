import type { ReactNode } from 'react';

export interface SheetAction {
    label: string;
    /** What it does. A phone has no hover, so what desktop puts in a tooltip is written out. */
    hint: string;
    icon: ReactNode;
    tone: 'clay' | 'sky' | 'leaf' | 'sun' | 'sea';
    disabled?: boolean;
    run: () => void;
}

/** The rows of an action sheet. A row closes the sheet and does its thing. */
export function ActionList({
    actions,
    close,
}: {
    actions: SheetAction[];
    close: () => void;
}): ReactNode {
    return (
        <ul className="action-list">
            {actions.map((action) => (
                <li key={action.label}>
                    <button
                        type="button"
                        disabled={action.disabled}
                        onClick={() => {
                            close();
                            action.run();
                        }}
                    >
                        <span className={`action-icon ${action.tone}`} aria-hidden="true">
                            {action.icon}
                        </span>
                        <span>
                            <b>{action.label}</b>
                            <small>{action.hint}</small>
                        </span>
                    </button>
                </li>
            ))}
        </ul>
    );
}
