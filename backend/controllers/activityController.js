// backend/controllers/activityController.js
// Web layer for the Activity log (revision 9B). Administrator only.

const activityService = require('../services/activityService');

/** GET /api/admin/activity?q=&category=&who=&from=&to=&page= */
async function list(req, res) {
  res.json({ ok: true, ...(await activityService.listActivity(req.query)) });
}

module.exports = { list };