-- 002_add_purged_at.sql
-- Adds purged_at column to order_files so the retention job can track
-- which files have already been deleted from storage. The column is NULL
-- until the retention sweep deletes the file, at which point it is set to
-- the sweep timestamp. storage_key and pdf_key are also nulled out when
-- purged so subsequent sweeps skip them without hitting storage.

ALTER TABLE order_files
  ADD COLUMN IF NOT EXISTS purged_at timestamptz DEFAULT NULL;
