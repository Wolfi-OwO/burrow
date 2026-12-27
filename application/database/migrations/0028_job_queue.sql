-- The background_jobs table becomes a real queue: each job says where it stands, which step is next, when it may be
-- tried again and why it failed last. A lane is worked through one job at a time.
ALTER TABLE background_jobs
    ADD COLUMN status     text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    ADD COLUMN lane       text NOT NULL DEFAULT 'bulk',
    ADD COLUMN step       text,
    ADD COLUMN priority   smallint NOT NULL DEFAULT 1,
    ADD COLUMN run_after  timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN name       text,
    ADD COLUMN last_error text;
UPDATE background_jobs
   SET status = CASE WHEN result ? 'failed' THEN 'failed' ELSE 'done' END
 WHERE finished_at IS NOT NULL;
DROP INDEX background_jobs_open;
CREATE INDEX background_jobs_due ON background_jobs (lane, priority, created_at) WHERE finished_at IS NULL;
CREATE INDEX background_jobs_user ON background_jobs (user_id, created_at);
