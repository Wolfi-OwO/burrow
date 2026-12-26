-- An admin can switch an account off without deleting its files. A disabled account cannot sign in, and every
-- session it holds stops working on the next request.
ALTER TABLE users ADD COLUMN disabled_at timestamptz;
