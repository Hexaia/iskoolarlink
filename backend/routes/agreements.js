// backend/routes/agreements.js
// Signed-in people (both roles), mounted at /api/agreements.
// These stay open while someone still has to accept (middleware/auth.js).
//   GET  /pending               documents to accept now
//   POST /accept                { documentIds }
//   GET  /mine                  what I accepted (Settings)
//   GET  /documents/:documentId one document's full text

const express = require('express');
const { body, param } = require('express-validator');

const agreementController = require('../controllers/agreementController');
const { requireAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();
router.use(requireAuth);

router.get('/pending', agreementController.pending);
router.post(
  '/accept',
  validate([
    body('documentIds').isArray({ min: 1, max: 10 }).withMessage('Tick each document to accept it.'),
    body('documentIds.*').isInt({ min: 1 }).withMessage('Invalid document.'),
  ]),
  agreementController.accept
);
router.get('/mine', agreementController.mine);
router.get(
  '/documents/:documentId',
  validate([param('documentId').isInt({ min: 1 }).withMessage('Invalid document.')]),
  agreementController.document
);

module.exports = router;