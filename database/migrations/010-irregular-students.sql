-- =====================================================================
-- IskoolarLink · Migration 010 · Irregular students choose their classes
-- Run ONCE after 009 (phpMyAdmin → Import). Safe to run again.
--
--   students.is_irregular              set by the registrar (student profile)
--   application_class_choices          the classes an irregular student
--                                      chose in their enrollment application
--   student_enrollments.is_irregular   an irregular enrollment has no section:
--                                      it is "enrolled" in the chosen classes
--   system_settings irregular_max_units  most units per term (blank = no limit)
-- =====================================================================

USE iskoolarlink;

ALTER TABLE students
  ADD COLUMN IF NOT EXISTS is_irregular TINYINT(1) NOT NULL DEFAULT 0
    COMMENT 'Set by the registrar: chooses own classes' AFTER student_type;

ALTER TABLE student_enrollments
  ADD COLUMN IF NOT EXISTS is_irregular TINYINT(1) NOT NULL DEFAULT 0
    COMMENT 'Enrolled in chosen classes, no section' AFTER section_id;

-- "Enrolled" needs a section, except for an irregular enrollment.
ALTER TABLE student_enrollments
  DROP CONSTRAINT IF EXISTS chk_enrollments_enrolled_has_section;
ALTER TABLE student_enrollments
  ADD CONSTRAINT chk_enrollments_enrolled_has_section
    CHECK (status <> 'enrolled' OR section_id IS NOT NULL OR is_irregular = 1);

CREATE TABLE IF NOT EXISTS application_class_choices (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  application_id  INT UNSIGNED NOT NULL,
  class_id        INT UNSIGNED NOT NULL,
  chosen_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_choices_application_class (application_id, class_id),
  KEY idx_choices_class (class_id),
  CONSTRAINT fk_choices_application FOREIGN KEY (application_id) REFERENCES enrollment_applications (id) ON DELETE CASCADE,
  CONSTRAINT fk_choices_class       FOREIGN KEY (class_id)       REFERENCES classes (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('irregular_max_units', '', 'string', 'Most units an irregular student may choose in one term (blank = no limit)');