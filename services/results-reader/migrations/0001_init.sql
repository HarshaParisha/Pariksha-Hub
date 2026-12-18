CREATE TABLE IF NOT EXISTS publication_pointer (
  exam_id TEXT PRIMARY KEY,
  current_revision_number INTEGER NOT NULL,
  revision_id TEXT NOT NULL,
  published_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  merit_digest TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS published_revisions (
  revision_number INTEGER PRIMARY KEY,
  revision_id TEXT NOT NULL UNIQUE,
  exam_id TEXT NOT NULL,
  published_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  key_versions_json JSONB NOT NULL,
  statistics_json JSONB NOT NULL,
  overall_mean DOUBLE PRECISION NOT NULL,
  overall_std_dev DOUBLE PRECISION NOT NULL,
  merit_digest TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS candidate_results (
  revision_number INTEGER NOT NULL,
  candidate_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  raw_units INTEGER NOT NULL,
  raw_marks DOUBLE PRECISION NOT NULL,
  wrong_count INTEGER NOT NULL,
  normalised_marks DOUBLE PRECISION NOT NULL,
  rank INTEGER NOT NULL,
  prior_raw_units INTEGER NULL,
  prior_normalised_marks DOUBLE PRECISION NULL,
  explanation TEXT NOT NULL,
  affected_questions_json JSONB NOT NULL,
  selected_post_id TEXT NULL,
  selected_department_id TEXT NULL,
  selection_token TEXT NULL,
  PRIMARY KEY (revision_number, candidate_id)
);

CREATE INDEX IF NOT EXISTS idx_selection_token ON candidate_results (selection_token);
