// backend/controllers/reportController.js
// Web layer for the registrar's reports. Administrator only.
// Each report has a JSON version (for the page) and a PDF version (download).
// Both read the same filters from the query string (revision 12), so the PDF
// always matches what the page shows.

const reportService = require('../services/reportService');
const { logAudit } = require('../utils/audit');

const queryInt = (value) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined);
const filtersOf = (req) => reportService.readFilters(req.query);

/** Sends PDF bytes as a download. */
function sendPdf(res, bytes, fileName) {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  res.send(Buffer.from(bytes));
}

/** GET /api/admin/reports/options?termId= */
async function options(req, res) {
  res.json({ ok: true, ...(await reportService.getOptions(queryInt(req.query.termId))) });
}

/** GET /api/admin/reports/departments?termId=&yearLevel=&q= */
async function departments(req, res) {
  res.json({ ok: true, ...(await reportService.enrolleesByDepartment(queryInt(req.query.termId), filtersOf(req))) });
}

/** GET /api/admin/reports/departments/pdf?termId=&yearLevel=&q= */
async function departmentsPdf(req, res) {
  const { bytes, fileName, term } = await reportService.departmentPdf(queryInt(req.query.termId), filtersOf(req), req.user.displayName);
  await logAudit({
    actorUserId: req.user.id, action: 'report.downloaded', entityType: 'term', entityId: term.id,
    summary: `Downloaded the enrollees per department report (${term.label})`, req,
  });
  sendPdf(res, bytes, fileName);
}

/** GET /api/admin/reports/programs?termId=&departmentId=&yearLevel=&q= */
async function programs(req, res) {
  res.json({ ok: true, ...(await reportService.enrolleesByProgram(queryInt(req.query.termId), filtersOf(req))) });
}

/** GET /api/admin/reports/programs/pdf?termId=&departmentId=&yearLevel=&q= */
async function programsPdf(req, res) {
  const { bytes, fileName, term } = await reportService.programPdf(queryInt(req.query.termId), filtersOf(req), req.user.displayName);
  await logAudit({
    actorUserId: req.user.id, action: 'report.downloaded', entityType: 'term', entityId: term.id,
    summary: `Downloaded the enrollees per program report (${term.label})`, req,
  });
  sendPdf(res, bytes, fileName);
}

/** GET /api/admin/reports/sections/:sectionId?q= */
async function section(req, res) {
  res.json({ ok: true, ...(await reportService.sectionClassList(Number(req.params.sectionId), filtersOf(req))) });
}

/** GET /api/admin/reports/sections/:sectionId/pdf?q= */
async function sectionPdf(req, res) {
  const { bytes, fileName, section: s } = await reportService.sectionPdf(Number(req.params.sectionId), filtersOf(req), req.user.displayName);
  await logAudit({
    actorUserId: req.user.id, action: 'report.downloaded', entityType: 'section', entityId: s.id,
    summary: `Downloaded the class list of section ${s.programCode} ${s.name} (${s.termLabel})`, req,
  });
  sendPdf(res, bytes, fileName);
}

/** GET /api/admin/reports/students?termId=&departmentId=&programId=&yearLevel=&sectionStatus=&q=&page= */
async function students(req, res) {
  res.json({ ok: true, ...(await reportService.enrolledStudents(queryInt(req.query.termId), filtersOf(req))) });
}

/** GET /api/admin/reports/students/pdf?... (every matching student, not one page) */
async function studentsPdf(req, res) {
  const { bytes, fileName, term } = await reportService.studentsPdf(queryInt(req.query.termId), filtersOf(req), req.user.displayName);
  await logAudit({
    actorUserId: req.user.id, action: 'report.downloaded', entityType: 'term', entityId: term.id,
    summary: `Downloaded the enrolled students report (${term.label})`, req,
  });
  sendPdf(res, bytes, fileName);
}

module.exports = { options, departments, departmentsPdf, programs, programsPdf, section, sectionPdf, students, studentsPdf };