// backend/routes/studentGrades.js
// The signed-in student's released grades, mounted at /api/student/grades.

const express = require('express');
const { query } = require('express-validator');
const { requireAuth, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const studentGradeService = require('../services/studentGradeService');

const router = express.Router();
router.use(requireAuth, requireRole('student'));

// GET /api/student/grades?termId=  (current term when termId is left out)
router.get(
  '/',
  validate([query('termId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Invalid term.')]),
  async (req, res) => {
    const termId = typeof req.query.termId === 'string' && /^\d+$/.test(req.query.termId)
      ? Number(req.query.termId) : undefined;
    res.json({ ok: true, ...(await studentGradeService.getMyGrades(req.user, termId)) });
  }
);

module.exports = router;