import { randomBytes } from 'node:crypto';

import { config } from '../config/index.ts';
import { getPool } from '../database/connection.ts';
import {
    BadRequestError,
    ForbiddenError,
    NotFoundError,
    UnauthorizedError,
} from '../lib/errors.ts';
import { ratingOf } from '../lib/rating.ts';
import type { FileView } from '../models/file.model.ts';
import type { CategoryNode } from '../models/category.model.ts';
import { categoryRepository } from '../repository/category.repository.ts';
import { fileRepository } from '../repository/file.repository.ts';
import type {
    LinkRights,
    SharedPerson,
    Share,
    ShareAccess,
    ShareRights,
    ShareUser,
} from '../repository/share.repository.ts';
import { shareRepository } from '../repository/share.repository.ts';

const HOUR_MS = 3_600_000;
/** Files per page of a link; a link is a viewing page, so a big drive is read page by page. */
export const SHARED_PAGE = 200;

const expiry = (hours: number | null): Date | null =>
    hours === null ? null : new Date(Date.now() + hours * HOUR_MS);

/** A folder inside a shared folder, as the public page lists it. */
export interface SharedFolder {
    id: string;
    name: string;
    fileCount: number;
}

/** What the owner and the recipients see of a link. The token is part of it: the owner needs it to copy the link later. */
export interface ShareView {
    id: string;
    token: string;
    kind: 'file' | 'category' | 'drive';
    targetId: string | number;
    name: string;
    owner: string;
    access: ShareAccess;
    expiresAt: Date | null;
    revoked: boolean;
    expired: boolean;
    createdAt: Date;
    users: SharedPerson[];
    linkRights: LinkRights;
    linkUploaded: number;
}

/** Who else was named, and how much a link has taken in, is shown to the owner only. */
function view(share: Share, viewerId: string | null): ShareView {
    const own = viewerId === share.ownerId;
    return {
        id: share.id,
        token: share.token,
        kind: share.wholeDrive ? 'drive' : share.fileId ? 'file' : 'category',
        targetId: share.wholeDrive
            ? 'drive'
            : ((share.fileId ?? share.categoryId) as string | number),
        name: share.targetName,
        owner: share.ownerName,
        access: share.access,
        expiresAt: share.expiresAt,
        revoked: share.revokedAt !== null,
        expired: share.expiresAt !== null && share.expiresAt.getTime() <= Date.now(),
        createdAt: share.createdAt,
        users: own ? share.users : [],
        linkRights: share.linkRights,
        linkUploaded: own ? share.linkUploaded : 0,
    };
}

/**
 * An open link that others can change has an end date, because it can be passed on without the owner knowing. A link
 * to one file, or to named people, carries no open rights.
 */
function linkRights(
    wanted: LinkRights,
    access: ShareAccess,
    singleFile: boolean,
    expiresAt: Date | null,
): LinkRights {
    if (access !== 'link' || singleFile) return { ...wanted, add: false, organise: false };
    if ((wanted.add || wanted.organise) && expiresAt === null)
        throw new BadRequestError('A link that others can change needs an end date.');
    return wanted;
}

const NO_LINK_RIGHTS: LinkRights = { add: false, organise: false, uploadLimit: 1024 ** 3 };

const alive = (share: Share): boolean =>
    share.revokedAt === null &&
    (share.expiresAt === null || share.expiresAt.getTime() > Date.now());

async function owned(ownerId: string, id: string): Promise<Share> {
    const share = await shareRepository.findById(id);
    if (share?.ownerId !== ownerId) throw new NotFoundError('Share not found.');
    return share;
}

/** What a viewer gets back for a link: the share itself and the files it covers. */
export interface SharedContent {
    share: ShareView;
    files: FileView[];
}

export const shareService = {
    async create(
        ownerId: string,
        input: {
            fileId?: string;
            categoryId?: string;
            drive?: true;
            access: ShareAccess;
            expiresInHours: number | null;
            userIds: string[];
            rights?: Record<string, ShareRights>;
            link?: LinkRights;
        },
    ): Promise<ShareView> {
        if (input.fileId !== undefined && !(await fileRepository.findById(ownerId, input.fileId)))
            throw new NotFoundError('File not found.');
        if (
            input.categoryId !== undefined &&
            !(await categoryRepository.findById(ownerId, input.categoryId))
        )
            throw new NotFoundError('Category not found.');

        const expiresAt = expiry(input.expiresInHours);
        const open = linkRights(
            input.link ?? NO_LINK_RIGHTS,
            input.access,
            input.fileId !== undefined,
            expiresAt,
        );

        const id = await getPool().transaction(async (tx) => {
            const created = await shareRepository.create(
                {
                    ownerId,
                    // 32 random bytes: unguessable, URL-safe, and the only thing the public page needs.
                    token: randomBytes(32).toString('base64url'),
                    fileId: input.fileId ?? null,
                    categoryId: input.categoryId ?? null,
                    wholeDrive: input.drive === true,
                    access: input.access,
                    expiresAt,
                },
                tx,
            );
            await shareRepository.setUsers(created, input.userIds, input.rights, tx);
            await shareRepository.setLinkRights(created, open, tx);
            return created;
        });
        return view((await shareRepository.findById(id)) as Share, ownerId);
    },

    async listMine(ownerId: string): Promise<ShareView[]> {
        return (await shareRepository.listByOwner(ownerId)).map((s) => view(s, ownerId));
    },

    async listSharedWithMe(userId: string): Promise<ShareView[]> {
        return (await shareRepository.listForUser(userId)).map((s) => view(s, userId));
    },

    async update(
        ownerId: string,
        id: string,
        patch: {
            access?: ShareAccess;
            expiresInHours?: number | null;
            userIds?: string[];
            rights?: Record<string, ShareRights>;
            revoked?: boolean;
            link?: LinkRights;
        },
    ): Promise<ShareView> {
        const current = await owned(ownerId, id);
        const open = linkRights(
            patch.link ?? current.linkRights,
            patch.access ?? current.access,
            current.fileId !== null,
            patch.expiresInHours === undefined ? current.expiresAt : expiry(patch.expiresInHours),
        );
        await getPool().transaction(async (tx) => {
            await shareRepository.setLinkRights(id, open, tx);
            const changes: Parameters<typeof shareRepository.update>[1] = {};
            if (patch.access !== undefined) changes.access = patch.access;
            if (patch.expiresInHours !== undefined)
                changes.expiresAt = expiry(patch.expiresInHours);
            if (patch.revoked !== undefined) changes.revoked = patch.revoked;
            await shareRepository.update(id, changes, tx);
            if (patch.userIds !== undefined || patch.rights !== undefined) {
                const people = patch.userIds ?? current.users.map((u) => u.id);
                await shareRepository.setUsers(id, people, patch.rights, tx);
            }
        });
        return view((await shareRepository.findById(id)) as Share, ownerId);
    },

    async remove(ownerId: string, id: string): Promise<void> {
        await owned(ownerId, id);
        await shareRepository.remove(id);
    },

    searchUsers(userId: string, q: string): Promise<ShareUser[]> {
        return shareRepository.searchUsers(q, userId);
    },

    /**
     * Opens a link. A dead, expired or unknown link is one and the same 404, so probing tokens reveals nothing; a
     * user-restricted link asks anonymous visitors to sign in (401) and refuses signed-in strangers (403).
     */
    async open(
        token: string,
        viewerId: string | null,
        offset = 0,
        folderId?: string,
    ): Promise<{
        share: Share;
        files: FileView[];
        hasMore: boolean;
        folders: SharedFolder[];
        trail: SharedFolder[];
    }> {
        const share = await shareRepository.findByToken(token);
        if (!share || !alive(share))
            throw new NotFoundError('This link does not exist or has expired.');
        if (share.access === 'users' && viewerId !== share.ownerId) {
            if (viewerId === null) throw new UnauthorizedError('Sign in to open this link.');
            if (!share.users.some((u) => u.id === viewerId))
                throw new ForbiddenError('This link was not shared with you.');
        }
        if (share.fileId) {
            const file = await fileRepository.findById(share.ownerId, share.fileId);
            return { share, files: file ? [file] : [], hasMore: false, folders: [], trail: [] };
        }
        // A shared folder, and a shared drive, open like the drive does: the files lying directly there, and every
        // folder below as a card that opens in turn. Only folders inside what is shared can be asked for.
        const nodes = await categoryRepository.listTree(share.ownerId);
        const root =
            share.categoryId === null ? null : nodes.find((c) => c.id === share.categoryId);
        if (root === undefined) throw new NotFoundError('This link does not exist or has expired.');
        const inside = (c: CategoryNode): boolean =>
            root === null || c.id === root.id || c.path.startsWith(`${root.path}.`);
        const here =
            folderId === undefined ? root : nodes.find((c) => c.id === folderId && inside(c));
        if (here === undefined) throw new NotFoundError('That folder is not part of this link.');
        const pick = (c: CategoryNode): SharedFolder => ({
            id: c.id,
            name: c.name,
            // With the folders inside it: a folder that only holds folders is not an empty one.
            fileCount: nodes
                .filter((n) => n.id === c.id || n.path.startsWith(`${c.path}.`))
                .reduce((sum, n) => sum + n.fileCount, 0),
        });
        const files = await fileRepository.list(share.ownerId, {
            category: here?.id ?? 'unsorted',
            subtree: false,
            limit: SHARED_PAGE,
            offset,
        });
        const trail = nodes
            .filter((c) => here && (here.path === c.path || here.path.startsWith(`${c.path}.`)))
            .filter(inside)
            .map(pick);
        return {
            share,
            files,
            hasMore: files.length === SHARED_PAGE,
            folders: nodes.filter((c) => c.parentId === (here?.id ?? null)).map(pick),
            // The drive itself is the first step back.
            trail:
                root === null
                    ? [{ id: 'drive', name: share.targetName, fileCount: 0 }, ...trail]
                    : trail,
        };
    },

    /**
     * What a chat app may show for a link: its name and one picture out of what it shares. Asked for without a sign-in,
     * so only an open "anyone with the link" share answers. A whole-drive link gets no picture: it would put an
     * arbitrary private photo into a channel. Pictures rated as explicit are never used.
     *
     * @returns null when the link shows nothing to strangers (restricted, revoked, expired, unknown).
     */
    async preview(token: string): Promise<{ name: string; picture: FileView | null } | null> {
        const share = await shareRepository.findByToken(token);
        if (!share || !alive(share) || share.access !== 'link') return null;
        let files: FileView[] = [];
        if (share.fileId) {
            const file = await fileRepository.findById(share.ownerId, share.fileId);
            files = file ? [file] : [];
        } else if (share.categoryId !== null) {
            files = await fileRepository.list(share.ownerId, {
                category: share.categoryId,
                subtree: true,
                limit: SHARED_PAGE,
                offset: 0,
            });
        }
        const picture = files.find(
            (f) =>
                f.mime.startsWith('image/') &&
                (f.nsfwScore ?? 0) < config.sorting.nsfwThreshold &&
                !f.categoryPath.some((name) => ratingOf(name) === 'explicit'),
        );
        return { name: share.targetName, picture: picture ?? null };
    },

    async content(token: string, viewerId: string | null, fileId: string): Promise<FileView> {
        const { share } = await shareService.open(token, viewerId);
        const inScope = share.fileId
            ? share.fileId === fileId
            : share.categoryId === null
              ? true
              : await fileRepository.isInSubtree(share.ownerId, fileId, share.categoryId);
        const file = inScope ? await fileRepository.findById(share.ownerId, fileId) : null;
        if (!file) throw new NotFoundError('File not found.');
        return file;
    },

    view,
};
