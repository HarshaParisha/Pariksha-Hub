CREATE TABLE IF NOT EXISTS candidate_accounts (
  user_id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL DEFAULT '',
  date_of_birth TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address_line TEXT NOT NULL DEFAULT '',
  district_pref_1 TEXT NOT NULL DEFAULT '',
  district_pref_2 TEXT NOT NULL DEFAULT '',
  district_pref_3 TEXT NOT NULL DEFAULT '',
  needs_ground_floor BOOLEAN NOT NULL DEFAULT FALSE,
  needs_scribe BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  candidate_id TEXT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE applications ADD COLUMN IF NOT EXISTS reference_no TEXT NULL;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT 'ACCEPTED';
ALTER TABLE applications ADD COLUMN IF NOT EXISTS review_started_at TEXT NULL;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS review_deadline_at TEXT NULL;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS review_completed_at TEXT NULL;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS review_note TEXT NULL;
