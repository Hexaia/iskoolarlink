// backend/controllers/sectionToolsController.js
// Web layer for the faster section tools (administrator only).

const sectionToolsService = require('../services/sectionToolsService');

const batchInput = (b) => ({
  termId: Number(b.termId),
  programId: Number(b.programId),
  yearLevel: Number(b.yearLevel),
  count: Number(b.count),
  capacity: Number(b.capacity),
  prefix: b.prefix,
  addSubjects: b.addSubjects === true,
});

/** POST /api/admin/section-tools/plan  - preview only, saves nothing */
async function plan(req, res) {
  res.json({ ok: true, ...(await sectionToolsService.plan(batchInput(req.body))) });
}

/** POST /api/admin/section-tools/batch  - create the sections */
async function batch(req, res) {
  const result = await sectionToolsService.createBatch(batchInput(req.body), req.user.id, req);
  res.status(201).json({ ok: true, ...result });
}

/** POST /api/admin/section-tools/sections/:sectionId/load-curriculum */
async function loadCurriculum(req, res) {
  res.json({ ok: true, ...(await sectionToolsService.loadCurriculum(Number(req.params.sectionId), req.user.id, req)) });
}

/** PUT /api/admin/section-tools/classes/:classId/instructor  { instructorName } */
async function setInstructor(req, res) {
  res.json({ ok: true, ...(await sectionToolsService.setInstructor(Number(req.params.classId), req.body.instructorName, req.user.id, req)) });
}

module.exports = { plan, batch, loadCurriculum, setInstructor };