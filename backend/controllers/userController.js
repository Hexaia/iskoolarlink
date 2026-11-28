// backend/controllers/userController.js
// Web layer for User Management (A09). Administrator only.

const userService = require('../services/userService');

/** GET /api/admin/users?search=&role=&status=&page= */
async function list(req, res) {
  // Use only plain text values (?role=a&role=b would arrive as a list).
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const filters = {
    search: text(req.query.search),
    role: text(req.query.role),
    status: text(req.query.status),
    page: Number(text(req.query.page)) || 1,
  };
  res.json({ ok: true, ...(await userService.listAccounts(filters)) });
}

/** GET /api/admin/users/:userId */
async function detail(req, res) {
  res.json({ ok: true, ...(await userService.getAccount(Number(req.params.userId))) });
}

/** POST /api/admin/users/:userId/deactivate  { reason } */
async function deactivate(req, res) {
  const result = await userService.deactivateAccount(Number(req.params.userId), req.body.reason, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** POST /api/admin/users/:userId/reactivate  { reason } */
async function reactivate(req, res) {
  const result = await userService.reactivateAccount(Number(req.params.userId), req.body.reason, req.user.id, req);
  res.json({ ok: true, ...result });
}

module.exports = { list, detail, deactivate, reactivate };