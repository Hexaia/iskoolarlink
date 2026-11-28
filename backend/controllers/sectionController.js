// backend/controllers/sectionController.js
// Web layer for Classes and sections (A06). Administrator only.

const sectionService = require('../services/sectionService');

/** Reads a whole-number query value; anything else counts as "not given". */
const queryInt = (value) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined);

/** GET /api/admin/sections/options -> terms + programs for filters and forms */
async function options(req, res) {
  const [terms, programs] = await Promise.all([sectionService.listTerms(), sectionService.listPrograms()]);
  res.json({ ok: true, terms, programs });
}

/** GET /api/admin/sections?termId=&departmentId=&programId=&yearLevel=&page= */
async function list(req, res) {
  const q = req.query;
  res.json({
    ok: true,
    ...(await sectionService.listSections({
      termId: queryInt(q.termId),
      departmentId: queryInt(q.departmentId),
      programId: queryInt(q.programId),
      yearLevel: queryInt(q.yearLevel),
      page: queryInt(q.page) || 1,
    })),
  });
}

/** GET /api/admin/sections/:sectionId */
async function detail(req, res) {
  res.json({ ok: true, section: await sectionService.getSection(Number(req.params.sectionId)) });
}

/** POST /api/admin/sections  { termId, programId, yearLevel, name, capacity } */
async function create(req, res) {
  const result = await sectionService.createSection(req.body, req.user.id, req);
  res.status(201).json({ ok: true, ...result });
}

/** PATCH /api/admin/sections/:sectionId  { name, capacity, isActive } */
async function update(req, res) {
  const result = await sectionService.updateSection(Number(req.params.sectionId), req.body, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** GET /api/admin/sections/:sectionId/eligible */
async function eligible(req, res) {
  res.json({ ok: true, ...(await sectionService.listEligibleStudents(Number(req.params.sectionId))) });
}

/** POST /api/admin/sections/:sectionId/assign  { enrollmentId } */
async function assign(req, res) {
  const result = await sectionService.assignStudent(
    Number(req.params.sectionId), Number(req.body.enrollmentId), req.user.id, req
  );
  res.json({ ok: true, ...result });
}

module.exports = { options, list, detail, create, update, eligible, assign };