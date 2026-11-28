// backend/routes/admin/applications.js
// Administrator-only routes for Enrollment Management,
// mounted at /api/admin/applications.

const express = require('express');
const { body, param } = require('express-validator');

const reviewController = require('../../controllers/reviewController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));

const idRule = param('applicationId').isInt({ min: 1 }).withMessage('Invalid application.');
const textRule = (field, label) => body(field).isString().withMessage(`${label} is required.`).trim()
  .isLength({ min: 10 }).withMessage(`Please write a clear ${label.toLowerCase()} (at least 10 characters).`)
  .isLength({ max: 1000 }).withMessage(`Keep the ${label.toLowerCase()} under 1000 characters.`);

router.get('/', reviewController.listApplications);
router.get('/:applicationId', validate([idRule]), reviewController.showApplication);
router.post('/:applicationId/start-review', validate([idRule]), reviewController.startReview);
router.post('/:applicationId/approve', validate([idRule]), reviewController.approve);
router.post('/:applicationId/return', validate([idRule, textRule('notes', 'Required corrections')]), reviewController.returnForCompliance);
router.post('/:applicationId/reject', validate([idRule, textRule('reason', 'Reason')]), reviewController.reject);

module.exports = router;