// backend/controllers/signupController.js
// Web layer for student sign-up (no account yet, so no sign-in needed).
// The session remembers which sign-up request belongs to this browser.

const signupService = require('../services/signupService');
const signupProofService = require('../services/signupProofService');
const AppError = require('../utils/AppError');

/** The sign-up request this browser is working on, or an error. */
function myRequestId(req) {
  const id = req.session.registration && req.session.registration.requestId;
  if (!id) throw new AppError(410, 'Your sign-up session ended. Please start again.', { restart: true });
  return id;
}

/** GET /api/signup - page setup, plus where this browser's sign-up stands. */
async function info(req, res) {
  const id = req.session.registration && req.session.registration.requestId;
  const current = id ? await signupService.status(id) : null;
  if (id && !current) delete req.session.registration; // expired
  res.json({ ok: true, ...(await signupService.pageInfo()), current });
}

/** POST /api/signup  { requestType, idNumber, names, birthDate, email, password, ... } */
async function start(req, res) {
  const { requestId, ...progress } = await signupService.start(req.body, req);
  req.session.registration = { requestId };
  res.status(201).json({ ok: true, current: progress });
}

/** POST /api/signup/verify  { code } */
async function verify(req, res) {
  const current = await signupService.verify(myRequestId(req), req.body.code, req);
  res.json({ ok: true, current });
}

/** POST /api/signup/resend */
async function resend(req, res) {
  const current = await signupService.resend(myRequestId(req), req);
  res.json({ ok: true, current });
}

/** POST /api/signup/restart - forget this browser's sign-up (it expires by itself). */
async function restart(req, res) {
  delete req.session.registration;
  res.json({ ok: true });
}

// ---------------- proof upload (link from the registrar's email) ----------------

function proofHash(req) {
  const hash = req.session.signupProof && req.session.signupProof.hash;
  if (!hash) throw new AppError(400, 'Open the upload link from your email again.');
  return hash;
}

/** POST /api/signup/proof/open  { token } - checks the emailed link once. */
async function proofOpen(req, res) {
  const { hash, info: details } = await signupProofService.open(req.body.token);
  req.session.signupProof = { hash };
  res.json({ ok: true, ...details });
}

/** GET /api/signup/proof - the same page after a refresh (link already opened). */
async function proofInfo(req, res) {
  res.json({ ok: true, ...(await signupProofService.info(proofHash(req))) });
}

/** POST /api/signup/proof/upload/:kind  (body: the file) */
async function proofUpload(req, res) {
  let originalName = 'document';
  try { originalName = decodeURIComponent(String(req.get('X-File-Name') || 'document')); } catch { /* keep default */ }
  const details = await signupProofService.upload(proofHash(req), req.params.kind, req.body, originalName, req);
  res.status(201).json({ ok: true, ...details });
}

module.exports = { info, start, verify, resend, restart, proofOpen, proofInfo, proofUpload };