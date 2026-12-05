// backend/routes/admin/subjectTools.js
// Administrator only, mounted at /api/admin/subject-tools.
//   GET  /curriculum/:programId   subjects grouped by year and semester
//   POST /bulk                    change many subjects at once
//   GET  /import/template         CSV template for importing subjects
//   POST /import/preview          check a CSV file, save nothing
//   POST /import                  save the good rows of a CSV file

const express = require('express');
const { body, param } = require('express-validator');

const subjectToolsController = require('../../controllers/subjectToolsController');
const { BULK_MAX } = require('../../services/subjectToolsService');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

// A CSV file is sent as-is (not JSON), with its own 2 MB limit.
const readCsv = express.text({ type: () => true, limit: '2mb' });

router.get('/curriculum/:programId', validate([
  param('programId').isInt({ min: 1 }).withMessage('Choose a program.'),
]), subjectToolsController.curriculum);

router.post('/bulk', validate([
  body('ids').isArray({ min: 1, max: BULK_MAX }).withMessage(`Select 1 to ${BULK_MAX} subjects.`),
  body('ids.*').isInt({ min: 1 }).withMessage('Invalid subject.'),
  body('action').isIn(['activate', 'deactivate', 'place', 'program']).withMessage('Choose what to change.'),
  body('yearLevel').if(body('action').equals('place')).isInt({ min: 1, max: 6 }).withMessage('Choose a year level.'),
  body('semester').if(body('action').equals('place')).isIn(['first', 'second', 'midyear']).withMessage('Choose a semester.'),
  body('programId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Choose a program.'),
]), subjectToolsController.bulk);

router.get('/import/template', subjectToolsController.importTemplate);
router.post('/import/preview', readCsv, subjectToolsController.importPreview);
router.post('/import', readCsv, subjectToolsController.importCsv);

module.exports = router;