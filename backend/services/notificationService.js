// backend/services/notificationService.js
// The header bell: list a user's notifications and mark them as read.
// Other modules create notifications with notify() (used from Phase 4).

const env = require('../config/env');
const { pool } = require('../config/db');
const { getSetting } = require('./settingsService');
const { sendMail } = require('./mailService');

// Notifications about a student's own application. Settings → "Notify
// students when their application status changes" turns these off.
const STUDENT_STATUS_TYPES = ['application_status', 'document_review', 'section_assigned'];

/** Latest notifications for one user (newest first). */
async function listForUser(userId, limit = 20) {
  const [rows] = await pool.query(
    `SELECT id, type, title, body, link_url AS linkUrl, is_read AS isRead, created_at AS createdAt
       FROM notifications
      WHERE user_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?`,
    [userId, limit]
  );
  return rows.map((row) => ({ ...row, isRead: Boolean(row.isRead) }));
}

/** Marks every unread notification of this user as read. */
async function markAllRead(userId) {
  const [result] = await pool.query(
    'UPDATE notifications SET is_read = 1, read_at = NOW() WHERE user_id = ? AND is_read = 0',
    [userId]
  );
  return result.affectedRows;
}

/**
 * Creates a notification for a user. Pass a transaction connection as
 * `db` when it belongs to a larger change (e.g. approving an application).
 */
async function notify({ userId, type, title, body = null, linkUrl = null }, db = pool) {
  if (STUDENT_STATUS_TYPES.includes(type)
      && !(await getSetting('notify_students_status_change', true))) {
    return; // turned off in Settings
  }
  await db.query(
    'INSERT INTO notifications (user_id, type, title, body, link_url) VALUES (?, ?, ?, ?, ?)',
    [userId, type, title, body, linkUrl]
  );

  // Also email the student, if they chose that in Account settings.
  // Inside a transaction the email waits until the change is saved.
  if (EMAIL_PREFERENCE[type]) {
    const send = () => emailStudent({ userId, type, title, body, linkUrl });
    if (db !== pool && typeof db.afterCommit === 'function') db.afterCommit(send);
    else await send();
  }
}

// Which Account settings box controls the email for each notification type.
const EMAIL_PREFERENCE = {
  application_status: 'notify_status_updates',  // "Enrollment and application status updates"
  section_assigned: 'notify_status_updates',
  document_review: 'notify_document_updates',   // "Document verification and resubmission requests"
};

/** Sends one notification as an email to a student who asked for it. */
async function emailStudent({ userId, type, title, body, linkUrl }) {
  try {
    const [[user]] = await pool.query(
      'SELECT email, display_name, role, status, notify_status_updates, notify_document_updates FROM users WHERE id = ?',
      [userId]
    );
    if (!user || user.role !== 'student' || user.status !== 'active') return;
    if (Number(user[EMAIL_PREFERENCE[type]]) !== 1) return; // the student turned these emails off
    await sendMail({
      to: user.email,
      subject: `IskoolarLink: ${title}`,
      text: [
        `Hello ${user.display_name},`,
        '',
        body || title,
        '',
        linkUrl ? `Open IskoolarLink: ${env.appBaseUrl}${linkUrl}` : `Open IskoolarLink: ${env.appBaseUrl}`,
        '',
        'You can choose which emails you receive in Settings → Notifications.',
      ].join('\n'),
    });
  } catch (error) {
    console.error('Could not email a notification to a student:', error.message);
  }
}

/**
 * Emails every active administrator about a newly submitted application,
 * if Settings → "Email administrators when a new application is
 * submitted" is on. A mail problem never undoes the submission.
 */
async function emailAdminsNewApplication({ referenceNo, studentName, resubmitted }) {
  try {
    if (!(await getSetting('notify_admins_new_application', true))) return;
    const [admins] = await pool.query(
      "SELECT email, display_name FROM users WHERE role = 'admin' AND status = 'active'"
    );
    for (const admin of admins) {
      await sendMail({
        to: admin.email,
        subject: resubmitted
          ? `Corrections submitted: ${referenceNo}`
          : `New enrollment application: ${referenceNo}`,
        text: [
          `Hello ${admin.display_name},`,
          '',
          resubmitted
            ? `${studentName} submitted corrections to enrollment application ${referenceNo}.`
            : `${studentName} submitted enrollment application ${referenceNo}.`,
          '',
          `Review it here: ${env.appBaseUrl}/pages/admin/applications.html`,
          '',
          'You receive this because "Email administrators when a new application is submitted" is on in Settings.',
        ].join('\n'),
      });
    }
  } catch (error) {
    console.error('Could not email administrators about a new application:', error.message);
  }
}

module.exports = { listForUser, markAllRead, notify, emailAdminsNewApplication };