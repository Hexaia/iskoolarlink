// backend/services/accountService.js
// Things a signed-in person does to their OWN account (both roles):
// for now, changing the password ("Update password" in Settings).

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { hashPassword, verifyPassword } = require('../utils/passwords');
const { checkPasswordStrength } = require('../utils/security');
const { getSettings } = require('./settingsService');
const { sendMail } = require('./mailService');

/**
 * Checks the current password, then saves the new one. Every OTHER
 * signed-in device is signed out (see middleware/auth.js); the controller
 * keeps this session signed in.
 */
async function changePassword(userId, currentPassword, newPassword, req) {
  const user = await withTransaction(async (conn) => {
    const [[row]] = await conn.query(
      'SELECT id, email, display_name, password_hash FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!row) throw new AppError(404, 'Account not found.');

    if (!(await verifyPassword(currentPassword, row.password_hash))) {
      await logAudit(
        { actorUserId: userId, action: 'password.change_failed', entityType: 'user', entityId: userId,
          summary: 'Tried to change the password with a wrong current password', req },
        conn
      );
      throw new AppError(400, 'The current password is incorrect.', {
        currentPassword: 'The current password is incorrect.',
      });
    }
    if (currentPassword === newPassword) {
      throw new AppError(400, 'Choose a new password.', {
        password: 'The new password must be different from the current one.',
      });
    }
    const problems = checkPasswordStrength(newPassword, { email: row.email, name: row.display_name });
    if (problems.length > 0) {
      throw new AppError(400, 'Please choose a stronger password.', { password: problems.join(' ') });
    }

    await conn.query(
      'UPDATE users SET password_hash = ?, password_changed_at = NOW() WHERE id = ?',
      [await hashPassword(newPassword), userId]
    );
    await logAudit(
      { actorUserId: userId, action: 'password.changed', entityType: 'user', entityId: userId,
        summary: 'Changed own password', req },
      conn
    );
    return row;
  });

  // A heads-up email, in case it wasn't the account owner.
  try {
    const { registrar_email: registrarEmail } = await getSettings(['registrar_email']);
    await sendMail({
      to: user.email,
      subject: 'Your IskoolarLink password was changed',
      text: [
        `Hello ${user.display_name},`,
        '',
        'Your IskoolarLink password was just changed, and all other signed-in devices were signed out.',
        `If you did not do this, contact the registrar immediately at ${registrarEmail}.`,
      ].join('\n'),
    });
  } catch (error) {
    console.error('Could not send the password-changed email:', error.message);
  }
}

/** Student email preferences (Account settings → Notifications). */
async function getPreferences(userId) {
  const [[row]] = await pool.query(
    'SELECT email, notify_status_updates, notify_document_updates FROM users WHERE id = ?',
    [userId]
  );
  if (!row) throw new AppError(404, 'Account not found.');
  return {
    email: row.email,
    notifyStatusUpdates: Number(row.notify_status_updates) === 1,
    notifyDocumentUpdates: Number(row.notify_document_updates) === 1,
  };
}

async function updatePreferences(userId, { notifyStatusUpdates, notifyDocumentUpdates }, req) {
  await withTransaction(async (conn) => {
    await conn.query(
      'UPDATE users SET notify_status_updates = ?, notify_document_updates = ? WHERE id = ?',
      [notifyStatusUpdates ? 1 : 0, notifyDocumentUpdates ? 1 : 0, userId]
    );
    await logAudit(
      { actorUserId: userId, action: 'preferences.updated', entityType: 'user', entityId: userId,
        summary: 'Updated notification preferences', details: { notifyStatusUpdates, notifyDocumentUpdates }, req },
      conn
    );
  });
  return getPreferences(userId);
}

module.exports = { changePassword, getPreferences, updatePreferences };