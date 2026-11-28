// backend/controllers/accountController.js
// Web layer for a signed-in person's own account (both roles).

const accountService = require('../services/accountService');

const saveSession = (req) =>
  new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

/** POST /api/account/password  { currentPassword, password, confirmPassword } */
async function changePassword(req, res) {
  const { currentPassword, password } = req.body;
  await accountService.changePassword(req.user.id, currentPassword, password, req);

  // Other sessions signed in before the change and are now signed out.
  // Mark THIS session as signed in after the change so it keeps working.
  req.session.authenticatedAt = Date.now();
  await saveSession(req);
  res.json({ ok: true });
}

/** GET /api/account/preferences  (students) */
async function preferences(req, res) {
  res.json({ ok: true, preferences: await accountService.getPreferences(req.user.id) });
}

/** PUT /api/account/preferences  { notifyStatusUpdates, notifyDocumentUpdates } */
async function updatePreferences(req, res) {
  const result = await accountService.updatePreferences(req.user.id, req.body, req);
  res.json({ ok: true, preferences: result });
}

module.exports = { changePassword, preferences, updatePreferences };