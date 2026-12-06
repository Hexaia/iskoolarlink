// backend/controllers/applicationController.js
// Web layer for the student's own enrollment application. Student only:
// every handler uses req.user (from the session), never an id from the URL
// to decide whose application it is.

const applicationService = require('../services/applicationService');

/** GET /api/student/application */
async function show(req, res) {
  res.json({ ok: true, ...(await applicationService.getMine(req.user)) });
}

/** PUT /api/student/application/steps/1, /steps/2 or /steps/3 */
function saveStep(step) {
  return async (req, res) => {
    const result = await applicationService.saveStep(req.user, step, req.body);
    res.json({ ok: true, ...result });
  };
}

/**
 * POST /api/student/application/documents/:requirementId
 * The file itself is the request body; its name comes in the X-File-Name header.
 */
async function upload(req, res) {
  let originalName = 'document';
  try {
    originalName = decodeURIComponent(String(req.get('X-File-Name') || 'document'));
  } catch {
    // A badly encoded name is simply replaced.
  }
  const result = await applicationService.uploadDocument(
    req.user, Number(req.params.requirementId), req.body, originalName
  );
  res.status(201).json({ ok: true, document: result });
}

/** GET /api/student/application/documents/:documentId/file */
async function file(req, res) {
  const doc = await applicationService.getOwnDocument(req.user, Number(req.params.documentId));
  res.set({
    'Content-Type': doc.mime,
    // "inline" opens it in the browser tab; the name is encoded safely.
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  res.sendFile(doc.fullPath);
}

/** GET /api/student/application/classes/offerings?programId=&yearLevel=&q= (irregular students) */
async function offerings(req, res) {
  const result = await applicationService.classOfferings(req.user, req.query);
  res.json({ ok: true, ...result });
}

/** PUT /api/student/application/classes  { classIds: [...] } (irregular students) */
async function saveClasses(req, res) {
  const result = await applicationService.saveClasses(req.user, req.body.classIds);
  res.json({ ok: true, ...result });
}

/** POST /api/student/application/submit  { confirmed: true } */
async function submit(req, res) {
  const result = await applicationService.submit(req.user, req.body.confirmed);
  res.json({ ok: true, ...result });
}

module.exports = { show, saveStep, offerings, saveClasses, upload, file, submit };