import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { api, ApiError, CHUNKED_FROM_BYTES, uploadChunked, uploadWithProgress } from './api.ts';
import { useAuth } from './auth.tsx';
import { useServerEvents } from './events.tsx';
import { formatBytes } from './format.ts';
import type { Rate } from './transfer-rate.ts';
import { forgetRate, trackRate } from './transfer-rate.ts';
import type { FileItem } from './types.ts';

const REFRESH_MS = 2500;
/** As many jobs as `GET /api/jobs` returns at most. */
const JOB_LIST_LIMIT = 1000;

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
        onWait: (seconds: number) => void,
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
                // "Slow down" is not a failure: wait as long as the server says and send the file then.
                if (error instanceof ApiError && error.status === 429 && attempt < 30) {
                    const wait = error.retryAfter ?? Math.min(60, 5 * (attempt + 1));
                    onWait(wait);
                    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
                    continue;
                }
                throw error;
            }
        }
    };
    // Hundreds of pictures finish one after another. Asking about each job and reloading the lists every time used up
    // the server's request budget ("Too many requests"), so both happen at most once every few seconds, for all of them.
    const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
    const listsStale = useRef(false);

    /** Reads every job in one request and shows on each row where it stands. */
    const readJobs = async (): Promise<void> => {
        const { jobs } = await api<{ jobs: Job[] }>('GET', '/api/jobs');
        const found = new Map(jobs.map((j) => [j.id, j]));
        // The answer is capped: only when it is complete does a missing job mean there is nothing left to do.
        const complete = jobs.length < JOB_LIST_LIMIT;
        setUploads((u) =>
            u.map((x) => {
                if (!x.job || (x.state !== 'processing' && x.state !== 'unpacking')) return x;
                const job = found.get(x.job);
                if (!job)
                    // A link import has no job of its own; a file that was processing and is gone is stored.
                    return complete && x.state === 'processing'
                        ? { ...x, state: 'new', progress: 1, message: 'stored' }
                        : x;
                if (x.state === 'processing') return { ...x, ...processing(job) };
                if (!job.done) return x;
                listsStale.current = true;
                return job.result.failed
                    ? { ...x, state: 'failed', message: 'could not be unpacked' }
                    : {
                          ...x,
                          state: 'new',
                          progress: 1,
                          message: unpacked(job.result.extracted, job.result.skipped),
                      };
            }),
        );
    };

    /** Asks for an up-to-date view soon; calls arriving before that are answered by the same one. */
    const refresh = (lists = false): void => {
        listsStale.current ||= lists;
        pending.current ??= setTimeout(() => {
            pending.current = null;
            void readJobs()
                .catch(() => undefined)
                .finally(() => {
                    if (!listsStale.current) return;
                    listsStale.current = false;
                    for (const key of ['files', 'tree', 'sorting', 'types'])
                        void client.invalidateQueries({ queryKey: [key] });
                });
        }, REFRESH_MS);
    };

    // The events can be missed (the stream drops when a replica is replaced), so open jobs are asked about too.
    const open = uploads.some(
        (x) => (x.state === 'unpacking' || x.state === 'processing') && x.job,
    );
    useEffect(() => {
        if (!open) return;
        const timer = setInterval(() => refresh(), 5000);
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
            if (status === 'done' || status === 'failed') return refresh(true);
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
            if (status === 'queued') refresh(true);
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
                    const result = await sendOne(
                        row.file,
                        folder,
                        (fraction) =>
                            mark(row.id, {
                                progress: fraction,
                                message: undefined,
                                rate: trackRate(
                                    rateKey(row.id, 'up'),
                                    fraction * row.file.size,
                                    row.file.size,
                                ),
                            }),
                        (seconds) =>
                            mark(row.id, {
                                message: `server busy, continuing in ${seconds < 90 ? `${String(seconds)} s` : `${String(Math.ceil(seconds / 60))} min`}`,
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
                        refresh();
                        continue;
                    }
                    // Filed into the category being viewed, so "upload here" does what it says.
                    // A new file got the folder with its upload; only one that was there already still has to move.
                    if (folder !== undefined && result.file && result.file.categoryId !== folder)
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
                        refresh(true);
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
