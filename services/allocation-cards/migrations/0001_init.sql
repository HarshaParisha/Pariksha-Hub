CREATE TABLE IF NOT EXISTS eligible_candidates (
  candidate_id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  date_of_birth TEXT NOT NULL,
  pref_1 TEXT NOT NULL,
  pref_2 TEXT NOT NULL,
  pref_3 TEXT NOT NULL,
  needs_ground_floor BOOLEAN NOT NULL DEFAULT FALSE,
  needs_scribe BOOLEAN NOT NULL DEFAULT FALSE,
  photo_version INTEGER NOT NULL DEFAULT 1,
  photo_object_key TEXT NOT NULL DEFAULT '',
  submitted_at TEXT NOT NULL,
  source_version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS centres (
  centre_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  district TEXT NOT NULL,
  cancelled BOOLEAN NOT NULL DEFAULT FALSE,
  cancelled_reason TEXT NULL,
  cancelled_at TEXT NULL
);

CREATE TABLE IF NOT EXISTS seats (
  seat_id TEXT PRIMARY KEY,
  centre_id TEXT NOT NULL REFERENCES centres(centre_id),
  shift_id TEXT NOT NULL,
  seat_label TEXT NOT NULL,
  floor INTEGER NOT NULL,
  is_ground_floor BOOLEAN NOT NULL,
  supports_scribe BOOLEAN NOT NULL,
  is_accessible_pool BOOLEAN NOT NULL
);

CREATE TABLE IF NOT EXISTS allocation_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  frozen_at TEXT NOT NULL,
  frozen_by TEXT NOT NULL,
  candidate_count INTEGER NOT NULL,
  seat_count INTEGER NOT NULL,
  inputs_json JSONB NOT NULL,
  input_digest TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS allocation_runs (
  run_id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES allocation_snapshots(snapshot_id),
  status TEXT NOT NULL,
  assigned_count INTEGER NOT NULL,
  exception_count INTEGER NOT NULL,
  assignment_digest TEXT NOT NULL,
  created_at TEXT NOT NULL,
  activated_at TEXT NULL
);

CREATE TABLE IF NOT EXISTS active_allocations (
  candidate_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  assignment_version INTEGER NOT NULL DEFAULT 1,
  centre_id TEXT NOT NULL,
  centre_name TEXT NOT NULL,
  district TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  seat_id TEXT NOT NULL,
  seat_label TEXT NOT NULL,
  floor INTEGER NOT NULL,
  scribe_allocated BOOLEAN NOT NULL,
  preference_rank_matched INTEGER NOT NULL,
  assigned_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_seat_per_shift ON active_allocations (shift_id, seat_id);

CREATE TABLE IF NOT EXISTS allocation_exceptions (
  candidate_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  reason_detail TEXT NOT NULL,
  needs_ground_floor BOOLEAN NOT NULL,
  needs_scribe BOOLEAN NOT NULL,
  pref_1 TEXT NOT NULL,
  pref_2 TEXT NOT NULL,
  pref_3 TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admit_cards (
  card_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE,
  candidate_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  assignment_version INTEGER NOT NULL,
  photo_version INTEGER NOT NULL,
  issuance_version INTEGER NOT NULL,
  qr_token TEXT NOT NULL UNIQUE,
  pdf_object_key TEXT NULL,
  pdf_sha256 TEXT NULL,
  status TEXT NOT NULL, -- QUEUED | ISSUED | SUPERSEDED | STALE_IGNORED | FAILED
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  urgent BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL,
  issued_at TEXT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_current_card_per_candidate ON admit_cards (candidate_id) WHERE is_current = TRUE;
