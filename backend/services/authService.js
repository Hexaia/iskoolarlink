// backend/services/authService.js
// The sign-in rules. The controller handles the web request/response;
// this file decides whether a sign-in is allowed.

const { pool } = require('../config/db');
const AppError = require('../utils/AppError');
const { hashPassword, verifyPassword } = require('../utils/passwords');
const { normalizeStudentNumber } = require('../utils/normalize');
const { normalizeEmail, isStudentNumber } = require('../utils/security');
const { getSettings } = require('./settingsService');
const { logAudit } = require('../utils/audit');

// One message for "no such account" AND "wrong password", so an
// attacker can't use the sign-in form to find out which emails exist.
// (Wording from the design's "We couldn't sign you in." dialog.)
const INVALID_CREDENTIALS =
    'Your email, Student ID, control number, or password is incorrect. Check your details and try again.';

// When no account matches, we still run bcrypt against a dummy hash so
// the reply takes the same time as a real wrong password.
let dummyHashPromise = null;
function getDummyHash() {
  if (!dummyHashPromise) dummyHashPromise = hashPassword(`dummy-${Date.now()}-${Math.random()}`);
  return dummyHashPromise;
}

/**
 * Finds the account from what was typed (one sign-in form for everyone,
 * revision 8). The role is never chosen; it comes from the account:
 *   an email               → that account, student or administrator
 *                            (emails are unique, so there is never a mix-up)
 *   a student number       → a student (2026-00142 or 202600142)
 *   a control number       → a freshman applicant without a student number yet
 */
async function findAccount(identifier) {
  const typed = String(identifier || '').trim();
  // Students sign in with their email, their student number, or - only
  // while they don't have a student number yet (a freshman applicant) -
  // the control number they received when they passed the entrance exam.
  let where = 'u.email = ?';
  let value = normalizeEmail(typed);
  if (isStudentNumber(typed)) {
    where = 's.student_number = ?';
    value = normalizeStudentNumber(typed); // "202600142" works like "2026-00142"
  } else if (!typed.includes('@') && /^[A-Za-z0-9][A-Za-z0-9-]{2,29}$/.test(typed)) {
    where = 's.admission_number = ? AND s.student_number IS NULL';
    value = typed.toUpperCase();
  }

  const [rows] = await pool.query(
    `SELECT u.id, u.role, u.email, u.password_hash, u.status, u.display_name,
            u.position_title, u.failed_login_count,
            (u.locked_until IS NOT NULL AND u.locked_until > NOW()) AS is_locked,
            TIMESTAMPDIFF(MINUTE, NOW(), u.locked_until) AS lock_minutes_left,
            s.id AS student_id, s.student_number, s.is_archived
       FROM users u
       LEFT JOIN students s ON s.user_id = u.id
      WHERE ${where}`,
    [value]
  );
  return rows[0] || null;
}

/** Counts a wrong password; locks the account when the limit is reached. */
async function recordFailedAttempt(account, req) {
  const settings = await getSettings(['login_max_failed_attempts', 'login_lock_minutes']);
  const maxAttempts = settings.login_max_failed_attempts || 5;
  const lockMinutes = settings.login_lock_minutes || 15;
  const attempts = account.failed_login_count + 1;

  if (attempts >= maxAttempts) {
    await pool.query(
      'UPDATE users SET failed_login_count = 0, locked_until = NOW() + INTERVAL ? MINUTE WHERE id = ?',
      [lockMinutes, account.id]
    );
    await logAudit({
      actorUserId: account.id,
      action: 'auth.account_locked',
      entityType: 'user',
      entityId: account.id,
      summary: `Sign-in locked for ${lockMinutes} minutes after ${attempts} failed attempts`,
      req,
    });
  } else {
    await pool.query('UPDATE users SET failed_login_count = ? WHERE id = ?', [attempts, account.id]);
    await logAudit({
      actorUserId: account.id,
      action: 'auth.login_failed',
      entityType: 'user',
      entityId: account.id,
      summary: `Failed sign-in (attempt ${attempts} of ${maxAttempts})`,
      req,
    });
  }
}

/**
 * Checks the credentials. Returns the signed-in user's public details,
 * or throws an AppError with a message that is safe to show.
 */
async function login({ identifier, password, req }) {
  const account = await findAccount(identifier);

  if (!account) {
    await verifyPassword(password, await getDummyHash()); // equal timing
    await logAudit({
      action: 'auth.login_failed',
      entityType: 'user',
            summary: 'Failed sign-in: no matching account',
      details: { identifier: String(identifier).slice(0, 100) },
      req,
    });
    throw new AppError(401, INVALID_CREDENTIALS);
  }

  if (Number(account.is_locked) === 1) {
    const minutes = Math.max(1, Number(account.lock_minutes_left) + 1);
    throw new AppError(
      423,
      `Too many failed sign-in attempts. Please try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`
    );
  }

  // Invited accounts have no password yet, so this also fails for them.
  const passwordOk = await verifyPassword(password, account.password_hash);
  if (!passwordOk) {
    await recordFailedAttempt(account, req);
    throw new AppError(401, INVALID_CREDENTIALS);
  }

  // The password was right; only now do we explain account problems.
  if (account.status !== 'active') {
    throw new AppError(403, 'This account has been deactivated. Please contact the registrar.');
  }
  if (account.role === 'student' && (!account.student_id || Number(account.is_archived) === 1)) {
    throw new AppError(403, 'Your student record is not active. Please contact the registrar.');
  }

   
  await pool.query(
    'UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?',
    [account.id]
  );
  await logAudit({
    actorUserId: account.id,
    action: 'auth.password_ok',
    entityType: 'user',
    entityId: account.id,
    summary: `${account.display_name} entered the correct password; sign-in code next`,
    req,
  });

  return {
    id: account.id,
    role: account.role,
    email: account.email,
    displayName: account.display_name,
    positionTitle: account.position_title,
    studentNumber: account.student_number || null,
  };
}


async function completeLogin(userId, req) {
  const [[account]] = await pool.query(
    `SELECT u.id, u.role, u.email, u.status, u.display_name, u.position_title,
            s.id AS student_id, s.student_number, s.is_archived
       FROM users u
       LEFT JOIN students s ON s.user_id = u.id
      WHERE u.id = ?`,
    [userId]
  );
  if (!account || account.status !== 'active') {
    throw new AppError(403, 'This account can no longer sign in. Please contact the registrar.');
  }
  if (account.role === 'student' && (!account.student_id || Number(account.is_archived) === 1)) {
    throw new AppError(403, 'Your student record is not active. Please contact the registrar.');
  }

  await pool.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [account.id]);
  await logAudit({
    actorUserId: account.id,
    action: 'auth.login',
    entityType: 'user',
    entityId: account.id,
    summary: `${account.display_name} signed in (two-factor verified)`,
    req,
  });

  return {
    id: account.id,
    role: account.role,
    email: account.email,
    displayName: account.display_name,
    positionTitle: account.position_title,
    studentNumber: account.student_number || null,
  };
}

module.exports = { login, completeLogin, INVALID_CREDENTIALS };