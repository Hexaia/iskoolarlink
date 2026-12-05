// backend/routes/admin/invitations.js
// Administrator-only invitation routes, mounted at /api/admin/invitations.
// Used by the User Management screen.

const express = require('express');
const { body, param } = require('express-validator');

const invitationController = require('../../controllers/invitationController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { normalizeStudentNumber } = require('../../utils/normalize');
const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));

const nameRule = (field, label, required = true) => {
  const chain = body(field).trim();
  return required
    ? chain.notEmpty().withMessage(`${label} is required.`).isLength({ max: 80 }).withMessage(`${label} is too long.`)
    : chain.optional({ values: 'falsy' }).isLength({ max: 80 }).withMessage(`${label} is too long.`);
};
const userIdRule = param('userId').isInt({ min: 1 }).withMessage('Invalid account.');

router.get('/', invitationController.list);

router.post(
  '/',
  validate([
    body('role').optional({ values: 'falsy' }).isIn(['student', 'admin'])
      .withMessage('Choose Student or Administrator.'),
    nameRule('firstName', 'First name'),
    nameRule('middleName', 'Middle name', false),
    nameRule('lastName', 'Last name'),
    body('email').trim().isEmail().withMessage('Enter a valid email address.')
      .isLength({ max: 191 }).withMessage('That email is too long.'),
      body('studentNumber').optional({ values: 'falsy' }).customSanitizer(normalizeStudentNumber),  
      body('positionTitle').optional({ values: 'falsy' }).trim()
      .isLength({ max: 100 }).withMessage('Position title is too long.'),
  ]),
  invitationController.create
);

router.post('/:userId/resend', validate([userIdRule]), invitationController.resend);
router.post('/:userId/revoke', validate([userIdRule]), invitationController.revoke);

module.exports = router;