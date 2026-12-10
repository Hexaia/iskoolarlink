// backend/controllers/authController.js
// Turns sign-in / sign-out web requests into service calls and replies.
// Controllers deal with req/res and the session; services hold the rules.
//
// Signing in has two steps (two-factor authentication):
//   1. POST /api/auth/login        password correct -> a 6-digit code is
//                                  emailed; the session only holds
//                                  "pending2fa", which opens nothing.
//   2. POST /api/auth/2fa/verify   (or /2fa/recovery) -> the real session
//                                  is created and the dashboard opens.

const env = require('../config/env');
const authService = require('../services/authService');
const twoFactorService = require('../services/twoFactorService');
const agreementService = require('../services/agreementService');
const { getSettings } = require('../services/settingsService');
const { getCsrfToken } = require('../middleware/csrf');
const { logAudit } = require('../utils/audit');
const AppError = require('../utils/AppError');

// Where each role lands after signing in.
const HOME_PAGE = {
  admin: '/pages/admin/dashboard.html',
  student: '/pages/student/dashboard.html',
};
const SIGN_IN_PAGE = '/pages/auth/sign-in.html';
const VERIFY_PAGE = '/pages/auth/verify.html';
const RECOVERY_PAGE = '/pages/auth/recovery-codes.html';
const AGREEMENTS_PAGE = '/pages/auth/agreements.html';

// express-session uses callbacks; these wrap them so we can use await.
const regenerateSession = (req) =>
  new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
const saveSession = (req) =>
  new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
const destroySession = (req) => new Promise((resolve) => req.session.destroy(() => resolve()));

/** POST /api/auth/login  body: { identifier, password, rememberMe } (the role comes from the account) */
async function login(req, res) {
  const { identifier, password, rememberMe } = req.body;

  const user = await authService.login({ identifier, password, req });
  const rules = await twoFactorService.getRules();

  // Brand-new session ID ("session fixation" protection). It holds only
  // the pending second step, which no protected page accepts.
  await regenerateSession(req);
  req.session.pending2fa = {
    userId: user.id,
    role: user.role,
    email: user.email,
    displayName: user.displayName,
    rememberMe: Boolean(rememberMe),
    startedAt: Date.now(),
  };
  req.session.cookie.maxAge = rules.pendingMinutes * 60 * 1000;

  // Email the code. If one was sent moments ago (cooldown) or too many
  // were sent, the person still goes to the code page and sees why.
  let twoFactor;
  try {
    twoFactor = await twoFactorService.sendCode(user, req);
  } catch (error) {
    if (!(error instanceof AppError) || error.statusCode !== 429) throw error;
    twoFactor = {
      maskedEmail: twoFactorService.maskEmail(user.email),
      notice: error.message,
      resendInSeconds: (error.details && error.details.retryAfterSeconds) || rules.cooldownSeconds,
    };
  }

  const csrfToken = getCsrfToken(req);
  await saveSession(req);

  res.json({
    ok: true,
    twoFactorRequired: true,
    twoFactor,
    csrfToken,
    redirectTo: VERIFY_PAGE,
  });
}

/** The pending second step, or a 401 when it is missing or too old. */
async function getPending(req) {
  const pending = req.session && req.session.pending2fa;
  if (!pending) throw new AppError(401, 'Your sign-in has ended. Please sign in again.');
  const rules = await twoFactorService.getRules();
  if (Date.now() - pending.startedAt > rules.pendingMinutes * 60 * 1000) {
    await destroySession(req);
    throw new AppError(401, 'Your sign-in took too long. Please sign in again.');
  }
  return pending;
}

/**
 * Where a freshly signed-in person goes: first the User Agreement and
 * Data Privacy Notice (at EVERY sign-in, until this session confirms it,
 * and whenever a new version is not accepted yet), then their recovery
 * codes (if they have none), then their dashboard.
 */
async function nextPageAfterSignIn(user, { confirmed = false } = {}) {
  if (!confirmed && (await agreementService.hasCurrent(user.role))) return AGREEMENTS_PAGE;
  if ((await agreementService.pendingFor(user.id, user.role)).length) return AGREEMENTS_PAGE;
  const { total } = await twoFactorService.recoveryStatus(user.id);
  return total === 0 ? RECOVERY_PAGE : HOME_PAGE[user.role];
}

/** Second step passed: turn the pending session into a real one. */
async function finishSignIn(req, res, pending, extra = {}) {
  const user = await authService.completeLogin(pending.userId, req);

  const settings = await getSettings(['session_idle_timeout_minutes', 'remember_me_days']);
  const idleMinutes = settings.session_idle_timeout_minutes || 30;
  const rememberDays = settings.remember_me_days || 30;

  // New session ID again, now for the signed-in user.
  await regenerateSession(req);
  req.session.userId = user.id;
  req.session.role = user.role;
  req.session.authenticatedAt = Date.now();
  req.session.agreementsConfirmed = false; // shown again at every sign-in
  req.session.cookie.maxAge = pending.rememberMe
    ? rememberDays * 24 * 60 * 60 * 1000
    : idleMinutes * 60 * 1000;

  const csrfToken = getCsrfToken(req);
  await saveSession(req);

  // No recovery codes yet: show them once before the dashboard.
    const redirectTo = await nextPageAfterSignIn(user);

  res.json({ ok: true, user, csrfToken, redirectTo, ...extra });
}

/** GET /api/auth/2fa/status - what the code page shows. */
async function twoFactorStatus(req, res) {
  const pending = await getPending(req);
  res.json({
    ok: true,
    maskedEmail: twoFactorService.maskEmail(pending.email),
    role: pending.role,
  });
}

/** POST /api/auth/2fa/verify  { code } */
async function verifyTwoFactor(req, res) {
  const pending = await getPending(req);
  await twoFactorService.verifyCode(pending.userId, req.body.code, req);
  await finishSignIn(req, res, pending);
}

/** POST /api/auth/2fa/recovery  { code } */
async function useRecoveryCode(req, res) {
  const pending = await getPending(req);
  const { remaining } = await twoFactorService.useRecoveryCode(
    { id: pending.userId, email: pending.email, displayName: pending.displayName },
    req.body.code,
    req
  );
  await finishSignIn(req, res, pending, { recoveryCodesLeft: remaining });
}

/** POST /api/auth/2fa/resend */
async function resendTwoFactor(req, res) {
  const pending = await getPending(req);
  const result = await twoFactorService.sendCode(
    { id: pending.userId, email: pending.email, displayName: pending.displayName },
    req
  );
  res.json({ ok: true, ...result });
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

module.exports = {
  login,
  logout,
  twoFactorStatus,
  verifyTwoFactor,
  useRecoveryCode,
  resendTwoFactor,
  nextPageAfterSignIn,
  HOME_PAGE,
  SIGN_IN_PAGE,
};