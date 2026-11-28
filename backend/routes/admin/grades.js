// backend/routes/admin/grades.js
// Administrator-only grade encoding, mounted at /api/admin/grades.

const express = require('express');
const { body, param, query } = require('express-validator');

const gradeController = require('../../controllers/gradeController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const SPECIALS = ['INC', 'DRP'];
const classIdRule = param('classId').isInt({ min: 1 }).withMessage('Invalid class.');
const gradeIdRule = param('gradeId').isInt({ min: 1 }).withMessage('Invalid grade.');

/** A percentage: 0 to 100 with at most two decimals, e.g. 87.5 or 96.65. */
const isPercentage = (v) => /^\d{1,3}(\.\d{1,2})?$/.test(String(v)) && Number(v) >= 0 && Number(v) <= 100;

router.get(
  '/classes',
  validate([query('termId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Invalid term.')]),
  gradeController.listClasses
);

router.get('/classes/:classId', validate([classIdRule]), gradeController.getClass);

router.put(
  '/classes/:classId',
  validate([
    classIdRule,
    body('entries').isArray({ min: 1, max: 300 }).withMessage('Nothing to save.'),
    body('entries.*.enrollmentSubjectId').isInt({ min: 1 }).withMessage('Invalid student.').toInt(),
    body('entries.*.specialStatus').optional({ values: 'falsy' }).isIn(SPECIALS).withMessage('Choose INC or DRP.'),
    body('entries.*.percentage').optional({ values: 'null' })
      .custom((v) => v === '' || isPercentage(v))
      .withMessage('Enter 0 to 100, with up to two decimals.'),
  ]),
  gradeController.saveDrafts
);

router.post('/classes/:classId/release', validate([classIdRule]), gradeController.release);

router.post(
  '/:gradeId/correct',
  validate([
    gradeIdRule,
    body('specialStatus').optional({ values: 'falsy' }).isIn(SPECIALS).withMessage('Choose INC or DRP.'),
    body('percentage')
      .custom((v, { req }) => Boolean(req.body.specialStatus) || isPercentage(v))
      .withMessage('Enter 0 to 100, with up to two decimals.'),
    body('reason').isString().withMessage('Give the reason for the correction.').trim()
      .isLength({ min: 10 }).withMessage('Give the reason for the correction (at least 10 characters).')
      .isLength({ max: 1000 }).withMessage('Keep the reason under 1000 characters.'),
  ]),
  gradeController.correct
);

router.get('/:gradeId/history', validate([gradeIdRule]), gradeController.history);

module.exports = router;