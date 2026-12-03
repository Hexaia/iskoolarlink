-- =====================================================================
-- IskoolarLink · Migration 004 · Student self-registration
-- Run ONCE on an existing database (phpMyAdmin → Import).
-- Safe to run again: it only adds what is missing and deletes nothing.
--
-- Adds:
--   official_student_records  student records supplied by the Registrar
--   admission_records         admitted freshmen (control numbers + exam result)
--   registration_requests     sign-ups waiting for email code / approval
--   registration_documents    proof uploaded only when records don't match
--   students.admission_number control number of a freshman (applicant)
--   7 registration settings
--
-- The RECORDS themselves come from the school (Registrar). Nothing here
-- contains real student data.
-- =====================================================================

USE iskoolarlink;

-- ---------------------------------------------------------------------
-- Official student records (continuing students and returnees).
-- Imported from a CSV or added one by one by an administrator.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS official_student_records (
  id              INT UNSIGNED      NOT NULL AUTO_INCREMENT,
  student_number  VARCHAR(20)       NOT NULL COMMENT 'Format 2026-00142',
  last_name       VARCHAR(80)       NOT NULL,
  first_name      VARCHAR(80)       NOT NULL,
  middle_name     VARCHAR(80)       NULL,
  birth_date      DATE              NOT NULL,
  program_id      SMALLINT UNSIGNED NULL,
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
  CONSTRAINT fk_official_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- Admission records (incoming freshmen). Only exam_result = 'passed'
-- can create an account.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admission_records (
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

-- ---------------------------------------------------------------------
-- Sign-up requests. A person here is NOT a user yet: the account is
-- created only when an administrator approves. Only one open request
-- per number and per email (unique indexes on the generated open_flag).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS registration_requests (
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
  created_user_id        INT UNSIGNED     NULL COMMENT 'Account created or restored on approval',
  ip_address             VARCHAR(45)      NULL,
  user_agent             VARCHAR(255)     NULL,
  created_at             DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at             DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_registration_open_number (id_number, open_flag),
  UNIQUE KEY uq_registration_open_email (email, open_flag),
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

-- ---------------------------------------------------------------------
-- Proof uploaded ONLY when the details could not be matched to records.
-- The file itself is deleted some days after the decision (deleted_at).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS registration_documents (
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

-- ---------------------------------------------------------------------
-- A freshman's control number on their account (until and after they
-- receive a student number, so admission can be traced to the student).
-- ---------------------------------------------------------------------
ALTER TABLE students
  ADD COLUMN IF NOT EXISTS admission_number VARCHAR(30) NULL
      COMMENT 'Control number of an admitted freshman' AFTER student_number,
  ADD UNIQUE KEY IF NOT EXISTS uq_students_admission (admission_number);

-- ---------------------------------------------------------------------
-- Settings (can be changed later without touching code).
-- ---------------------------------------------------------------------
INSERT IGNORE INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('registration_open',                    'true', 'boolean', 'Students can create their own accounts from the sign-in page'),
  ('registration_code_ttl_minutes',        '10',   'integer', 'How long the sign-up email code stays valid'),
  ('registration_code_max_attempts',       '5',    'integer', 'Wrong tries before a sign-up code is cancelled'),
  ('registration_resend_cooldown_seconds', '60',   'integer', 'Wait before another sign-up code can be sent'),
  ('registration_max_codes_per_hour',      '5',    'integer', 'Most sign-up codes sent for one request per hour'),
  ('registration_unverified_expiry_hours', '24',   'integer', 'Sign-ups whose email is not verified are removed after this'),
  ('registration_retention_days',          '30',   'integer', 'Days after a decision before uploaded proof is deleted');
  