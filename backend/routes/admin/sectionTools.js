// backend/routes/admin/sectionTools.js
// Administrator only, mounted at /api/admin/section-tools.
//   POST /plan                                 preview "Create several sections"
//   POST /batch                                create several sections at once
//   POST /sections/:sectionId/load-curriculum  add all fitting subjects to a section
//   PUT  /classes/:classId/instructor          optional instructor name of a class

const express = require('express');
const { body, param } = require('express-validator');

const sectionToolsController = require('../../controllers/sectionToolsController');
const { MAX_SECTIONS } = require('../../services/sectionToolsService');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const batchRules = [
  body('termId').isInt({ min: 1 }).withMessage('Choose an academic term.'),
  body('programId').isInt({ min: 1 }).withMessage('Choose a program.'),
  body('yearLevel').isInt({ min: 1, max: 4 }).withMessage('Choose a year level.'),
  body('count').isInt({ min: 1, max: MAX_SECTIONS }).withMessage(`Make 1 to ${MAX_SECTIONS} sections at a time.`),
  body('capacity').isInt({ min: 1, max: 200 }).withMessage('Capacity must be 1 to 200.'),
  body('prefix').isString().withMessage('Enter a name prefix, e.g. BSIT 1-').isLength({ min: 1, max: 29 })
    .withMessage('The prefix must be 1 to 29 characters.'),
  body('addSubjects').optional().isBoolean({ strict: true }).withMessage('Invalid choice.'),
];

router.post('/plan', validate(batchRules), sectionToolsController.plan);
router.post('/batch', validate(batchRules), sectionToolsController.batch);
router.post(
  '/sections/:sectionId/load-curriculum',
  validate([param('sectionId').isInt({ min: 1 }).withMessage('Invalid section.')]),
  sectionToolsController.loadCurriculum
);

router.put(
  '/classes/:classId/instructor',
  validate([
    param('classId').isInt({ min: 1 }).withMessage('Invalid class.'),
    body('instructorName').optional({ values: 'null' }).isString().withMessage('Enter a name.')
      .isLength({ max: 120 }).withMessage('Use 120 characters at most.'),
  ]),
  sectionToolsController.setInstructor
);

module.exports = router;