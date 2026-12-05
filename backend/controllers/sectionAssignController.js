// backend/controllers/sectionAssignController.js
// Web layer for assigning many students at once (administrator only).

const sectionAssignService = require('../services/sectionAssignService');

const planInput = (b) => ({
  termId: Number(b.termId),
  programId: Number(b.programId),
  yearLevel: Number(b.yearLevel),
  mode: b.mode === 'fill' ? 'fill' : 'even',
});

/** POST /api/admin/section-assign/sections/:sectionId  { enrollmentIds: [...] } */
async function assignMany(req, res) {
  const result = await sectionAssignService.assignMany(Number(req.params.sectionId), req.body.enrollmentIds, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** POST /api/admin/section-assign/plan  - preview only, saves nothing */
async function plan(req, res) {
  res.json({ ok: true, ...(await sectionAssignService.distributionPlan(planInput(req.body))) });
}

/** POST /api/admin/section-assign/distribute */
async function distribute(req, res) {
  res.json({ ok: true, ...(await sectionAssignService.distribute(planInput(req.body), req.user.id, req)) });
}

module.exports = { assignMany, plan, distribute };