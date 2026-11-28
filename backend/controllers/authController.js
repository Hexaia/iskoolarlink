// backend/controllers/authController.js
// Turns sign-in / sign-out web requests into service calls and replies.
// Controllers deal with req/res and the session; services hold the rules.

const env = require('../config/env');
const authService = require('../services/authService');
const { getSettings } = require('../services/settingsService');
const { getCsrfToken } = require('../middleware/csrf');
const { logAudit } = require('../utils/audit');

// Where each role lands after signing in (pages built in Step 3.10).
const HOME_PAGE = {
  admin: '/pages/admin/dashboard.html',
  student: '/pages/student/dashboard.html',
};
const SIGN_IN_PAGE = '/pages/auth/sign-in.html';

// express-session uses callbacks; these wrap them so we can use await.
const regenerateSession = (req) =>
  new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
const saveSession = (req) =>
  new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
const destroySession = (req) => new Promise((resolve) => req.session.destroy(() => resolve()));

/** POST /api/auth/login  body: { identifier, password, portal, rememberMe } */
async function login(req, res) {
  const { identifier, password, portal, rememberMe } = req.body;

  const user = await authService.login({ identifier, password, portal, req });

  const settings = await getSettings(['session_idle_timeout_minutes', 'remember_me_days']);
  const idleMinutes = settings.session_idle_timeout_minutes || 30;
  const rememberDays = settings.remember_me_days || 30;

  // Brand-new session ID after sign-in. This blocks "session fixation":
  // an attacker who planted a session ID before sign-in can't reuse it.
  await regenerateSession(req);

  req.session.userId = user.id;
  req.session.role = user.role;
  req.session.authenticatedAt = Date.now();
  req.session.cookie.maxAge = rememberMe
    ? rememberDays * 24 * 60 * 60 * 1000
    : idleMinutes * 60 * 1000;

  // The new session needs its own CSRF token; send it to the page.
  const csrfToken = getCsrfToken(req);
  await saveSession(req);

  res.json({ ok: true, user, csrfToken, redirectTo: HOME_PAGE[user.role] });
}

/** POST /api/auth/logout */
async function logout(req, res) {
  const userId = req.session.userId;

  await destroySession(req);
  res.clearCookie('iskoolarlink.sid', { httpOnly: true, sameSite: 'lax', secure: env.isProduction });

  if (userId) {
    await logAudit({
      actorUserId: userId,
      action: 'auth.logout',
      entityType: 'user',
      entityId: userId,
      summary: 'Signed out',
      req,
    });
  }
  res.json({ ok: true, redirectTo: SIGN_IN_PAGE });
}

module.exports = { login, logout, HOME_PAGE, SIGN_IN_PAGE };