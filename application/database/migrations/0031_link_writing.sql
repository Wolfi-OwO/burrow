-- What anyone holding an open link may do besides looking. Never delete, and never without an end date (the API
-- enforces the date). The allowance bounds how much of the owner's storage a link can fill.
ALTER TABLE shares
    ADD COLUMN link_add boolean NOT NULL DEFAULT false,
    ADD COLUMN link_organise boolean NOT NULL DEFAULT false,
    ADD COLUMN link_upload_limit bigint NOT NULL DEFAULT 1073741824 CHECK (link_upload_limit > 0),
    ADD COLUMN link_uploaded bigint NOT NULL DEFAULT 0 CHECK (link_uploaded >= 0);
