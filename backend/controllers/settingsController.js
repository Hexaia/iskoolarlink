// backend/controllers/settingsController.js
// Web layer for Institution settings (A10). Administrator only.

const adminSettingsService = require('../services/adminSettingsService');

/** GET /api/admin/settings */
async function show(req, res) {
  res.json({ ok: true, ...(await adminSettingsService.getSettingsPage()) });
}

/** PUT /api/admin/settings/calendar */
async function updateCalendar(req, res) {
  const result = await adminSettingsService.updateCalendar(req.body, req.user.id, req);
  res.json({ ok: true, ...result });
}

/** PUT /api/admin/settings/notifications */
async function updateNotifications(req, res) {
  await adminSettingsService.updateNotifications(req.body, req.user.id, req);
  res.json({ ok: true });
}

/** PUT /api/admin/settings/institution */
async function updateInstitution(req, res) {
  const result = await adminSettingsService.updateInstitution(req.body, req.user.id, req);
  res.json({ ok: true, ...result });
}

module.exports = { show, updateCalendar, updateNotifications, updateInstitution };