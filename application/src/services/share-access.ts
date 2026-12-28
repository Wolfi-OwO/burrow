import { getPool } from '../database/connection.ts';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../lib/errors.ts';
import { shareRepository } from '../repository/share.repository.ts';
import { userRepository } from '../repository/user.repository.ts';

/** Seeing comes with every share; these are what an owner can add to it. */
export type Right = 'add' | 'organise' | 'delete';
export type Rights = Record<Right, boolean>;

/** Who is acting in whose drive, how far they can reach and what they may do there. */
export interface SharedScope {
    shareId: string;
    ownerId: string;
    ownerName: string;
    /** Null for someone who came by an open link without signing in. */
    actorId: string | null;
    /** Acting only because they hold the link: never deletes, and uploads count against the allowance. */
    viaLink: boolean;
    actorName: string;
    rights: Rights;
    /** The shared folder; null when the whole drive is shared. */
    root: string | null;
}

const GONE = 'This link does not exist or has expired.';
const ALL: Rights = { add: true, organise: true, delete: true };

/**
 * Reads the share anew on every request, so a right taken away or a revoked link counts from the next click. A link
 * to a single file has no drive to work in. An open link allows what its owner ticked for it, signed in or not.
 */
export async function sharedScope(token: string, actorId: string | null): Promise<SharedScope> {
    const share = await shareRepository.findByToken(token);
    const alive =
        share &&
        share.revokedAt === null &&
        (share.expiresAt === null || share.expiresAt.getTime() > Date.now());
    if (!alive || share.fileId !== null) throw new NotFoundError(GONE);
    const actor = actorId === null ? null : await userRepository.findById(actorId);
    if (actorId !== null && (!actor || actor.disabledAt))
        throw new ForbiddenError('This link was not shared with you.');

    const own = actorId === share.ownerId;
    const viaLink = !own && share.access === 'link';
    let rights: Rights;
    if (own) rights = ALL;
    else if (viaLink)
        rights = {
            add: share.expiresAt !== null && share.linkRights.add,
            organise: share.expiresAt !== null && share.linkRights.organise,
            delete: false,
        };
    else {
        if (actorId === null) throw new UnauthorizedError('Sign in to open this link.');
        const named = share.users.find((u) => u.id === actorId);
        if (!named) throw new ForbiddenError('This link was not shared with you.');
        rights = named.rights;
    }

    return {
        shareId: share.id,
        ownerId: share.ownerId,
        ownerName: share.ownerName,
        actorId,
        viaLink,
        actorName: actor?.displayName ?? 'Someone with the link',
        rights,
        root: share.wholeDrive ? null : share.categoryId,
    };
}

export function need(scope: SharedScope, ...rights: Right[]): void {
    if (rights.some((right) => !scope.rights[right]))
        throw new ForbiddenError('The owner has not allowed that.');
}

/**
 * A folder of the owner that the share reaches; null (no folder) only when the whole drive is shared. Anything else is
 * "not found", the same answer as for an id that does not exist.
 */
export async function folderWithin(scope: SharedScope, folderId: string | null): Promise<void> {
    if (folderId === null) {
        if (scope.root !== null) throw new NotFoundError('Folder not found.');
        return;
    }
    const { rows } = await getPool().query(
        `SELECT 1 FROM categories c
         WHERE c.id = $1 AND c.user_id = $2
           AND ($3::uuid IS NULL OR c.path <@ (SELECT path FROM categories WHERE id = $3 AND user_id = $2))`,
        [folderId, scope.ownerId, scope.root],
    );
    if (rows.length === 0) throw new NotFoundError('Folder not found.');
}

/** A folder that can be renamed, moved or removed: within reach and not the shared folder itself. */
export async function folderBelow(scope: SharedScope, folderId: string): Promise<void> {
    await folderWithin(scope, folderId);
    if (folderId === scope.root)
        throw new ForbiddenError('The shared folder itself can only be changed by its owner.');
}

/** Every one of these files is the owner's and within the share, or none of them is touched. */
export async function filesWithin(scope: SharedScope, ids: string[]): Promise<void> {
    const wanted = new Set(ids).size;
    const { rows } = await getPool().query(
        `SELECT count(*)::int AS n FROM files f
         WHERE f.id = ANY($1::uuid[]) AND f.user_id = $2
           AND ($3::uuid IS NULL OR f.category_id IN (
                SELECT c.id FROM categories c
                WHERE c.user_id = $2 AND c.path <@ (SELECT path FROM categories WHERE id = $3)))`,
        [ids, scope.ownerId, scope.root],
    );
    if ((rows[0] as { n: number }).n !== wanted) throw new NotFoundError('File not found.');
}
