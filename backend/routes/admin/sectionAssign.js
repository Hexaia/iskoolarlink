// backend/routes/admin/sectionAssign.js
// Administrator only, mounted at /api/admin/section-assign.
//   POST /sections/:sectionId   seat several ticked students in one section
//   POST /plan                  preview "Distribute students" (saves nothing)
//   POST /distribute            seat every waiting student the preview placed

const express = require('express');
const { body, param } = require('express-validator');

const sectionAssignController = require('../../controllers/sectionAssignController');
const { MAX_AT_ONCE } = require('../../services/sectionAssignService');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const planRules = [
  body('termId').isInt({ min: 1 }).withMessage('Choose an academic term.'),
  body('programId').isInt({ min: 1 }).withMessage('Choose a program.'),
  body('yearLevel').isInt({ min: 1, max: 4 }).withMessage('Choose a year level.'),
  body('mode').optional().isIn(['even', 'fill']).withMessage('Choose how to place students.'),
];

router.post('/sections/:sectionId', validate([
  param('sectionId').isInt({ min: 1 }).withMessage('Invalid section.'),
  body('enrollmentIds').isArray({ min: 1, max: MAX_AT_ONCE }).withMessage(`Tick 1 to ${MAX_AT_ONCE} students.`),
  body('enrollmentIds.*').isInt({ min: 1 }).withMessage('Invalid student.'),
]), sectionAssignController.assignMany);
router.post('/plan', validate(planRules), sectionAssignController.plan);
router.post('/distribute', validate(planRules), sectionAssignController.distribute);

module.exports = router;