-- Work that outlives the request that asked for it (unpacking a zip, importing a link). A replica can be removed at
-- any moment, so the job is written down before the request is answered and whichever replica is left carries it on.
CREATE TABLE background_jobs (
    id          uuid PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind        text NOT NULL,
    payload     jsonb NOT NULL DEFAULT '{}',
    attempts    integer NOT NULL DEFAULT 0,
    -- What came of it. Events can be missed (a replaced replica drops its streams), so the page can also ask.
    result      jsonb,
    created_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
CREATE INDEX background_jobs_open ON background_jobs (created_at) WHERE finished_at IS NULL;
