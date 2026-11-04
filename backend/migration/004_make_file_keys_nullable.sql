-- 004_make_file_keys_nullable.sql
-- Allow storage_key and pdf_key to be NULL when an order_file is purged by the retention job.

ALTER TABLE order_files
  ALTER COLUMN storage_key DROP NOT NULL,
  ALTER COLUMN pdf_key DROP NOT NULL;
