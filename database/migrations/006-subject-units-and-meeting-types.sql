-- =====================================================================
-- IskoolarLink · Migration 006 · Lecture/laboratory units and meetings
-- Run ONCE after 005 (phpMyAdmin → Import). Safe to run again.
--
--   subjects.lec_units / lab_units   how a subject's units split, for
--       the Registration Form (UNITS · LEC · LAB · HOUR). lec_units NULL
--       means "not split yet": the whole subject counts as lecture.
--   class_schedules.meeting_type     is this meeting the lecture or the
--       laboratory? Existing meetings are filled in from the room type.
--   2 settings: contact hours per lecture unit and per laboratory unit.
-- =====================================================================

USE iskoolarlink;

ALTER TABLE subjects
  ADD COLUMN IF NOT EXISTS lec_units DECIMAL(3,1) NULL COMMENT 'NULL = all units are lecture' AFTER units,
  ADD COLUMN IF NOT EXISTS lab_units DECIMAL(3,1) NOT NULL DEFAULT 0 AFTER lec_units;

ALTER TABLE subjects DROP CONSTRAINT IF EXISTS chk_subjects_lec_lab;
ALTER TABLE subjects
  ADD CONSTRAINT chk_subjects_lec_lab CHECK (
    lab_units >= 0 AND (lec_units IS NULL OR (lec_units >= 0 AND lec_units + lab_units = units))
  );

ALTER TABLE class_schedules
  ADD COLUMN IF NOT EXISTS meeting_type ENUM('lecture','laboratory') NOT NULL DEFAULT 'lecture'
      COMMENT 'Lecture or laboratory meeting of the class' AFTER end_time;

-- Existing meetings: one in a laboratory room is a laboratory meeting.
UPDATE class_schedules cs
  JOIN rooms r ON r.id = cs.room_id
   SET cs.meeting_type = 'laboratory'
 WHERE r.room_type = 'laboratory' AND cs.meeting_type = 'lecture';

INSERT IGNORE INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('lecture_hours_per_unit',    '1', 'integer', 'Contact hours per week for each lecture unit'),
  ('laboratory_hours_per_unit', '3', 'integer', 'Contact hours per week for each laboratory unit');