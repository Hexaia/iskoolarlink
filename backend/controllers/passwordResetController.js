// backend/controllers/passwordResetController.js
// Web layer for "Forgot password?" and the reset-password page.

const passwordResetService = require('../services/passwordResetService');
const { SIGN_IN_PAGE } = require('./authController');

/** POST /api/auth/forgot-password  { email } */
async function forgot(req, res) {
  await passwordResetService.requestReset(req.body.email, req);
  // Same reply whether or not the email exists (see the service).
  res.json({
    ok: true,
    message: 'If an active account uses that email, a password reset link has been sent to it.',
  });
}

/** POST /api/auth/reset-password/check  { token } */
async function check(req, res) {
  const result = await passwordResetService.checkResetToken(req.body.token);
  res.json({ ok: true, email: result.email });
}

/** POST /api/auth/reset-password  { token, password, confirmPassword } */
async function reset(req, res) {
  await passwordResetService.resetPassword(req.body.token, req.body.password, req);
  res.json({
    ok: true,
    message: 'Your password has been changed. Please sign in with your new password.',
    redirectTo: `${SIGN_IN_PAGE}?reset=1`,
  });
}

module.exports = { forgot, check, reset };
