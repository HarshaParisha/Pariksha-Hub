CREATE TABLE IF NOT EXISTS applications (
  candidate_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  date_of_birth TEXT NOT NULL,
  pref_1 TEXT NOT NULL,
  pref_2 TEXT NOT NULL,
  pref_3 TEXT NOT NULL,
  needs_ground_floor BOOLEAN NOT NULL DEFAULT FALSE,
  needs_scribe BOOLEAN NOT NULL DEFAULT FALSE,
  photo_version INTEGER NOT NULL DEFAULT 0,
  photo_object_key TEXT NOT NULL DEFAULT '',
  photo_sha256 TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'DRAFT',
  eligibility_source TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  submitted_at TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_purposes (
  purpose_ref TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL,
  purpose_type TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  currency TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'UNPAID',
  provider_ref TEXT NULL,
  receipt_no TEXT NULL,
  captured_at TEXT NULL,
  reconcile_note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_ledger (
  id TEXT PRIMARY KEY,
  purpose_ref TEXT NOT NULL,
  candidate_id TEXT NOT NULL,
  entry_type TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  provider_ref TEXT NOT NULL,
  callback_event_id TEXT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  correlation_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_capture_per_purpose ON payment_ledger (purpose_ref) WHERE entry_type = 'CAPTURE';

CREATE TABLE IF NOT EXISTS payment_evidence (
  id TEXT PRIMARY KEY,
  purpose_ref TEXT NOT NULL,
  source TEXT NOT NULL,
  observed_status TEXT NOT NULL,
  provider_ref TEXT NULL,
  raw_json JSONB NOT NULL,
  recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fee_waivers (
  waiver_id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL UNIQUE,
  exam_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS objections (
  objection_id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL,
  exam_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  paper_id TEXT NOT NULL,
  question_number INTEGER NOT NULL,
  provisional_key_version INTEGER NOT NULL,
  suggested_answer TEXT NOT NULL,
  rationale TEXT NOT NULL,
  closing_at TEXT NOT NULL,
  payment_purpose_ref TEXT NOT NULL,
  adjudication_status TEXT NOT NULL DEFAULT 'SUBMITTED',
  adjudicator_reason TEXT NULL,
  adjudicated_by TEXT NULL,
  adjudicated_at TEXT NULL,
  refund_status TEXT NOT NULL DEFAULT 'NONE',
  refund_idempotency_key TEXT NULL UNIQUE,
  refund_provider_ref TEXT NULL,
  created_at TEXT NOT NULL
);
