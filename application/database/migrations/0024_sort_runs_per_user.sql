-- "Sort now" belonged to the whole server: one run, one progress bar and one backlog for every account, so a second
-- person saw the first one's run and the run sorted everyone's files. Now each account that asks has a place in a
-- line, and the sorter works through the line one account at a time, a slice of files each, so it changes from person
-- to person and a person sees the bar only while their own files are being sorted.
--   queued_at  when the account (re)joined the line; the oldest goes first
--   started_at set while it is this account's turn, empty while it waits
--   attempts   how many times in a row its turn was started and never finished (a crash): after three the run is
--              dropped, so a run that kills the server cannot do it again on every start
CREATE TABLE sort_runs (
    user_id    uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    total      integer     NOT NULL DEFAULT 0,
    done       integer     NOT NULL DEFAULT 0,
    queued_at  timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    attempts   integer     NOT NULL DEFAULT 0
);

ALTER TABLE scheduler_state
    DROP COLUMN run_active,
    DROP COLUMN run_total,
    DROP COLUMN run_done,
    DROP COLUMN run_started_at;
