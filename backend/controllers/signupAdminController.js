// backend/controllers/signupAdminController.js
// Web layer for Sign-up requests (administrator only).

const signupAdminService = require('../services/signupAdminService');

/** GET /api/admin/signups?view=&match=&type=&q=&page= */
async function list(req, res) {
  res.json({ ok: true, ...(await signupAdminService.list(req.query)) });
}

/** GET /api/admin/signups/count - waiting requests (menu badge). */
async function count(req, res) {
  res.json({ ok: true, open: await signupAdminService.openCount() });
}

/** GET /api/admin/signups/:id */
async function detail(req, res) {
  res.json({ ok: true, ...(await signupAdminService.detail(Number(req.params.id))) });
}

/** POST /api/admin/signups/:id/approve  { proofChecked? } */
async function approve(req, res) {
  const proofChecked = Boolean(req.body && req.body.proofChecked === true);
  res.json({ ok: true, ...(await signupAdminService.approve(Number(req.params.id), req.user.id, req, { proofChecked })) });
}

/** POST /api/admin/signups/:id/request-proof  { note? } */
async function requestProof(req, res) {
  const note = req.body && req.body.note ? String(req.body.note).trim() : '';
  res.json({ ok: true, ...(await signupAdminService.requestProof(Number(req.params.id), note, req.user.id, req)) });
}

/** GET /api/admin/signups/:id/documents/:documentId/file */
async function proofFile(req, res) {
  const doc = await signupAdminService.proofFile(Number(req.params.id), Number(req.params.documentId));
  res.set({
    'Content-Type': doc.mime,
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  res.sendFile(doc.fullPath);
}

/** POST /api/admin/signups/:id/reject  { reason } */
async function reject(req, res) {
  await signupAdminService.reject(Number(req.params.id), req.body.reason.trim(), req.user.id, req);
  res.json({ ok: true });
}

/** POST /api/admin/signups/:id/recheck */
async function recheck(req, res) {
  res.json({ ok: true, ...(await signupAdminService.recheck(Number(req.params.id), req)) });
}

/** POST /api/admin/signups/bulk-approve  { ids: [..] } */
async function bulkApprove(req, res) {
  res.json({ ok: true, ...(await signupAdminService.bulkApprove(req.body.ids, req.user.id, req)) });
}

/** POST /api/admin/signups/bulk-reject  { ids: [..], reason } */
async function bulkReject(req, res) {
  res.json({ ok: true, ...(await signupAdminService.bulkReject(req.body.ids, req.body.reason.trim(), req.user.id, req)) });
}

module.exports = { list, count, detail, approve, requestProof, proofFile, reject, recheck, bulkApprove, bulkReject };