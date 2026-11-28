// backend/routes/studentAcademic.js
// The signed-in student's academic information, mounted at /api/student/academic.

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const academicService = require('../services/academicService');

const router = express.Router();
router.use(requireAuth, requireRole('student'));

// GET /api/student/academic - program, term, status, section and classes.
router.get('/', async (req, res) => {
  res.json({ ok: true, ...(await academicService.getMyAcademic(req.user)) });
});

module.exports = router;