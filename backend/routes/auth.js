// backend/routes/auth.js
// Authentication routes, mounted at /api/auth. None of these require
// being signed in, except /me. All POST routes still need the CSRF token.

const express = require('express');
const { body } = require('express-validator');

const authController = require('../controllers/authController');
const invitationController = require('../controllers/invitationController');
const passwordResetController = require('../controllers/passwordResetController');
const { getCsrfToken } = require('../middleware/csrf');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { loginLimiter, emailLimiter, twoFactorLimiter } = require('../middleware/rateLimit');
const router = express.Router();

// Reusable rules for the token and new-password fields.
const tokenRule = body('token')
  .isString().withMessage('The link is incomplete.')
  .matches(/^[a-f0-9]{64}$/).withMessage('The link is incomplete or damaged. Copy the full link from the email.');
const newPasswordRules = [
  body('password').isString().notEmpty().withMessage('Enter a new password.'),
  body('confirmPassword')
    .custom((value, { req }) => value === req.body.password)
    .withMessage('The two passwords do not match.'),
];

// GET /api/auth/csrf - gives the page its CSRF token.
router.get('/csrf', (req, res) => {
  res.json({ ok: true, csrfToken: getCsrfToken(req) });
});

// GET /api/auth/me - who is signed in? (401 if nobody)
router.get('/me', requireAuth, (req, res) => {
  res.json({ ok: true, user: req.user });
});

// POST /api/auth/login - sign in from the Student or Administrator tab.
router.post(
  '/login',
  loginLimiter,
  validate([
    body('identifier')
      .trim()
      .notEmpty().withMessage('Email, Student ID or control number is required.')
      .isLength({ max: 191 }).withMessage('That is too long to be an email, Student ID or control number.'),
    body('password')
      .notEmpty().withMessage('Password is required.')
      .isLength({ max: 200 }).withMessage('That password is too long.'),
    // One sign-in form for everyone (revision 8): the role comes from the
    // account. An old page that still sends "portal" is simply ignored.
    body('rememberMe').optional().isBoolean().toBoolean(),
  ]),
  authController.login
);

// ---------- Two-factor step (after a correct password) ----------
// GET  /2fa/status    the masked email shown on the code page
// POST /2fa/verify    { code }  the 6-digit emailed code
// POST /2fa/recovery  { code }  a one-time recovery code
// POST /2fa/resend              email a new code (cooldown + limits)
router.get('/2fa/status', authController.twoFactorStatus);
router.post(
  '/2fa/verify',
  twoFactorLimiter,
  validate([
    body('code').isString().trim().matches(/^\d{6}$/).withMessage('Enter the 6-digit code from the email.'),
  ]),
  authController.verifyTwoFactor
);
router.post(
  '/2fa/recovery',
  twoFactorLimiter,
  validate([
    body('code').isString().trim().isLength({ min: 10, max: 20 }).withMessage('Enter a recovery code like ABCDE-FGHJK.'),
  ]),
  authController.useRecoveryCode
);
router.post('/2fa/resend', authController.resendTwoFactor);

// POST /api/auth/logout
router.post('/logout', authController.logout);

// ---------- Forgot / reset password ----------
router.post(
  '/forgot-password',
  emailLimiter,
  validate([
    body('email').trim().isEmail().withMessage('Enter the email address you use to sign in.'),
  ]),
  passwordResetController.forgot
);
router.post('/reset-password/check', validate([tokenRule]), passwordResetController.check);
router.post(
  '/reset-password',
  loginLimiter,
  validate([tokenRule, ...newPasswordRules]),
  passwordResetController.reset
);

// ---------- Accepting an invitation ----------
router.post('/invitations/check', validate([tokenRule]), invitationController.check);
router.post(
  '/invitations/accept',
  loginLimiter,
  validate([tokenRule, ...newPasswordRules]),
  invitationController.accept
);

module.exports = router;