// backend/controllers/reviewController.js
// Web layer for Enrollment Management and Document Verification.
// Administrator only.

const reviewService = require('../services/reviewService');

const queryInt = (value) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined);
const queryText = (value) => (typeof value === 'string' ? value.trim().slice(0, 100) : '');
const APP_STATUSES = ['pending', 'under_review', 'for_compliance', 'approved', 'rejected'];
const DOC_STATUSES = ['pending_verification', 'verified', 'needs_resubmission'];

/** GET /api/admin/applications?termId=&status=&departmentId=&search=&page= */
async function listApplications(req, res) {
  const q = req.query;
  res.json({
    ok: true,
    ...(await reviewService.listApplications({
      termId: queryInt(q.termId),
      status: APP_STATUSES.includes(q.status) ? q.status : undefined,
      departmentId: queryInt(q.departmentId),
      search: queryText(q.search),
      page: queryInt(q.page) || 1,
    })),
  });
}

async function showApplication(req, res) {
  res.json({ ok: true, ...(await reviewService.getApplication(Number(req.params.applicationId))) });
}

async function startReview(req, res) {
  res.json({ ok: true, ...(await reviewService.startReview(Number(req.params.applicationId), req.user.id, req)) });
}

async function approve(req, res) {
  res.json({ ok: true, ...(await reviewService.approve(Number(req.params.applicationId), req.user.id, req)) });
}

async function returnForCompliance(req, res) {
  const id = Number(req.params.applicationId);
  res.json({ ok: true, ...(await reviewService.returnForCompliance(id, req.body.notes, req.user.id, req)) });
}

async function reject(req, res) {
  res.json({ ok: true, ...(await reviewService.reject(Number(req.params.applicationId), req.body.reason, req.user.id, req)) });
}

/** GET /api/admin/documents?termId=&status=&requirementId=&departmentId=&search=&page= */
async function listDocuments(req, res) {
  const q = req.query;
  res.json({
    ok: true,
    ...(await reviewService.listDocuments({
      termId: queryInt(q.termId),
      status: DOC_STATUSES.includes(q.status) ? q.status : undefined,
      requirementId: queryInt(q.requirementId),
      departmentId: queryInt(q.departmentId),
      search: queryText(q.search),
      page: queryInt(q.page) || 1,
    })),
  });
}

/** POST /api/admin/documents/:documentId/review  { decision, remarks, checks } */
async function reviewDocument(req, res) {
  const result = await reviewService.reviewDocument(Number(req.params.documentId), req.body, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** GET /api/admin/documents/:documentId/file */
async function documentFile(req, res) {
  const doc = await reviewService.getDocumentFile(Number(req.params.documentId), req.user.id);
  res.set({
    'Content-Type': doc.mime,
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  res.sendFile(doc.fullPath);
}

/** GET /api/admin/documents/:documentId/history */
async function documentHistory(req, res) {
  res.json({ ok: true, ...(await reviewService.documentHistory(Number(req.params.documentId))) });
}

/** POST /api/admin/documents/bulk-verify  { documentIds: [...], checks: {...} } */
async function bulkVerify(req, res) {
  res.json({ ok: true, ...(await reviewService.bulkVerify(req.body.documentIds, req.body.checks, req.user.id, req)) });
}

module.exports = {
  listApplications, showApplication, startReview, approve, returnForCompliance, reject,
  listDocuments, reviewDocument, documentFile, documentHistory, bulkVerify,
};