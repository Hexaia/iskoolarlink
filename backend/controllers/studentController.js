// backend/controllers/studentController.js
// Web layer for Student Management (A02, A11, A13). Administrator only.

const studentService = require('../services/studentService');

// Use only plain text values (?status=a&status=b would arrive as a list).
const queryText = (value) => (typeof value === 'string' ? value.trim() : '');
const queryInt = (value) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined);

/** GET /api/admin/students/options */
async function options(req, res) {
  res.json({ ok: true, ...(await studentService.getOptions()) });
}

/** GET /api/admin/students?search=&departmentId=&programId=&status=&termId=&archived=1&page= */
async function list(req, res) {
  const q = req.query;
  res.json({
    ok: true,
    ...(await studentService.listStudents({
      search: queryText(q.search),
      departmentId: queryInt(q.departmentId),
      programId: queryInt(q.programId),
      status: queryText(q.status),
      termId: queryInt(q.termId),
      archived: queryText(q.archived) === '1',
      page: queryInt(q.page) || 1,
    })),
  });
}

/** GET /api/admin/students/:studentId */
async function detail(req, res) {
  res.json({ ok: true, ...(await studentService.getStudent(Number(req.params.studentId))) });
}

/** POST /api/admin/students */
async function create(req, res) {
  const result = await studentService.createStudent(req.body, req.user.id, req);
  res.status(201).json({ ok: true, student: result });
}

/** PATCH /api/admin/students/:studentId */
async function update(req, res) {
  const result = await studentService.updateStudent(Number(req.params.studentId), req.body, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** POST /api/admin/students/:studentId/archive  { reason } */
async function archive(req, res) {
  const result = await studentService.archiveStudent(Number(req.params.studentId), req.body.reason, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** POST /api/admin/students/:studentId/restore  { reason } */
async function restore(req, res) {
  const result = await studentService.restoreStudent(Number(req.params.studentId), req.body.reason, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** PATCH /api/admin/students/:studentId/irregular  { irregular: true|false } */
async function setIrregular(req, res) {
  const result = await studentService.setIrregular(Number(req.params.studentId), req.body.irregular, req.user.id, req);
  res.json({ ok: true, ...result });
}

module.exports = { options, list, detail, create, update, archive, restore, setIrregular };