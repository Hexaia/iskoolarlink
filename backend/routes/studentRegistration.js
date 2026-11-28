// backend/routes/studentRegistration.js
// The signed-in student's registration form, mounted at /api/student/registration.
//   GET /       what the page shows (and whether the form is available)
//   GET /pdf    the official PDF (only when enrolled and seated)

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const registrationService = require('../services/registrationService');
const { logAudit } = require('../utils/audit');

const router = express.Router();
router.use(requireAuth, requireRole('student'));

router.get('/', async (req, res) => {
  res.json({ ok: true, ...(await registrationService.getMyRegistration(req.user)) });
});

router.get('/pdf', async (req, res) => {
  const { bytes, fileName } = await registrationService.buildRegistrationPdf(req.user);
  await logAudit({
    actorUserId: req.user.id, action: 'registration.downloaded', entityType: 'student',
    entityId: req.user.studentId, summary: `${req.user.displayName} downloaded their registration form`, req,
  });
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  res.send(Buffer.from(bytes));
});

module.exports = router;