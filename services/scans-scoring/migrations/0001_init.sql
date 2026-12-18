CREATE TABLE IF NOT EXISTS candidate_roster (
  candidate_id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  date_of_birth TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scan_batches (
  batch_id TEXT PRIMARY KEY,
  hub_id TEXT NOT NULL,
  declared_size INTEGER NOT NULL,
  declared_sha256 TEXT NOT NULL,
  total_parts INTEGER NOT NULL,
  manifest_json JSONB NOT NULL,
  status TEXT NOT NULL, -- UPLOADING | QUEUED_FOR_INTAKE | ACCEPTED | QUARANTINED
  quarantine_reason TEXT NULL,
  assembled_object_key TEXT NULL,
  run_id TEXT NULL,
  created_at TEXT NOT NULL,
  accepted_at TEXT NULL
);

CREATE TABLE IF NOT EXISTS scan_batch_parts (
  batch_id TEXT NOT NULL REFERENCES scan_batches(batch_id),
  part_index INTEGER NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  object_key TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  PRIMARY KEY (batch_id, part_index)
);

CREATE TABLE IF NOT EXISTS logical_sheets (
  logical_sheet_id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  hub_id TEXT NOT NULL,
  image_object_key TEXT NOT NULL,
  image_sha256 TEXT NOT NULL,
  extraction_version INTEGER NOT NULL DEFAULT 1,
  answers_json JSONB NOT NULL,
  status TEXT NOT NULL, -- ACCEPTED | HELD_ATTENDANCE | RESOLVED
  accepted_at TEXT NOT NULL,
  UNIQUE (candidate_id, shift_id, paper_id)
);

CREATE TABLE IF NOT EXISTS sheet_reviews (
  review_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  hub_id TEXT NOT NULL,
  candidate_id TEXT NULL,
  shift_id TEXT NULL,
  paper_id TEXT NULL,
  issue_type TEXT NOT NULL, -- UNREADABLE | CORRUPT | CONFLICT_DIGEST | IDENTITY_CONFLICT | ATTENDANCE_ABSENT_HOLD
  original_object_key TEXT NOT NULL,
  image_sha256 TEXT NOT NULL,
  detail TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | RESOLVED_ACCEPTED | RESOLVED_REJECTED
  resolved_by TEXT NULL,
  resolution_reason TEXT NULL,
  resolved_at TEXT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attendance_records (
  candidate_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  attendance_version INTEGER NOT NULL,
  status TEXT NOT NULL, -- PRESENT | ABSENT
  updated_at TEXT NOT NULL,
  PRIMARY KEY (candidate_id, shift_id)
);

CREATE TABLE IF NOT EXISTS answer_keys (
  paper_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  stage TEXT NOT NULL, -- PROVISIONAL | FINAL
  items_json JSONB NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (paper_id, key_version)
);

CREATE TABLE IF NOT EXISTS score_records (
  score_id TEXT PRIMARY KEY,
  logical_sheet_id TEXT NOT NULL,
  candidate_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  extraction_version INTEGER NOT NULL,
  key_version INTEGER NOT NULL,
  scoring_algorithm_version INTEGER NOT NULL DEFAULT 1,
  raw_units INTEGER NOT NULL,
  wrong_count INTEGER NOT NULL,
  question_outcomes_json JSONB NOT NULL,
  computed_at TEXT NOT NULL,
  UNIQUE (logical_sheet_id, extraction_version, paper_id, key_version, scoring_algorithm_version)
);

CREATE TABLE IF NOT EXISTS rescore_runs (
  run_id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  total_jobs INTEGER NOT NULL,
  completed_jobs INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL, -- RUNNING | COMPLETED
  created_at TEXT NOT NULL,
  completed_at TEXT NULL
);

CREATE TABLE IF NOT EXISTS scoring_jobs (
  job_id TEXT PRIMARY KEY,
  run_id TEXT NULL,
  logical_sheet_id TEXT NOT NULL,
  candidate_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | COMPLETED
  completed_at TEXT NULL
);

CREATE TABLE IF NOT EXISTS result_revisions (
  revision_number INTEGER PRIMARY KEY,
  revision_id TEXT NOT NULL UNIQUE,
  exam_id TEXT NOT NULL,
  status TEXT NOT NULL, -- STAGED | PUBLISHED
  reason TEXT NOT NULL,
  scheduled_release_at TEXT NULL,
  published_at TEXT NULL,
  published_by TEXT NULL,
  key_versions_json JSONB NOT NULL,
  stats_json JSONB NOT NULL,
  overall_mean DOUBLE PRECISION NOT NULL,
  overall_std_dev DOUBLE PRECISION NOT NULL,
  merit_digest TEXT NOT NULL,
  results_json JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS publication_holds (
  hold_id TEXT PRIMARY KEY,
  attempted_at TEXT NOT NULL,
  reasons_json JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_intents (
  intent_id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL,
  revision_number INTEGER NOT NULL,
  channel TEXT NOT NULL, -- SMS | WHATSAPP
  provider_idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL, -- PENDING | ACCEPTED | FAILED | FALLBACK_WHATSAPP
  provider_ack_id TEXT NULL,
  note TEXT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (candidate_id, revision_number, channel)
);

CREATE TABLE IF NOT EXISTS department_updates (
  seq_id SERIAL PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  department_id TEXT NOT NULL,
  revision_number INTEGER NOT NULL,
  occurred_at TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | DELIVERED | RETRYING
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  delivered_at TEXT NULL
);
