-- =====================================================================
-- IskoolarLink · Migration 001 · Two-factor authentication (2FA)
-- Run ONCE on an existing database (phpMyAdmin → Import, or SQL tab).
-- Safe to run again: it only adds what is missing and deletes nothing.
-- (Fresh installs get the same tables from schema.sql and the same
--  settings from seed.sql, so they don't need this file.)
-- =====================================================================

USE iskoolarlink;

-- One emailed sign-in code. Only a hash of the code is stored.
-- A code is finished when it is used (used_at) or cancelled (cancelled_at:
-- replaced by a newer code, or too many wrong tries).
CREATE TABLE IF NOT EXISTS two_factor_codes (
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
CREATE TABLE IF NOT EXISTS two_factor_recovery_codes (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED NOT NULL,
  code_hash   CHAR(64)     NOT NULL COMMENT 'HMAC-SHA256 of the recovery code',
  used_at     DATETIME     NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_2fa_recovery_user (user_id),
  CONSTRAINT fk_2fa_recovery_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The 2FA rules, adjustable without changing code.
INSERT IGNORE INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('two_factor_code_ttl_minutes',        '5',  'integer', 'How long an emailed sign-in code stays valid'),
  ('two_factor_max_attempts',            '5',  'integer', 'Wrong tries before a sign-in code is cancelled'),
  ('two_factor_resend_cooldown_seconds', '60', 'integer', 'Wait before another sign-in code can be sent'),
  ('two_factor_max_codes_per_window',    '5',  'integer', 'Most sign-in codes sent to one account per 15 minutes'),
  ('two_factor_pending_minutes',         '10', 'integer', 'Time allowed to finish the second step after the password'),
  ('two_factor_recovery_code_count',     '10', 'integer', 'Recovery codes in one set');