// backend/routes/account.js
// A signed-in person's own account (administrators and students),
// mounted at /api/account.

const express = require('express');
const { body } = require('express-validator');

const accountController = require('../controllers/accountController');
const { requireAuth, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { loginLimiter } = require('../middleware/rateLimit');

const router = express.Router();
router.use(requireAuth);

// POST /api/account/password - change my password.
// loginLimiter slows down anyone guessing the current password.
router.post(
  '/password',
  loginLimiter,
  validate([
    body('currentPassword').isString().withMessage('Enter your current password.')
      .notEmpty().withMessage('Enter your current password.')
      .isLength({ max: 200 }).withMessage('That password is too long.'),
    body('password').isString().withMessage('Enter a new password.')
      .notEmpty().withMessage('Enter a new password.')
      .isLength({ max: 200 }).withMessage('That password is too long.'),
    body('confirmPassword')
      .custom((value, { req }) => value === req.body.password)
      .withMessage('The two passwords do not match.'),
  ]),
  accountController.changePassword
);

// Email preferences: students only (Account settings → Notifications).
router.get('/preferences', requireRole('student'), accountController.preferences);
router.put(
  '/preferences',
  requireRole('student'),
  validate([
    body('notifyStatusUpdates').isBoolean({ strict: true }).withMessage('Choose on or off.'),
    body('notifyDocumentUpdates').isBoolean({ strict: true }).withMessage('Choose on or off.'),
  ]),
  accountController.updatePreferences
);

// Two-factor authentication (both roles): status and new recovery codes.
// loginLimiter slows down anyone guessing the password here too.
router.get('/two-factor', accountController.twoFactor);
router.post(
  '/two-factor/recovery-codes',
  loginLimiter,
  validate([
    body('password').optional().isString().isLength({ max: 200 }).withMessage('That password is too long.'),
  ]),
  accountController.createRecoveryCodes
);

module.exports = router;