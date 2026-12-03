// backend/routes/admin/agreements.js
// Administrator only, mounted at /api/admin/agreements.
//   GET  /          the 2 documents (students, administrators): versions, acceptance
//   POST /          publish a new version (never edits an old one)
//   PUT  /contact   the privacy contact shown to users

const express = require('express');
const { body } = require('express-validator');

const agreementController = require('../../controllers/agreementController');
const agreementService = require('../../services/agreementService');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

router.get('/', agreementController.overview);
router.post(
  '/',
  validate([
    body('audience').isIn(agreementService.AUDIENCES).withMessage('Choose who it is for.'),
    body('versionLabel').isString().trim()
      .matches(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/).withMessage('Use a short label such as 2026-1 (letters, numbers, . _ -).'),
    body('title').isString().trim().isLength({ min: 3, max: 150 }).withMessage('Give a title of 3 to 150 characters.'),
    body('body').isString().trim().isLength({ min: 50, max: 200000 })
      .withMessage('Paste the full approved text (at least 50 characters).'),
    body('effectiveDate').isISO8601({ strict: true }).withMessage('Choose the effective date.'),
    body('approvalNote').isString().trim().isLength({ min: 5, max: 300 })
      .withMessage('Say who approved this version (5 to 300 characters).'),
  ]),
  agreementController.publish
);
router.put(
  '/contact',
  validate([
    body('privacyContact').isString().trim().isLength({ max: 200 }).withMessage('Keep it under 200 characters.'),
  ]),
  agreementController.setContact
);

module.exports = router;