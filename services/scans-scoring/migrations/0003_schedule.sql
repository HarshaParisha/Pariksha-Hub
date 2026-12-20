CREATE TABLE IF NOT EXISTS publication_schedule (
  exam_id TEXT PRIMARY KEY,
  scheduled_release_at TEXT NULL,
  label TEXT NOT NULL DEFAULT '',
  is_demo_seed BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE result_revisions ADD COLUMN IF NOT EXISTS is_demo_seed BOOLEAN NOT NULL DEFAULT FALSE;
