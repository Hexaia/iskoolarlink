// backend/routes/admin/reports.js
// Administrator-only reports, mounted at /api/admin/reports.
//   GET /options?termId=               terms and the sections of a term
//   GET /departments?termId=           enrollees per department (JSON)
//   GET /departments/pdf?termId=       ... as a PDF download
//   GET /programs?termId=              enrollees per program (JSON)
//   GET /programs/pdf?termId=          ... as a PDF download
//   GET /sections/:sectionId           class list of one section (JSON)
//   GET /sections/:sectionId/pdf       ... as a PDF download

const express = require('express');
const { param, query } = require('express-validator');

const reportController = require('../../controllers/reportController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const termRule = query('termId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Invalid term.');
const sectionRule = param('sectionId').isInt({ min: 1 }).withMessage('Invalid section.');

router.get('/options', validate([termRule]), reportController.options);
router.get('/departments', validate([termRule]), reportController.departments);
router.get('/departments/pdf', validate([termRule]), reportController.departmentsPdf);
router.get('/programs', validate([termRule]), reportController.programs);
router.get('/programs/pdf', validate([termRule]), reportController.programsPdf);
router.get('/sections/:sectionId', validate([sectionRule]), reportController.section);
router.get('/sections/:sectionId/pdf', validate([sectionRule]), reportController.sectionPdf);

module.exports = router;