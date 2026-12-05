-- =====================================================================
-- IskoolarLink · Migration 008 · "Previewed" marker on student documents
-- Run ONCE after 007 (phpMyAdmin → Import). Safe to run again.
--
--   enrollment_documents.first_previewed_at / first_previewed_by
--       set the first time an administrator opens the file's preview.
--       "Verify selected" (bulk) only accepts files that were previewed,
--       so nothing is verified without being looked at.
-- =====================================================================

USE iskoolarlink;

ALTER TABLE enrollment_documents
  ADD COLUMN IF NOT EXISTS first_previewed_at DATETIME NULL
    COMMENT 'First time an administrator opened the preview' AFTER status,
  ADD COLUMN IF NOT EXISTS first_previewed_by INT UNSIGNED NULL AFTER first_previewed_at;

ALTER TABLE enrollment_documents
  DROP FOREIGN KEY IF EXISTS fk_documents_previewed_by;
ALTER TABLE enrollment_documents
  ADD CONSTRAINT fk_documents_previewed_by FOREIGN KEY (first_previewed_by) REFERENCES users (id);