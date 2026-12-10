// backend/middleware/auth.js
// Access guards placed in front of private routes:
//   requireAuth        - must be signed in with an active account
//   requireRole(role)  - must ALSO have the given role
// These run on the SERVER for every request. Hiding a button in the
// page is never enough; these checks are the real protection.

const { pool } = require('../config/db');
const AppError = require('../utils/AppError');
const agreementService = require('../services/agreementService');

// Until this sign-in has confirmed the User Agreement and Data Privacy
// Notice (asked at EVERY sign-in), and while a new version is not accepted
// yet, only these calls work. Everything else answers 403.
const AGREEMENTS_PAGE = '/pages/auth/agreements.html';
const ALLOWED_WHILE_PENDING = ['/api/agreements', '/api/auth/me'];

/** Ends the session and reports why. */
function endSession(req, next, message) {
  req.session.destroy(() => next(new AppError(401, message)));
}

async function requireAuth(req, res, next) {
  const userId = req.session && req.session.userId;
  if (!userId) {
    return next(new AppError(401, 'Please sign in to continue.'));
  }

  // Re-read the account on every request, so a deactivated account or a
  // changed password takes effect immediately, not at the next sign-in.
  const [rows] = await pool.query(
    `SELECT u.id, u.role, u.email, u.status, u.display_name, u.position_title,
            u.password_changed_at,
            s.id AS student_id, s.student_number, s.classification, s.is_archived
       FROM users u
       LEFT JOIN students s ON s.user_id = u.id
      WHERE u.id = ?`,
    [userId]
  );
  const user = rows[0];

  if (!user || user.status !== 'active') {
    return endSession(req, next, 'Your account is not active. Please contact the registrar.');
  }
  if (user.role === 'student' && (!user.student_id || user.is_archived)) {
    return endSession(req, next, 'Your student record is not active. Please contact the registrar.');
  }
  // If the password changed after this session signed in (for example,
  // after a password reset), this older session must sign in again.
  if (
    user.password_changed_at &&
    new Date(user.password_changed_at).getTime() > Number(req.session.authenticatedAt || 0)
  ) {
    return endSession(req, next, 'Your password was changed. Please sign in again.');
  }

  req.user = {
    id: user.id,
    role: user.role,
    email: user.email,
    displayName: user.display_name,
    positionTitle: user.position_title,
    studentId: user.student_id || null,
    studentNumber: user.student_number || null,
    classification: user.classification || null,
  };

    // The User Agreement and Data Privacy Notice must be accepted before
  // anything else: once per sign-in, and again for any new version.
  const path = req.originalUrl.split('?')[0];
  const mustConfirm = req.session.agreementsConfirmed === true
    ? await agreementService.hasPending(user.id, user.role)
    : await agreementService.hasCurrent(user.role);
  if (!ALLOWED_WHILE_PENDING.some((p) => path === p || path.startsWith(`${p}/`)) && mustConfirm) {
    return next(new AppError(403, 'Please read and accept the User Agreement and Data Privacy Notice to continue.', {
      agreementsRequired: true,
      redirectTo: AGREEMENTS_PAGE,
    }));
  }
  return next();
}

/**
 * Use after requireAuth. Example: router.use(requireAuth, requireRole('admin'))
 */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(new AppError(403, 'You do not have permission to access this page.'));
    }
    return next();
  };
}

module.exports = { requireAuth, requireRole, AGREEMENTS_PAGE };