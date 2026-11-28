// backend/services/passwordResetService.js
// "Forgot password?" workflow:
//   1. Person enters their email -> if an ACTIVE account exists, a
//      single-use reset link (valid 30 minutes) is emailed.
//      The reply is the same either way, so the form can't be used to
//      discover which emails are registered.
//   2. Person opens the link and chooses a new password.
//   3. All older sessions of that account are signed out automatically
//      (requireAuth compares password_changed_at with the sign-in time).

const env = require('../config/env');
const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { generateToken, hashToken, normalizeEmail, checkPasswordStrength } = require('../utils/security');
const { hashPassword } = require('../utils/passwords');
const { logAudit } = require('../utils/audit');
const { getSettings } = require('./settingsService');
const { sendMail } = require('./mailService');

const INVALID_LINK =
  'This password reset link is invalid, has expired, or has already been used. Please request a new one.';

/** Public: always resolves the same way, whether or not the email exists. */
async function requestReset(rawEmail, req) {
  const email = normalizeEmail(rawEmail);
  const [[user]] = await pool.query(
    "SELECT id, email, display_name FROM users WHERE email = ? AND status = 'active'",
    [email]
  );
  if (!user) {
    await logAudit({
      action: 'password_reset.requested_unknown', entityType: 'user',
      summary: 'Password reset requested for an unknown or inactive email', req,
    });
    return; // same reply as success
  }

  const s = await getSettings(['password_reset_expiry_minutes', 'registrar_email']);
  const minutes = s.password_reset_expiry_minutes || 30;
  const token = generateToken();

  await withTransaction(async (conn) => {
    // Any older unused link stops working.
    await conn.query(
      'UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL',
      [user.id]
    );
    await conn.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
       VALUES (?, ?, NOW() + INTERVAL ? MINUTE)`,
      [user.id, hashToken(token), minutes]
    );
    await logAudit(
      {
        actorUserId: user.id, action: 'password_reset.requested', entityType: 'user',
        entityId: user.id, summary: 'Password reset link requested', req,
      },
      conn
    );
  });

  const link = `${env.appBaseUrl}/pages/auth/reset-password.html#token=${token}`;
  await sendMail({
    to: user.email,
    subject: 'Reset your IskoolarLink password',
    text: [
      `Hello ${user.display_name},`,
      '',
      'We received a request to reset your IskoolarLink password.',
      'Open this link to choose a new password:',
      link,
      '',
      `The link works once and expires in ${minutes} minutes.`,
      'If you did not ask for this, ignore this email. Your password stays the same.',
      `Questions? Contact ${s.registrar_email}.`,
    ].join('\n'),
  });
}

/** Finds a usable reset token (optionally locking it in a transaction). */
async function findValidToken(token, conn = pool, lock = false) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) throw new AppError(400, INVALID_LINK);

  const [[row]] = await conn.query(
    `SELECT t.id, t.user_id, t.used_at, (t.expires_at <= NOW()) AS is_expired,
            u.email, u.display_name, u.status
       FROM password_reset_tokens t
       JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = ? ${lock ? 'FOR UPDATE' : ''}`,
    [hashToken(token)]
  );
  if (!row || row.used_at || Number(row.is_expired) === 1 || row.status !== 'active') {
    throw new AppError(400, INVALID_LINK);
  }
  return row;
}

/** Public: lets the reset page show "for name@example.com" before the form. */
async function checkResetToken(token) {
  const row = await findValidToken(token);
  return { email: row.email };
}

/** Public: sets the new password and uses up the link. */
async function resetPassword(token, password, req) {
  const row = await withTransaction(async (conn) => {
    const found = await findValidToken(token, conn, true);

    const problems = checkPasswordStrength(password, { email: found.email, name: found.display_name });
    if (problems.length > 0) {
      throw new AppError(400, 'Please choose a stronger password.', { password: problems.join(' ') });
    }
    const passwordHash = await hashPassword(password);

    await conn.query(
      `UPDATE users SET password_hash = ?, password_changed_at = NOW(),
                        failed_login_count = 0, locked_until = NULL
        WHERE id = ?`,
      [passwordHash, found.user_id]
    );
    await conn.query('UPDATE password_reset_tokens SET used_at = NOW() WHERE id = ?', [found.id]);
    await logAudit(
      {
        actorUserId: found.user_id, action: 'password_reset.completed', entityType: 'user',
        entityId: found.user_id, summary: 'Password changed using a reset link', req,
      },
      conn
    );
    return found;
  });

  // A heads-up email, in case it wasn't the account owner.
  const { registrar_email: registrarEmail } = await getSettings(['registrar_email']);
  await sendMail({
    to: row.email,
    subject: 'Your IskoolarLink password was changed',
    text: [
      `Hello ${row.display_name},`,
      '',
      'Your IskoolarLink password was just changed, and all other signed-in devices were signed out.',
      `If you did not do this, contact the registrar immediately at ${registrarEmail}.`,
    ].join('\n'),
  });
  return { email: row.email };
}

module.exports = { requestReset, checkResetToken, resetPassword };