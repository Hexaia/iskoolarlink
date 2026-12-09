-- =====================================================================
-- IskoolarLink · Migration 011 · Grades are encoded directly
-- Run ONCE after 010 (phpMyAdmin → Import). Safe to run again.
--
-- The registrar now types the final grade itself (1.00, 1.25 ... 5.00)
-- instead of a percentage. An ordinary grade therefore no longer needs a
-- percentage; it only needs a numerical grade. Grades encoded earlier keep
-- their percentage. No data is changed or deleted.
-- =====================================================================

USE iskoolarlink;

ALTER TABLE grades
  DROP CONSTRAINT IF EXISTS chk_grades_kind;
ALTER TABLE grades
  ADD CONSTRAINT chk_grades_kind CHECK (
       (special_status IS NULL     AND numerical_grade IS NOT NULL)
    OR (special_status IS NOT NULL AND numerical_grade IS NULL));