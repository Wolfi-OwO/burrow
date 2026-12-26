-- Folder ids become UUIDs like every other id in the app. A number that counts up (31, 32, ...) tells a stranger how
-- many folders exist and invites guessing; a UUID does neither. Every column that pointed at categories.id is moved
-- over by joining on the old number, so nothing changes for the data, only for how it is named.
-- The whole file runs in one transaction (the migration runner), so a failure leaves the old ids in place.

ALTER TABLE categories ADD COLUMN new_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE categories ADD COLUMN new_parent_id uuid;
UPDATE categories c SET new_parent_id = p.new_id FROM categories p WHERE p.id = c.parent_id;

ALTER TABLE files ADD COLUMN new_category_id uuid;
ALTER TABLE files ADD COLUMN new_suggested_category_id uuid;
ALTER TABLE shares ADD COLUMN new_category_id uuid;
ALTER TABLE sorting_examples ADD COLUMN new_category_id uuid;
ALTER TABLE sorting_rejections ADD COLUMN new_category_id uuid;
ALTER TABLE category_hints ADD COLUMN new_category_id uuid;
ALTER TABLE category_rules ADD COLUMN new_category_id uuid;

-- Updating a row fires categories_touch; these tables have no such trigger.
UPDATE files t SET new_category_id = c.new_id FROM categories c WHERE c.id = t.category_id;
UPDATE files t SET new_suggested_category_id = c.new_id FROM categories c WHERE c.id = t.suggested_category_id;
UPDATE shares t SET new_category_id = c.new_id FROM categories c WHERE c.id = t.category_id;
UPDATE sorting_examples t SET new_category_id = c.new_id FROM categories c WHERE c.id = t.category_id;
UPDATE sorting_rejections t SET new_category_id = c.new_id FROM categories c WHERE c.id = t.category_id;
UPDATE category_hints t SET new_category_id = c.new_id FROM categories c WHERE c.id = t.category_id;
UPDATE category_rules t SET new_category_id = c.new_id FROM categories c WHERE c.id = t.category_id;

-- Assistant cards in the chat history name their folder by the old number; they are pointed at the new id, and a card
-- whose folder is gone loses the reference (it could not be confirmed any more anyway).
UPDATE chat_messages m SET actions = (
    SELECT coalesce(jsonb_agg(
        CASE WHEN jsonb_typeof(a -> 'categoryId') = 'number'
             THEN coalesce(
                 jsonb_set(a, '{categoryId}', to_jsonb((SELECT c.new_id::text FROM categories c WHERE c.id = (a ->> 'categoryId')::bigint))),
                 a - 'categoryId')
             ELSE a END), '[]'::jsonb)
    FROM jsonb_array_elements(m.actions) a)
WHERE m.actions <> '[]'::jsonb AND jsonb_typeof(m.actions) = 'array';

-- The tree path holds the ids of the folder and its parents as labels (PostgreSQL 16 allows the hyphens of a UUID).
-- It is rebuilt from the top down; updated_at is left alone, it is not a change the person made.
ALTER TABLE categories DISABLE TRIGGER categories_touch;
WITH RECURSIVE tree AS (
    SELECT id, new_id, text2ltree(new_id::text) AS path FROM categories WHERE parent_id IS NULL
    UNION ALL
    SELECT c.id, c.new_id, tree.path || text2ltree(c.new_id::text)
    FROM categories c JOIN tree ON c.parent_id = tree.id
)
UPDATE categories c SET path = tree.path FROM tree WHERE tree.id = c.id;
ALTER TABLE categories ENABLE TRIGGER categories_touch;

-- Dropping a column takes its foreign key and every index on it along; they are made again below.
ALTER TABLE files DROP COLUMN category_id, DROP COLUMN suggested_category_id;
ALTER TABLE shares DROP COLUMN category_id;
ALTER TABLE sorting_examples DROP COLUMN category_id;
ALTER TABLE sorting_rejections DROP COLUMN category_id;
ALTER TABLE category_hints DROP COLUMN category_id;
ALTER TABLE category_rules DROP COLUMN category_id;
ALTER TABLE categories DROP COLUMN parent_id;
ALTER TABLE categories DROP COLUMN id;

ALTER TABLE categories RENAME COLUMN new_id TO id;
ALTER TABLE categories RENAME COLUMN new_parent_id TO parent_id;
ALTER TABLE files RENAME COLUMN new_category_id TO category_id;
ALTER TABLE files RENAME COLUMN new_suggested_category_id TO suggested_category_id;
ALTER TABLE shares RENAME COLUMN new_category_id TO category_id;
ALTER TABLE sorting_examples RENAME COLUMN new_category_id TO category_id;
ALTER TABLE sorting_rejections RENAME COLUMN new_category_id TO category_id;
ALTER TABLE category_hints RENAME COLUMN new_category_id TO category_id;
ALTER TABLE category_rules RENAME COLUMN new_category_id TO category_id;

ALTER TABLE categories ADD PRIMARY KEY (id);
ALTER TABLE categories ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE categories ADD CONSTRAINT categories_parent_id_fkey
    FOREIGN KEY (parent_id) REFERENCES categories (id) ON DELETE RESTRICT;
CREATE INDEX categories_parent_idx ON categories (parent_id);
-- Sibling names are unique per owner, case-insensitively; the all-zero UUID stands for the root.
CREATE UNIQUE INDEX categories_sibling_name_idx
    ON categories (user_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

ALTER TABLE files ADD CONSTRAINT files_category_id_fkey
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE SET NULL;
ALTER TABLE files ADD CONSTRAINT files_suggested_category_id_fkey
    FOREIGN KEY (suggested_category_id) REFERENCES categories (id) ON DELETE SET NULL;
CREATE INDEX files_category_idx ON files (category_id);

ALTER TABLE shares ADD CONSTRAINT shares_category_id_fkey
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE CASCADE;
-- The "exactly one target" check of shares went with the column; it is put back.
ALTER TABLE shares ADD CONSTRAINT shares_one_target CHECK (
    ((file_id IS NOT NULL)::integer + (category_id IS NOT NULL)::integer + whole_drive::integer) = 1
);

ALTER TABLE sorting_examples ALTER COLUMN category_id SET NOT NULL;
ALTER TABLE sorting_examples ADD CONSTRAINT sorting_examples_category_id_fkey
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE CASCADE;

ALTER TABLE sorting_rejections ALTER COLUMN category_id SET NOT NULL;
ALTER TABLE sorting_rejections ADD CONSTRAINT sorting_rejections_category_id_fkey
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE CASCADE;
ALTER TABLE sorting_rejections DROP CONSTRAINT IF EXISTS sorting_rejections_pkey;
ALTER TABLE sorting_rejections ADD PRIMARY KEY (file_id, category_id);

ALTER TABLE category_hints ALTER COLUMN category_id SET NOT NULL;
ALTER TABLE category_hints ADD CONSTRAINT category_hints_category_id_fkey
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE CASCADE;
ALTER TABLE category_hints ADD CONSTRAINT category_hints_category_id_phrase_key UNIQUE (category_id, phrase);

ALTER TABLE category_rules ALTER COLUMN category_id SET NOT NULL;
ALTER TABLE category_rules ADD PRIMARY KEY (category_id);
ALTER TABLE category_rules ADD CONSTRAINT category_rules_category_id_fkey
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE CASCADE;

DROP SEQUENCE IF EXISTS categories_id_seq;

-- The remaining counting ids go the same way. Their order was never the id's to give: listings now sort by created_at.
ALTER TABLE chat_messages ALTER COLUMN id DROP DEFAULT;
ALTER TABLE chat_messages ALTER COLUMN id TYPE uuid USING gen_random_uuid();
ALTER TABLE chat_messages ALTER COLUMN id SET DEFAULT gen_random_uuid();
DROP SEQUENCE IF EXISTS chat_messages_id_seq;

ALTER TABLE category_hints ALTER COLUMN id DROP DEFAULT;
ALTER TABLE category_hints ALTER COLUMN id TYPE uuid USING gen_random_uuid();
ALTER TABLE category_hints ALTER COLUMN id SET DEFAULT gen_random_uuid();
DROP SEQUENCE IF EXISTS category_hints_id_seq;

ALTER TABLE user_identities ALTER COLUMN id DROP DEFAULT;
ALTER TABLE user_identities ALTER COLUMN id TYPE uuid USING gen_random_uuid();
ALTER TABLE user_identities ALTER COLUMN id SET DEFAULT gen_random_uuid();
DROP SEQUENCE IF EXISTS user_identities_id_seq;
