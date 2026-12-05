// backend/utils/security.js
// Small, reusable security helpers. No database access here, so each
// function is easy to test on its own.

const crypto = require('crypto');

/**
 * Creates a long random token for invitation and password-reset links.
 * 32 random bytes = 64 hex characters: impossible to guess.
 */
function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Turns a token into a SHA-256 hash (64 hex characters).
 * Only the HASH is saved in the database. If someone ever copied the
 * database, they still could not use the links, because the real token
 * exists only inside the email.
 */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Checks a new password against the IskoolarLink rules (from the
 * Account settings design, S07). Returns a list of problems; an empty
 * list means the password is acceptable.
 */
function checkPasswordStrength(password, { email, name } = {}) {
  const problems = [];
  const value = typeof password === 'string' ? password : '';

  if (value.length < 12) problems.push('Use at least 12 characters.');
  // bcrypt only looks at the first 72 bytes, so very long passwords are cut.
  if (Buffer.byteLength(value, 'utf8') > 72) problems.push('Use at most 72 characters.');
  if (!/[A-Z]/.test(value)) problems.push('Add an uppercase letter.');
  if (!/[a-z]/.test(value)) problems.push('Add a lowercase letter.');
  if (!/[0-9]/.test(value)) problems.push('Add a number.');
  if (!/[^A-Za-z0-9]/.test(value)) problems.push('Add a symbol, such as ! @ # or -.');

  // Don't allow the password to contain the person's email name.
  const lower = value.toLowerCase();
  const emailName = email ? String(email).split('@')[0].toLowerCase() : '';
  if (emailName.length >= 4 && lower.includes(emailName)) {
    problems.push('Do not include your email address in your password.');
  }
  if (name) {
    const parts = String(name).toLowerCase().split(/\s+/).filter((p) => p.length >= 4);
    if (parts.some((p) => lower.includes(p))) {
      problems.push('Do not include your name in your password.');
    }
  }
  return problems;
}

/** Trims spaces and lowercases an email so "Ana@X.edu " and "ana@x.edu" match. */

const { normalizeStudentNumber } = require('./normalize');function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/** True for student numbers in the format 2026-00142 (also typed as 202600142). */
function isStudentNumber(value) {
  return /^\d{4}-\d{5}$/.test(normalizeStudentNumber(value));
}

/**
 * Compares two strings in constant time (always takes the same time),
 * so an attacker can't learn a secret by measuring how fast we reject it.
 */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
  generateToken,
  hashToken,
  checkPasswordStrength,
  normalizeEmail,
  isStudentNumber,
  safeEqual,
};