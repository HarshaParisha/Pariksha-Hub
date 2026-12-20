ALTER TABLE allocation_snapshots
  ADD COLUMN IF NOT EXISTS created_seq BIGSERIAL;
