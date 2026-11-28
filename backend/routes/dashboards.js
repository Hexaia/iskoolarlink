// backend/routes/dashboards.js
// The two dashboard data routes. Each role can only open its own:
//   GET /api/admin/dashboard    administrators only
//   GET /api/student/dashboard  students only (their own record)

const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const dashboardService = require('../services/dashboardService');

const router = express.Router();

router.get('/admin/dashboard', requireAuth, requireRole('admin'), async (req, res) => {
  res.json({ ok: true, ...(await dashboardService.adminDashboard()) });
});

router.get('/student/dashboard', requireAuth, requireRole('student'), async (req, res) => {
  // The student id comes from the SESSION (req.user), never from the URL,
  // so one student can never ask for another student's dashboard.
  res.json({ ok: true, ...(await dashboardService.studentDashboard(req.user.studentId)) });
});

module.exports = router;