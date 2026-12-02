// backend/routes/admin/users.js
// Administrator-only account routes, mounted at /api/admin/users.

const express = require('express');
const { body, param, query } = require('express-validator');

const userController = require('../../controllers/userController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));

const userIdRule = param('userId').isInt({ min: 1 }).withMessage('Invalid account.');
const reasonRule = body('reason').trim()
  .isLength({ min: 5 }).withMessage('Please give a short reason (at least 5 characters).')
  .isLength({ max: 300 }).withMessage('Keep the reason under 300 characters.');

router.get(
  '/',
  validate([
    query('search').optional().isString().withMessage('Invalid search.').isLength({ max: 100 }).withMessage('Search is too long.'),
    query('role').optional({ values: 'falsy' }).isString().isIn(['admin', 'student']).withMessage('Unknown role.'),
    query('status').optional({ values: 'falsy' }).isString().isIn(['invited', 'active', 'deactivated']).withMessage('Unknown status.'),
    query('page').optional().isInt({ min: 1, max: 100000 }).withMessage('Invalid page.'),
  ]),
  userController.list
);

router.get('/:userId', validate([userIdRule]), userController.detail);
router.post('/:userId/deactivate', validate([userIdRule, reasonRule]), userController.deactivate);
router.post('/:userId/reactivate', validate([userIdRule, reasonRule]), userController.reactivate);
router.post('/:userId/reset-two-factor', validate([userIdRule, reasonRule]), userController.resetTwoFactor);

module.exports = router;