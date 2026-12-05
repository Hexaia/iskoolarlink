// backend/controllers/subjectToolsController.js
// Web layer for the faster subject tools (administrator only).

const subjectToolsService = require('../services/subjectToolsService');
const subjectImportService = require('../services/subjectImportService');

/** GET /api/admin/subject-tools/curriculum/:programId?all=1 */
async function curriculum(req, res) {
  const data = await subjectToolsService.curriculum(Number(req.params.programId), { includeInactive: req.query.all === '1' });
  res.json({ ok: true, ...data });
}

/** POST /api/admin/subject-tools/bulk  { ids, action, yearLevel?, semester?, programId? } */
async function bulk(req, res) {
  const b = req.body;
  const result = await subjectToolsService.bulkUpdate({
    ids: b.ids,
    action: b.action,
    yearLevel: b.yearLevel ? Number(b.yearLevel) : undefined,
    semester: b.semester,
    programId: b.programId ? Number(b.programId) : null,
  }, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** GET /api/admin/subject-tools/import/template - CSV with headings and two example rows. */
async function importTemplate(req, res) {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="subjects-template.csv"');
  // \uFEFF tells Excel the file is UTF-8.
  res.send(`\uFEFF${subjectImportService.template()}`);
}

/** POST /api/admin/subject-tools/import/preview  (body: the CSV file) */
async function importPreview(req, res) {
  res.json({ ok: true, ...(await subjectImportService.preview(req.body)) });
}

/** POST /api/admin/subject-tools/import  (body: the same CSV file) */
async function importCsv(req, res) {
  const fileName = decodeURIComponent(req.get('x-file-name') || '').slice(0, 255);
  res.json({ ok: true, ...(await subjectImportService.importCsv(req.body, fileName, req.user.id, req)) });
}

module.exports = { curriculum, bulk, importTemplate, importPreview, importCsv };