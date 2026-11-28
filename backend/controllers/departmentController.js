// backend/controllers/departmentController.js
// Web layer for Departments and Programs (A04). Administrator only.

const departmentService = require('../services/departmentService');

/** GET /api/admin/departments */
async function list(req, res) {
  res.json({ ok: true, ...(await departmentService.listDepartments()) });
}

/** PATCH /api/admin/departments/:departmentId  { name, programs: [...], newPrograms: [...] } */
async function update(req, res) {
  const result = await departmentService.updateDepartment(
    Number(req.params.departmentId), req.body, req.user.id, req
  );
  res.json({ ok: true, ...result });
}

module.exports = { list, update };