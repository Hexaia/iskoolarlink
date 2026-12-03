// backend/routes/admin/signups.js
// Administrator only, mounted at /api/admin/signups.
//   GET  /                 list (view, match, type, search, pages)
//   GET  /count            how many are waiting
//   GET  /:id              one request, compared with the record
//   POST /:id/approve      create (or reopen) the account  { proofChecked? }
//   POST /:id/request-proof  ask the student for a document  { note? }
//   GET  /:id/documents/:documentId/file   open an uploaded proof
//   POST /:id/reject       { reason }
//   POST /:id/recheck      match against the records again
//   POST /bulk-approve     { ids }        matched requests with no notes only
//   POST /bulk-reject      { ids, reason }

const express = require('express');
const { body, param, query } = require('express-validator');

const signupAdminController = require('../../controllers/signupAdminController');
const { BULK_MAX } = require('../../services/signupAdminService');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const idRule = param('id').isInt({ min: 1 }).withMessage('Invalid request.');
const idsRule = body('ids').isArray({ min: 1, max: BULK_MAX }).withMessage(`Select 1 to ${BULK_MAX} requests.`);
const idsEach = body('ids.*').isInt({ min: 1 }).withMessage('Invalid request.');
const reasonRule = body('reason').isString().trim().isLength({ min: 5, max: 500 })
  .withMessage('Give a reason of 5 to 500 characters. The student will see it.');

router.get('/', validate([
  query('view').optional().isIn(['open', 'approved', 'rejected']),
  query('match').optional().isIn(['', 'matched', 'review']),
  query('type').optional().isIn(['', 'continuing', 'returnee', 'freshman']),
  query('q').optional().isString().isLength({ max: 100 }),
  query('page').optional().isInt({ min: 1, max: 100000 }),
]), signupAdminController.list);
router.get('/count', signupAdminController.count);

router.post('/bulk-approve', validate([idsRule, idsEach]), signupAdminController.bulkApprove);
router.post('/bulk-reject', validate([idsRule, idsEach, reasonRule]), signupAdminController.bulkReject);

router.get('/:id', validate([idRule]), signupAdminController.detail);
router.post('/:id/approve', validate([
  idRule, body('proofChecked').optional().isBoolean({ strict: true }),
]), signupAdminController.approve);
router.post('/:id/request-proof', validate([
  idRule, body('note').optional({ values: 'falsy' }).isString().trim().isLength({ max: 300 }).withMessage('Keep the note under 300 characters.'),
]), signupAdminController.requestProof);
router.get('/:id/documents/:documentId/file', validate([
  idRule, param('documentId').isInt({ min: 1 }).withMessage('Invalid file.'),
]), signupAdminController.proofFile);
router.post('/:id/reject', validate([idRule, reasonRule]), signupAdminController.reject);
router.post('/:id/recheck', validate([idRule]), signupAdminController.recheck);

module.exports = router;