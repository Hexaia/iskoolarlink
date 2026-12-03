// backend/routes/admin/records.js
// Administrator only, mounted at /api/admin/records.
// :kind is "students" (official student records) or "admissions"
// (admitted freshmen with control numbers).
//   GET  /:kind               list (search, filter, pages)
//   GET  /:kind/template      empty CSV with the headings
//   POST /:kind/preview       check a CSV file, save nothing
//   POST /:kind/import        save the good rows of a CSV file
//   POST /:kind               add one record
//   PUT  /:kind/:id           edit one record

const express = require('express');
const { param, query } = require('express-validator');

const recordController = require('../../controllers/recordController');
const recordService = require('../../services/recordService');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const kindRule = param('kind').isIn(recordService.KINDS).withMessage('Unknown record type.');

// A CSV file is sent as-is (not JSON), so it gets its own, larger size
// limit: 2 MB is about 20,000 rows, well above the 5,000-row maximum.
const readCsv = express.text({ type: () => true, limit: '2mb' });

router.get('/:kind', validate([
  kindRule,
  query('q').optional().isString().isLength({ max: 100 }),
  query('filter').optional().isString().isLength({ max: 20 }),
  query('page').optional().isInt({ min: 1, max: 100000 }),
]), recordController.list);

router.get('/:kind/template', validate([kindRule]), recordController.template);
router.post('/:kind/preview', readCsv, validate([kindRule]), recordController.preview);
router.post('/:kind/import', readCsv, validate([kindRule]), recordController.importCsv);

// One record from the form. Detailed checks (formats, program, dates) are
// in recordService.checkRecord, shared with the CSV import.
router.post('/:kind', validate([kindRule]), recordController.add);
router.put('/:kind/:id', validate([kindRule, param('id').isInt({ min: 1 }).withMessage('Invalid record.')]), recordController.update);

module.exports = router;