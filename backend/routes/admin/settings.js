// backend/routes/admin/settings.js
// Administrator-only Institution settings, mounted at /api/admin/settings.

const express = require('express');
const { body } = require('express-validator');

const settingsController = require('../../controllers/settingsController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const optionalDate = (field) => body(field).optional({ values: 'falsy' })
  .isISO8601({ strict: true }).withMessage('Enter a valid date.')
  .isLength({ min: 10, max: 10 }).withMessage('Enter a valid date.');

router.get('/', settingsController.show);

router.put(
  '/calendar',
  validate([
    body('academicYear').isString().matches(/^\d{4}-\d{4}$/).withMessage('Choose an academic year.')
      .custom((v) => Number(v.slice(5)) === Number(v.slice(0, 4)) + 1).withMessage('Choose an academic year.')
      .custom((v) => Number(v.slice(0, 4)) >= 2000 && Number(v.slice(0, 4)) <= 2100).withMessage('Choose an academic year.'),
    body('semester').isIn(['first', 'second', 'midyear']).withMessage('Choose a semester.'),
    optionalDate('enrollmentOpens'),
    optionalDate('enrollmentCloses')
      .custom((v, { req }) => !req.body.enrollmentOpens || v >= req.body.enrollmentOpens)
      .withMessage('The closing date must be on or after the opening date.'),
    body('enrollmentStatus').isIn(['open', 'closed']).withMessage('Choose open or closed.')
      .custom((v, { req }) => v === 'closed' || (req.body.enrollmentOpens && req.body.enrollmentCloses))
      .withMessage('Set both enrollment dates before opening enrollment.'),
    body('defaultSectionCapacity').isInt({ min: 1, max: 200 })
      .withMessage('Capacity must be 1 to 200 students.').toInt(),
        // Blank = no limit (revision 7B).
    body('irregularMaxUnits').optional({ values: 'falsy' }).isFloat({ min: 1, max: 60 })
      .withMessage('Enter 1 to 60 units, or leave it blank for no limit.')
      .custom((v) => Number.isInteger(Number(v) * 2)).withMessage('Use whole or half units, e.g. 24 or 25.5.'),
  ]),
  settingsController.updateCalendar
);

router.put(
  '/notifications',
  validate([
    body('notifyAdminsNewApplication').isBoolean({ strict: true }).withMessage('Choose on or off.'),
    body('notifyStudentsStatusChange').isBoolean({ strict: true }).withMessage('Choose on or off.'),
  ]),
  settingsController.updateNotifications
);

router.put(
  '/institution',
  validate([
    body('universityName').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Enter the university name (up to 120 characters).'),
    body('campusName').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Enter the campus name (up to 120 characters).'),
    body('registrarOfficeName').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Enter the office name (up to 120 characters).'),
    body('registrarEmail').isString().trim().isEmail().withMessage('Enter a valid email address.')
      .isLength({ max: 191 }).withMessage('That email is too long.'),
    body('registrarOfficeHours').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Enter the office hours (up to 120 characters).'),
  ]),
  settingsController.updateInstitution
);

module.exports = router;