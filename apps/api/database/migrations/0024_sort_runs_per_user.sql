-- "Sort now" belonged to the whole server: one run, one progress bar, one backlog for every account, so a second
-- person saw (and was blocked by) the first one's run and the run sorted everyone's files. Each account now has its own
-- run, written down here while it goes: a row means that account's run is active, and it is removed when the run ends.
CREATE TABLE sort_runs (
    user_id    uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    total      integer     NOT NULL DEFAULT 0,
    done       integer     NOT NULL DEFAULT 0,
    started_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE scheduler_state
    DROP COLUMN run_active,
    DROP COLUMN run_total,
    DROP COLUMN run_done,
    DROP COLUMN run_started_at;
