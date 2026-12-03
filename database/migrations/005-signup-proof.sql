-- =====================================================================
-- IskoolarLink · Migration 005 · Proof documents for sign-ups
-- Run ONCE after 004 (phpMyAdmin → Import). Safe to run again.
--
-- When a sign-up can't be matched to the official records, the registrar
-- can ask the student for ONE proof document (school ID, COR or proof of
-- admission). The student gets a private upload link by email.
-- =====================================================================

USE iskoolarlink;

ALTER TABLE registration_requests
  ADD COLUMN IF NOT EXISTS proof_requested_at   DATETIME     NULL AFTER decision_reason,
  ADD COLUMN IF NOT EXISTS proof_note           VARCHAR(300) NULL COMMENT 'What the registrar asked for' AFTER proof_requested_at,
  ADD COLUMN IF NOT EXISTS proof_token_hash     CHAR(64)     NULL COMMENT 'SHA-256 of the upload link token' AFTER proof_note,
  ADD COLUMN IF NOT EXISTS proof_token_expires_at DATETIME   NULL AFTER proof_token_hash,
  ADD UNIQUE KEY IF NOT EXISTS uq_registration_proof_token (proof_token_hash);

INSERT IGNORE INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('registration_proof_link_days', '7', 'integer', 'Days the proof upload link sent to a student stays valid');
  