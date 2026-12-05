-- =====================================================================
-- IskoolarLink · Migration 007 · Optional instructor name per class
-- Run ONCE after 006 (phpMyAdmin → Import). Safe to run again.
--
--   classes.instructor_name   who teaches this subject in this section,
--       typed by the administrator. Optional (NULL = not set yet). It is
--       only a name shown on the schedule and the Registration Form:
--       instructors do not get accounts (the system has two roles).
-- =====================================================================

USE iskoolarlink;

ALTER TABLE classes
  ADD COLUMN IF NOT EXISTS instructor_name VARCHAR(120) NULL
    COMMENT 'Optional; shown on the schedule and Registration Form' AFTER subject_id;