// backend/services/userService.js
// User Management (A09): lists every portal account (both roles) and lets
// an administrator deactivate or reactivate one. Inviting, resending and
// revoking live in invitationService.js.
//
// Safety rules:
//   - an administrator cannot deactivate their own account
//   - the last active administrator can never be deactivated
//   - every change needs a reason and is written to the audit log
// A deactivated person is signed out on their next request, because
// requireAuth re-reads the account status every time.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');

const PAGE_SIZE = 10;

/**
 * One page of accounts, newest first.
 * @param filters { search?, role?: 'admin'|'student', status?: 'invited'|'active'|'deactivated', page? }
 */
async function listAccounts({ search = '', role = '', status = '', page = 1 } = {}) {
  const where = [];
  const params = [];

  if (role) {
    where.push('u.role = ?');
    params.push(role);
  }
  if (status) {
    where.push('u.status = ?');
    params.push(status);
  }
  if (search) {
    // Escape % and _ so they are searched for literally.
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push('(u.display_name LIKE ? OR u.email LIKE ? OR s.student_number LIKE ?)');
    params.push(like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total
       FROM users u LEFT JOIN students s ON s.user_id = u.id
     ${whereSql}`,
    params
  );

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, Number(page) || 1), pageCount);

  const [rows] = await pool.query(
    `SELECT u.id, u.role, u.email, u.display_name AS name, u.position_title AS positionTitle,
            u.status, u.last_login_at AS lastLoginAt, u.created_at AS createdAt,
            s.student_number AS studentNumber
       FROM users u LEFT JOIN students s ON s.user_id = u.id
     ${whereSql}
      ORDER BY FIELD(u.status, 'active', 'invited', 'deactivated'), u.created_at DESC, u.id DESC
      LIMIT ? OFFSET ?`,
    [...params, PAGE_SIZE, (safePage - 1) * PAGE_SIZE]
  );

  return { accounts: rows, total, page: safePage, pageCount, pageSize: PAGE_SIZE };
}

/** Everything the "Manage" panel shows for one account. */
async function getAccount(userId) {
  const [[account]] = await pool.query(
    `SELECT u.id, u.role, u.email, u.display_name AS name, u.position_title AS positionTitle,
            u.status, u.last_login_at AS lastLoginAt, u.created_at AS createdAt,
            (u.locked_until IS NOT NULL AND u.locked_until > NOW()) AS isLocked,
            s.student_number AS studentNumber, s.classification,
            creator.display_name AS createdByName
       FROM users u
       LEFT JOIN students s ON s.user_id = u.id
       LEFT JOIN users creator ON creator.id = u.created_by
      WHERE u.id = ?`,
    [userId]
  );
  if (!account) throw new AppError(404, 'Account not found.');
  account.isLocked = Number(account.isLocked) === 1;

  // The latest invitation link, for invited accounts.
  const [[invitation]] = await pool.query(
    `SELECT status, sent_at AS sentAt, expires_at AS expiresAt, (expires_at <= NOW()) AS isExpired
       FROM invitations WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
    [userId]
  );
  if (invitation) {
    // A pending link whose time is up counts as expired.
    if (invitation.status === 'pending' && Number(invitation.isExpired) === 1) invitation.status = 'expired';
    delete invitation.isExpired;
  }

  // Recent account history from the audit log.
  const [history] = await pool.query(
    `SELECT a.action, a.summary, a.created_at AS createdAt, actor.display_name AS actorName
       FROM audit_logs a LEFT JOIN users actor ON actor.id = a.actor_user_id
      WHERE a.entity_type = 'user' AND a.entity_id = ?
      ORDER BY a.id DESC
      LIMIT 8`,
    [userId]
  );

  return { account, invitation: invitation || null, history };
}

/** Locks and loads an account inside a transaction. */
async function lockAccount(conn, userId) {
  const [[account]] = await conn.query(
    'SELECT id, role, status, display_name FROM users WHERE id = ? FOR UPDATE',
    [userId]
  );
  if (!account) throw new AppError(404, 'Account not found.');
  return account;
}

/** Admin action: block an active account from signing in. */
async function deactivateAccount(userId, reason, adminUserId, req) {
  if (userId === adminUserId) {
    throw new AppError(409, 'You cannot deactivate your own account.');
  }
  return withTransaction(async (conn) => {
    const account = await lockAccount(conn, userId);
    if (account.status !== 'active') {
      throw new AppError(409, account.status === 'invited'
        ? 'This account is not active yet. Revoke the invitation instead.'
        : 'This account is already deactivated.');
    }

    if (account.role === 'admin') {
      // Lock every active admin row so two admins can't deactivate each other at once.
      const [admins] = await conn.query(
        "SELECT id FROM users WHERE role = 'admin' AND status = 'active' FOR UPDATE"
      );
      if (admins.length <= 1) {
        throw new AppError(409, 'This is the last active administrator, so it cannot be deactivated.');
      }
    }

    await conn.query("UPDATE users SET status = 'deactivated' WHERE id = ?", [userId]);
    await logAudit(
      {
        actorUserId: adminUserId, action: 'user.deactivated', entityType: 'user', entityId: userId,
        summary: `Deactivated ${account.display_name}`,
        details: { reason, changes: [{ label: 'Account status', before: 'Active', after: 'Deactivated' }] }, req,
      },
      conn
    );
    return { status: 'deactivated' };
  });
}

/** Admin action: let a deactivated account sign in again. */
async function reactivateAccount(userId, reason, adminUserId, req) {
  return withTransaction(async (conn) => {
    const account = await lockAccount(conn, userId);
    if (account.status !== 'deactivated') {
      throw new AppError(409, 'Only a deactivated account can be reactivated.');
    }
    // Clear any old lockout so the person starts fresh.
    await conn.query(
      "UPDATE users SET status = 'active', failed_login_count = 0, locked_until = NULL WHERE id = ?",
      [userId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'user.reactivated', entityType: 'user', entityId: userId,
        summary: `Reactivated ${account.display_name}`,
        details: { reason, changes: [{ label: 'Account status', before: 'Deactivated', after: 'Active' }] }, req,
      },
      conn
    );
    return { status: 'active' };
  });
}

module.exports = { listAccounts, getAccount, deactivateAccount, reactivateAccount, PAGE_SIZE };