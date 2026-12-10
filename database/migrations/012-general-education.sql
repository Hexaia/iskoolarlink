-- =====================================================================
-- IskoolarLink · Migration 012 · General education for every program
-- Run ONCE after 011 (phpMyAdmin → Import). Safe to run again.
--
-- A course with no program was shared only inside its own department
-- (for example DCIT courses for BSCS and BSIT). General education courses
-- (GNED, NSTP, FITT) are taken by EVERY program, in every department.
-- This adds a flag for them: a course marked general education is offered
-- to all programs. Courses shared inside one department stay as they are.
-- No data is deleted.
-- =====================================================================

USE iskoolarlink;

ALTER TABLE subjects
  ADD COLUMN IF NOT EXISTS is_general_education TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '1 = general education: offered to every program (GNED, NSTP, FITT)'
    AFTER program_id;

-- Courses already saved as GNED / NSTP / FITT with no program become
-- general education for every program.
UPDATE subjects
   SET is_general_education = 1
 WHERE program_id IS NULL
   AND (code LIKE 'GNED %' OR code LIKE 'NSTP %' OR code LIKE 'FITT %');