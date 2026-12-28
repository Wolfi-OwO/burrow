-- Shared editing: what a person named on a share may do besides looking. Everything is off unless the owner turns it
-- on, so links that exist today stay view-only.
ALTER TABLE share_users
    ADD COLUMN can_add boolean NOT NULL DEFAULT false,
    ADD COLUMN can_organise boolean NOT NULL DEFAULT false,
    ADD COLUMN can_delete boolean NOT NULL DEFAULT false;

-- Who changed what in the owner's drive through a share. It outlives the share and the person, so the owner can still
-- see it after taking access away.
CREATE TABLE share_activity (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    share_id uuid REFERENCES shares (id) ON DELETE SET NULL,
    actor_id uuid REFERENCES users (id) ON DELETE SET NULL,
    actor_name text NOT NULL,
    action text NOT NULL,
    subject text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX share_activity_owner_idx ON share_activity (owner_id, id DESC);
CREATE INDEX share_activity_share_idx ON share_activity (share_id);
CREATE INDEX share_activity_actor_idx ON share_activity (actor_id);
