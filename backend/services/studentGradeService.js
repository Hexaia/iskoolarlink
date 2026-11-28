// backend/services/studentGradeService.js
// The signed-in student's own grades (S08 My grades). Only RELEASED
// grades are ever shown here; drafts stay with the registrar.

const { pool } = require('../config/db');
const AppError = require('../utils/AppError');
const { termLabel, getCurrentTerm } = require('./portalService');
const { getSettings } = require('./settingsService');
const { computeGwa, remarkFor } = require('./gradeService');

/** Terms this student was enrolled in, newest first (plus the current term). */
async function listMyTerms(studentId) {
  const [rows] = await pool.query(
    `SELECT t.id, t.academic_year, t.semester, t.is_current
       FROM academic_terms t
      WHERE t.is_current = 1
         OR t.id IN (SELECT term_id FROM student_enrollments WHERE student_id = ?)
      ORDER BY t.academic_year DESC, FIELD(t.semester, 'midyear', 'second', 'first')`,
    [studentId]
  );
  return rows.map((t) => ({
    id: t.id,
    academicYear: t.academic_year,
    semester: t.semester,
    label: termLabel(t),
    isCurrent: Number(t.is_current) === 1,
  }));
}

/** Everything My grades shows for one term (the current one by default). */
async function getMyGrades(user, termId) {
  const terms = await listMyTerms(user.studentId);
  let term = null;
  if (termId) {
    term = terms.find((t) => t.id === termId);
    if (!term) throw new AppError(404, 'You have no record for that term.');
  } else {
    const current = await getCurrentTerm();
    term = current ? terms.find((t) => t.id === current.id) : terms[0] || null;
  }

  const settings = await getSettings(['registrar_email', 'registrar_office_hours', 'registrar_office_name', 'gwa_display_decimals']);
  const registrar = {
    office: settings.registrar_office_name || 'Office of the Registrar',
    email: settings.registrar_email || '',
    hours: settings.registrar_office_hours || '',
  };
  const gwaDecimals = Number.isInteger(settings.gwa_display_decimals) ? settings.gwa_display_decimals : 2;
  if (!term) {
    return { terms, term: null, enrollment: null, courses: [], pending: 0, gwa: null, gwaDecimals, unitsEarned: 0, status: 'none', registrar };
  }

  const [[enrollment]] = await pool.query(
    `SELECT se.id, se.year_level AS yearLevel, ea.reference_no AS referenceNo, d.code AS departmentCode
       FROM student_enrollments se
       JOIN enrollment_applications ea ON ea.id = se.application_id
       JOIN programs p ON p.id = se.program_id
       JOIN departments d ON d.id = p.department_id
      WHERE se.student_id = ? AND se.term_id = ?`,
    [user.studentId, term.id]
  );

  let courses = [];
  let pending = 0;
  if (enrollment) {
    const [rows] = await pool.query(
      `SELECT sub.code, sub.title, sub.units, g.numerical_grade AS numericalGrade,
              g.special_status AS specialStatus, g.release_status AS releaseStatus, g.units AS gradeUnits
         FROM enrollment_subjects es
         JOIN classes c ON c.id = es.class_id
         JOIN subjects sub ON sub.id = c.subject_id
         LEFT JOIN grades g ON g.enrollment_subject_id = es.id
        WHERE es.enrollment_id = ? AND es.status = 'registered'
        ORDER BY sub.code`,
      [enrollment.id]
    );
    for (const r of rows) {
      if (r.releaseStatus !== 'released') { pending += 1; continue; } // drafts are never shown
      const grade = {
        numericalGrade: r.numericalGrade === null ? null : Number(r.numericalGrade),
        specialStatus: r.specialStatus,
      };
      courses.push({
        code: r.code,
        title: r.title,
        units: Number(r.gradeUnits),
        finalGrade: grade.specialStatus || grade.numericalGrade.toFixed(2),
        remark: remarkFor(grade),
        passed: grade.numericalGrade !== null && grade.numericalGrade <= 3,
      });
    }
  }

  const gwa = await computeGwa(user.studentId, term.id);
  const unitsEarned = courses.filter((c) => c.passed).reduce((sum, c) => sum + c.units, 0);
  let status = 'not_released';
  if (courses.length && pending === 0) status = 'released';
  else if (courses.length) status = 'partly_released';

  return {
    terms,
    term,
    enrollment: enrollment && {
      referenceNo: enrollment.referenceNo,
      departmentCode: enrollment.departmentCode,
      yearLevel: enrollment.yearLevel,
    },
    courses: courses.map(({ passed, ...c }) => c),
    pending,
    gwa: gwa ? Number(gwa.gwa.toFixed(4)) : null,
    gwaDecimals,
    unitsEarned,
    status,
    registrar,
  };
}

module.exports = { getMyGrades };