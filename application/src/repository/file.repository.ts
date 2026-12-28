import type { DatabaseRow, Queryable } from '../database/connection.ts';
import { getPool } from '../database/connection.ts';
import { duplicateRepository } from './duplicate.repository.ts';
import { typeCondition, FILE_TYPES, ZIP_CONDITION } from '../lib/file-types.ts';
import type { FileType } from '../lib/file-types.ts';
import { EXPLICIT_SQL, SAFE_SQL } from '../lib/rating.ts';
import type { FileRecord, FileStatus, FileView } from '../models/file.model.ts';

const COLUMNS = `f.id, f.user_id, f.blob_sha256, f.name, f.mime, f.size, f.category_id, f.status,
    f.suggested_category_id, f.confidence, f.nsfw_score, f.classified_at, f.created_at,
    f.latitude, f.longitude, f.place, f.place_score, f.taken_at`;

/** Ancestor names, root first. The join is on the ltree's own ancestor operator, never on names (ADR-0003). */
const CATEGORY_PATH = `COALESCE((SELECT array_agg(a.name ORDER BY nlevel(a.path))
    FROM categories a WHERE c.id IS NOT NULL AND a.path @> c.path AND a.user_id = f.user_id), '{}') AS category_path`;

function toRecord(row: DatabaseRow): FileRecord {
    return {
        id: row.id as string,
        userId: row.user_id as string,
        blobSha256: row.blob_sha256 as string,
        name: row.name as string,
        mime: row.mime as string,
        size: Number(row.size),
        categoryId: row.category_id === null ? null : (row.category_id as string),
        status: row.status as FileStatus,
        suggestedCategoryId:
            row.suggested_category_id === null ? null : (row.suggested_category_id as string),
        confidence: row.confidence === null ? null : Number(row.confidence),
        nsfwScore: row.nsfw_score === null ? null : Number(row.nsfw_score),
        classifiedAt: row.classified_at as Date | null,
        createdAt: row.created_at as Date,
        latitude: row.latitude === null ? null : Number(row.latitude),
        longitude: row.longitude === null ? null : Number(row.longitude),
        place: row.place as string | null,
        placeScore: row.place_score === null ? null : Number(row.place_score),
        takenAt: row.taken_at as Date | null,
    };
}

function toView(row: DatabaseRow): FileView {
    return {
        ...toRecord(row),
        categoryPath: (row.category_path as string[] | null) ?? [],
        ...(row.rank === undefined ? {} : { rank: Number(row.rank) }),
    };
}

export interface FileListFilter {
    /** A category id, or `unsorted` for files in no category. Omitted → everything. */
    category?: string;
    status?: FileStatus;
    /** Only files of this kind (pictures, documents, archives ...). */
    type?: FileType;
    /** Include the whole subtree of `category`, not only files filed directly in it. */
    subtree?: boolean;
    /** Part of a file name, any case. */
    name?: string;
    limit: number;
    offset: number;
}

/**
 * A file the person filed (or took out of a folder) is an example for the sorter. Moving a file to Unsorted forgets it:
 * the person no longer says it belongs anywhere. A later move replaces the earlier decision.
 */
/**
 * True for a file the sorter last looked at before a folder, a hint or an example changed: new information that could
 * move it. Files looked at after the last change would get the same answer again.
 */
const LOOKED_BEFORE_A_CHANGE = `f.classified_at < GREATEST(
    COALESCE((SELECT max(c.updated_at) FROM categories c WHERE c.user_id = f.user_id), '-infinity'),
    COALESCE((SELECT max(e.created_at) FROM sorting_examples e WHERE e.user_id = f.user_id), '-infinity'),
    COALESCE((SELECT max(h.created_at) FROM category_hints h WHERE h.user_id = f.user_id), '-infinity'))`;

async function recordExamples(
    db: Queryable,
    userId: string,
    ids: string[],
    categoryId: string | null,
): Promise<void> {
    if (categoryId === null) {
        await db.query(
            'DELETE FROM sorting_examples WHERE user_id = $1 AND file_id = ANY($2::uuid[])',
            [userId, ids],
        );
        return;
    }
    // Filing a picture under a folder takes back an earlier "not this folder" for that same folder.
    await db.query(
        'DELETE FROM sorting_rejections WHERE user_id = $1 AND file_id = ANY($2::uuid[]) AND category_id = $3',
        [userId, ids, categoryId],
    );
    await db.query(
        `INSERT INTO sorting_examples (file_id, user_id, category_id)
         SELECT id, user_id, $3 FROM files WHERE id = ANY($1::uuid[]) AND user_id = $2
         ON CONFLICT (file_id) DO UPDATE SET category_id = EXCLUDED.category_id, created_at = now()`,
        [ids, userId, categoryId],
    );
}

export const fileRepository = {
    /** Creates a file row for an already stored blob. */
    async create(
        input: {
            userId: string;
            blobSha256: string;
            name: string;
            mime: string;
            size: number;
            /** Filed into this folder by the same INSERT, so no reader ever sees the file unfiled in between. */
            categoryId?: string | null;
            /** Set by work that may run twice: the second insert with the same id changes nothing. */
            id?: string | undefined;
        },
        db: Queryable = getPool(),
    ): Promise<FileRecord> {
        const { rows } = await db.query(
            `INSERT INTO files (id, user_id, blob_sha256, name, mime, size, category_id, status, classified_at)
             VALUES (COALESCE($7::uuid, gen_random_uuid()), $1, $2, $3, $4, $5, $6::uuid,
                     CASE WHEN $6::uuid IS NULL THEN 'unsorted' ELSE 'sorted' END,
                     CASE WHEN $6::uuid IS NULL THEN NULL ELSE now() END)
             ON CONFLICT (id) DO NOTHING
             RETURNING id, user_id, blob_sha256, name, mime, size, category_id, status, suggested_category_id,
                       confidence, nsfw_score, classified_at, created_at, latitude, longitude, place, place_score,
                       taken_at`,
            [
                input.userId,
                input.blobSha256,
                input.name,
                input.mime,
                input.size,
                input.categoryId ?? null,
                input.id ?? null,
            ],
        );
        if (!rows[0] && input.id) {
            const there = await fileRepository.findById(input.userId, input.id, db);
            if (there) return there;
        }
        return toRecord(rows[0] as DatabaseRow);
    },

    /** @returns One of the user's files with its category path, or null. */
    async findById(
        userId: string,
        id: string,
        db: Queryable = getPool(),
    ): Promise<FileView | null> {
        const { rows } = await db.query(
            `SELECT ${COLUMNS}, ${CATEGORY_PATH} FROM files f LEFT JOIN categories c ON c.id = f.category_id
             WHERE f.id = $1 AND f.user_id = $2`,
            [id, userId],
        );
        return rows[0] ? toView(rows[0]) : null;
    },

    /** @returns A page of the user's files, newest first. */
    async list(
        userId: string,
        filter: FileListFilter,
        db: Queryable = getPool(),
    ): Promise<FileView[]> {
        const where: string[] = ['f.user_id = $1'];
        const values: unknown[] = [userId];
        if (filter.status) {
            values.push(filter.status);
            where.push(`f.status = $${String(values.length)}`);
        }
        if (filter.type) where.push(typeCondition(filter.type));
        if (filter.name) {
            values.push(`%${filter.name.replace(/[\\%_]/g, '\\$&')}%`);
            where.push(`f.name ILIKE $${String(values.length)}`);
        }
        if (filter.category === 'unsorted') {
            where.push('f.category_id IS NULL');
        } else if (typeof filter.category === 'string') {
            values.push(filter.category);
            const idx = String(values.length);
            where.push(
                filter.subtree
                    ? `c.path <@ (SELECT path FROM categories WHERE id = $${idx} AND user_id = f.user_id)`
                    : `f.category_id = $${idx}`,
            );
        }
        values.push(filter.limit, filter.offset);
        const { rows } = await db.query(
            `SELECT ${COLUMNS}, ${CATEGORY_PATH} FROM files f LEFT JOIN categories c ON c.id = f.category_id
             WHERE ${where.join(' AND ')} ORDER BY f.created_at DESC, f.id
             LIMIT $${String(values.length - 1)} OFFSET $${String(values.length)}`,
            values,
        );
        return rows.map(toView);
    },

    /**
     * Full-text search ranked by ts_rank (FR-020); each hit carries its position in the tree (FR-021).
     *
     * @param query - Free text; parsed by websearch_to_tsquery, so quotes and `-` work and bad syntax cannot throw.
     */
    /**
     * The files of one account ordered by size or age, for questions like "what is my biggest image".
     * Only files the person's own account holds; `type` narrows it the same way the drive filter does.
     */
    async ranked(
        userId: string,
        order: 'size_desc' | 'size_asc' | 'new' | 'old',
        type: FileType | null,
        limit: number,
        db: Queryable = getPool(),
    ): Promise<FileView[]> {
        const by = {
            size_desc: 'f.size DESC, f.created_at DESC',
            size_asc: 'f.size ASC, f.created_at DESC',
            new: 'f.created_at DESC',
            old: 'f.created_at ASC',
        }[order];
        const { rows } = await db.query(
            `SELECT ${COLUMNS}, ${CATEGORY_PATH}
             FROM files f LEFT JOIN categories c ON c.id = f.category_id
             WHERE f.user_id = $1 ${type ? `AND ${typeCondition(type)}` : ''}
             ORDER BY ${by} LIMIT $2`,
            [userId, limit],
        );
        return rows.map(toView);
    },

    async search(
        userId: string,
        query: string,
        limit: number,
        category?: string,
        db: Queryable = getPool(),
    ): Promise<FileView[]> {
        // With a folder: only files in it or in any folder below it (the same subtree rule as the file list).
        const { rows } = await db.query(
            `SELECT ${COLUMNS}, ${CATEGORY_PATH}, ts_rank(f.search, q.query) AS rank
             FROM files f
             CROSS JOIN websearch_to_tsquery('simple', $2) AS q(query)
             LEFT JOIN categories c ON c.id = f.category_id
             WHERE f.user_id = $1 AND f.search @@ q.query
               AND ($4::uuid IS NULL
                    OR c.path <@ (SELECT path FROM categories WHERE id = $4 AND user_id = $1))
             ORDER BY rank DESC, f.created_at DESC LIMIT $3`,
            [userId, query, limit, category ?? null],
        );
        return rows.map(toView);
    },

    /** Files the scheduler has not looked at yet, oldest first (FR-041). */
    async nextBacklog(
        limit: number,
        skip: string[] = [],
        userId: string | null = null,
        db: Queryable = getPool(),
    ): Promise<FileRecord[]> {
        // Without an account this is the schedule, which works on everyone's files except those of an account whose
        // own "Sort now" run is going: that run is the one owner of them while it lasts.
        const { rows } = await db.query(
            `SELECT ${COLUMNS} FROM files f WHERE f.classified_at IS NULL AND f.status = 'unsorted'
               AND NOT (f.id = ANY($2::uuid[]))
               AND ($3::uuid IS NULL OR f.user_id = $3)
               AND ($3::uuid IS NOT NULL OR NOT EXISTS (SELECT 1 FROM sort_runs r WHERE r.user_id = f.user_id))
             ORDER BY f.created_at LIMIT $1`,
            [limit, skip, userId],
        );
        return rows.map(toRecord);
    },

    /**
     * "Sort all now" looks again at what is still in Unsorted, but only the files that were looked at before the last
     * change to the folders, hints or examples; pressing it twice does not repeat the work. Review items are left
     * alone. @returns How many files were queued.
     */
    async requeueUnsorted(userId: string, db: Queryable = getPool()): Promise<number> {
        const { rowCount } = await db.query(
            `UPDATE files f SET classified_at = NULL
             WHERE f.user_id = $1
               AND f.status = 'unsorted' AND f.category_id IS NULL AND f.classified_at IS NOT NULL
               AND ${LOOKED_BEFORE_A_CHANGE}`,
            [userId],
        );
        return rowCount ?? 0;
    },

    /** @returns How many files the sorter looked at and left unsorted, by the reason it recorded. */
    async unsortedReasons(
        userId: string,
        db: Queryable = getPool(),
    ): Promise<Record<string, number>> {
        const { rows } = await db.query(
            `SELECT coalesce(unsorted_reason, 'unknown') AS reason, count(*)::int AS n FROM files
             WHERE user_id = $1 AND status = 'unsorted' AND category_id IS NULL AND classified_at IS NOT NULL
             GROUP BY 1`,
            [userId],
        );
        return Object.fromEntries(rows.map((r) => [String(r.reason), Number(r.n)]));
    },

    /** @returns How many unsorted files "Sort now" would look at again because something changed since. */
    async recheckSize(userId: string, db: Queryable = getPool()): Promise<number> {
        const { rows } = await db.query(
            `SELECT count(*)::int AS n FROM files f
             WHERE f.user_id = $1
               AND f.status = 'unsorted' AND f.category_id IS NULL AND f.classified_at IS NOT NULL
               AND ${LOOKED_BEFORE_A_CHANGE}`,
            [userId],
        );
        return Number((rows[0] as DatabaseRow).n);
    },

    /** @returns How many files still wait for a scheduler run; it sets the run frequency (FR-040). */
    async backlogSize(userId: string | null = null, db: Queryable = getPool()): Promise<number> {
        const { rows } = await db.query(
            `SELECT count(*)::int AS n FROM files
             WHERE classified_at IS NULL AND status = 'unsorted' AND ($1::uuid IS NULL OR user_id = $1)`,
            [userId],
        );
        return Number((rows[0] as DatabaseRow).n);
    },

    /** Records what a scheduler run decided: filed, or sent to review. */
    async setClassification(
        id: string,
        result: {
            status: FileStatus;
            categoryId: string | null;
            suggestedCategoryId: string | null;
            confidence: number | null;
            nsfwScore: number | null;
            embedding: number[] | null;
            place?: string | null;
            placeScore?: number | null;
            unsortedReason?: string | null;
        },
        db: Queryable = getPool(),
    ): Promise<void> {
        await db.query(
            `UPDATE files SET status = $2, category_id = $3, suggested_category_id = $4, confidence = $5,
                    nsfw_score = $6, embedding = $7::vector, place = $8, place_score = $9, classified_at = now(),
                    unsorted_reason = $10
             WHERE id = $1`,
            [
                id,
                result.status,
                result.categoryId,
                result.suggestedCategoryId,
                result.confidence,
                result.nsfwScore,
                result.embedding ? `[${result.embedding.join(',')}]` : null,
                result.place ?? null,
                result.placeScore ?? null,
                result.unsortedReason ?? null,
            ],
        );
        // A new look at the picture can change what it is nearest to: compare it again.
        if (result.embedding) await duplicateRepository.forget(id, db);
    },

    /**
     * The pictures closer to `target` than to any of `others` and at least `floor` close to it. An exact scan over the
     * person's own pictures; there is no approximate index that could silently cut the result short.
     */
    async matching(
        userId: string,
        target: number[],
        others: number[][],
        options: {
            floor: number;
            under: string | null;
            range: { from: Date; to: Date } | null;
            limit: number;
        },
        db: Queryable = getPool(),
    ): Promise<string[]> {
        const vector = (v: number[]): string => `[${v.join(',')}]`;
        const { rows } = await db.query(
            `SELECT f.id FROM files f
             WHERE f.user_id = $1 AND f.embedding IS NOT NULL AND f.mime LIKE 'image/%'
               AND 1 - (f.embedding <=> $2::vector) >= $3
               AND NOT EXISTS (SELECT 1 FROM unnest($4::text[]) o
                   WHERE (f.embedding <=> o::vector) < (f.embedding <=> $2::vector))
               AND ($5::uuid IS NULL OR f.category_id IN (
                   SELECT id FROM categories WHERE user_id = $1
                   AND path <@ (SELECT path FROM categories WHERE id = $5::uuid AND user_id = $1)))
               AND ($6::timestamptz IS NULL OR COALESCE(f.taken_at, f.created_at) >= $6)
               AND ($7::timestamptz IS NULL OR COALESCE(f.taken_at, f.created_at) < $7)
             ORDER BY 1 - (f.embedding <=> $2::vector) DESC
             LIMIT $8`,
            [
                userId,
                vector(target),
                options.floor,
                others.map(vector),
                options.under,
                options.range?.from ?? null,
                options.range?.to ?? null,
                options.limit,
            ],
        );
        return rows.map((r: DatabaseRow) => r.id as string);
    },

    /** Pictures by the day they were taken (else uploaded), newest first. */
    async picturesTaken(
        userId: string,
        range: { from: Date; to: Date } | null,
        under: string | null,
        limit: number,
        db: Queryable = getPool(),
    ): Promise<string[]> {
        const { rows } = await db.query(
            `SELECT f.id FROM files f
             WHERE f.user_id = $1 AND f.mime LIKE 'image/%'
               AND ($2::timestamptz IS NULL OR COALESCE(f.taken_at, f.created_at) >= $2)
               AND ($3::timestamptz IS NULL OR COALESCE(f.taken_at, f.created_at) < $3)
               AND ($4::uuid IS NULL OR f.category_id IN (
                   SELECT id FROM categories WHERE user_id = $1
                   AND path <@ (SELECT path FROM categories WHERE id = $4::uuid AND user_id = $1)))
             ORDER BY COALESCE(f.taken_at, f.created_at) DESC
             LIMIT $5`,
            [userId, range?.from ?? null, range?.to ?? null, under, limit],
        );
        return rows.map((r: DatabaseRow) => r.id as string);
    },

    /** Pictures the search cannot find yet because nothing has looked at them. */
    async unreadPictures(userId: string, db: Queryable = getPool()): Promise<number> {
        const { rows } = await db.query(
            `SELECT count(*)::int AS n FROM files WHERE user_id = $1 AND embedding IS NULL AND mime LIKE 'image/%'`,
            [userId],
        );
        return Number((rows[0] as DatabaseRow).n);
    },

    async totalSize(userId: string, db: Queryable = getPool()): Promise<number> {
        const { rows } = await db.query(
            `SELECT coalesce(sum(b.size), 0)::bigint AS n FROM files f JOIN blobs b ON b.sha256 = f.blob_sha256
             WHERE f.user_id = $1`,
            [userId],
        );
        return Number((rows[0] as DatabaseRow).n);
    },

    /** Recognised places over the whole drive, most common first. */
    async places(
        userId: string,
        limit: number,
        db: Queryable = getPool(),
    ): Promise<{ place: string; count: number }[]> {
        const { rows } = await db.query(
            `SELECT place, count(*)::int AS count FROM files WHERE user_id = $1 AND place IS NOT NULL
             GROUP BY place ORDER BY count DESC, place LIMIT $2`,
            [userId, limit],
        );
        return rows.map((r: DatabaseRow) => ({ place: String(r.place), count: Number(r.count) }));
    },

    /**
     * The pictures nearest to a description's embedding (cosine similarity, best first), leaving out those already in
     * `exceptCategory`. Only pictures that have an embedding can be found.
     */
    async nearest(
        userId: string,
        vector: number[],
        exceptCategory: string | null,
        limit: number,
        onlyUnder: string | null = null,
        db: Queryable = getPool(),
    ): Promise<{ id: string; name: string; categoryId: string | null; similarity: number }[]> {
        const { rows } = await db.query(
            `SELECT f.id, f.name, f.category_id, 1 - (f.embedding <=> $2::vector) AS similarity
             FROM files f
             WHERE f.user_id = $1 AND f.embedding IS NOT NULL
               AND ($3::uuid IS NULL OR f.category_id IS NULL OR f.category_id <> $3::uuid)
               AND ($5::uuid IS NULL OR f.category_id IN (
                   SELECT id FROM categories WHERE user_id = $1
                   AND path <@ (SELECT path FROM categories WHERE id = $5::uuid AND user_id = $1)))
             -- Ordered by similarity, not by distance: the latter is answered from the approximate (HNSW) index,
             -- which stops after about forty rows however high the limit is.
             ORDER BY similarity DESC
             LIMIT $4`,
            [userId, `[${vector.join(',')}]`, exceptCategory, limit, onlyUnder],
        );
        return rows.map((r: DatabaseRow) => ({
            id: r.id as string,
            name: String(r.name),
            categoryId: r.category_id === null ? null : (r.category_id as string),
            similarity: Number(r.similarity),
        }));
    },

    /**
     * Files many pictures under one category in one statement (or back to unsorted with null). `teach: false` is for moves
     * the system makes on its own, which say nothing about what the person wants.
     */
    async setCategoryMany(
        userId: string,
        ids: string[],
        categoryId: string | null,
        db: Queryable = getPool(),
        options: { teach?: boolean } = {},
    ): Promise<number> {
        const { rowCount } = await db.query(
            `UPDATE files SET category_id = $3, status = CASE WHEN $3::uuid IS NULL THEN 'unsorted' ELSE 'sorted' END,
                    suggested_category_id = NULL, classified_at = COALESCE(classified_at, now()), unsorted_reason = NULL
             WHERE id = ANY($1::uuid[]) AND user_id = $2`,
            [ids, userId, categoryId],
        );
        if (options.teach !== false) await recordExamples(db, userId, ids, categoryId);
        return rowCount ?? 0;
    },

    /**
     * A second entry for the same content in another folder: the stored bytes are shared, everything known about the
     * picture comes along. A file that is in the target folder already is skipped.
     */
    async copyMany(
        userId: string,
        ids: string[],
        categoryId: string | null,
        db: Queryable = getPool(),
    ): Promise<string[]> {
        const { rows } = await db.query(
            `INSERT INTO files (user_id, blob_sha256, name, mime, size, status, confidence, nsfw_score, classified_at,
                                embedding, latitude, longitude, place, place_score, taken_at, category_id)
             SELECT user_id, blob_sha256, name, mime, size,
                    CASE WHEN $3::uuid IS NULL THEN 'unsorted' ELSE 'sorted' END, confidence, nsfw_score,
                    COALESCE(classified_at, now()), embedding, latitude, longitude, place, place_score, taken_at,
                    $3::uuid
             FROM files
             WHERE id = ANY($1::uuid[]) AND user_id = $2 AND category_id IS DISTINCT FROM $3::uuid
             RETURNING id`,
            [ids, userId, categoryId],
        );
        const copied = rows.map((r) => (r as { id: string }).id);
        await recordExamples(db, userId, copied, categoryId);
        return copied;
    },

    /** What these files of this user weigh together. */
    async sizeOf(userId: string, ids: string[], db: Queryable = getPool()): Promise<number> {
        const { rows } = await db.query(
            'SELECT coalesce(sum(size), 0)::bigint AS n FROM files WHERE id = ANY($1::uuid[]) AND user_id = $2',
            [ids, userId],
        );
        return Number((rows[0] as { n: string }).n);
    },

    /** Files filed by hand or by accepting a suggestion. `teach: false` as for setCategoryMany. */
    async setCategory(
        userId: string,
        id: string,
        categoryId: string | null,
        db: Queryable = getPool(),
        options: { teach?: boolean } = {},
    ): Promise<boolean> {
        const { rowCount } = await db.query(
            `UPDATE files SET category_id = $3, status = CASE WHEN $3::uuid IS NULL THEN 'unsorted' ELSE 'sorted' END,
                    suggested_category_id = NULL, classified_at = COALESCE(classified_at, now()), unsorted_reason = NULL
             WHERE id = $1 AND user_id = $2`,
            [id, userId, categoryId],
        );
        if ((rowCount ?? 0) > 0 && options.teach !== false)
            await recordExamples(db, userId, [id], categoryId);
        return (rowCount ?? 0) > 0;
    },

    /**
     * How many files fall in each day, month or year of a folder, newest first. A photo's date is when it was taken
     * (EXIF) and only when that is missing the day it was uploaded, which is what phone galleries do as well.
     */
    async timelineBuckets(
        userId: string,
        categoryId: string,
        granularity: 'day' | 'month' | 'year',
        subtree: boolean,
        db: Queryable = getPool(),
    ): Promise<{ start: Date; count: number }[]> {
        const { rows } = await db.query(
            `SELECT to_char(date_trunc($3, COALESCE(f.taken_at, f.created_at) AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS start,
                    count(*)::int AS count
             FROM files f JOIN categories c ON c.id = f.category_id
             WHERE f.user_id = $1 AND ${
                 subtree
                     ? 'c.path <@ (SELECT path FROM categories WHERE id = $2 AND user_id = $1)'
                     : 'f.category_id = $2'
             }
             GROUP BY 1 ORDER BY 1 DESC`,
            [userId, categoryId, granularity],
        );
        // Formatted in SQL on purpose: a timestamp without zone read by the driver shifts by the server's own offset.
        return rows.map((r) => ({
            start: new Date(`${String(r.start)}T00:00:00Z`),
            count: Number(r.count),
        }));
    },

    /** The files of a folder by their date, newest first; the same date rule as the buckets. */
    async timelineFiles(
        userId: string,
        categoryId: string,
        subtree: boolean,
        limit: number,
        offset: number,
        db: Queryable = getPool(),
    ): Promise<FileView[]> {
        const { rows } = await db.query(
            `SELECT ${COLUMNS}, ${CATEGORY_PATH} FROM files f JOIN categories c ON c.id = f.category_id
             WHERE f.user_id = $1 AND ${
                 subtree
                     ? 'c.path <@ (SELECT path FROM categories WHERE id = $2 AND user_id = $1)'
                     : 'f.category_id = $2'
             }
             ORDER BY COALESCE(f.taken_at, f.created_at) DESC, f.id LIMIT $3 OFFSET $4`,
            [userId, categoryId, limit, offset],
        );
        return rows.map(toView);
    },

    /**
     * Pictures that look like what a folder already holds: ranked by their similarity to the centre of the folder's
     * examples (the pictures the person filed there by hand, or failing that everything in it). Only pictures outside
     * the folder that are unsorted or waiting for review are offered; what the person filed elsewhere stays there.
     */
    async similarToFolder(
        userId: string,
        categoryId: string,
        minSimilarity: number,
        limit: number,
        db: Queryable = getPool(),
    ): Promise<{ file: FileView; similarity: number }[]> {
        const { rows } = await db.query(
            `WITH hand AS (
                 SELECT f.embedding FROM sorting_examples e JOIN files f ON f.id = e.file_id
                 WHERE e.user_id = $1 AND e.category_id = $2 AND f.embedding IS NOT NULL
             ), basis AS (
                 SELECT embedding FROM hand
                 UNION ALL
                 SELECT f.embedding FROM files f
                 WHERE f.user_id = $1 AND f.category_id = $2 AND f.embedding IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM hand)
             ), centre AS (SELECT avg(embedding) AS v FROM basis)
             SELECT ${COLUMNS}, ${CATEGORY_PATH}, 1 - (f.embedding <=> centre.v) AS similarity
             FROM files f LEFT JOIN categories c ON c.id = f.category_id, centre
             WHERE f.user_id = $1 AND f.embedding IS NOT NULL AND centre.v IS NOT NULL
               AND (f.category_id IS NULL OR f.status = 'review')
               AND f.category_id IS DISTINCT FROM $2
               AND 1 - (f.embedding <=> centre.v) >= $3
             ORDER BY f.embedding <=> centre.v
             LIMIT $4`,
            [userId, categoryId, minSimilarity, limit],
        );
        return rows.map((r) => ({ file: toView(r), similarity: Number(r.similarity) }));
    },

    /** Names of the files that are in a folder, for describing it. */
    async namesIn(
        userId: string,
        categoryId: string,
        limit: number,
        db: Queryable = getPool(),
    ): Promise<string[]> {
        const { rows } = await db.query(
            'SELECT name FROM files WHERE user_id = $1 AND category_id = $2 ORDER BY created_at DESC LIMIT $3',
            [userId, categoryId, limit],
        );
        return rows.map((r) => String(r.name));
    },

    /**
     * Makes every picture that sits directly in a folder an example for it, leaving the examples that already exist
     * alone. This is how a person teaches the sorter from a folder they have already curated.
     *
     * @returns How many pictures became new examples.
     */
    async teachFromFolder(userId: string, categoryId: string, limit = 2000): Promise<number> {
        const { rowCount } = await getPool().query(
            `INSERT INTO sorting_examples (file_id, user_id, category_id)
             SELECT f.id, f.user_id, f.category_id FROM files f
             WHERE f.user_id = $1 AND f.category_id = $2 AND f.embedding IS NOT NULL
             ORDER BY f.created_at DESC LIMIT $3
             ON CONFLICT (file_id) DO NOTHING`,
            [userId, categoryId, limit],
        );
        return rowCount ?? 0;
    },

    /** The person turned this folder down for this picture (a review suggestion they left alone or moved elsewhere). */
    async rejectCategory(
        userId: string,
        fileId: string,
        categoryId: string,
        db: Queryable = getPool(),
    ): Promise<void> {
        await db.query(
            `INSERT INTO sorting_rejections (file_id, user_id, category_id)
             SELECT id, user_id, $3 FROM files WHERE id = $1 AND user_id = $2
             ON CONFLICT (file_id, category_id) DO NOTHING`,
            [fileId, userId, categoryId],
        );
    },

    /**
     * How many of the person's filed pictures were taken on the same day as `takenAt`, per folder. The day is the
     * calendar day in UTC: a picture from late evening may count for the next one, which only makes the hint weaker.
     */
    async filedOnDay(
        userId: string,
        takenAt: Date,
        exceptId: string,
        db: Queryable = getPool(),
    ): Promise<{ categoryId: string; count: number }[]> {
        const { rows } = await db.query(
            `SELECT category_id, count(*)::int AS n FROM files
             WHERE user_id = $1 AND id <> $2 AND category_id IS NOT NULL AND taken_at IS NOT NULL
               AND taken_at >= date_trunc('day', $3::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
               AND taken_at <  date_trunc('day', $3::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '1 day'
             GROUP BY category_id`,
            [userId, exceptId, takenAt],
        );
        return rows.map((r) => ({ categoryId: r.category_id as string, count: Number(r.n) }));
    },

    /** The pictures a folder was turned down for that look most like this one, nearest first. */
    async nearestRejections(
        userId: string,
        embedding: number[],
        limit: number,
        db: Queryable = getPool(),
    ): Promise<{ categoryId: string; similarity: number }[]> {
        const { rows } = await db.query(
            `SELECT r.category_id, 1 - (f.embedding <=> $2::vector) AS similarity
             FROM sorting_rejections r JOIN files f ON f.id = r.file_id
             WHERE r.user_id = $1 AND f.embedding IS NOT NULL
             ORDER BY f.embedding <=> $2::vector
             LIMIT $3`,
            [userId, `[${embedding.join(',')}]`, limit],
        );
        return rows.map((r) => ({
            categoryId: r.category_id as string,
            similarity: Number(r.similarity),
        }));
    },

    /**
     * The pictures the person filed themselves that look most like this one, nearest first. Only pictures with an
     * embedding can be compared.
     */
    async nearestExamples(
        userId: string,
        embedding: number[],
        limit: number,
        db: Queryable = getPool(),
    ): Promise<{ categoryId: string; similarity: number }[]> {
        const { rows } = await db.query(
            `SELECT e.category_id, 1 - (f.embedding <=> $2::vector) AS similarity
             FROM sorting_examples e JOIN files f ON f.id = e.file_id
             WHERE e.user_id = $1 AND f.embedding IS NOT NULL
             ORDER BY f.embedding <=> $2::vector
             LIMIT $3`,
            [userId, `[${embedding.join(',')}]`, limit],
        );
        return rows.map((r) => ({
            categoryId: r.category_id as string,
            similarity: Number(r.similarity),
        }));
    },

    /**
     * Closes a review item without filing it (FR-044). `classified_at` stays set, so
     * the item never returns to a scheduler run (FR-045).
     */
    async leaveUnsorted(userId: string, id: string, db: Queryable = getPool()): Promise<boolean> {
        const { rowCount } = await db.query(
            `UPDATE files SET status = 'unsorted', suggested_category_id = NULL WHERE id = $1 AND user_id = $2 AND status = 'review'`,
            [id, userId],
        );
        return (rowCount ?? 0) > 0;
    },

    /** Whether a file sits in a category or below it, for a share link that covers a whole subtree. */
    async isInSubtree(
        ownerId: string,
        fileId: string,
        categoryId: string,
        db: Queryable = getPool(),
    ): Promise<boolean> {
        const { rowCount } = await db.query(
            `SELECT 1 FROM files f JOIN categories c ON c.id = f.category_id
             WHERE f.id = $1 AND f.user_id = $2
               AND c.path <@ (SELECT path FROM categories WHERE id = $3 AND user_id = $2)`,
            [fileId, ownerId, categoryId],
        );
        return (rowCount ?? 0) > 0;
    },

    /** Everything in Unsorted that is not a picture: the files only a folder for their type can place. */
    async listUnfiledNonPictures(
        userId: string,
        db: Queryable = getPool(),
    ): Promise<{ id: string; name: string; mime: string; blobSha256: string }[]> {
        const { rows } = await db.query(
            `SELECT f.id, f.name, f.mime, f.blob_sha256 FROM files f
             WHERE f.user_id = $1 AND f.status = 'unsorted' AND f.category_id IS NULL AND f.mime NOT LIKE 'image/%'`,
            [userId],
        );
        return rows.map((r) => ({
            id: r.id as string,
            name: r.name as string,
            mime: r.mime as string,
            blobSha256: r.blob_sha256 as string,
        }));
    },

    async rename(
        userId: string,
        id: string,
        name: string,
        db: Queryable = getPool(),
    ): Promise<boolean> {
        const { rowCount } = await db.query(
            'UPDATE files SET name = $3 WHERE id = $1 AND user_id = $2',
            [id, userId, name],
        );
        return (rowCount ?? 0) > 0;
    },

    /** @returns The blob hash of the deleted file, so the caller can drop the blob if nothing else uses it; null if absent. */
    async remove(userId: string, id: string, db: Queryable = getPool()): Promise<string | null> {
        const { rows } = await db.query(
            'DELETE FROM files WHERE id = $1 AND user_id = $2 RETURNING blob_sha256',
            [id, userId],
        );
        return (rows[0]?.blob_sha256 as string | undefined) ?? null;
    },

    /** Deletes those of the ids that belong to the user. @returns One blob hash per deleted row. */
    async removeMany(userId: string, ids: string[], db: Queryable = getPool()): Promise<string[]> {
        const { rows } = await db.query(
            'DELETE FROM files WHERE id = ANY($1::uuid[]) AND user_id = $2 RETURNING blob_sha256',
            [ids, userId],
        );
        return rows.map((row) => row.blob_sha256 as string);
    },

    /** Forgets every stored NSFW score of one account (it withdrew the opt-in); filing decisions stay as they are. */
    async clearNsfwScores(userId: string, db: Queryable = getPool()): Promise<void> {
        await db.query(
            'UPDATE files SET nsfw_score = NULL WHERE user_id = $1 AND nsfw_score IS NOT NULL',
            [userId],
        );
    },

    /** @returns How many files (and avatars) still reference a blob. */
    async blobReferences(sha256: string, db: Queryable = getPool()): Promise<number> {
        const { rows } = await db.query(
            `SELECT (SELECT count(*) FROM files WHERE blob_sha256 = $1) + (SELECT count(*) FROM users WHERE avatar_sha256 = $1) AS n`,
            [sha256],
        );
        return Number((rows[0] as DatabaseRow).n);
    },

    /** @returns How many files wait in the review queue. */
    async reviewCount(userId: string, db: Queryable = getPool()): Promise<number> {
        const { rows } = await db.query(
            `SELECT count(*)::int AS n FROM files WHERE user_id = $1 AND status = 'review'`,
            [userId],
        );
        return Number((rows[0] as DatabaseRow).n);
    },

    /** @returns The review queue: files below the threshold, each with its suggestion. */
    async listReview(
        userId: string,
        db: Queryable = getPool(),
    ): Promise<(FileView & { suggestedName: string | null })[]> {
        const { rows } = await db.query(
            `SELECT ${COLUMNS}, ${CATEGORY_PATH}, s.name AS suggested_name
             FROM files f LEFT JOIN categories c ON c.id = f.category_id
             LEFT JOIN categories s ON s.id = f.suggested_category_id
             WHERE f.user_id = $1 AND f.status = 'review' ORDER BY f.created_at`,
            [userId],
        );
        return rows.map((row) => ({
            ...toView(row),
            suggestedName: row.suggested_name as string | null,
        }));
    },
    /** Several of one user's files by id, with their category paths. */
    async byIds(userId: string, ids: string[], db: Queryable = getPool()): Promise<FileView[]> {
        if (ids.length === 0) return [];
        const { rows } = await db.query(
            `SELECT ${COLUMNS}, ${CATEGORY_PATH} FROM files f LEFT JOIN categories c ON c.id = f.category_id
             WHERE f.user_id = $1 AND f.id = ANY($2::uuid[]) ORDER BY f.created_at, f.id`,
            [userId, ids],
        );
        return rows.map(toView);
    },

    /**
     * Files with the same content as at least one other of the user's files: the same blob, or a blob that says the
     * same (a text with other line endings, a document saved again). Names play no part.
     */
    async exactDuplicateIds(userId: string, db: Queryable = getPool()): Promise<string[][]> {
        const { rows } = await db.query(
            `SELECT array_agg(f.id ORDER BY f.created_at, f.id) AS ids
             FROM files f JOIN blobs b ON b.sha256 = f.blob_sha256 WHERE f.user_id = $1
             GROUP BY COALESCE(b.content_key, f.blob_sha256) HAVING count(*) > 1`,
            [userId],
        );
        return rows.map((r) => r.ids as string[]);
    },

    /**
     * Files filed under a rating category that the NSFW score contradicts, with the sibling rating category they
     * belong in. Explicit pictures leave SFW at 0.5; a clean picture only leaves NSFW below 0.3, so a doubtful
     * one is never promoted to "safe".
     */
    async ratingMisfiles(
        userId: string,
        db: Queryable = getPool(),
    ): Promise<{ id: string; toCategoryId: string; toExplicit: boolean }[]> {
        const { rows } = await db.query(
            `SELECT f.id, s.id AS to_id, (c.name ~* $2) AS from_explicit
             FROM files f JOIN categories c ON c.id = f.category_id
             JOIN categories s ON s.user_id = c.user_id AND s.parent_id IS NOT DISTINCT FROM c.parent_id
                              AND ((c.name ~* $3 AND s.name ~* $2) OR (c.name ~* $2 AND s.name ~* $3))
             WHERE f.user_id = $1 AND f.nsfw_score IS NOT NULL
               AND ((c.name ~* $3 AND f.nsfw_score >= 0.5) OR (c.name ~* $2 AND f.nsfw_score < 0.3))`,
            [userId, EXPLICIT_SQL, SAFE_SQL],
        );
        return rows.map((r) => ({
            id: r.id as string,
            toCategoryId: r.to_id as string,
            toExplicit: r.from_explicit !== true,
        }));
    },
    /**
     * Sends every file in a category (and below it) back to the sorter: unfiled, unclassified, so the next run
     * decides again with the current categories. @returns How many files were queued.
     */
    async requeueCategory(
        userId: string,
        categoryId: string,
        db: Queryable = getPool(),
    ): Promise<number> {
        const { rowCount } = await db.query(
            `UPDATE files SET category_id = NULL, status = 'unsorted', suggested_category_id = NULL,
                    confidence = NULL, classified_at = NULL
             WHERE user_id = $1 AND category_id IN (
                 SELECT id FROM categories WHERE user_id = $1
                   AND path <@ (SELECT path FROM categories WHERE id = $2 AND user_id = $1))`,
            [userId, categoryId],
        );
        return rowCount ?? 0;
    },
    /** @returns Whether this account already holds a file with exactly these bytes. */
    async holdsBlob(userId: string, sha256: string, db: Queryable = getPool()): Promise<boolean> {
        const { rows } = await db.query(
            'SELECT 1 FROM files WHERE user_id = $1 AND blob_sha256 = $2 LIMIT 1',
            [userId, sha256],
        );
        return rows.length > 0;
    },
    /** The position and time a photo's own metadata reports; nulls when it has none. */
    async setExif(
        id: string,
        exif: { latitude: number | null; longitude: number | null; takenAt: Date | null },
        db: Queryable = getPool(),
    ): Promise<void> {
        await db.query(
            'UPDATE files SET latitude = $2, longitude = $3, taken_at = $4 WHERE id = $1',
            [id, exif.latitude, exif.longitude, exif.takenAt],
        );
    },

    /** "Unsort everything": every file of the user back to Unsorted and queued for the sorter. @returns How many. */
    async unsortAll(userId: string, db: Queryable = getPool()): Promise<number> {
        const { rowCount } = await db.query(
            `UPDATE files SET category_id = NULL, status = 'unsorted', suggested_category_id = NULL,
                    confidence = NULL, classified_at = NULL
             WHERE user_id = $1 AND (category_id IS NOT NULL OR status <> 'unsorted' OR classified_at IS NOT NULL)`,
            [userId],
        );
        return rowCount ?? 0;
    },

    /** How many of the user's files sit in a folder or have been decided by the sorter. */
    async filedCount(userId: string, db: Queryable = getPool()): Promise<number> {
        const { rows } = await db.query(
            `SELECT count(*)::int AS n FROM files
             WHERE user_id = $1 AND (category_id IS NOT NULL OR status <> 'unsorted' OR classified_at IS NOT NULL)`,
            [userId],
        );
        return Number((rows[0] as DatabaseRow).n);
    },

    /** How many files of each kind the user has, for the filter chips. */
    /** @returns The most common places or scenes the sorter recognised in pictures that are in no folder yet. */
    async topPlaces(
        userId: string,
        limit: number,
        db: Queryable = getPool(),
    ): Promise<{ place: string; count: number }[]> {
        const { rows } = await db.query(
            `SELECT f.place, count(*)::int AS count FROM files f
             WHERE f.user_id = $1 AND f.place IS NOT NULL AND f.category_id IS NULL
             GROUP BY f.place ORDER BY count DESC, f.place LIMIT $2`,
            [userId, limit],
        );
        return rows.map((r: DatabaseRow) => ({ place: String(r.place), count: Number(r.count) }));
    },

    /**
     * How many files of each kind there are, for the whole drive or only inside one folder (with its subfolders), so the
     * filter bar offers just the kinds that folder holds.
     */
    async typeCounts(
        userId: string,
        category?: string,
        db: Queryable = getPool(),
    ): Promise<Record<string, number>> {
        const cols = FILE_TYPES.map(
            (t) => `count(*) FILTER (WHERE ${typeCondition(t)})::int AS "${t}"`,
        ).join(', ');
        const values: unknown[] = [userId];
        let scope = '';
        if (category === 'unsorted') {
            scope = ' AND f.category_id IS NULL';
        } else if (typeof category === 'string') {
            values.push(category);
            scope =
                ' AND c.path <@ (SELECT path FROM categories WHERE id = $2 AND user_id = f.user_id)';
        }
        const { rows } = await db.query(
            `SELECT count(*)::int AS "all", ${cols} FROM files f
             LEFT JOIN categories c ON c.id = f.category_id WHERE f.user_id = $1${scope}`,
            values,
        );
        return Object.fromEntries(
            Object.entries(rows[0] as DatabaseRow).map(([k, v]) => [k, Number(v)]),
        );
    },

    /** The user's .zip files (all of them, or just these ids) that the drive can unpack. */
    async zipFiles(
        userId: string,
        ids: string[] | null,
        db: Queryable = getPool(),
    ): Promise<FileRecord[]> {
        const { rows } = await db.query(
            `SELECT ${COLUMNS} FROM files f WHERE f.user_id = $1 AND ${ZIP_CONDITION}
               AND ($2::uuid[] IS NULL OR f.id = ANY($2::uuid[])) ORDER BY f.created_at`,
            [userId, ids],
        );
        return rows.map(toRecord);
    },
};
