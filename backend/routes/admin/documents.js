// backend/routes/admin/documents.js
// Administrator-only routes for Document Verification,
// mounted at /api/admin/documents.

const express = require('express');
const { body, param } = require('express-validator');

const reviewController = require('../../controllers/reviewController');
const { BULK_MAX } = require('../../services/reviewService');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));

const idRule = param('documentId').isInt({ min: 1 }).withMessage('Invalid document.');

router.get('/', reviewController.listDocuments);
// "Verify selected": only the ticked files, only after they were previewed.
router.post(
  '/bulk-verify',
  validate([
    body('documentIds').isArray({ min: 1, max: BULK_MAX }).withMessage(`Tick 1 to ${BULK_MAX} files.`),
    body('documentIds.*').isInt({ min: 1 }).withMessage('Invalid document.'),
    body('checks').isObject().withMessage('Tick all three checks.'),
  ]),
  reviewController.bulkVerify
);
router.get('/:documentId/history', validate([idRule]), reviewController.documentHistory);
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