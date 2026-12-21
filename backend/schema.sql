CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY,
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  digest text PRIMARY KEY,
  owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  expires timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions (expires);

-- Null documents are deletion markers. A disconnected device cannot
-- re-create a deleted trip by replaying a stale update.
CREATE TABLE IF NOT EXISTS trips (
  owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  id text NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  operation uuid NOT NULL,
  document jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, id)
);

CREATE TABLE IF NOT EXISTS ai_usage (
  day date NOT NULL,
  bucket text NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  completed integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, bucket)
);
CREATE TABLE IF NOT EXISTS request_limits (
  key text PRIMARY KEY,
  count integer NOT NULL,
  expires timestamptz NOT NULL
);
