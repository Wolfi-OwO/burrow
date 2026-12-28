import { getPool } from '../database/connection.ts';

export interface Activity {
    actor: string;
    action: string;
    subject: string;
    shareId: string | null;
    at: Date;
}

export const shareActivityRepository = {
    async add(entry: {
        ownerId: string;
        shareId: string;
        actorId: string | null;
        actorName: string;
        action: string;
        subject: string;
    }): Promise<void> {
        await getPool().query(
            `INSERT INTO share_activity (owner_id, share_id, actor_id, actor_name, action, subject)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
                entry.ownerId,
                entry.shareId,
                entry.actorId,
                entry.actorName,
                entry.action,
                entry.subject,
            ],
        );
    },

    async list(ownerId: string, limit = 100): Promise<Activity[]> {
        const { rows } = await getPool().query(
            `SELECT actor_name, action, subject, share_id, created_at FROM share_activity
             WHERE owner_id = $1 ORDER BY id DESC LIMIT $2`,
            [ownerId, limit],
        );
        return rows.map((r) => ({
            actor: r.actor_name as string,
            action: r.action as string,
            subject: r.subject as string,
            shareId: r.share_id as string | null,
            at: r.created_at as Date,
        }));
    },
};
