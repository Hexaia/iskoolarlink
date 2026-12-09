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

/** Looks like a grade, e.g. 1, 1.5 or 1.25 (the service checks it is in the CvSU table). */
const looksLikeGrade = (v) => /^\d(\.\d{1,2})?$/.test(String(v).trim());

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
    body('entries.*.grade').optional({ values: 'null' })
      .custom((v) => v === '' || looksLikeGrade(v))
      .withMessage('Enter a grade such as 1.25, or choose INC or DRP.'),
  ]),
  gradeController.saveDrafts
);

router.post('/classes/:classId/release', validate([classIdRule]), gradeController.release);

router.post(
  '/:gradeId/correct',
  validate([
    gradeIdRule,
    body('specialStatus').optional({ values: 'falsy' }).isIn(SPECIALS).withMessage('Choose INC or DRP.'),
    body('grade')
      .custom((v, { req }) => Boolean(req.body.specialStatus) || looksLikeGrade(v ?? ''))
      .withMessage('Enter a grade such as 1.25, or choose INC or DRP.'),
    body('reason').isString().withMessage('Give the reason for the correction.').trim()
      .isLength({ min: 10 }).withMessage('Give the reason for the correction (at least 10 characters).')
      .isLength({ max: 1000 }).withMessage('Keep the reason under 1000 characters.'),
  ]),
  gradeController.correct
);

router.get('/:gradeId/history', validate([gradeIdRule]), gradeController.history);

module.exports = router;