-- Every foreign key without an index makes deleting the row it points at scan the whole referencing table: deleting a
-- few hundred pictures scanned shares once per picture.
CREATE INDEX IF NOT EXISTS files_blob_idx ON files (blob_sha256);
CREATE INDEX IF NOT EXISTS files_suggested_category_idx ON files (suggested_category_id) WHERE suggested_category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS shares_file_idx ON shares (file_id) WHERE file_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS shares_category_idx ON shares (category_id) WHERE category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sorting_examples_category_idx ON sorting_examples (category_id);
CREATE INDEX IF NOT EXISTS sorting_rejections_category_idx ON sorting_rejections (category_id);
CREATE INDEX IF NOT EXISTS webauthn_challenges_user_idx ON webauthn_challenges (user_id);
CREATE INDEX IF NOT EXISTS users_avatar_idx ON users (avatar_sha256) WHERE avatar_sha256 IS NOT NULL;

-- The lists people page through: a folder's files, newest first, and by the day a picture was taken.
CREATE INDEX IF NOT EXISTS files_user_category_idx ON files (user_id, category_id, created_at DESC);
CREATE INDEX IF NOT EXISTS files_user_created_idx ON files (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS files_user_taken_idx ON files (user_id, (COALESCE(taken_at, created_at)));
CREATE INDEX IF NOT EXISTS files_user_place_idx ON files (user_id, place) WHERE place IS NOT NULL;
