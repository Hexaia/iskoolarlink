-- =====================================================================
-- IskoolarLink – Student Information and Enrollment System
-- File:     database/schema.sql
-- Purpose:  Creates the `iskoolarlink` database and all of its tables.
-- Target:   MariaDB 10.4+ (XAMPP for Windows), InnoDB, utf8mb4
--
-- WARNING:  Running this file DROPS and re-creates every IskoolarLink
--           table. Any data inside them is deleted. Only re-run it while
--           you are still in development.
--
-- Run order: 1) schema.sql   2) seed.sql
-- =====================================================================

CREATE DATABASE IF NOT EXISTS iskoolarlink
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE iskoolarlink;

SET NAMES utf8mb4;
SET time_zone = '+08:00';

-- ---------------------------------------------------------------------
-- Drop old tables (children first). Foreign-key checks are switched off
-- only for this cleanup block so the drops can run in any order.
-- ---------------------------------------------------------------------
SET FOREIGN_KEY_CHECKS = 0;
DROP TRIGGER IF EXISTS trg_grades_protect_released;
DROP TRIGGER IF EXISTS trg_legal_documents_no_update;
DROP TRIGGER IF EXISTS trg_legal_documents_no_delete;
DROP TRIGGER IF EXISTS trg_acceptances_no_update;
DROP TRIGGER IF EXISTS trg_acceptances_no_delete;

DROP TABLE IF EXISTS
  sessions, id_counters, audit_logs, system_settings, update_requests,
  notifications, grade_change_log, grades, grade_releases,
  grade_special_statuses, grade_transmutation_ranges, grade_scales,
  application_class_choices, enrollment_subjects, student_enrollments, class_schedules, classes,
  sections, subjects, room_unavailability, rooms, document_reviews,
  enrollment_documents, document_requirements, application_status_history,
  enrollment_application_details, enrollment_applications,
  registration_documents, registration_requests, admission_records, official_student_records,
  agreement_acceptances, legal_documents,
  two_factor_recovery_codes, two_factor_codes,
  password_reset_tokens, invitations, students, academic_terms, programs,
  departments, users;
SET FOREIGN_KEY_CHECKS = 1;


-- =====================================================================
-- 1. ACCOUNTS
-- =====================================================================

-- Every login account. Exactly two roles exist: admin and student.
-- An invited applicant has a row here with status 'invited' and no
-- password yet; the password is set when the invitation is accepted.
CREATE TABLE users (
  id                       INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  role                     ENUM('admin','student') NOT NULL,
  email                    VARCHAR(191)     NOT NULL,
  password_hash            VARCHAR(255)     NULL,
  status                   ENUM('invited','active','deactivated') NOT NULL DEFAULT 'invited',
  display_name             VARCHAR(150)     NOT NULL,
  position_title           VARCHAR(100)     NULL COMMENT 'Shown in the admin header, e.g. Registrar',
  notify_status_updates    TINYINT(1)       NOT NULL DEFAULT 1,
  notify_document_updates  TINYINT(1)       NOT NULL DEFAULT 1,
  failed_login_count       TINYINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until             DATETIME         NULL,
  last_login_at            DATETIME         NULL,
  password_changed_at      DATETIME         NULL,
  created_by               INT UNSIGNED     NULL,
  created_at               DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at               DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  KEY idx_users_role_status (role, status),
  CONSTRAINT fk_users_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_users_active_has_password
    CHECK (status <> 'active' OR password_hash IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- =====================================================================
-- 2. ACADEMIC STRUCTURE
-- =====================================================================

CREATE TABLE departments (
  id          SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(10)       NOT NULL COMMENT 'DIT, DAS, DOM, TED',
  name        VARCHAR(150)      NOT NULL,
  is_active   TINYINT(1)        NOT NULL DEFAULT 1,
  created_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_departments_code (code),
  UNIQUE KEY uq_departments_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Each program belongs to exactly one department.
CREATE TABLE programs (
  id             SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  department_id  SMALLINT UNSIGNED NOT NULL,
  code           VARCHAR(20)       NOT NULL COMMENT 'BSIT, BSCS, ...',
  name           VARCHAR(150)      NOT NULL,
  is_active      TINYINT(1)        NOT NULL DEFAULT 1 COMMENT 'Inactive programs are hidden from the enrollment form',
  created_at     DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_programs_code (code),
  UNIQUE KEY uq_programs_name (name),
  KEY idx_programs_department (department_id, is_active),
  CONSTRAINT fk_programs_department FOREIGN KEY (department_id) REFERENCES departments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per academic year + semester. Exactly one term can be current
-- (enforced by the unique index on the generated column current_flag).
CREATE TABLE academic_terms (
  id                  SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  academic_year       CHAR(9)           NOT NULL COMMENT 'Format 2026-2027',
  semester            ENUM('first','second','midyear') NOT NULL,
  enrollment_opens    DATE              NULL,
  enrollment_closes   DATE              NULL,
  enrollment_status   ENUM('open','closed') NOT NULL DEFAULT 'closed',
  is_current          TINYINT(1)        NOT NULL DEFAULT 0,
  current_flag        TINYINT(1) AS (IF(is_current = 1, 1, NULL)) STORED,
  created_at          DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_terms_year_sem (academic_year, semester),
  UNIQUE KEY uq_terms_single_current (current_flag),
  CONSTRAINT chk_terms_year_format CHECK (academic_year LIKE '____-____'
                                         AND CAST(SUBSTRING(academic_year, 6, 4) AS UNSIGNED)
                                           = CAST(SUBSTRING(academic_year, 1, 4) AS UNSIGNED) + 1),
  CONSTRAINT chk_terms_dates CHECK (
    enrollment_opens IS NULL OR enrollment_closes IS NULL OR enrollment_closes >= enrollment_opens)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- =====================================================================
-- 3. STUDENTS, APPLICANTS AND INVITATIONS
-- =====================================================================

-- One row per person who is (or is becoming) a student.
--   classification = 'applicant' : invited, has not yet had an
--                                  application approved
--   classification = 'student'   : at least one application approved
-- Department and program stay empty until the applicant picks them in
-- step 2 of the enrollment application (they are copied here on approval).
CREATE TABLE students (
  id                              INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  user_id                         INT UNSIGNED      NOT NULL,
  student_number                  VARCHAR(20)       NULL COMMENT 'Format 2026-00142',
  classification                  ENUM('applicant','student') NOT NULL DEFAULT 'applicant',
  first_name                      VARCHAR(80)       NOT NULL,
  middle_name                     VARCHAR(80)       NULL,
  last_name                       VARCHAR(80)       NOT NULL,
  birth_date                      DATE              NULL,
  gender                          ENUM('Female','Male','Prefer not to say') NULL,
  contact_number                  VARCHAR(30)       NULL,
  home_address                    VARCHAR(255)      NULL,
  emergency_contact_name          VARCHAR(150)      NULL,
  emergency_contact_relationship  VARCHAR(50)       NULL,
  emergency_contact_number        VARCHAR(30)       NULL,
  photo_path                      VARCHAR(255)      NULL,
  department_id                   SMALLINT UNSIGNED NULL,
  program_id                      SMALLINT UNSIGNED NULL,
  year_level                      TINYINT UNSIGNED  NULL,
  student_type                    ENUM('new','continuing','transferee') NULL,
  is_irregular                    TINYINT(1)        NOT NULL DEFAULT 0 COMMENT 'Set by the registrar: chooses own classes',
  is_archived                     TINYINT(1)        NOT NULL DEFAULT 0,
  archived_at                     DATETIME          NULL,
  archived_by                     INT UNSIGNED      NULL,
  created_at                      DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                      DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_students_user (user_id),
  UNIQUE KEY uq_students_number (student_number),
  KEY idx_students_name (last_name, first_name),
  KEY idx_students_academic (department_id, program_id, year_level),
  KEY idx_students_class_archive (classification, is_archived),
  CONSTRAINT fk_students_user       FOREIGN KEY (user_id)       REFERENCES users (id),
  CONSTRAINT fk_students_department FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_students_program    FOREIGN KEY (program_id)    REFERENCES programs (id),
  CONSTRAINT fk_students_archived_by FOREIGN KEY (archived_by)  REFERENCES users (id),
  CONSTRAINT chk_students_year_level CHECK (year_level IS NULL OR year_level BETWEEN 1 AND 6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Invitation links. Only a SHA-256 hash of the token is stored, never
-- the token itself. Resending creates a new row; the old pending row is
-- marked 'revoked' in the same transaction, so only one link works.
CREATE TABLE invitations (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id       INT UNSIGNED NOT NULL,
  token_hash    CHAR(64)     NOT NULL,
  status        ENUM('pending','accepted','revoked','expired') NOT NULL DEFAULT 'pending',
  expires_at    DATETIME     NOT NULL,
  sent_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  accepted_at   DATETIME     NULL,
  revoked_at    DATETIME     NULL,
  revoked_by    INT UNSIGNED NULL,
  created_by    INT UNSIGNED NOT NULL,
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_invitations_token (token_hash),
  KEY idx_invitations_user_status (user_id, status),
  CONSTRAINT fk_invitations_user       FOREIGN KEY (user_id)    REFERENCES users (id),
  CONSTRAINT fk_invitations_revoked_by FOREIGN KEY (revoked_by) REFERENCES users (id),
  CONSTRAINT fk_invitations_created_by FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Forgot-password links (hashed, single use, short expiry).
CREATE TABLE password_reset_tokens (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED NOT NULL,
  token_hash  CHAR(64)     NOT NULL,
  expires_at  DATETIME     NOT NULL,
  used_at     DATETIME     NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_reset_token (token_hash),
  KEY idx_reset_user (user_id),
  CONSTRAINT fk_reset_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;



-- One emailed sign-in code (2FA). Only a hash of the code is stored.
-- A code is finished when it is used (used_at) or cancelled (cancelled_at).
CREATE TABLE two_factor_codes (
  id            INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  user_id       INT UNSIGNED     NOT NULL,
  code_hash     CHAR(64)         NOT NULL COMMENT 'HMAC-SHA256 of the 6-digit code',
  expires_at    DATETIME         NOT NULL,
  attempts      TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Wrong tries on this code',
  used_at       DATETIME         NULL,
  cancelled_at  DATETIME         NULL,
  ip_address    VARCHAR(45)      NULL,
  created_at    DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_2fa_codes_user_created (user_id, created_at),
  CONSTRAINT fk_2fa_codes_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One-time recovery codes, for when the user can't get the emailed code.
CREATE TABLE two_factor_recovery_codes (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED NOT NULL,
  code_hash   CHAR(64)     NOT NULL COMMENT 'HMAC-SHA256 of the recovery code',
  used_at     DATETIME     NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_2fa_recovery_user (user_id),
  CONSTRAINT fk_2fa_recovery_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every published version of the User Agreement and Data Privacy Notice,
-- for each role. A published version is never edited: a change is a new version.
CREATE TABLE legal_documents (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  doc_type       ENUM('privacy_notice','user_agreement','combined') NOT NULL COMMENT 'combined = User Agreement and Data Privacy Notice',
  audience       ENUM('student','admin') NOT NULL,
  version_label  VARCHAR(40)  NOT NULL COMMENT 'e.g. 2026-1',
  title          VARCHAR(150) NOT NULL,
  body           MEDIUMTEXT   NOT NULL COMMENT 'Plain text as supplied by the school',
  effective_date DATE         NOT NULL,
  approval_note  VARCHAR(300) NOT NULL COMMENT 'Who approved it, e.g. CvSU DPO memo no. ...',
  content_hash   CHAR(64)     NOT NULL COMMENT 'SHA-256 of title + body',
  published_by   INT UNSIGNED NOT NULL,
  published_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_legal_version (doc_type, audience, version_label),
  KEY idx_legal_current (doc_type, audience, published_at),
  CONSTRAINT fk_legal_published_by FOREIGN KEY (published_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who acknowledged which exact version, when, and from where.
CREATE TABLE agreement_acceptances (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id      INT UNSIGNED NOT NULL,
  document_id  INT UNSIGNED NOT NULL,
  content_hash CHAR(64)     NOT NULL COMMENT 'Hash of the text the person saw',
  accepted_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ip_address   VARCHAR(45)  NULL,
  user_agent   VARCHAR(255) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_acceptance (user_id, document_id),
  KEY idx_acceptance_document (document_id),
  CONSTRAINT fk_acceptance_user     FOREIGN KEY (user_id)     REFERENCES users (id),
  CONSTRAINT fk_acceptance_document FOREIGN KEY (document_id) REFERENCES legal_documents (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CONSTRAINT fk_2fa_recovery_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- =====================================================================
-- 4. ENROLLMENT APPLICATIONS
-- =====================================================================

-- One application per student per term. reference_no (ENR-2026-0142)
-- is assigned when the draft is submitted, so drafts have NULL.
CREATE TABLE enrollment_applications (
  id                 INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  reference_no       VARCHAR(20)       NULL,
  student_id         INT UNSIGNED      NOT NULL,
  term_id            SMALLINT UNSIGNED NOT NULL,
  status             ENUM('draft','pending','under_review','for_compliance','approved','rejected')
                     NOT NULL DEFAULT 'draft',
  current_step       TINYINT UNSIGNED  NOT NULL DEFAULT 1 COMMENT 'Last step reached in the 5-step form',
  assigned_admin_id  INT UNSIGNED      NULL COMMENT 'Reviewer, set when review starts',
  submitted_at       DATETIME          NULL,
  decided_by         INT UNSIGNED      NULL,
  decided_at         DATETIME          NULL,
  decision_reason    TEXT              NULL COMMENT 'Required when rejected',
  compliance_notes   TEXT              NULL COMMENT 'Latest correction instructions',
  created_at         DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_applications_reference (reference_no),
  UNIQUE KEY uq_applications_student_term (student_id, term_id),
  KEY idx_applications_term_status (term_id, status),
  KEY idx_applications_submitted (submitted_at),
  CONSTRAINT fk_applications_student  FOREIGN KEY (student_id)        REFERENCES students (id),
  CONSTRAINT fk_applications_term     FOREIGN KEY (term_id)           REFERENCES academic_terms (id),
  CONSTRAINT fk_applications_reviewer FOREIGN KEY (assigned_admin_id) REFERENCES users (id),
  CONSTRAINT fk_applications_decider  FOREIGN KEY (decided_by)        REFERENCES users (id),
  CONSTRAINT chk_applications_step CHECK (current_step BETWEEN 1 AND 5),
  CONSTRAINT chk_applications_submitted CHECK (
    status = 'draft' OR (reference_no IS NOT NULL AND submitted_at IS NOT NULL)),
  CONSTRAINT chk_applications_rejected_reason CHECK (
    status <> 'rejected' OR (decision_reason IS NOT NULL AND decision_reason <> ''))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A snapshot of exactly what the applicant entered. Keeping it separate
-- from `students` means the application history stays accurate even if
-- the profile is edited later.
CREATE TABLE enrollment_application_details (
  application_id                  INT UNSIGNED      NOT NULL,
  first_name                      VARCHAR(80)       NULL,
  middle_name                     VARCHAR(80)       NULL,
  last_name                       VARCHAR(80)       NULL,
  birth_date                      DATE              NULL,
  gender                          ENUM('Female','Male','Prefer not to say') NULL,
  contact_number                  VARCHAR(30)       NULL,
  email                           VARCHAR(191)      NULL,
  home_address                    VARCHAR(255)      NULL,
  emergency_contact_name          VARCHAR(150)      NULL,
  emergency_contact_relationship  VARCHAR(50)       NULL,
  emergency_contact_number        VARCHAR(30)       NULL,
  department_id                   SMALLINT UNSIGNED NULL,
  program_id                      SMALLINT UNSIGNED NULL,
  year_level                      TINYINT UNSIGNED  NULL,
  student_type                    ENUM('new','continuing','transferee') NULL,
  confirmed_accurate              TINYINT(1)        NOT NULL DEFAULT 0 COMMENT 'Review-step confirmation box',
  updated_at                      DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (application_id),
  CONSTRAINT fk_appdetails_application FOREIGN KEY (application_id) REFERENCES enrollment_applications (id) ON DELETE CASCADE,
  CONSTRAINT fk_appdetails_department  FOREIGN KEY (department_id)  REFERENCES departments (id),
  CONSTRAINT fk_appdetails_program     FOREIGN KEY (program_id)     REFERENCES programs (id),
  CONSTRAINT chk_appdetails_year CHECK (year_level IS NULL OR year_level BETWEEN 1 AND 6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every status change. Feeds the application timelines (S03, A12, A15).
CREATE TABLE application_status_history (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  application_id  INT UNSIGNED NOT NULL,
  from_status     ENUM('draft','pending','under_review','for_compliance','approved','rejected') NULL,
  to_status       ENUM('draft','pending','under_review','for_compliance','approved','rejected') NOT NULL,
  remarks         TEXT         NULL,
  changed_by      INT UNSIGNED NOT NULL,
  changed_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_apphistory_application (application_id, changed_at),
  CONSTRAINT fk_apphistory_application FOREIGN KEY (application_id) REFERENCES enrollment_applications (id),
  CONSTRAINT fk_apphistory_user        FOREIGN KEY (changed_by)     REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- =====================================================================
-- 5. DOCUMENTS AND VERIFICATION
-- =====================================================================

-- The list of requirements shown in step 4 and on My documents.
--   required   : every applicant
--   transferee : only when student_type = 'transferee'
--   on_request : only when the registrar asks for it
CREATE TABLE document_requirements (
  id                SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code              VARCHAR(30)       NOT NULL,
  name              VARCHAR(150)      NOT NULL,
  description       VARCHAR(255)      NULL,
  requirement_rule  ENUM('required','transferee','on_request') NOT NULL,
  sort_order        TINYINT UNSIGNED  NOT NULL DEFAULT 0,
  is_active         TINYINT(1)        NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_docreq_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Uploaded files. Replacing a file keeps the old row (is_current = 0)
-- so the upload history is preserved. The generated column current_flag
-- guarantees only ONE current file per application + requirement.
CREATE TABLE enrollment_documents (
  id              INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  application_id  INT UNSIGNED      NOT NULL,
  student_id      INT UNSIGNED      NOT NULL,
  requirement_id  SMALLINT UNSIGNED NOT NULL,
  original_name   VARCHAR(255)      NOT NULL,
  stored_name     VARCHAR(100)      NOT NULL COMMENT 'Random name inside storage/uploads',
  mime_type       VARCHAR(100)      NOT NULL,
  size_bytes      INT UNSIGNED      NOT NULL,
  status          ENUM('pending_verification','verified','needs_resubmission')
                  NOT NULL DEFAULT 'pending_verification',
                  first_previewed_at DATETIME       NULL COMMENT 'First time an administrator opened the preview',
                  first_previewed_by INT UNSIGNED   NULL,
  is_current      TINYINT(1)        NOT NULL DEFAULT 1,
  current_flag    TINYINT(1) AS (IF(is_current = 1, 1, NULL)) STORED,
  uploaded_by     INT UNSIGNED      NOT NULL,
  uploaded_at     DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_documents_stored_name (stored_name),
  UNIQUE KEY uq_documents_one_current (application_id, requirement_id, current_flag),
  KEY idx_documents_status (status, requirement_id),
  KEY idx_documents_student (student_id),
  CONSTRAINT fk_documents_application FOREIGN KEY (application_id) REFERENCES enrollment_applications (id),
  CONSTRAINT fk_documents_student     FOREIGN KEY (student_id)     REFERENCES students (id),
  CONSTRAINT fk_documents_requirement FOREIGN KEY (requirement_id) REFERENCES document_requirements (id),
  CONSTRAINT fk_documents_uploader    FOREIGN KEY (uploaded_by)    REFERENCES users (id),
  CONSTRAINT fk_documents_previewed_by FOREIGN KEY (first_previewed_by) REFERENCES users (id),
  CONSTRAINT chk_documents_size CHECK (size_bytes > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Each verify / request-resubmission decision, with the checklist ticks.
CREATE TABLE document_reviews (
  id                     INT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id            INT UNSIGNED NOT NULL,
  decision               ENUM('verified','needs_resubmission') NOT NULL,
  remarks                TEXT         NULL,
  check_name_matches     TINYINT(1)   NOT NULL DEFAULT 0,
  check_complete_readable TINYINT(1)  NOT NULL DEFAULT 0,
  check_authorized_issuer TINYINT(1)  NOT NULL DEFAULT 0,
  reviewed_by            INT UNSIGNED NOT NULL,
  reviewed_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_docreviews_document (document_id, reviewed_at),
  CONSTRAINT fk_docreviews_document FOREIGN KEY (document_id) REFERENCES enrollment_documents (id),
  CONSTRAINT fk_docreviews_reviewer FOREIGN KEY (reviewed_by) REFERENCES users (id),
  CONSTRAINT chk_docreviews_remarks CHECK (
    decision <> 'needs_resubmission' OR (remarks IS NOT NULL AND remarks <> ''))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- =====================================================================
-- 6. ROOMS, SUBJECTS, SECTIONS, CLASSES AND SCHEDULES
-- =====================================================================

CREATE TABLE rooms (
  id          SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(30)       NOT NULL COMMENT 'DIT 201, IT Lab 1, Gymnasium',
  name        VARCHAR(120)      NULL,
  building    VARCHAR(120)      NULL,
  room_type   ENUM('lecture','laboratory','gymnasium','field','other') NOT NULL DEFAULT 'lecture',
  capacity    SMALLINT UNSIGNED NULL,
  is_active   TINYINT(1)        NOT NULL DEFAULT 1 COMMENT 'Inactive rooms cannot receive new schedules',
  notes       VARCHAR(255)      NULL,
  created_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_rooms_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Times when a room cannot be used (maintenance, reserved, etc.).
-- day_of_week: 1 = Monday ... 7 = Sunday. term_id NULL = every term.
CREATE TABLE room_unavailability (
  id           INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  room_id      SMALLINT UNSIGNED NOT NULL,
  term_id      SMALLINT UNSIGNED NULL,
  day_of_week  TINYINT UNSIGNED  NOT NULL,
  start_time   TIME              NOT NULL,
  end_time     TIME              NOT NULL,
  reason       VARCHAR(255)      NULL,
  created_by   INT UNSIGNED      NOT NULL,
  created_at   DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_roomblock_room_day (room_id, day_of_week),
  CONSTRAINT fk_roomblock_room    FOREIGN KEY (room_id)    REFERENCES rooms (id),
  CONSTRAINT fk_roomblock_term    FOREIGN KEY (term_id)    REFERENCES academic_terms (id),
  CONSTRAINT fk_roomblock_creator FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_roomblock_day  CHECK (day_of_week BETWEEN 1 AND 7),
  CONSTRAINT chk_roomblock_time CHECK (end_time > start_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Course catalogue. program_id NULL = general education subject offered
-- to many programs (GE 101, NSTP 101, ...).
CREATE TABLE subjects (
  id             INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  code           VARCHAR(20)       NOT NULL COMMENT 'IT 101',
  title          VARCHAR(150)      NOT NULL,
  description    TEXT              NULL,
  units          DECIMAL(3,1)      NOT NULL,
  lec_units      DECIMAL(3,1)      NULL COMMENT 'NULL = all units are lecture',
  lab_units      DECIMAL(3,1)      NOT NULL DEFAULT 0,
  department_id  SMALLINT UNSIGNED NOT NULL,
  program_id     SMALLINT UNSIGNED NULL,
  year_level     TINYINT UNSIGNED  NOT NULL,
  semester       ENUM('first','second','midyear') NOT NULL,
  is_active      TINYINT(1)        NOT NULL DEFAULT 1,
  created_at     DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_subjects_code (code),
  KEY idx_subjects_curriculum (program_id, year_level, semester, is_active),
  CONSTRAINT fk_subjects_department FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_subjects_program    FOREIGN KEY (program_id)    REFERENCES programs (id),
  CONSTRAINT chk_subjects_units CHECK (units > 0 AND units <= 10),
  CONSTRAINT chk_subjects_year  CHECK (year_level BETWEEN 1 AND 6),
  CONSTRAINT chk_subjects_lec_lab CHECK (
    lab_units >= 0 AND (lec_units IS NULL OR (lec_units >= 0 AND lec_units + lab_units = units))
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sections such as BSIT 1-A, one set per term.
CREATE TABLE sections (
  id          INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  term_id     SMALLINT UNSIGNED NOT NULL,
  program_id  SMALLINT UNSIGNED NOT NULL,
  year_level  TINYINT UNSIGNED  NOT NULL,
  name        VARCHAR(30)       NOT NULL,
  capacity    SMALLINT UNSIGNED NOT NULL,
  is_active   TINYINT(1)        NOT NULL DEFAULT 1,
  created_by  INT UNSIGNED      NOT NULL,
  created_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sections_term_name (term_id, name),
  KEY idx_sections_lookup (term_id, program_id, year_level),
  CONSTRAINT fk_sections_term    FOREIGN KEY (term_id)    REFERENCES academic_terms (id),
  CONSTRAINT fk_sections_program FOREIGN KEY (program_id) REFERENCES programs (id),
  CONSTRAINT fk_sections_creator FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_sections_capacity CHECK (capacity BETWEEN 1 AND 200),
  CONSTRAINT chk_sections_year     CHECK (year_level BETWEEN 1 AND 6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A "class" = one subject offered to one section in that section's term.
CREATE TABLE classes (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  section_id  INT UNSIGNED NOT NULL,
  subject_id  INT UNSIGNED NOT NULL,
  instructor_name VARCHAR(120) NULL COMMENT 'Optional; shown on the schedule and Registration Form',
  is_active   TINYINT(1)   NOT NULL DEFAULT 1,
  created_by  INT UNSIGNED NOT NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_classes_section_subject (section_id, subject_id),
  KEY idx_classes_subject (subject_id),
  CONSTRAINT fk_classes_section FOREIGN KEY (section_id) REFERENCES sections (id),
  CONSTRAINT fk_classes_subject FOREIGN KEY (subject_id) REFERENCES subjects (id),
  CONSTRAINT fk_classes_creator FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per class meeting: "MW 8:00-9:30 in DIT 201" becomes two rows
-- (Monday and Wednesday). One row per day makes overlap checks simple:
-- two meetings clash when same day AND start1 < end2 AND start2 < end1.
-- Room clashes and same-section clashes are checked in the backend
-- service inside a transaction before a row is saved.
CREATE TABLE class_schedules (
  id           INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  class_id     INT UNSIGNED      NOT NULL,
  day_of_week  TINYINT UNSIGNED  NOT NULL COMMENT '1 = Monday ... 7 = Sunday',
  start_time   TIME              NOT NULL,
  end_time     TIME              NOT NULL,
  meeting_type ENUM('lecture','laboratory') NOT NULL DEFAULT 'lecture' COMMENT 'Lecture or laboratory meeting of the class',
  room_id      SMALLINT UNSIGNED NOT NULL,
  created_at   DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_schedules_room_day (room_id, day_of_week, start_time),
  KEY idx_schedules_class_day (class_id, day_of_week),
  CONSTRAINT fk_schedules_class FOREIGN KEY (class_id) REFERENCES classes (id) ON DELETE CASCADE,
  CONSTRAINT fk_schedules_room  FOREIGN KEY (room_id)  REFERENCES rooms (id),
  CONSTRAINT chk_schedules_day  CHECK (day_of_week BETWEEN 1 AND 7),
  CONSTRAINT chk_schedules_time CHECK (end_time > start_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- =====================================================================
-- 7. OFFICIAL ENROLLMENTS
-- =====================================================================

-- The official per-term record, created when an application is approved.
-- It also holds the section assignment (one section per student per term):
--   status 'approved'  -> approved, waiting for a section
--   status 'enrolled'  -> section assigned; registration form available
CREATE TABLE student_enrollments (
  id                   INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  student_id           INT UNSIGNED      NOT NULL,
  term_id              SMALLINT UNSIGNED NOT NULL,
  application_id       INT UNSIGNED      NOT NULL,
  program_id           SMALLINT UNSIGNED NOT NULL,
  year_level           TINYINT UNSIGNED  NOT NULL,
  section_id           INT UNSIGNED      NULL,
  is_irregular         TINYINT(1)        NOT NULL DEFAULT 0 COMMENT 'Enrolled in chosen classes, no section',
  status               ENUM('approved','enrolled','dropped','withdrawn') NOT NULL DEFAULT 'approved',
  approved_by          INT UNSIGNED      NOT NULL,
  approved_at          DATETIME          NOT NULL,
  section_assigned_by  INT UNSIGNED      NULL,
  section_assigned_at  DATETIME          NULL,
  created_at           DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_enrollments_student_term (student_id, term_id),
  UNIQUE KEY uq_enrollments_application (application_id),
  KEY idx_enrollments_section (section_id, status),
  KEY idx_enrollments_term_status (term_id, status),
  CONSTRAINT fk_enrollments_student     FOREIGN KEY (student_id)          REFERENCES students (id),
  CONSTRAINT fk_enrollments_term        FOREIGN KEY (term_id)             REFERENCES academic_terms (id),
  CONSTRAINT fk_enrollments_application FOREIGN KEY (application_id)      REFERENCES enrollment_applications (id),
  CONSTRAINT fk_enrollments_program     FOREIGN KEY (program_id)          REFERENCES programs (id),
  CONSTRAINT fk_enrollments_section     FOREIGN KEY (section_id)          REFERENCES sections (id),
  CONSTRAINT fk_enrollments_approver    FOREIGN KEY (approved_by)         REFERENCES users (id),
  CONSTRAINT fk_enrollments_assigner    FOREIGN KEY (section_assigned_by) REFERENCES users (id),
    CONSTRAINT chk_enrollments_enrolled_has_section CHECK (status <> 'enrolled' OR section_id IS NOT NULL OR is_irregular = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- Irregular students only: the classes chosen in an enrollment application.
-- Approving the application registers exactly these (enrollment_subjects).
CREATE TABLE application_class_choices (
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
-- The subjects (classes) a student is registered in for that term.
-- Filled automatically from the section's classes when a section is
-- assigned. This is what the registration form and grade roster read.
CREATE TABLE enrollment_subjects (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  enrollment_id  INT UNSIGNED NOT NULL,
  class_id       INT UNSIGNED NOT NULL,
  status         ENUM('registered','dropped') NOT NULL DEFAULT 'registered',
  registered_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_enrsubjects_enrollment_class (enrollment_id, class_id),
  KEY idx_enrsubjects_class (class_id, status),
  CONSTRAINT fk_enrsubjects_enrollment FOREIGN KEY (enrollment_id) REFERENCES student_enrollments (id),
  CONSTRAINT fk_enrsubjects_class      FOREIGN KEY (class_id)      REFERENCES classes (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- =====================================================================
-- 8. GRADES
-- =====================================================================

-- A grading scale (a version of the transmutation table). Only one scale
-- may be active at a time. Changing the rules = creating a new scale, so
-- grades already encoded keep pointing to the scale they used.
CREATE TABLE grade_scales (
  id              SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name            VARCHAR(120)      NOT NULL,
  description     VARCHAR(255)      NULL,
  is_active       TINYINT(1)        NOT NULL DEFAULT 0,
  active_flag     TINYINT(1) AS (IF(is_active = 1, 1, NULL)) STORED,
  effective_from  DATE              NULL,
  created_by      INT UNSIGNED      NULL,
  created_at      DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_gradescales_name (name),
  UNIQUE KEY uq_gradescales_single_active (active_flag),
  CONSTRAINT fk_gradescales_creator FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The percentage-to-grade bands. A percentage converts to the band with
-- the HIGHEST min_percentage that is <= the percentage. max_percentage is
-- stored for display exactly as the official table prints it.
CREATE TABLE grade_transmutation_ranges (
  id               SMALLINT UNSIGNED NOT NULL AUTO_INCREMENT,
  scale_id         SMALLINT UNSIGNED NOT NULL,
  min_percentage   DECIMAL(5,2)      NOT NULL,
  max_percentage   DECIMAL(5,2)      NOT NULL,
  numerical_grade  DECIMAL(3,2)      NOT NULL,
  sort_order       TINYINT UNSIGNED  NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ranges_scale_min   (scale_id, min_percentage),
  UNIQUE KEY uq_ranges_scale_grade (scale_id, numerical_grade),
  CONSTRAINT fk_ranges_scale FOREIGN KEY (scale_id) REFERENCES grade_scales (id),
  CONSTRAINT chk_ranges_bounds CHECK (
    min_percentage >= 0 AND max_percentage <= 100 AND min_percentage <= max_percentage),
  CONSTRAINT chk_ranges_grade CHECK (numerical_grade BETWEEN 1.00 AND 5.00)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Special grade statuses that are NOT numerical grades (INC, Dropped).
CREATE TABLE grade_special_statuses (
  code           VARCHAR(10)  NOT NULL,
  label          VARCHAR(50)  NOT NULL,
  description    VARCHAR(255) NOT NULL,
  counts_in_gwa  TINYINT(1)   NOT NULL DEFAULT 0,
  PRIMARY KEY (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One release event = one admin releasing the grades of one class.
CREATE TABLE grade_releases (
  id           INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  class_id     INT UNSIGNED      NOT NULL,
  term_id      SMALLINT UNSIGNED NOT NULL,
  grade_count  SMALLINT UNSIGNED NOT NULL,
  remarks      VARCHAR(255)      NULL,
  released_by  INT UNSIGNED      NOT NULL,
  released_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_releases_class (class_id, released_at),
  CONSTRAINT fk_releases_class    FOREIGN KEY (class_id)    REFERENCES classes (id),
  CONSTRAINT fk_releases_term     FOREIGN KEY (term_id)     REFERENCES academic_terms (id),
  CONSTRAINT fk_releases_releaser FOREIGN KEY (released_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One final grade per registered subject.
--   Ordinary grade : numerical_grade filled (typed directly since migration 011;
--                    older grades also keep the percentage), special_status NULL
--   INC / Dropped  : special_status filled, numerical_grade NULL
-- student_id, subject_id, term_id and units are copied in so the record
-- reads on its own and the GWA uses the units that applied at the time.
CREATE TABLE grades (
  id                     INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  enrollment_subject_id  INT UNSIGNED      NOT NULL,
  student_id             INT UNSIGNED      NOT NULL,
  subject_id             INT UNSIGNED      NOT NULL,
  term_id                SMALLINT UNSIGNED NOT NULL,
  units                  DECIMAL(3,1)      NOT NULL,
  percentage             DECIMAL(5,2)      NULL,
  numerical_grade        DECIMAL(3,2)      NULL,
  special_status         VARCHAR(10)       NULL,
  scale_id               SMALLINT UNSIGNED NOT NULL COMMENT 'Transmutation table used',
  release_status         ENUM('draft','released') NOT NULL DEFAULT 'draft',
  release_id             INT UNSIGNED      NULL,
  encoded_by             INT UNSIGNED      NOT NULL,
  encoded_at             DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_updated_by        INT UNSIGNED      NULL,
  released_by            INT UNSIGNED      NULL,
  released_at            DATETIME          NULL,
  updated_at             DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_grades_enrollment_subject (enrollment_subject_id),
  KEY idx_grades_student_term (student_id, term_id, release_status),
  KEY idx_grades_subject_term (subject_id, term_id),
  CONSTRAINT fk_grades_enrsubject FOREIGN KEY (enrollment_subject_id) REFERENCES enrollment_subjects (id),
  CONSTRAINT fk_grades_student    FOREIGN KEY (student_id)     REFERENCES students (id),
  CONSTRAINT fk_grades_subject    FOREIGN KEY (subject_id)     REFERENCES subjects (id),
  CONSTRAINT fk_grades_term       FOREIGN KEY (term_id)        REFERENCES academic_terms (id),
  CONSTRAINT fk_grades_special    FOREIGN KEY (special_status) REFERENCES grade_special_statuses (code),
  CONSTRAINT fk_grades_scale      FOREIGN KEY (scale_id)       REFERENCES grade_scales (id),
  CONSTRAINT fk_grades_release    FOREIGN KEY (release_id)     REFERENCES grade_releases (id),
  CONSTRAINT fk_grades_encoder    FOREIGN KEY (encoded_by)     REFERENCES users (id),
  CONSTRAINT fk_grades_updater    FOREIGN KEY (last_updated_by) REFERENCES users (id),
  CONSTRAINT fk_grades_releaser   FOREIGN KEY (released_by)    REFERENCES users (id),
  CONSTRAINT chk_grades_percentage CHECK (percentage IS NULL OR percentage BETWEEN 0 AND 100),
  CONSTRAINT chk_grades_kind CHECK (
       (special_status IS NULL     AND numerical_grade IS NOT NULL)
    OR (special_status IS NOT NULL AND numerical_grade IS NULL)),
  CONSTRAINT chk_grades_released CHECK (
    release_status = 'draft' OR (release_id IS NOT NULL AND released_by IS NOT NULL AND released_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Full history of every grade change. A correction to a released grade
-- must carry a reason.
CREATE TABLE grade_change_log (
  id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
  grade_id             INT UNSIGNED NOT NULL,
  action               ENUM('encoded','updated','released','corrected') NOT NULL,
  old_percentage       DECIMAL(5,2) NULL,
  new_percentage       DECIMAL(5,2) NULL,
  old_numerical_grade  DECIMAL(3,2) NULL,
  new_numerical_grade  DECIMAL(3,2) NULL,
  old_special_status   VARCHAR(10)  NULL,
  new_special_status   VARCHAR(10)  NULL,
  reason               TEXT         NULL,
  changed_by           INT UNSIGNED NOT NULL,
  changed_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_gradelog_grade (grade_id, changed_at),
  CONSTRAINT fk_gradelog_grade FOREIGN KEY (grade_id)   REFERENCES grades (id),
  CONSTRAINT fk_gradelog_user  FOREIGN KEY (changed_by) REFERENCES users (id),
  CONSTRAINT chk_gradelog_correction_reason CHECK (
    action <> 'corrected' OR (reason IS NOT NULL AND reason <> ''))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- =====================================================================
-- 9. NOTIFICATIONS, REQUESTS, SETTINGS, AUDIT
-- =====================================================================

CREATE TABLE notifications (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED    NOT NULL,
  type        VARCHAR(50)     NOT NULL COMMENT 'application_status, document_review, grades_released, ...',
  title       VARCHAR(150)    NOT NULL,
  body        VARCHAR(500)    NULL,
  link_url    VARCHAR(255)    NULL,
  is_read     TINYINT(1)      NOT NULL DEFAULT 0,
  read_at     DATETIME        NULL,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_notifications_user_unread (user_id, is_read, created_at),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A student asks the registrar to correct an official record field
-- (e.g. birth date). The admin approves or rejects with remarks.
CREATE TABLE update_requests (
  id                      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  student_id              INT UNSIGNED NOT NULL,
  field_key               VARCHAR(50)  NOT NULL COMMENT 'e.g. birth_date, last_name, program_id',
  current_value           TEXT         NULL,
  requested_value         TEXT         NOT NULL,
  reason                  TEXT         NOT NULL,
  supporting_document_id  INT UNSIGNED NULL,
  status                  ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
  reviewed_by             INT UNSIGNED NULL,
  reviewed_at             DATETIME     NULL,
  review_remarks          TEXT         NULL,
  created_at              DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at              DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_updreq_status (status, created_at),
  KEY idx_updreq_student (student_id),
  CONSTRAINT fk_updreq_student  FOREIGN KEY (student_id)             REFERENCES students (id),
  CONSTRAINT fk_updreq_document FOREIGN KEY (supporting_document_id) REFERENCES enrollment_documents (id),
  CONSTRAINT fk_updreq_reviewer FOREIGN KEY (reviewed_by)            REFERENCES users (id),
  CONSTRAINT chk_updreq_rejected_remarks CHECK (
    status <> 'rejected' OR (review_remarks IS NOT NULL AND review_remarks <> ''))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Simple key/value settings (campus name, registrar email, limits, ...).
-- The current academic year and semester live in academic_terms.
CREATE TABLE system_settings (
  setting_key    VARCHAR(60)  NOT NULL,
  setting_value  TEXT         NOT NULL,
  value_type     ENUM('string','integer','boolean','email') NOT NULL DEFAULT 'string',
  description    VARCHAR(255) NULL,
  updated_by     INT UNSIGNED NULL,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (setting_key),
  CONSTRAINT fk_settings_user FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who did what, when. Feeds "Recent activities" on the admin dashboard.
-- `details` holds JSON text (checked with JSON_VALID).
CREATE TABLE audit_logs (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_user_id  INT UNSIGNED    NULL COMMENT 'NULL for system actions',
  action         VARCHAR(80)     NOT NULL COMMENT 'application.approved, grade.released, ...',
  entity_type    VARCHAR(50)     NOT NULL,
  entity_id      BIGINT UNSIGNED NULL,
  summary        VARCHAR(255)    NULL COMMENT 'Human-readable line for the activity feed',
  details        LONGTEXT        NULL,
  ip_address     VARCHAR(45)     NULL,
  user_agent     VARCHAR(255)    NULL,
  created_at     DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_audit_created (created_at),
  KEY idx_audit_entity (entity_type, entity_id),
  KEY idx_audit_actor (actor_user_id),
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users (id),
  CONSTRAINT chk_audit_details_json CHECK (details IS NULL OR JSON_VALID(details))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Gap-free number generator for ENR-2026-0142 and 2026-00142.
-- The backend reads a row with SELECT ... FOR UPDATE inside a transaction
-- so two people submitting at the same moment never get the same number.
CREATE TABLE id_counters (
  counter_name  VARCHAR(30)       NOT NULL COMMENT 'application_ref or student_number',
  counter_year  SMALLINT UNSIGNED NOT NULL,
  last_value    INT UNSIGNED      NOT NULL DEFAULT 0,
  PRIMARY KEY (counter_name, counter_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Login sessions (used by express-mysql-session from Phase 3 onward).
CREATE TABLE sessions (
  session_id  VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  expires     INT UNSIGNED NOT NULL,
  data        MEDIUMTEXT   CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  PRIMARY KEY (session_id),
  KEY idx_sessions_expires (expires)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- =====================================================================
-- 10. SAFETY TRIGGER: released grades cannot be changed by accident
-- =====================================================================
-- A released grade can only be changed when the backend's correction
-- process first runs:  SET @grade_correction_authorized = 1;
-- (it also writes a 'corrected' row with a reason to grade_change_log).
-- Any other UPDATE of a released grade is refused by the database itself.
DELIMITER $$
CREATE TRIGGER trg_grades_protect_released
BEFORE UPDATE ON grades
FOR EACH ROW
BEGIN
  IF OLD.release_status = 'released'
     AND IFNULL(@grade_correction_authorized, 0) <> 1 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Released grades can only be changed through the grade correction process.';
  END IF;
END$$
DELIMITER ;
-- =====================================================================
-- 11. RECORDS THAT CANNOT BE CHANGED: published documents, acceptances
-- =====================================================================
DELIMITER $$
CREATE TRIGGER trg_legal_documents_no_update BEFORE UPDATE ON legal_documents FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A published document cannot be changed. Publish a new version instead.';
END$$
CREATE TRIGGER trg_legal_documents_no_delete BEFORE DELETE ON legal_documents FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A published document cannot be deleted.';
END$$
CREATE TRIGGER trg_acceptances_no_update BEFORE UPDATE ON agreement_acceptances FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Acceptance records cannot be changed.';
END$$
CREATE TRIGGER trg_acceptances_no_delete BEFORE DELETE ON agreement_acceptances FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Acceptance records cannot be deleted.';
END$$
DELIMITER ;

-- =====================================================================
-- 12. STUDENT SELF-REGISTRATION (migrations 004 and 005)
-- =====================================================================
-- Official records supplied by the Registrar. Sign-ups are checked
-- against them: student number (or control number), last name, birth date.
CREATE TABLE official_student_records (
  id              INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  student_number  VARCHAR(20)       NOT NULL COMMENT 'Format 2026-00142',
  last_name       VARCHAR(80)       NOT NULL,
  first_name      VARCHAR(80)       NOT NULL,
  middle_name     VARCHAR(80)       NULL,
  birth_date      DATE              NOT NULL,
  program_id      SMALLINT UNSIGNED NULL,
  year_level      TINYINT UNSIGNED  NULL COMMENT '1 to 6',
  school_year_admitted VARCHAR(9)   NULL COMMENT 'Format 2023-2024',
  record_status   ENUM('active','on_leave','graduated','dismissed') NOT NULL DEFAULT 'active'
                  COMMENT 'on_leave = not enrolled / returnee',
  source          ENUM('import','manual') NOT NULL DEFAULT 'manual',
  created_by      INT UNSIGNED      NULL,
  updated_by      INT UNSIGNED      NULL,
  created_at      DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_official_student_number (student_number),
  KEY idx_official_name (last_name, first_name),
  CONSTRAINT fk_official_program    FOREIGN KEY (program_id) REFERENCES programs (id),
  CONSTRAINT fk_official_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_official_updated_by FOREIGN KEY (updated_by) REFERENCES users (id),
  CONSTRAINT chk_official_year_level CHECK (year_level IS NULL OR year_level BETWEEN 1 AND 6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Admitted freshmen. Only exam_result = 'passed' can create an account.
CREATE TABLE admission_records (
  id                INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  admission_number  VARCHAR(30)       NOT NULL COMMENT 'Admission reference / control number',
  last_name         VARCHAR(80)       NOT NULL,
  first_name        VARCHAR(80)       NOT NULL,
  middle_name       VARCHAR(80)       NULL,
  birth_date        DATE              NOT NULL,
  program_id        SMALLINT UNSIGNED NULL,
  academic_year     VARCHAR(9)        NULL COMMENT 'e.g. 2026-2027',
  exam_result       ENUM('passed','not_passed') NOT NULL,
  source            ENUM('import','manual') NOT NULL DEFAULT 'manual',
  created_by        INT UNSIGNED      NULL,
  updated_by        INT UNSIGNED      NULL,
  created_at        DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_admission_number (admission_number),
  KEY idx_admission_name (last_name, first_name),
  CONSTRAINT fk_admission_program    FOREIGN KEY (program_id) REFERENCES programs (id),
  CONSTRAINT fk_admission_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_admission_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sign-ups waiting for the email code or the registrar's one-time approval.
-- A person here is NOT a user yet. Only one open request per number and
-- per email (unique indexes on the generated open_flag).
CREATE TABLE registration_requests (
  id                     INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  request_type           ENUM('continuing','returnee','freshman') NOT NULL,
  id_number              VARCHAR(30)      NOT NULL COMMENT 'Student number, or control number for freshmen',
  last_name              VARCHAR(80)      NOT NULL,
  first_name             VARCHAR(80)      NOT NULL,
  middle_name            VARCHAR(80)      NULL,
  birth_date             DATE             NOT NULL,
  email                  VARCHAR(191)     NOT NULL,
  password_hash          VARCHAR(255)     NOT NULL COMMENT 'bcrypt; moved to the account on approval',
  status                 ENUM('email_unverified','pending_review','needs_documents',
                              'approved','rejected','expired') NOT NULL DEFAULT 'email_unverified',
  open_flag              TINYINT(1) AS (IF(status IN ('email_unverified','pending_review','needs_documents'), 1, NULL)) STORED,
  email_code_hash        CHAR(64)         NULL COMMENT 'HMAC-SHA256 of the 6-digit code',
  email_code_expires_at  DATETIME         NULL,
  email_code_attempts    TINYINT UNSIGNED NOT NULL DEFAULT 0,
  email_code_sent_at     DATETIME         NULL,
  email_codes_sent       TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Codes sent in the current hour',
  email_codes_window_at  DATETIME         NULL COMMENT 'Start of that hour',
  email_verified_at      DATETIME         NULL,
  match_result           ENUM('matched','mismatch','not_found','blocked') NULL,
  match_details          LONGTEXT         NULL COMMENT 'JSON: which fields matched, flags',
  official_record_id     INT UNSIGNED     NULL,
  admission_record_id    INT UNSIGNED     NULL,
  existing_user_id       INT UNSIGNED     NULL COMMENT 'Returnee: archived account to restore',
  agreement_document_id  INT UNSIGNED     NULL COMMENT 'Privacy notice shown at sign-up',
  agreement_hash         CHAR(64)         NULL,
  agreed_at              DATETIME         NULL,
  decided_by             INT UNSIGNED     NULL,
  decided_at             DATETIME         NULL,
  decision_reason        TEXT             NULL,
  proof_requested_at     DATETIME         NULL,
  proof_note             VARCHAR(300)     NULL COMMENT 'What the registrar asked for',
  proof_token_hash       CHAR(64)         NULL COMMENT 'SHA-256 of the upload link token',
  proof_token_expires_at DATETIME         NULL,
  created_user_id        INT UNSIGNED     NULL COMMENT 'Account created or restored on approval',
  ip_address             VARCHAR(45)      NULL,
  user_agent             VARCHAR(255)     NULL,
  created_at             DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at             DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_registration_open_number (id_number, open_flag),
  UNIQUE KEY uq_registration_open_email (email, open_flag),
  UNIQUE KEY uq_registration_proof_token (proof_token_hash),
  KEY idx_registration_status (status, created_at),
  CONSTRAINT fk_registration_official  FOREIGN KEY (official_record_id)    REFERENCES official_student_records (id),
  CONSTRAINT fk_registration_admission FOREIGN KEY (admission_record_id)   REFERENCES admission_records (id),
  CONSTRAINT fk_registration_existing  FOREIGN KEY (existing_user_id)      REFERENCES users (id),
  CONSTRAINT fk_registration_agreement FOREIGN KEY (agreement_document_id) REFERENCES legal_documents (id),
  CONSTRAINT fk_registration_decider   FOREIGN KEY (decided_by)            REFERENCES users (id),
  CONSTRAINT fk_registration_user      FOREIGN KEY (created_user_id)       REFERENCES users (id),
  CONSTRAINT chk_registration_details CHECK (match_details IS NULL OR JSON_VALID(match_details)),
  CONSTRAINT chk_registration_rejected CHECK (status <> 'rejected' OR (decision_reason IS NOT NULL AND decision_reason <> ''))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Proof uploaded ONLY when a sign-up could not be matched to the records.
CREATE TABLE registration_documents (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  request_id     INT UNSIGNED NOT NULL,
  doc_kind       ENUM('school_id','cor','proof_of_admission') NOT NULL,
  original_name  VARCHAR(255) NOT NULL,
  stored_name    VARCHAR(100) NOT NULL COMMENT 'Random name inside storage/uploads',
  mime_type      VARCHAR(100) NOT NULL,
  size_bytes     INT UNSIGNED NOT NULL,
  uploaded_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_registration_doc_stored (stored_name),
  KEY idx_registration_doc_request (request_id),
  CONSTRAINT fk_registration_doc_request FOREIGN KEY (request_id) REFERENCES registration_requests (id),
  CONSTRAINT chk_registration_doc_size CHECK (size_bytes > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A freshman's control number stays on their record (admission -> student).
ALTER TABLE students
  ADD COLUMN admission_number VARCHAR(30) NULL
      COMMENT 'Control number of an admitted freshman' AFTER student_number,
  ADD UNIQUE KEY uq_students_admission (admission_number);
-- End of schema.sql
