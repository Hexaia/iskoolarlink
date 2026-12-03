// backend/controllers/recordController.js
// Web layer for Official records (administrator only).

const recordService = require('../services/recordService');

/** GET /api/admin/records/:kind?q=&filter=&page= */
async function list(req, res) {
  res.json({ ok: true, ...(await recordService.list(req.params.kind, req.query)) });
}

/** GET /api/admin/records/:kind/template - empty CSV with the right headings. */
async function template(req, res) {
  const name = req.params.kind === 'students' ? 'student-records-template.csv' : 'admission-records-template.csv';
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${name}"`);
  // \uFEFF tells Excel the file is UTF-8, so ñ and accents show correctly.
  res.send(`\uFEFF${recordService.template(req.params.kind)}`);
}

/** POST /api/admin/records/:kind/preview  (body: the CSV file) */
async function preview(req, res) {
  res.json({ ok: true, ...(await recordService.preview(req.params.kind, req.body)) });
}

/** POST /api/admin/records/:kind/import  (body: the same CSV file) */
async function importCsv(req, res) {
  const fileName = decodeURIComponent(req.get('x-file-name') || '').slice(0, 255);
  res.json({ ok: true, ...(await recordService.importCsv(req.params.kind, req.body, fileName, req.user.id, req)) });
}

/** POST /api/admin/records/:kind  { number, lastName, ... } */
async function add(req, res) {
  const id = await recordService.addOne(req.params.kind, req.body, req.user.id, req);
  res.status(201).json({ ok: true, id });
}

/** PUT /api/admin/records/:kind/:id */
async function update(req, res) {
  await recordService.updateOne(req.params.kind, Number(req.params.id), req.body, req.user.id, req);
  res.json({ ok: true });
}

module.exports = { list, template, preview, importCsv, add, update };