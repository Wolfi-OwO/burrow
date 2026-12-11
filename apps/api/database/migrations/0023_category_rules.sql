-- What a folder takes in, beyond its name. One optional row per category.
--
-- extensions / kinds   the file types the folder is for ("docx", "video"). With either set the folder is type-bound:
--                      only matching files enter it, by the type pass and by the picture model alike, unless
--                      strict is turned off (then pictures can still be scored into it by what they show).
-- name_contains        words in the file name that put a file here ("invoice", "rechnung").
-- description, look_for, avoid
--                      what the picture model should look for and what it must not take, in the person's words.
-- min_confidence       a stricter or looser bar than the global auto-file threshold, for this folder only.
-- catch_all            takes whatever no other folder claimed.
CREATE TABLE category_rules (
    category_id    bigint PRIMARY KEY REFERENCES categories (id) ON DELETE CASCADE,
    user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    extensions     text[] NOT NULL DEFAULT '{}' CHECK (cardinality(extensions) <= 40),
    kinds          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(kinds) <= 10),
    strict         boolean NOT NULL DEFAULT true,
    name_contains  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(name_contains) <= 40),
    description    text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    look_for       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(look_for) <= 20),
    avoid          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(avoid) <= 20),
    min_confidence real CHECK (min_confidence IS NULL OR (min_confidence >= 0.05 AND min_confidence <= 0.99)),
    catch_all      boolean NOT NULL DEFAULT false,
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX category_rules_user_idx ON category_rules (user_id);
-- At most one catch-all per person, or "whatever nothing claimed" would have two answers.
CREATE UNIQUE INDEX category_rules_one_catch_all_idx ON category_rules (user_id) WHERE catch_all;
