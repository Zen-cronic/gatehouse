-- Addendum A: teams. An org can be split into nested teams; an event can
-- belong to one team; a webhook remembers who created it and in which
-- capacity. Nothing that exists changes meaning: every existing event has no
-- team and every existing webhook is an org-wide one, so a database created
-- before this migration behaves exactly as it did.
--
-- The API's database role gets its privileges on the new tables from the
-- migrate service, which grants them again after every migration run.

CREATE TABLE teams (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id         uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  name           text NOT NULL,
  parent_team_id uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Lets other tables reference a team together with its org, so a row can
  -- never point at a team of another org.
  CONSTRAINT teams_org_id_key UNIQUE (org_id, id),
  -- A parent is a team of the same org. A team with children cannot be deleted.
  CONSTRAINT teams_parent_fkey FOREIGN KEY (org_id, parent_team_id) REFERENCES teams (org_id, id),
  CONSTRAINT teams_not_own_parent CHECK (parent_team_id <> id),
  CONSTRAINT teams_name_check CHECK (char_length(name) BETWEEN 1 AND 200)
);
CREATE INDEX teams_org_seq_idx ON teams (org_id, seq);
CREATE INDEX teams_parent_idx ON teams (parent_team_id) WHERE parent_team_id IS NOT NULL;

-- A user's place in a team. It hangs on the user's org membership: removing
-- the user from the org removes these rows, and so does deleting the team.
CREATE TABLE team_memberships (
  team_id    uuid NOT NULL,
  user_id    uuid NOT NULL,
  org_id     uuid NOT NULL,
  role       text NOT NULL,
  seq        bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id),
  CONSTRAINT team_memberships_team_fkey FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id) ON DELETE CASCADE,
  CONSTRAINT team_memberships_member_fkey FOREIGN KEY (org_id, user_id) REFERENCES memberships (org_id, user_id) ON DELETE CASCADE,
  CONSTRAINT team_memberships_role_check CHECK (role IN ('lead', 'member'))
);
CREATE INDEX team_memberships_user_idx ON team_memberships (org_id, user_id);
CREATE INDEX team_memberships_team_seq_idx ON team_memberships (team_id, seq);

-- An event belongs to one team of its org, or to none. A team that has
-- events cannot be deleted.
ALTER TABLE events
  ADD COLUMN team_id uuid,
  ADD CONSTRAINT events_team_fkey FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id);
CREATE INDEX events_team_idx ON events (team_id) WHERE team_id IS NOT NULL;

-- A webhook made by an owner is org-wide ('org'). One made by a team lead
-- ('lead') receives an event only while its creator leads the event's team.
ALTER TABLE webhooks
  ADD COLUMN created_by uuid REFERENCES users (id),
  ADD COLUMN scope text NOT NULL DEFAULT 'org',
  ADD CONSTRAINT webhooks_scope_check CHECK (scope IN ('org', 'lead')),
  ADD CONSTRAINT webhooks_lead_has_creator CHECK (scope = 'org' OR created_by IS NOT NULL);
