-- =====================================================================
-- IskoolarLink · Migration 003 · One combined document per role
-- "User Agreement and Data Privacy Notice": one for students, one for
-- administrators. Run ONCE after 002 (phpMyAdmin → Import).
-- Nothing is deleted: earlier separate documents stay as records but are
-- no longer used.
-- =====================================================================

USE iskoolarlink;

ALTER TABLE legal_documents
  MODIFY doc_type ENUM('privacy_notice','user_agreement','combined') NOT NULL;