import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, ShieldCheck, Trash2, UserCheck } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { Dialog, RowSkeletons, useToast } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { useAuth } from '../lib/auth.tsx';
import { ago, formatBytes } from '../lib/format.ts';

interface AdminUser {
    id: string;
    username: string;
    displayName: string;
    role: 'user' | 'admin';
    disabled: boolean;
    quotaBytes: number | null;
    effectiveQuotaBytes: number | null;
    usedBytes: number;
    fileCount: number;
    createdAt: string;
}

interface Patch {
    role?: 'user' | 'admin';
    quotaGb?: number | null;
    disabled?: boolean;
}

const GIB = 1024 ** 3;

/** Admin only: who has an account, how much they store, and who may do what. */
export function AdminPage(): ReactNode {
    const { user: me } = useAuth();
    const toast = useToast();
    const client = useQueryClient();
    const [removing, setRemoving] = useState<AdminUser | null>(null);
    const users = useQuery({
        queryKey: ['admin-users'],
        queryFn: () => api<{ users: AdminUser[] }>('GET', '/api/admin/users'),
    });
    const refresh = (): void => void client.invalidateQueries({ queryKey: ['admin-users'] });
    const change = useMutation({
        mutationFn: ({ id, patch }: { id: string; patch: Patch }) =>
            api<AdminUser>('PATCH', `/api/admin/users/${id}`, patch),
        onSuccess: () => {
            refresh();
            toast.say('Saved.');
        },
        onError: (e: Error) => toast.say(e.message),
    });
    const remove = useMutation({
        mutationFn: (id: string) => api('DELETE', `/api/admin/users/${id}`),
        onSuccess: () => {
            setRemoving(null);
            refresh();
            toast.say('Account deleted.');
        },
        onError: (e: Error) => toast.say(e.message),
    });

    return (
        <>
            <header className="page-head">
                <div>
                    <p className="kicker">Admin</p>
                    <h1>Users</h1>
                    <p>
                        Ordinary accounts get 5 GB in total. Admins have no limit. Changing a role
                        or disabling an account signs that person out.
                    </p>
                </div>
            </header>

            {users.isLoading ? <RowSkeletons label="Loading accounts" /> : null}
            {users.data ? (
                <ul className="admin-users" aria-label="Accounts">
                    {users.data.users.map((u) => (
                        <UserRow
                            key={u.id}
                            u={u}
                            isMe={u.id === me?.id}
                            busy={change.isPending}
                            onChange={(patch) => change.mutate({ id: u.id, patch })}
                            onDelete={() => setRemoving(u)}
                        />
                    ))}
                </ul>
            ) : null}

            {removing ? (
                <Dialog title={`Delete @${removing.username}?`} onClose={() => setRemoving(null)}>
                    <p>
                        This removes the account, its {removing.fileCount} file
                        {removing.fileCount === 1 ? '' : 's'} ({formatBytes(removing.usedBytes)}),
                        folders and shares. It cannot be undone. To keep the files, disable the
                        account instead.
                    </p>
                    <div className="dialog-actions">
                        <button className="btn ghost" onClick={() => setRemoving(null)}>
                            Cancel
                        </button>
                        <button
                            className="btn danger"
                            disabled={remove.isPending}
                            onClick={() => remove.mutate(removing.id)}
                        >
                            Delete account
                        </button>
                    </div>
                </Dialog>
            ) : null}
        </>
    );
}

function UserRow(props: {
    u: AdminUser;
    isMe: boolean;
    busy: boolean;
    onChange: (patch: Patch) => void;
    onDelete: () => void;
}): ReactNode {
    const { u, isMe, busy, onChange, onDelete } = props;
    const [quota, setQuota] = useState(
        u.quotaBytes === null ? '' : String(Math.round((u.quotaBytes / GIB) * 100) / 100),
    );
    const limit = u.effectiveQuotaBytes === null ? 'no limit' : formatBytes(u.effectiveQuotaBytes);
    const share =
        u.effectiveQuotaBytes === null
            ? 0
            : Math.min(100, (u.usedBytes / u.effectiveQuotaBytes) * 100);
    const saveQuota = (): void => {
        const text = quota.trim();
        const n = Number(text);
        if (text !== '' && (!Number.isFinite(n) || n < 0)) return;
        onChange({ quotaGb: text === '' ? null : n });
    };
    return (
        <li className={`admin-user${u.disabled ? ' off' : ''}`}>
            <div className="admin-who">
                <strong>{u.displayName}</strong>
                <span className="muted small">
                    @{u.username} · joined {ago(u.createdAt)}
                    {isMe ? ' · you' : ''}
                    {u.disabled ? ' · disabled' : ''}
                </span>
            </div>
            <div className="admin-use">
                <span>
                    {formatBytes(u.usedBytes)} of {limit}
                </span>
                <span className="muted small">
                    {u.fileCount} file{u.fileCount === 1 ? '' : 's'}
                </span>
                {u.effectiveQuotaBytes === null ? null : (
                    <div
                        className="admin-bar"
                        role="progressbar"
                        aria-label={`Storage used by ${u.username}`}
                        aria-valuenow={Math.round(share)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                    >
                        <span style={{ width: `${String(share)}%` }} />
                    </div>
                )}
            </div>
            <div className="admin-controls">
                <label>
                    <span className="muted small">Role</span>
                    <select
                        value={u.role}
                        disabled={busy || isMe}
                        onChange={(e) => onChange({ role: e.target.value as 'user' | 'admin' })}
                    >
                        <option value="user">User</option>
                        <option value="admin">Admin</option>
                    </select>
                </label>
                <label>
                    <span
                        className="muted small"
                        title="Empty uses the default for the role; 0 means no limit"
                    >
                        Storage (GB)
                    </span>
                    <input
                        inputMode="decimal"
                        value={quota}
                        placeholder={u.role === 'admin' ? 'no limit' : '5'}
                        onChange={(e) => setQuota(e.target.value)}
                        onBlur={saveQuota}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') saveQuota();
                        }}
                    />
                </label>
                <button
                    className="btn ghost sm"
                    disabled={busy || isMe}
                    onClick={() => onChange({ disabled: !u.disabled })}
                >
                    {u.disabled ? (
                        <UserCheck size={15} aria-hidden="true" />
                    ) : (
                        <Ban size={15} aria-hidden="true" />
                    )}
                    {u.disabled ? 'Enable' : 'Disable'}
                </button>
                <button
                    className="btn ghost sm danger-text"
                    disabled={busy || isMe}
                    onClick={onDelete}
                    aria-label={`Delete @${u.username}`}
                >
                    <Trash2 size={15} aria-hidden="true" />
                    Delete
                </button>
                {u.role === 'admin' ? (
                    <ShieldCheck size={16} aria-label="Admin" className="admin-badge" />
                ) : null}
            </div>
        </li>
    );
}
