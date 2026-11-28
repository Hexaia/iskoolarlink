// backend/routes/portal.js
// Routes used by EVERY signed-in page (both roles), mounted at /api/portal.
//   GET   /api/portal/context                 header + sidebar information
//   GET   /api/portal/notifications           the bell's list
//   PATCH /api/portal/notifications/read-all  mark them all as read

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const portalService = require('../services/portalService');
const notificationService = require('../services/notificationService');

const router = express.Router();
router.use(requireAuth);

router.get('/context', async (req, res) => {
  res.json({ ok: true, ...(await portalService.getContext(req.user)) });
});

router.get('/notifications', async (req, res) => {
  const notifications = await notificationService.listForUser(req.user.id);
  res.json({ ok: true, notifications });
});

router.patch('/notifications/read-all', async (req, res) => {
  const updated = await notificationService.markAllRead(req.user.id);
  res.json({ ok: true, updated });
});

module.exports = router;