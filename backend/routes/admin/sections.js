// backend/routes/admin/sections.js
// Administrator-only routes for Classes and sections,
// mounted at /api/admin/sections.

const express = require('express');
const { body, param } = require('express-validator');

const sectionController = require('../../controllers/sectionController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));

const sectionIdRule = param('sectionId').isInt({ min: 1 }).withMessage('Invalid section.');
const nameRule = body('name').isString().withMessage('Section name is required.').trim()
  .isLength({ min: 2, max: 30 }).withMessage('Section name must be 2 to 30 characters.')
  .matches(/^[A-Za-z0-9 .\-]+$/).withMessage('Use letters, numbers, spaces, dots and dashes only, e.g. BSIT 1-A.');
const capacityRule = body('capacity').isInt({ min: 1, max: 200 }).withMessage('Capacity must be 1 to 200.').toInt();

router.get('/options', sectionController.options);
router.get('/', sectionController.list);

router.post(
  '/',
  validate([
    body('termId').isInt({ min: 1 }).withMessage('Choose an academic term.').toInt(),
    body('programId').isInt({ min: 1 }).withMessage('Choose a program.').toInt(),
    body('yearLevel').isInt({ min: 1, max: 4 }).withMessage('Choose a year level.').toInt(),
    nameRule,
    capacityRule,
  ]),
  sectionController.create
);

router.get('/:sectionId', validate([sectionIdRule]), sectionController.detail);

router.patch(
  '/:sectionId',
  validate([
    sectionIdRule,
    nameRule,
    capacityRule,
    body('isActive').isBoolean({ strict: true }).withMessage('Invalid status.'),
  ]),
  sectionController.update
);

router.get('/:sectionId/eligible', validate([sectionIdRule]), sectionController.eligible);
router.post(
  '/:sectionId/assign',
  validate([sectionIdRule, body('enrollmentId').isInt({ min: 1 }).withMessage('Choose a student.')]),
  sectionController.assign
);

module.exports = router;