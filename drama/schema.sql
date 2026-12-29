CREATE TABLE IF NOT EXISTS imports (
  name text PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS scripts (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL CHECK (btrim(name) <> ''),
  summary text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS episodes (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  script_id integer NOT NULL REFERENCES scripts ON DELETE CASCADE,
  number integer NOT NULL CHECK (number > 0),
  title text NOT NULL CHECK (btrim(title) <> ''),
  summary text NOT NULL DEFAULT '',
  UNIQUE(script_id, number)
);
ALTER TABLE episodes ADD COLUMN IF NOT EXISTS generation_aspect text NOT NULL DEFAULT ''
  CHECK (generation_aspect IN ('','9:16','16:9','1:1','3:4','4:3','21:9'));
CREATE TABLE IF NOT EXISTS clips (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  episode_id integer NOT NULL REFERENCES episodes ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  title text NOT NULL CHECK (btrim(title) <> ''),
  seconds numeric(9,2) NOT NULL CHECK (seconds > 0),
  prompt text NOT NULL DEFAULT '',
  dialogue text NOT NULL DEFAULT '',
  sound text NOT NULL DEFAULT '',
  reference text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT '待生成' CHECK (status IN ('待生成','待确认','已完成')),
  UNIQUE(episode_id, position) DEFERRABLE
);
CREATE TABLE IF NOT EXISTS shots (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  clip_id integer NOT NULL REFERENCES clips ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  seconds numeric(9,2) NOT NULL CHECK (seconds > 0),
  description text NOT NULL DEFAULT '',
  framing text NOT NULL DEFAULT '',
  movement text NOT NULL DEFAULT '',
  UNIQUE(clip_id, position) DEFERRABLE
);
CREATE TABLE IF NOT EXISTS assets (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  script_id integer NOT NULL REFERENCES scripts ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('场景','角色','道具')),
  name text NOT NULL CHECK (btrim(name) <> ''),
  description text NOT NULL DEFAULT '',
  UNIQUE(script_id, kind, name)
);
CREATE TABLE IF NOT EXISTS versions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_id integer NOT NULL REFERENCES assets ON DELETE CASCADE,
  name text NOT NULL CHECK (btrim(name) <> ''),
  file text,
  UNIQUE(asset_id, name)
);
CREATE TABLE IF NOT EXISTS episode_assets (
  episode_id integer NOT NULL REFERENCES episodes ON DELETE CASCADE,
  version_id integer NOT NULL REFERENCES versions ON DELETE CASCADE,
  PRIMARY KEY(episode_id, version_id)
);
CREATE TABLE IF NOT EXISTS clip_assets (
  clip_id integer NOT NULL REFERENCES clips ON DELETE CASCADE,
  version_id integer NOT NULL REFERENCES versions ON DELETE CASCADE,
  PRIMARY KEY(clip_id, version_id)
);
CREATE TABLE IF NOT EXISTS jimeng_subjects (
  account text NOT NULL,
  version_id integer NOT NULL REFERENCES versions ON DELETE CASCADE,
  digest text NOT NULL,
  remote_name text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','saved')),
  PRIMARY KEY (account, version_id, digest)
);
CREATE TABLE IF NOT EXISTS videos (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  clip_id integer NOT NULL REFERENCES clips ON DELETE CASCADE,
  name text NOT NULL,
  file text NOT NULL,
  selected boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS selected_video ON videos(clip_id) WHERE selected;
CREATE TABLE IF NOT EXISTS jimeng_video_returns (
  source_key text PRIMARY KEY,
  digest text NOT NULL,
  video_id integer NOT NULL REFERENCES videos ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS jimeng_returns_video ON jimeng_video_returns(video_id);

CREATE TABLE IF NOT EXISTS episode_cuts (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  episode_id integer NOT NULL REFERENCES episodes ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  phase text NOT NULL DEFAULT '',
  message text NOT NULL DEFAULT '',
  aspect text NOT NULL,
  parts jsonb NOT NULL,
  base text,
  width integer,
  height integer,
  ms integer,
  cues jsonb NOT NULL DEFAULT '[]',
  style jsonb NOT NULL,
  proof text NOT NULL DEFAULT '',
  suggestions jsonb,
  movie text,
  sub text
);
CREATE INDEX IF NOT EXISTS episode_cuts_by_episode ON episode_cuts(episode_id,id);

-- Times in video_subtitles are relative to the original video, in milliseconds.
CREATE TABLE IF NOT EXISTS video_subtitles (
  video_id integer PRIMARY KEY REFERENCES videos ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 1,
  status text NOT NULL CHECK (status IN ('recognized','edited','failed')),
  ms integer NOT NULL DEFAULT 0,
  cues jsonb NOT NULL DEFAULT '[]',
  error text NOT NULL DEFAULT ''
);
-- One durable pending/running task per episode. Keep the last good pair while exporting.
CREATE TABLE IF NOT EXISTS episode_subtitles (
  episode_id integer PRIMARY KEY REFERENCES episodes ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 0,
  style jsonb NOT NULL,
  task jsonb,
  queued_at timestamptz,
  message text NOT NULL DEFAULT '',
  movie text,
  sub text,
  exported_at timestamptz,
  exported_revision integer,
  exported_ids jsonb,
  CHECK ((movie IS NULL) = (sub IS NULL))
);
