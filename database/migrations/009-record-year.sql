-- =====================================================================
-- IskoolarLink · Migration 009 · Year level and school year admitted
-- on official student records
-- Run ONCE after 008 (phpMyAdmin → Import). Safe to run again.
--
--   official_student_records.year_level            1 to 6, optional
--   official_student_records.school_year_admitted  e.g. 2023-2024, optional
--
-- When a sign-up is approved, the new student's year level is copied
-- from the official record (freshmen start at year 1).
-- =====================================================================

USE iskoolarlink;

ALTER TABLE official_student_records
  ADD COLUMN IF NOT EXISTS year_level TINYINT UNSIGNED NULL
    COMMENT '1 to 6' AFTER program_id,
  ADD COLUMN IF NOT EXISTS school_year_admitted VARCHAR(9) NULL
    COMMENT 'Format 2023-2024' AFTER year_level;

ALTER TABLE official_student_records
  DROP CONSTRAINT IF EXISTS chk_official_year_level;
ALTER TABLE official_student_records
  ADD CONSTRAINT chk_official_year_level CHECK (year_level IS NULL OR year_level BETWEEN 1 AND 6);