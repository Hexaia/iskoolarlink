// backend/routes/admin/documents.js
// Administrator-only routes for Document Verification,
// mounted at /api/admin/documents.

const express = require('express');
const { body, param } = require('express-validator');

const reviewController = require('../../controllers/reviewController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));

const idRule = param('documentId').isInt({ min: 1 }).withMessage('Invalid document.');

router.get('/', reviewController.listDocuments);
router.get('/:documentId/file', validate([idRule]), reviewController.documentFile);
router.post(
  '/:documentId/review',
  validate([
    idRule,
    body('decision').isIn(['verified', 'needs_resubmission']).withMessage('Choose verify or request a new file.'),
    body('remarks').if(body('decision').equals('needs_resubmission'))
      .isString().withMessage('Tell the student what to fix.').trim()
      .isLength({ min: 5, max: 500 }).withMessage('Tell the student what to fix (5 to 500 characters).'),
    body('checks').optional().isObject(),
  ]),
  reviewController.reviewDocument
);

module.exports = router;