import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

import { api, ApiError, CHUNKED_FROM_BYTES, uploadChunked, uploadWithProgress } from './api.ts';
import { useAuth } from './auth.tsx';
import { useServerEvents } from './events.tsx';
import { formatBytes } from './format.ts';
import type { Rate } from './transfer-rate.ts';
import { forgetRate, trackRate } from './transfer-rate.ts';
import type { FileItem } from './types.ts';

export interface UploadState {
    id: number;
    name: string;
    /** `processing`: the server has the bytes and takes the file through its steps. */
    state: 'sending' | 'unpacking' | 'processing' | 'new' | 'duplicate' | 'failed';
    message?: string;
    /** 0 to 1: how much of the upload has left, then how much of a zip has been unpacked. */
    progress?: number;
    /** Set for a zip the server is unpacking; its events carry the same id. */
    job?: string;
    /** The step a `processing` row is at; from `preview` on the file is in the drive. */
    step?: string;
    /** The server does the work (a link import), so closing the tab does not stop it. */
    server?: boolean;
    /** Speed and what is left, for the live remaining-time estimate (bytes while sending, entries while unpacking). */
    rate?: Rate;
}

/** The server's steps in order, with what each is called while it waits and while it runs. */
const STEPS = [
    { id: 'store', waiting: 'waiting to be stored', running: 'storing' },
    { id: 'preview', waiting: 'waiting for a preview', running: 'making a preview' },
    { id: 'sort', waiting: 'waiting to be sorted', running: 'sorting' },
    { id: 'rating', waiting: 'waiting for the last check', running: 'checking' },
];

export interface Job {
    id: string;
    kind: string;
    name: string | null;
    status: 'queued' | 'running' | 'done' | 'failed';
    step: string | null;
    attempts: number;
    error: string | null;
    done: boolean;
    result: { failed?: boolean; duplicate?: boolean; extracted?: number; skipped?: number };
}

/** What a queued file's row shows for where its job stands. */
function processing(
    job: Pick<Job, 'status' | 'step' | 'attempts' | 'error' | 'result'>,
): Partial<UploadState> {
    const index = Math.max(
        0,
        STEPS.findIndex((s) => s.id === job.step),
    );
    const step = STEPS[index] ?? { id: '', waiting: 'in line', running: 'working' };
    if (job.status === 'done')
        return {
            state: job.result.duplicate === true ? 'duplicate' : 'new',
            progress: 1,
            message: 'stored',
        };
    if (job.status === 'failed')
        // Only a file that never got stored is lost; after that it is in the drive and merely not sorted.
        return index === 0
            ? { state: 'failed', message: job.error ?? 'could not be stored, send it again' }
            : { state: 'new', progress: 1, message: 'stored, not sorted yet' };
    const message =
        job.status === 'running'
            ? step.running
            : job.attempts > 0
              ? `${step.running} failed, trying again shortly`
              : step.waiting;
    return {
        state: 'processing',
        step: step.id,
        progress: (index + (job.status === 'running' ? 0.5 : 0)) / STEPS.length,
        message,
    };
}

const unpacked = (files: unknown, left: unknown): string =>
    Number(left) > 0
        ? `${String(files)} files unpacked, ${String(left)} left out`
        : `${String(files)} files unpacked`;

/** The speed samples of one row are kept per phase, so a zip's unpacking does not inherit its upload's speed. */
const rateKey = (id: number, phase: 'up' | 'in' | 'un'): string => `${String(id)}:${phase}`;

interface UploadsApi {
    uploads: UploadState[];
    upload: (list: File[], folder?: string) => Promise<void>;
    /** Has the server download a link, so a slow uplink does not matter. */
    importLink: (url: string, folder?: string) => Promise<void>;
    clearFinished: () => void;
}
const UploadsContext = createContext<UploadsApi>({
    uploads: [],
    upload: () => Promise.resolve(),
    importLink: () => Promise.resolve(),
    clearFinished: () => undefined,
});
export const useUploads = (): UploadsApi => useContext(UploadsContext);

/**
 * Uploads live here, above the pages, so they keep running while you click through the site: leaving the Drive page
 * does not stop a 7 GB zip. Closing or reloading the tab does (the browser owns the file), which is warned about.
 */
export function UploadsProvider({ children }: { children: ReactNode }): ReactNode {
    const client = useQueryClient();
    const { user } = useAuth();
    const account = user?.id;
    const [uploads, setUploads] = useState<UploadState[]>([]);
    /** One file (or one zip) with a patient retry when the server says "slow down". */
    const sendOne = async (
        file: File,
        folder: string | undefined,
        onProgress: (fraction: number) => void,
    ): Promise<{ file?: FileItem; duplicate: boolean; job?: string }> => {
        for (let attempt = 0; ; attempt++) {
            try {
                type Reply = { file?: FileItem; deduplicated?: boolean; job?: string };
                const result =
                    file.size >= CHUNKED_FROM_BYTES
                        ? await uploadChunked<Reply>(file, onProgress, folder)
                        : await uploadWithProgress<Reply>(
                              '/api/files',
                              file,
                              onProgress,
                              folder === undefined ? {} : { categoryId: String(folder) },
                          );
                return {
                    duplicate: result.deduplicated === true,
                    ...(result.file ? { file: result.file } : {}),
                    ...(result.job ? { job: result.job } : {}),
                };
            } catch (error) {
                if (error instanceof ApiError && error.status === 429 && attempt < 6) {
                    await new Promise((resolve) => setTimeout(resolve, 4000 * (attempt + 1)));
                    continue;
                }
                throw error;
            }
        }
    };
    /** Asks where a job stands and shows it on its row. */
    const ask = (job: string): void => {
        void api<Job>('GET', `/api/jobs/${job}`)
            .then((found) => {
                setUploads((u) =>
                    u.map((x) => {
                        if (x.job !== job) return x;
                        if (x.state === 'processing') return { ...x, ...processing(found) };
                        if (x.state !== 'unpacking' || !found.done) return x;
                        return found.result.failed
                            ? { ...x, state: 'failed', message: 'could not be unpacked' }
                            : {
                                  ...x,
                                  state: 'new',
                                  progress: 1,
                                  message: unpacked(found.result.extracted, found.result.skipped),
                              };
                    }),
                );
                // A step ended: the file may have appeared, got its preview or moved to a folder.
                if (found.done || found.status === 'queued')
                    for (const key of ['files', 'tree', 'sorting', 'types'])
                        void client.invalidateQueries({ queryKey: [key] });
            })
            .catch((error: unknown) => {
                // No job under this id: nothing is queued for this file (a link import has none either).
                if (!(error instanceof ApiError && error.status === 404)) return;
                setUploads((u) =>
                    u.map((x) =>
                        x.job === job && x.state === 'processing'
                            ? { ...x, state: 'new', progress: 1, message: 'stored' }
                            : x,
                    ),
                );
            });
    };
    // The events can be missed (the stream drops when a replica is replaced), so open jobs are asked about too.
    const open = uploads
        .filter((x) => (x.state === 'unpacking' || x.state === 'processing') && x.job)
        .map((x) => x.job)
        .join(',');
    useEffect(() => {
        if (!open) return;
        const timer = setInterval(() => {
            for (const job of open.split(',')) ask(job);
        }, 5000);
        return () => clearInterval(timer);
    }, [open]);
    // After a reload the queue still works on earlier uploads; list them again.
    useEffect(() => {
        if (account === undefined) return;
        void api<{ jobs: Job[] }>('GET', '/api/jobs')
            .then(({ jobs }) => {
                const rows = jobs
                    .filter((j) => !j.done || j.status === 'failed')
                    .map((j): UploadState => ({
                        id: Math.random(),
                        name: j.name ?? 'file',
                        job: j.id,
                        server: true,
                        ...(j.kind === 'file'
                            ? { state: 'processing', ...processing(j) }
                            : j.done
                              ? { state: 'failed', message: 'could not be unpacked' }
                              : { state: 'unpacking', message: 'starting', progress: 0 }),
                    }));
                setUploads((u) => [...u, ...rows.filter((r) => !u.some((x) => x.job === r.job))]);
            })
            .catch(() => undefined);
    }, [account]);
    // The server unpacks a zip in the background and reports as it goes.
    useServerEvents((event) => {
        const job = event.data.job;
        if (typeof job !== 'string') return;
        if (event.type === 'job.progress') {
            const status = String(event.data.status) as Job['status'];
            // The end of a job carries a result and an error that only the job itself knows.
            if (status === 'done' || status === 'failed') return ask(job);
            const step = typeof event.data.step === 'string' ? event.data.step : null;
            setUploads((u) =>
                u.map((x) =>
                    x.job === job && x.state === 'processing'
                        ? {
                              ...x,
                              ...processing({ status, step, attempts: 0, error: null, result: {} }),
                          }
                        : x,
                ),
            );
            // Asked for the rest: a retry says why, and a finished step may have changed the lists.
            if (status === 'queued') ask(job);
            return;
        }
        setUploads((u) =>
            u.map((x) => {
                if (x.job !== job) return x;
                if (event.type === 'import.progress') {
                    const seen = Number(event.data.seen);
                    const total = Number(event.data.total);
                    return {
                        ...x,
                        name: String(event.data.name ?? x.name),
                        state: 'sending',
                        progress: total > 0 ? seen / total : 0,
                        ...(total > 0 ? { rate: trackRate(rateKey(x.id, 'in'), seen, total) } : {}),
                        message:
                            seen > 0
                                ? `${formatBytes(seen)}${total > 0 ? ` of ${formatBytes(total)}` : ''}`
                                : 'connecting',
                    };
                }
                if (event.type === 'import.done') {
                    forgetRate(rateKey(x.id, 'in'));
                    return {
                        ...x,
                        name: String(event.data.name ?? x.name),
                        state: event.data.duplicate === true ? 'duplicate' : 'new',
                        progress: 1,
                    };
                }
                if (event.type === 'import.failed') {
                    forgetRate(rateKey(x.id, 'in'));
                    return {
                        ...x,
                        state: 'failed',
                        message: String(event.data.message ?? 'could not be imported'),
                    };
                }
                if (event.type === 'upload.progress') {
                    const seen = Number(event.data.seen);
                    const total = Number(event.data.total);
                    return {
                        ...x,
                        state: 'unpacking',
                        progress: total > 0 ? seen / total : 0,
                        ...(total > 0 ? { rate: trackRate(rateKey(x.id, 'un'), seen, total) } : {}),
                        message:
                            total > 0 ? `${String(seen)} of ${String(total)} entries` : 'starting',
                    };
                }
                if (event.type === 'upload.done') {
                    forgetRate(rateKey(x.id, 'un'));
                    return {
                        ...x,
                        state: 'new',
                        progress: 1,
                        message: unpacked(event.data.extracted, event.data.skipped),
                    };
                }
                if (event.type === 'upload.failed') {
                    forgetRate(rateKey(x.id, 'un'));
                    return { ...x, state: 'failed', message: 'could not be unpacked' };
                }
                return x;
            }),
        );
    });
    const upload = async (list: File[], folder?: string): Promise<void> => {
        const rows = list.map((file) => ({ id: Date.now() + Math.random(), file }));
        setUploads((u) => [
            ...rows
                .map((r): UploadState => ({ id: r.id, name: r.file.name, state: 'sending' }))
                .reverse(),
            ...u,
        ]);
        const mark = (id: number, patch: Partial<UploadState>): void =>
            setUploads((u) => u.map((x) => (x.id === id ? { ...x, ...patch } : x)));
        let next = 0;
        // Three at a time: a folder of photos moves quickly without opening hundreds of connections at once.
        const worker = async (): Promise<void> => {
            while (next < rows.length) {
                const row = rows[next++];
                if (!row) return;
                try {
                    const result = await sendOne(row.file, folder, (fraction) =>
                        mark(row.id, {
                            progress: fraction,
                            rate: trackRate(
                                rateKey(row.id, 'up'),
                                fraction * row.file.size,
                                row.file.size,
                            ),
                        }),
                    );
                    forgetRate(rateKey(row.id, 'up'));
                    if (result.job && /\.zip$/i.test(row.file.name)) {
                        mark(row.id, {
                            state: 'unpacking',
                            job: result.job,
                            progress: 0,
                            message: 'starting',
                            // Nothing to measure yet: the upload's speed means nothing for the unpacking.
                            rate: trackRate(rateKey(row.id, 'un'), 0, 0),
                        });
                        continue;
                    }
                    // A large file is stored by the queue; the folder went along with its pieces.
                    if (result.job) {
                        mark(row.id, {
                            job: result.job,
                            ...processing({
                                status: 'queued',
                                step: 'store',
                                attempts: 0,
                                error: null,
                                result: {},
                            }),
                        });
                        ask(result.job);
                        continue;
                    }
                    // Filed into the category being viewed, so "upload here" does what it says.
                    if (folder !== undefined && result.file)
                        await api('PATCH', `/api/files/${result.file.id}`, {
                            categoryId: folder,
                        });
                    if (!result.duplicate && result.file) {
                        // Stored already; the preview and sorting follow under the file's id.
                        mark(row.id, {
                            job: result.file.id,
                            ...processing({
                                status: 'queued',
                                step: 'preview',
                                attempts: 0,
                                error: null,
                                result: {},
                            }),
                        });
                        ask(result.file.id);
                        continue;
                    }
                    mark(row.id, { state: result.duplicate ? 'duplicate' : 'new', progress: 1 });
                } catch (error) {
                    forgetRate(rateKey(row.id, 'up'));
                    const message =
                        error instanceof ApiError && error.status === 413
                            ? 'Too large'
                            : error instanceof Error
                              ? error.message
                              : 'Failed';
                    mark(row.id, { state: 'failed', message });
                }
            }
        };
        await Promise.all([worker(), worker(), worker()]);
        void client.invalidateQueries({ queryKey: ['files'] });
        void client.invalidateQueries({ queryKey: ['tree'] });
        void client.invalidateQueries({ queryKey: ['sorting'] });
        void client.invalidateQueries({ queryKey: ['types'] });
    };

    const importLink = async (url: string, folder?: string): Promise<void> => {
        // The page picks the job id, so it is already listening when the first progress event arrives.
        const job = crypto.randomUUID();
        const id = Date.now() + Math.random();
        setUploads((u) => [
            { id, name: url, state: 'sending', job, server: true, message: 'connecting' },
            ...u,
        ]);
        try {
            await api<{ job: string }>('POST', '/api/imports', {
                url,
                job,
                ...(folder === undefined ? {} : { categoryId: folder }),
            });
        } catch (error) {
            setUploads((u) =>
                u.map((x) =>
                    x.id === id
                        ? {
                              ...x,
                              state: 'failed',
                              message: error instanceof Error ? error.message : 'Failed',
                          }
                        : x,
                ),
            );
        }
    };

    // Only an upload from this tab needs the tab to stay open; a link import runs on the server.
    const busy = uploads.some((u) => u.state === 'sending' && u.server !== true);
    useEffect(() => {
        if (!busy) return;
        const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [busy]);
    const clearFinished = (): void =>
        setUploads((u) => u.filter((x) => x.state === 'sending' || x.state === 'unpacking'));
    const value = useMemo(() => ({ uploads, upload, importLink, clearFinished }), [uploads]);
    return <UploadsContext.Provider value={value}>{children}</UploadsContext.Provider>;
}
