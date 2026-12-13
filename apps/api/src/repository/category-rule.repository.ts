import type { DatabaseRow, Queryable } from '../database/connection.ts';
import { getPool } from '../database/connection.ts';
import { isFileType } from '../lib/category-rules.ts';
import type { CategoryRule, RuleInput } from '../lib/category-rules.ts';

const COLUMNS = `category_id, extensions, kinds, strict, name_contains, description, look_for, avoid,
    min_confidence, catch_all`;

function toRule(row: DatabaseRow): CategoryRule {
    return {
        categoryId: row.category_id as string,
        extensions: row.extensions as string[],
        kinds: (row.kinds as string[]).filter(isFileType),
        strict: row.strict as boolean,
        nameContains: row.name_contains as string[],
        description: row.description as string,
        lookFor: row.look_for as string[],
        avoid: row.avoid as string[],
        minConfidence: row.min_confidence === null ? null : Number(row.min_confidence),
        catchAll: row.catch_all as boolean,
    };
}

export const categoryRuleRepository = {
    /** @returns The rule of one folder, or null when it has none. */
    async find(
        userId: string,
        categoryId: string,
        db: Queryable = getPool(),
    ): Promise<CategoryRule | null> {
        const { rows } = await db.query(
            `SELECT ${COLUMNS} FROM category_rules WHERE category_id = $1 AND user_id = $2`,
            [categoryId, userId],
        );
        return rows[0] ? toRule(rows[0]) : null;
    },

    /** @returns Every rule of the person's folders by folder id, read once per sorting pass. */
    async listByUser(
        userId: string,
        db: Queryable = getPool(),
    ): Promise<Map<string, CategoryRule>> {
        const { rows } = await db.query(
            `SELECT ${COLUMNS} FROM category_rules WHERE user_id = $1`,
            [userId],
        );
        return new Map(rows.map((row) => [row.category_id as string, toRule(row)]));
    },

    /**
     * Writes the rule of a folder and moves the folder's change time, so files looked at before this change are looked
     * at again by the next run (they could land elsewhere now).
     */
    async save(
        userId: string,
        categoryId: string,
        rule: RuleInput,
        db: Queryable = getPool(),
    ): Promise<CategoryRule> {
        const { rows } = await db.query(
            `INSERT INTO category_rules (category_id, user_id, extensions, kinds, strict, name_contains, description,
                                         look_for, avoid, min_confidence, catch_all, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
             ON CONFLICT (category_id) DO UPDATE SET
                 extensions = EXCLUDED.extensions, kinds = EXCLUDED.kinds, strict = EXCLUDED.strict,
                 name_contains = EXCLUDED.name_contains, description = EXCLUDED.description,
                 look_for = EXCLUDED.look_for, avoid = EXCLUDED.avoid,
                 min_confidence = EXCLUDED.min_confidence, catch_all = EXCLUDED.catch_all, updated_at = now()
             RETURNING ${COLUMNS}`,
            [
                categoryId,
                userId,
                rule.extensions,
                rule.kinds,
                rule.strict,
                rule.nameContains,
                rule.description,
                rule.lookFor,
                rule.avoid,
                rule.minConfidence,
                rule.catchAll,
            ],
        );
        await db.query('UPDATE categories SET updated_at = now() WHERE id = $1 AND user_id = $2', [
            categoryId,
            userId,
        ]);
        return toRule(rows[0] as DatabaseRow);
    },

    /** Removes the rule; the folder goes back to being sorted by its name alone. */
    async remove(userId: string, categoryId: string, db: Queryable = getPool()): Promise<boolean> {
        const { rowCount } = await db.query(
            'DELETE FROM category_rules WHERE category_id = $1 AND user_id = $2',
            [categoryId, userId],
        );
        await db.query('UPDATE categories SET updated_at = now() WHERE id = $1 AND user_id = $2', [
            categoryId,
            userId,
        ]);
        return (rowCount ?? 0) > 0;
    },

    /** Another folder of the same person that is already the catch-all, if any. */
    async catchAllOf(userId: string, db: Queryable = getPool()): Promise<string | null> {
        const { rows } = await db.query(
            'SELECT category_id FROM category_rules WHERE user_id = $1 AND catch_all',
            [userId],
        );
        return rows[0] ? (rows[0].category_id as string) : null;
    },
};
