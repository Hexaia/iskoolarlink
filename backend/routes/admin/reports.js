// backend/routes/admin/reports.js
// Administrator-only reports, mounted at /api/admin/reports.
//   GET /options?termId=               terms and the sections of a term
//   GET /departments?termId=           enrollees per department (JSON)
//   GET /departments/pdf?termId=       ... as a PDF download
//   GET /programs?termId=              enrollees per program (JSON)
//   GET /programs/pdf?termId=          ... as a PDF download
//   GET /sections/:sectionId           class list of one section (JSON)
//   GET /sections/:sectionId/pdf       ... as a PDF download
//   GET /students?termId=              enrolled students, one page of 25 (JSON)
//   GET /students/pdf?termId=          ... every matching student as a PDF
// Optional filters on every report (revision 12): departmentId, programId,
// yearLevel, sectionStatus (with | without), q (search text), page.

const express = require('express');
const { param, query } = require('express-validator');

const reportController = require('../../controllers/reportController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const termRule = query('termId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Invalid term.');
const sectionRule = param('sectionId').isInt({ min: 1 }).withMessage('Invalid section.');
const filterRules = [
  query('departmentId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Choose a department from the list.'),
  query('programId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Choose a program from the list.'),
  query('yearLevel').optional({ values: 'falsy' }).isInt({ min: 1, max: 6 }).withMessage('Choose a year level from the list.'),
  query('sectionStatus').optional({ values: 'falsy' }).isIn(['with', 'without']).withMessage('Choose a section status from the list.'),
  query('q').optional().isString().isLength({ max: 100 }).withMessage('Use 100 characters at most.'),
  query('page').optional({ values: 'falsy' }).isInt({ min: 1, max: 100000 }).withMessage('Choose a valid page.'),
];

router.get('/options', validate([termRule]), reportController.options);
router.get('/departments', validate([termRule, ...filterRules]), reportController.departments);
router.get('/departments/pdf', validate([termRule, ...filterRules]), reportController.departmentsPdf);
router.get('/programs', validate([termRule, ...filterRules]), reportController.programs);
router.get('/programs/pdf', validate([termRule, ...filterRules]), reportController.programsPdf);
router.get('/sections/:sectionId', validate([sectionRule, ...filterRules]), reportController.section);
router.get('/sections/:sectionId/pdf', validate([sectionRule, ...filterRules]), reportController.sectionPdf);
router.get('/students', validate([termRule, ...filterRules]), reportController.students);
router.get('/students/pdf', validate([termRule, ...filterRules]), reportController.studentsPdf);

module.exports = router;