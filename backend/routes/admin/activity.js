// backend/routes/admin/activity.js
// Administrator-only Activity log (revision 9B), mounted at /api/admin/activity.

const express = require('express');
const { query } = require('express-validator');

const activityController = require('../../controllers/activityController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const day = (field) => query(field).optional({ values: 'falsy' })
  .isISO8601({ strict: true }).withMessage('Enter a valid date.')
  .isLength({ min: 10, max: 10 }).withMessage('Enter a valid date.');

router.get(
  '/',
  validate([
    query('q').optional().isString().isLength({ max: 100 }).withMessage('Use 100 characters at most.'),
    query('category').optional().isIn(['', 'accounts', 'students', 'enrollment', 'academics', 'system', 'signin'])
      .withMessage('Choose a category from the list.'),
    query('who').optional().isIn(['', 'admin', 'student', 'system']).withMessage('Choose who from the list.'),
    day('from'),
    day('to').custom((v, { req }) => !req.query.from || v >= req.query.from)
      .withMessage('The "to" date must be on or after the "from" date.'),
    query('page').optional().isInt({ min: 1, max: 100000 }).withMessage('Choose a valid page.'),
  ]),
  activityController.list
);

module.exports = router;