// backend/controllers/gradeController.js
// Web layer for grade encoding. Administrator only.

const gradeService = require('../services/gradeService');

const queryInt = (value) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined);

/** GET /api/admin/grades/classes?termId= */
async function listClasses(req, res) {
  res.json({ ok: true, ...(await gradeService.listClasses({ termId: queryInt(req.query.termId) })) });
}

/** GET /api/admin/grades/classes/:classId */
async function getClass(req, res) {
  res.json({ ok: true, ...(await gradeService.getClass(Number(req.params.classId))) });
}

/** PUT /api/admin/grades/classes/:classId  { entries: [...] } */
async function saveDrafts(req, res) {
  const result = await gradeService.saveDrafts(Number(req.params.classId), req.body.entries, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** POST /api/admin/grades/classes/:classId/release */
async function release(req, res) {
  const result = await gradeService.releaseClass(Number(req.params.classId), req.user.id, req);
  res.json({ ok: true, ...result });
}

/** POST /api/admin/grades/:gradeId/correct  { percentage | specialStatus, reason } */
async function correct(req, res) {
  const result = await gradeService.correctGrade(Number(req.params.gradeId), req.body, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** GET /api/admin/grades/:gradeId/history */
async function history(req, res) {
  res.json({ ok: true, history: await gradeService.getGradeHistory(Number(req.params.gradeId)) });
}

module.exports = { listClasses, getClass, saveDrafts, release, correct, history };