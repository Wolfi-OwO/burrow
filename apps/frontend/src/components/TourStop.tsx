import type { ReactNode } from 'react';

export type TourStopId =
    | 'upload'
    | 'open-folders'
    | 'new-category'
    | 'name-folder'
    | 'drop'
    | 'view'
    | 'search'
    | 'nav-drive'
    | 'nav-review'
    | 'nav-assistant';

interface TourStopProps {
    id: TourStopId;
    /** Shown in place of the step's own words while this is the thing lit, so a phone can say something else. */
    title?: string;
    body?: string;
    children: ReactNode;
}

/**
 * Wrap this around anything the guided tour should point at. The wrapper has no box of its own
 * (`display: contents`), so it never changes a layout; the tour lights its first child.
 */
export function TourStop({ id, title, body, children }: TourStopProps): ReactNode {
    return (
        <div className="tour-stop" data-tour={id} data-tour-title={title} data-tour-body={body}>
            {children}
        </div>
    );
}
