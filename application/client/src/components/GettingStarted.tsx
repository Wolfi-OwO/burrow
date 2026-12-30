import { Check, X } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { PHONE, useMediaQuery } from '../lib/useMediaQuery.ts';
import type { CategoryNode } from '../lib/types.ts';

const KEY = 'burrow.gettingStarted.dismissed';

function dismissed(): boolean {
    try {
        return localStorage.getItem(KEY) === '1';
    } catch {
        return false;
    }
}

/**
 * A checklist rather than a tour: it sits beside the work, lets people start anywhere, and ticks itself from what is
 * really in the drive, so there is no separate progress state to drift out of date.
 */
export function GettingStarted({
    categories,
    hasFiles,
}: {
    categories: CategoryNode[];
    /** Any file at all: one that no folder holds yet is in no category's count. */
    hasFiles: boolean;
}): ReactNode {
    const [hidden, setHidden] = useState(dismissed);
    const placed = categories.filter((c) => c.name !== 'Unsorted');
    const phone = useMediaQuery(PHONE);
    const steps = [
        {
            title: 'Add your first files',
            hint: phone
                ? 'Use the upload button at the top. Zip files are unpacked.'
                : 'Drop them on the box below. Zip files are unpacked.',
            done: hasFiles,
        },
        {
            title: 'Make a folder',
            hint: phone
                ? 'Tap the name at the top of the page, then New folder.'
                : 'Use the plus in the list on the left, for example Holidays or Invoices.',
            done: placed.length > 0,
        },
        {
            title: 'Let the sorter file them',
            hint: 'New uploads are filed into your folders automatically.',
            done: placed.some((c) => c.fileCount > 0),
        },
    ];
    const finished = steps.filter((s) => s.done).length;
    if (hidden || finished === steps.length) return null;
    const close = (): void => {
        try {
            localStorage.setItem(KEY, '1');
        } catch {
            /* the checklist just comes back next visit */
        }
        setHidden(true);
    };
    return (
        <section className="getting-started" aria-labelledby="gs-title">
            <header>
                <h2 id="gs-title">Getting started</h2>
                <span className="muted">
                    {finished} of {steps.length}
                </span>
                <button
                    className="btn ghost sm"
                    type="button"
                    aria-label="Hide the checklist"
                    onClick={close}
                >
                    <X size={16} aria-hidden="true" />
                </button>
            </header>
            <ol>
                {steps.map((step) => (
                    <li key={step.title} className={step.done ? 'done' : undefined}>
                        <span className="gs-mark" aria-hidden="true">
                            {step.done ? <Check size={13} /> : null}
                        </span>
                        <span>
                            <strong>{step.title}</strong>
                            <span className="muted">{step.hint}</span>
                            {step.done ? <span className="gs-done"> (done)</span> : null}
                        </span>
                    </li>
                ))}
            </ol>
        </section>
    );
}
