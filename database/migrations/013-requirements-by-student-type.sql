-- =====================================================================
-- IskoolarLink · Migration 013 · Enrollment requirements by student type
-- Run ONCE after 012 (phpMyAdmin → Import). Safe to run again.
--
-- Follows the CvSU Silang Registrar's enrollment procedure:
--   New students (incoming freshmen): Form 138 / SHS Report Card,
--     Good Moral, Notice of Admission, Medical Clearance,
--     Student Information Sheet
--   Transferees: Transcript of Records, Certificate of Transfer /
--     Honorable Dismissal, Good Moral, NBI or Police Clearance,
--     Notice of Admission, Medical Clearance, Student Information Sheet
--   Continuing students: nothing, unless the registrar asks ("Other")
-- The Birth Certificate is no longer asked for (it is not on the list).
-- Nothing is deleted: files already uploaded stay in the records.
-- =====================================================================

USE iskoolarlink;

-- New rules: 'new_students' = new students AND transferees,
--            'freshman'     = new students only.
ALTER TABLE document_requirements
  MODIFY requirement_rule ENUM('required','new_students','freshman','transferee','on_request') NOT NULL;

-- Not on the Registrar's list any more (kept, only hidden).
UPDATE document_requirements SET is_active = 0 WHERE code = 'BIRTH_CERT';

UPDATE document_requirements
   SET requirement_rule = 'freshman', sort_order = 1
 WHERE code = 'FORM_138';
UPDATE document_requirements
   SET requirement_rule = 'new_students', sort_order = 2
 WHERE code = 'GOOD_MORAL';
UPDATE document_requirements
   SET description = 'Required for transferees (for evaluation).', sort_order = 6
 WHERE code = 'TOR';
UPDATE document_requirements SET sort_order = 9 WHERE code = 'OTHER';

-- New requirements (skipped if they already exist).
INSERT IGNORE INTO document_requirements (code, name, description, requirement_rule, sort_order) VALUES
  ('NOA',           'Notice of Admission (NOA)',
     'Copy of your Notice of Admission.', 'new_students', 3),
  ('MEDICAL',       'Medical Clearance',
     'From the Campus Health Services Unit.', 'new_students', 4),
  ('INFO_SHEET',    'Student Information Sheet',
     'Your accomplished Student Information Sheet.', 'new_students', 5),
  ('HON_DISMISSAL', 'Certificate of Transfer / Honorable Dismissal',
     'From your previous school.', 'transferee', 7),
  ('NBI_POLICE',    'NBI Clearance or Police Clearance',
     'Required for transferees.', 'transferee', 8);