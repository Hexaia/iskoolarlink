-- =====================================================================
-- IskoolarLink · Migration 002 · Privacy Notice and User Agreement
-- Run ONCE on an existing database (phpMyAdmin → Import).
-- Safe to run again: it only adds what is missing and deletes nothing.
-- (Fresh installs get the same from schema.sql and seed.sql.)
--
-- The WORDING of every document is supplied by the school (Registrar /
-- Data Protection Officer) and entered by an administrator. Nothing here
-- contains policy text.
-- =====================================================================

USE iskoolarlink;

-- Every published version of a Privacy Notice or User Agreement, for each
-- role. A published version is never edited: a change is a new version.
CREATE TABLE IF NOT EXISTS legal_documents (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  doc_type       ENUM('privacy_notice','user_agreement') NOT NULL,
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
CREATE TABLE IF NOT EXISTS agreement_acceptances (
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

-- Contact for privacy questions shown in Settings. Supplied by the school.
INSERT IGNORE INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('privacy_contact', '', 'string', 'Data Protection Officer contact shown to users (supplied by the school)');

-- Published documents and acceptances are records: the database refuses
-- to change or delete them.
DROP TRIGGER IF EXISTS trg_legal_documents_no_update;
DROP TRIGGER IF EXISTS trg_legal_documents_no_delete;
DROP TRIGGER IF EXISTS trg_acceptances_no_update;
DROP TRIGGER IF EXISTS trg_acceptances_no_delete;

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