// backend/routes/admin/departments.js
// Administrator-only routes for Departments and Programs,
// mounted at /api/admin/departments.

const express = require('express');
const { body, param } = require('express-validator');

const departmentController = require('../../controllers/departmentController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));

router.get('/', departmentController.list);

router.patch(
  '/:departmentId',
  validate([
    param('departmentId').isInt({ min: 1 }).withMessage('Invalid department.'),
    body('name').isString().withMessage('Department name is required.').trim()
      .isLength({ min: 3, max: 150 }).withMessage('Department name must be 3 to 150 characters.'),

    body('programs').optional().isArray({ max: 30 }).withMessage('Invalid program list.'),
    body('programs.*.id').isInt({ min: 1 }).withMessage('Invalid program.'),
    body('programs.*.name').isString().withMessage('Program name is required.').trim()
      .isLength({ min: 3, max: 150 }).withMessage('Program name must be 3 to 150 characters.'),
    body('programs.*.isActive').isBoolean({ strict: true }).withMessage('Invalid availability.'),

    body('newPrograms').optional().isArray({ max: 5 }).withMessage('Add at most 5 programs at a time.'),
    body('newPrograms.*.code').isString().withMessage('Program code is required.').trim()
      .matches(/^[A-Za-z0-9]{2,20}$/).withMessage('Use 2 to 20 letters or numbers, e.g. BSIS.'),
    body('newPrograms.*.name').isString().withMessage('Program name is required.').trim()
      .isLength({ min: 3, max: 150 }).withMessage('Program name must be 3 to 150 characters.'),
  ]),
  departmentController.update
);

module.exports = router;