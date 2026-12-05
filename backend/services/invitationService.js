// backend/services/invitationService.js
// The invitation workflow (Phase 2 decision Q1, extended in Phase 4):
//   1. Admin enters a name, email and role (Student or Administrator)
//   2. A user (status "invited", no password) + a single-use invitation
//      are created. Students also get a student record (classification
//      "applicant") with a Student ID; administrators get a position title.
//   3. An email with a secret link is sent
//   4. The person opens the link and sets a password -> account active
// Admins can resend (new link, old one stops working) or revoke.

const env = require('../config/env');
const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { normalizeStudentNumber } = require('../utils/normalize');
const { generateToken, hashToken, normalizeEmail, isStudentNumber, checkPasswordStrength } =
  require('../utils/security');
const { hashPassword } = require('../utils/passwords');
const { nextStudentNumber } = require('../utils/idGenerator');
const { logAudit } = require('../utils/audit');
const { getSettings } = require('./settingsService');
const { sendMail } = require('./mailService');

const INVALID_LINK =
  'This invitation link is invalid, has expired, or has already been used. Please ask the registrar for a new invitation.';

function formatManila(date) {
  return new Date(date).toLocaleString('en-PH', {
    timeZone: 'Asia/Manila', dateStyle: 'long', timeStyle: 'short',
  });
}

/** Creates a new pending invitation row and returns the secret token. */
async function issueInvitation(conn, userId, createdBy) {
  const { invitation_expiry_hours: hours = 72 } = await getSettings(['invitation_expiry_hours']);
  const token = generateToken();
  const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);

  // Only one link may work at a time: retire any older pending link.
  await conn.query(
    `UPDATE invitations SET status = 'revoked', revoked_at = NOW(), revoked_by = ?
      WHERE user_id = ? AND status = 'pending'`,
    [createdBy, userId]
  );
  const [result] = await conn.query(
    `INSERT INTO invitations (user_id, token_hash, status, expires_at, created_by)
     VALUES (?, ?, 'pending', ?, ?)`,
    [userId, hashToken(token), expiresAt, createdBy]
  );
  return { token, invitationId: result.insertId, expiresAt, hours };
}

/** Sends (or, in console mode, prints) the invitation email. */
async function sendInvitationEmail({ role, email, firstName, studentNumber, positionTitle, token, expiresAt, hours }) {
  const s = await getSettings(['campus_university_name', 'campus_name', 'registrar_email']);
  const link = `${env.appBaseUrl}/pages/auth/accept-invitation.html#token=${token}`;
  const isAdmin = role === 'admin';

  const text = [
    `Hello ${firstName},`,
    '',
    isAdmin
      ? `You have been invited to the IskoolarLink administrator portal of ${s.campus_university_name} – ${s.campus_name}.`
      : `The Office of the Registrar of ${s.campus_university_name} – ${s.campus_name} has created your IskoolarLink student portal account.`,
    '',
    isAdmin ? `Role: Administrator${positionTitle ? ` (${positionTitle})` : ''}` : `Student ID: ${studentNumber}`,
    `Sign-in email: ${email}`,
    '',
    'Open this link to set your password and activate your account:',
    link,
    '',
    `This link works once and expires in ${hours} hours (${formatManila(expiresAt)}).`,
    isAdmin
      ? 'After activating your account, sign in on the Administrator tab.'
      : 'After activating your account, sign in and complete your enrollment application.',
    '',
    `If you did not expect this email, you can ignore it or contact ${s.registrar_email}.`,
  ].join('\n');

  return sendMail({
    to: email,
    subject: `Your IskoolarLink ${isAdmin ? 'administrator ' : ''}account – ${s.campus_university_name} ${s.campus_name}`,
    text,
  });
}

/**
 * Admin action: invite a new student (applicant) or administrator.
 * @param data { role, firstName, middleName, lastName, email,
 *               studentNumber? (students), positionTitle? (administrators) }
 */
async function createInvitation(data, adminUserId, req) {
  const role = data.role === 'admin' ? 'admin' : 'student';
  const email = normalizeEmail(data.email);
  const firstName = String(data.firstName).trim();
  const middleName = data.middleName ? String(data.middleName).trim() : null;
  const lastName = String(data.lastName).trim();
  const displayName = `${firstName} ${lastName}`;
  const typedNumber = role === 'student' && data.studentNumber ? normalizeStudentNumber(data.studentNumber) : '';
  const positionTitle = role === 'admin' && data.positionTitle ? String(data.positionTitle).trim() : null;

  if (typedNumber && !isStudentNumber(typedNumber)) {
    throw new AppError(400, 'Student ID must look like 2026-00142.', { studentNumber: 'Use the format 2026-00142.' });
  }

  const created = await withTransaction(async (conn) => {
    const [existing] = await conn.query('SELECT id FROM users WHERE email = ? FOR UPDATE', [email]);
    if (existing.length > 0) {
      throw new AppError(409, 'An account with this email already exists.', { email: 'This email is already registered.' });
    }

    let studentNumber = null;
    if (role === 'student') {
      studentNumber = typedNumber;
      if (studentNumber) {
        const [taken] = await conn.query('SELECT id FROM students WHERE student_number = ?', [studentNumber]);
        if (taken.length > 0) {
          throw new AppError(409, 'That Student ID is already in use.', { studentNumber: 'Already in use.' });
        }
      } else {
        studentNumber = await nextStudentNumber(conn);
      }
    }

    const [userResult] = await conn.query(
      `INSERT INTO users (role, email, password_hash, status, display_name, position_title, created_by)
       VALUES (?, ?, NULL, 'invited', ?, ?, ?)`,
      [role, email, displayName, positionTitle, adminUserId]
    );
    const userId = userResult.insertId;

    let studentId = null;
    if (role === 'student') {
            // Extra details come from Student Management's "Add new student" form.
      const p = data.profile || {};
      const [studentResult] = await conn.query(
        `INSERT INTO students (user_id, student_number, classification, first_name, middle_name, last_name,
                               birth_date, gender, contact_number, home_address, emergency_contact_name,
                               emergency_contact_relationship, emergency_contact_number,
                               department_id, program_id, year_level)
         VALUES (?, ?, 'applicant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, studentNumber, firstName, middleName, lastName,
          p.birthDate || null, p.gender || null, p.contactNumber || null, p.homeAddress || null,
          p.emergencyName || null, p.emergencyRelationship || null, p.emergencyNumber || null,
          p.departmentId || null, p.programId || null, p.yearLevel || null]
      );
      studentId = studentResult.insertId;
    }

    const invite = await issueInvitation(conn, userId, adminUserId);

    await logAudit(
      {
        actorUserId: adminUserId,
        action: 'invitation.created',
        entityType: 'user',
        entityId: userId,
        summary: role === 'admin'
          ? `Invited ${displayName} as an administrator`
          : `Invited ${displayName} (${studentNumber})`,
        details: { role, email, studentNumber, positionTitle, invitationId: invite.invitationId },
        req,
      },
      conn
    );

    return { userId, studentId, studentNumber, ...invite };
  });

  // Email goes out only after the transaction is saved.
  const mail = await sendInvitationEmail({
    role, email, firstName, studentNumber: created.studentNumber, positionTitle,
    token: created.token, expiresAt: created.expiresAt, hours: created.hours,
  });

  return {
    userId: created.userId,
    role,
    studentId: created.studentId,
    studentNumber: created.studentNumber,
    email,
    expiresAt: created.expiresAt,
    emailDelivered: mail.delivered,
  };
}

/** Loads an invited account that may receive a new link. */
async function loadInvitedAccount(conn, userId) {
  const [[account]] = await conn.query(
    `SELECT u.id, u.email, u.status, u.role, u.display_name, u.position_title,
            s.first_name, s.last_name, s.student_number
       FROM users u LEFT JOIN students s ON s.user_id = u.id
      WHERE u.id = ? FOR UPDATE`,
    [userId]
  );
  if (!account) throw new AppError(404, 'Account not found.');
  // Administrators have no student record: take their names from display_name.
  if (!account.first_name) {
    const parts = account.display_name.split(' ');
    account.last_name = parts.length > 1 ? parts.pop() : '';
    account.first_name = parts.join(' ');
  }
  if (account.status !== 'invited') {
    throw new AppError(409, 'This account is already active, so it cannot receive an invitation.');
  }
  return account;
}

/** Admin action: send a fresh link (the previous link stops working). */
async function resendInvitation(userId, adminUserId, req) {
  const result = await withTransaction(async (conn) => {
    const account = await loadInvitedAccount(conn, userId);
    const invite = await issueInvitation(conn, userId, adminUserId);
    await logAudit(
      {
        actorUserId: adminUserId, action: 'invitation.resent', entityType: 'user', entityId: userId,
        summary: `Resent invitation to ${account.display_name}`, req,
      },
      conn
    );
    return { account, invite };
  });

  const mail = await sendInvitationEmail({
    role: result.account.role, email: result.account.email, firstName: result.account.first_name,
    studentNumber: result.account.student_number, positionTitle: result.account.position_title,
    ...result.invite,
  });
  return { expiresAt: result.invite.expiresAt, emailDelivered: mail.delivered };
}

/** Admin action: cancel the pending link. The account stays "invited". */
async function revokeInvitation(userId, adminUserId, req) {
  return withTransaction(async (conn) => {
    const account = await loadInvitedAccount(conn, userId);
    const [result] = await conn.query(
      `UPDATE invitations SET status = 'revoked', revoked_at = NOW(), revoked_by = ?
        WHERE user_id = ? AND status = 'pending'`,
      [adminUserId, userId]
    );
    if (result.affectedRows === 0) throw new AppError(409, 'There is no pending invitation to revoke.');
    await logAudit(
      {
        actorUserId: adminUserId, action: 'invitation.revoked', entityType: 'user', entityId: userId,
        summary: `Revoked invitation for ${account.display_name}`, req,
      },
      conn
    );
    return { revoked: true };
  });
}

/**
 * Finds the pending invitation for a token. Marks it expired if its time
 * is up. Use `conn` + lock=true inside a transaction when accepting.
 */
async function findValidInvitation(token, conn = pool, lock = false) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) throw new AppError(400, INVALID_LINK);

  const [[invite]] = await conn.query(
    `SELECT i.id, i.user_id, i.status, (i.expires_at <= NOW()) AS is_expired,
            u.email, u.status AS user_status, u.display_name, u.role, u.position_title,
            s.first_name, s.last_name, s.student_number
       FROM invitations i
       JOIN users u ON u.id = i.user_id
       LEFT JOIN students s ON s.user_id = u.id
      WHERE i.token_hash = ? ${lock ? 'FOR UPDATE' : ''}`,
    [hashToken(token)]
  );
  if (!invite || invite.status !== 'pending' || invite.user_status !== 'invited') {
    throw new AppError(400, INVALID_LINK);
  }
  if (Number(invite.is_expired) === 1) {
    await conn.query("UPDATE invitations SET status = 'expired' WHERE id = ?", [invite.id]);
    throw new AppError(400, INVALID_LINK);
  }
  return invite;
}

/** Public: what the accept-invitation page shows before the form. */
async function checkInvitation(token) {
  const invite = await findValidInvitation(token);
  // Administrators have no student record: split display_name instead.
  const parts = invite.display_name.split(' ');
  const lastName = invite.last_name ?? (parts.length > 1 ? parts.pop() : '');
  const firstName = invite.first_name ?? parts.join(' ');
  return {
    role: invite.role,
    email: invite.email,
    firstName,
    lastName,
    studentNumber: invite.student_number,   // null for administrators
    positionTitle: invite.position_title,   // null for students
  };
}

/** Public: the applicant sets a password; the account becomes active. */
async function acceptInvitation(token, password, req) {
  return withTransaction(async (conn) => {
    const invite = await findValidInvitation(token, conn, true);

    const problems = checkPasswordStrength(password, { email: invite.email, name: invite.display_name });
    if (problems.length > 0) {
      throw new AppError(400, 'Please choose a stronger password.', { password: problems.join(' ') });
    }
    const passwordHash = await hashPassword(password);

    await conn.query(
      `UPDATE users SET password_hash = ?, status = 'active', password_changed_at = NOW(),
                        failed_login_count = 0, locked_until = NULL
        WHERE id = ?`,
      [passwordHash, invite.user_id]
    );
    await conn.query(
      "UPDATE invitations SET status = 'accepted', accepted_at = NOW() WHERE id = ?",
      [invite.id]
    );
    await logAudit(
      {
        actorUserId: invite.user_id, action: 'invitation.accepted', entityType: 'user',
        entityId: invite.user_id, summary: `${invite.display_name} activated their account`, req,
      },
      conn
    );
    return { role: invite.role, email: invite.email, studentNumber: invite.student_number };
  });
}

/** Admin list: invited accounts (both roles) and the state of their latest link. */
async function listInvitedApplicants() {
  const [rows] = await pool.query(
    `SELECT u.id AS userId, u.role, u.email, u.display_name AS name, s.student_number AS studentNumber,
            i.status AS invitationStatus, i.expires_at AS expiresAt, i.sent_at AS sentAt
       FROM users u
       LEFT JOIN students s ON s.user_id = u.id
       LEFT JOIN invitations i ON i.id = (
            SELECT MAX(i2.id) FROM invitations i2 WHERE i2.user_id = u.id)
      WHERE u.status = 'invited'
      ORDER BY u.created_at DESC
      LIMIT 200`
  );
  return rows;
}

module.exports = {
  createInvitation,
  resendInvitation,
  revokeInvitation,
  checkInvitation,
  acceptInvitation,
  listInvitedApplicants,
};