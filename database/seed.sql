-- =====================================================================
-- IskoolarLink – Student Information and Enrollment System
-- File:     database/seed.sql
-- Purpose:  Inserts the starting reference data. Run AFTER schema.sql.
-- Contains: departments, programs, academic terms, document
--           requirements, system settings, the CvSU grade transmutation
--           table, special grade statuses and number counters.
-- Contains NO personal information and NO user accounts. The first
--           administrator account is created in Phase 3 with a script
--           that hashes the password with bcrypt.
-- =====================================================================

USE iskoolarlink;
SET NAMES utf8mb4;
SET time_zone = '+08:00';

START TRANSACTION;

-- ---------------------------------------------------------------------
-- Departments (from the design: A04 Departments and programs)
-- ---------------------------------------------------------------------
INSERT INTO departments (id, code, name) VALUES
  (1, 'DIT', 'Department of Information Technology'),
  (2, 'DAS', 'Department of Arts and Sciences'),
  (3, 'DOM', 'Department of Management'),
  (4, 'TED', 'Teacher Education Department');

-- ---------------------------------------------------------------------
-- Programs: 8 programs exactly as listed in the design
-- ---------------------------------------------------------------------
INSERT INTO programs (department_id, code, name) VALUES
  (1, 'BSCS',  'Bachelor of Science in Computer Science'),
  (1, 'BSIT',  'Bachelor of Science in Information Technology'),
  (2, 'BSP',   'Bachelor of Science in Psychology'),
  (3, 'BSTM',  'Bachelor of Science in Tourism Management'),
  (3, 'BSBA',  'Bachelor of Science in Business Administration'),
  (3, 'BSHM',  'Bachelor of Science in Hospitality Management'),
  (4, 'BSED',  'Bachelor of Secondary Education'),
  (4, 'BECED', 'Bachelor of Early Childhood Education');

-- ---------------------------------------------------------------------
-- Academic terms. AY 2026-2027 First semester is the current term and
-- its enrollment window matches the Institution settings screen (A10).
-- The admin can change all of this from Settings later.
-- ---------------------------------------------------------------------
INSERT INTO academic_terms
  (academic_year, semester, enrollment_opens, enrollment_closes, enrollment_status, is_current)
VALUES
  ('2026-2027', 'first',  '2026-11-10', '2026-11-30', 'open',   1),
  ('2026-2027', 'second', NULL,         NULL,         'closed', 0);

-- ---------------------------------------------------------------------
-- Document requirements (from E04 Upload requirements and S04)
-- ---------------------------------------------------------------------
INSERT INTO document_requirements (code, name, description, requirement_rule, sort_order) VALUES
  ('BIRTH_CERT', 'Birth Certificate',
     'Clear, complete copy of the birth certificate.', 'required', 1),
  ('FORM_138',   'Form 138 / Senior High School Report Card',
     'Complete, readable copy including all pages.', 'required', 2),
  ('GOOD_MORAL', 'Certificate of Good Moral Character',
     'Issued by the previous school.', 'required', 3),
  ('TOR',        'Transcript of Records',
     'Required for transferees only.', 'transferee', 4),
  ('OTHER',      'Other Required Documents',
     'Only when requested by the registrar.', 'on_request', 5);

-- ---------------------------------------------------------------------
-- System settings. Values marked CHANGE ME are placeholders: update them
-- from the Settings page (or phpMyAdmin) once you know the real values.
-- ---------------------------------------------------------------------
INSERT INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('campus_university_name',          'Cavite State University',           'string',  'University name shown in headers and on the registration form'),
  ('campus_name',                     'Silang Campus',                     'string',  'Campus name shown under the university name'),
  ('registrar_office_name',           'Office of the Registrar',           'string',  'Office name on official documents'),
    ('registrar_email',                 'anitamargeliab@gmail.com',          'email',   'Contact the registrar address'),
  ('registrar_office_hours',          'Monday–Friday, 8:00 AM–5:00 PM',    'string',  'Shown on Academic information and My grades'),
  ('default_section_capacity',        '40',    
  ('irregular_max_units',             '',                                  'string',  'Most units an irregular student may choose in one term (blank = no limit)'),                            'integer', 'Pre-filled capacity when creating a section'),
  ('invitation_expiry_hours',         '72',                                'integer', 'How long an invitation link stays valid'),
  ('password_reset_expiry_minutes',   '30',                                'integer', 'How long a password reset link stays valid'),
  ('max_upload_size_mb',              '10',                                'integer', 'Maximum size of one uploaded requirement'),
  ('profile_photo_max_size_mb',       '2',                                 'integer', 'Maximum size of a profile photo'),
  ('session_idle_timeout_minutes',    '30',                                'integer', 'Sign out after this many idle minutes (without Remember me)'),
  ('remember_me_days',                '30',                                'integer', 'Session length when Remember me is ticked'),
  ('login_max_failed_attempts',       '5',                                 'integer', 'Failed sign-ins before a temporary lock'),
  ('login_lock_minutes',              '15',                                'integer', 'Length of the temporary sign-in lock'),
  ('gwa_display_decimals',            '2',                                 'integer', 'Decimal places shown for the GWA'),
  ('notify_admins_new_application',   'true',                              'boolean', 'Email administrators when a new application is submitted'),
  ('notify_students_status_change',   'true',                              'boolean', 'Notify students when their application status changes'),
  ('confirm_before_archive_reject',   'true',                              'boolean', 'Require confirmation before archiving or rejecting records'),
  ('two_factor_code_ttl_minutes',        '5',  'integer', 'How long an emailed sign-in code stays valid'),
  ('two_factor_max_attempts',            '5',  'integer', 'Wrong tries before a sign-in code is cancelled'),
  ('two_factor_resend_cooldown_seconds', '60', 'integer', 'Wait before another sign-in code can be sent'),
  ('two_factor_max_codes_per_window',    '5',  'integer', 'Most sign-in codes sent to one account per 15 minutes'),
  ('two_factor_pending_minutes',         '10', 'integer', 'Time allowed to finish the second step after the password'),
  ('two_factor_recovery_code_count',     '10', 'integer', 'Recovery codes in one set'),
  ('privacy_contact', '', 'string', 'Data Protection Officer contact shown to users (supplied by the school)');-- ---------------------------------------------------------------------
-- Grade transmutation table (CvSU Standard Transmutation Table for All
-- Courses, as supplied). Conversion rule used by the backend:
--   a percentage gets the grade of the band with the HIGHEST
--   min_percentage that is less than or equal to it.
-- ---------------------------------------------------------------------
INSERT INTO grade_scales (id, name, description, is_active, effective_from) VALUES
  (1, 'CvSU Standard Transmutation Table for All Courses',
      'Initial grading configuration supplied for IskoolarLink', 1, '2026-08-01');

INSERT INTO grade_transmutation_ranges
  (scale_id, min_percentage, max_percentage, numerical_grade, sort_order)
VALUES
  (1, 96.70, 100.00, 1.00,  1),
  (1, 93.40,  96.60, 1.25,  2),
  (1, 90.10,  93.30, 1.50,  3),
  (1, 86.70,  90.00, 1.75,  4),
  (1, 83.40,  86.60, 2.00,  5),
  (1, 80.10,  83.30, 2.25,  6),
  (1, 76.70,  80.00, 2.50,  7),
  (1, 73.40,  76.60, 2.75,  8),
  (1, 70.00,  73.30, 3.00,  9),
  (1, 50.00,  69.90, 4.00, 10),
  (1,  0.00,  49.99, 5.00, 11);

-- Special statuses: stored separately, never converted to a number and
-- never counted in the GWA. Descriptions follow the supplied reference.
INSERT INTO grade_special_statuses (code, label, description, counts_in_gwa) VALUES
  ('INC', 'Incomplete',
     'Passed the course but lacks some requirements.', 0),
  ('DRP', 'Dropped',
     'A student may be dropped if unexcused absences reach at least 20% of the total class hours per semester.', 0);

-- ---------------------------------------------------------------------
-- Number counters for 2026. The first application will be ENR-2026-0001
-- and the first student number 2026-00001.
-- ---------------------------------------------------------------------
INSERT INTO id_counters (counter_name, counter_year, last_value) VALUES
  ('application_ref', 2026, 0),
  ('student_number',  2026, 0);

COMMIT;
-- ---------------------------------------------------------------------
-- Student self-registration settings (migrations 004 and 005).
-- ---------------------------------------------------------------------
INSERT INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('registration_open',                    'true', 'boolean', 'Students can create their own accounts from the sign-in page'),
  ('registration_code_ttl_minutes',        '10',   'integer', 'How long the sign-up email code stays valid'),
  ('registration_code_max_attempts',       '5',    'integer', 'Wrong tries before a sign-up code is cancelled'),
  ('registration_resend_cooldown_seconds', '60',   'integer', 'Wait before another sign-up code can be sent'),
  ('registration_max_codes_per_hour',      '5',    'integer', 'Most sign-up codes sent for one request per hour'),
  ('registration_unverified_expiry_hours', '24',   'integer', 'Sign-ups whose email is not verified are removed after this'),
  ('registration_retention_days',          '30',   'integer', 'Days after a decision before uploaded proof is deleted'),
  ('registration_proof_link_days',         '7',    'integer', 'Days the proof upload link sent to a student stays valid');

-- End of seed.sql-- ---------------------------------------------------------------------
-- Contact hours per unit, for the Registration Form (migration 006).
-- ---------------------------------------------------------------------
INSERT INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('lecture_hours_per_unit',    '1', 'integer', 'Contact hours per week for each lecture unit'),
  ('laboratory_hours_per_unit', '3', 'integer', 'Contact hours per week for each laboratory unit');
