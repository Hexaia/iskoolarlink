// backend/services/dashboardService.js
// The numbers and lists on the two dashboards. Everything is counted
// from the database at the moment the page opens - nothing is typed in.

const { pool } = require('../config/db');
const { getCurrentTerm } = require('./portalService');

/** Administrator dashboard (A01). */
async function adminDashboard() {
  const term = await getCurrentTerm();
  const termId = term ? term.id : 0;

  const [
    [[students]],
    [[enrolled]],
    [[apps]],
    [[structure]],
    [recentApplications],
    [recentActivities],
    [departments],
  ] = await Promise.all([
    pool.query(
      `SELECT SUM(classification = 'student') AS students,
              SUM(classification = 'applicant') AS applicants
         FROM students WHERE is_archived = 0`
    ),
    pool.query(
      "SELECT COUNT(*) AS n FROM student_enrollments WHERE term_id = ? AND status = 'enrolled'",
      [termId]
    ),
    pool.query(
      `SELECT SUM(status IN ('pending', 'under_review')) AS needs_review,
              SUM(status = 'for_compliance')            AS for_compliance,
              SUM(status = 'approved')                  AS approved,
              SUM(status = 'rejected')                  AS rejected
         FROM enrollment_applications
        WHERE term_id = ? AND status <> 'draft'`,
      [termId]
    ),
    pool.query(
      `SELECT (SELECT COUNT(*) FROM departments WHERE is_active = 1) AS departments,
              (SELECT COUNT(*) FROM programs WHERE is_active = 1)    AS programs`
    ),
    pool.query(
      `SELECT a.id, a.reference_no AS referenceNo, a.status, a.submitted_at AS submittedAt,
              s.student_number AS studentNumber,
              CONCAT(s.first_name, ' ', s.last_name) AS studentName,
              d.code AS departmentCode
         FROM enrollment_applications a
         JOIN students s ON s.id = a.student_id
         LEFT JOIN enrollment_application_details det ON det.application_id = a.id
         LEFT JOIN departments d ON d.id = det.department_id
        WHERE a.status <> 'draft' AND a.term_id = ?
        ORDER BY a.submitted_at DESC
        LIMIT 5`,
      [termId]
    ),
    // Sign-ins and failed sign-ins are left out: they would flood the feed.
    pool.query(
      `SELECT l.id, l.summary, l.action, l.created_at AS createdAt, u.display_name AS actorName
         FROM audit_logs l
         LEFT JOIN users u ON u.id = l.actor_user_id
        WHERE l.action NOT LIKE 'auth.%' AND l.action NOT LIKE 'password_reset.%' AND l.summary IS NOT NULL
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT 6`
    ),
    pool.query(
      `SELECT d.code, d.name, COUNT(s.id) AS students
         FROM departments d
         LEFT JOIN students s
                ON s.department_id = d.id AND s.classification = 'student' AND s.is_archived = 0
        WHERE d.is_active = 1
        GROUP BY d.id, d.code, d.name
        ORDER BY d.code`
    ),
  ]);

  const n = (value) => Number(value || 0);
  return {
    term,
    stats: {
      totalStudents: n(students.students),
      applicants: n(students.applicants),
      currentlyEnrolled: n(enrolled.n),
      needsReview: n(apps.needs_review),
      forCompliance: n(apps.for_compliance),
      approved: n(apps.approved),
      rejected: n(apps.rejected),
      departments: n(structure.departments),
      programs: n(structure.programs),
    },
    recentApplications,
    recentActivities,
    departmentDistribution: departments.map((d) => ({ ...d, students: n(d.students) })),
  };
}

/** Student dashboard (S01). Only ever reads the signed-in student's own record. */
async function studentDashboard(studentId) {
  const term = await getCurrentTerm();
  const termId = term ? term.id : 0;

  const [[[student]], [[application]], [[enrollment]]] = await Promise.all([
    pool.query(
      `SELECT s.student_number AS studentNumber, s.first_name AS firstName, s.last_name AS lastName,
              s.classification, s.year_level AS yearLevel,
              d.code AS departmentCode, p.code AS programCode, p.name AS programName
         FROM students s
         LEFT JOIN departments d ON d.id = s.department_id
         LEFT JOIN programs p ON p.id = s.program_id
        WHERE s.id = ?`,
      [studentId]
    ),
    pool.query(
      `SELECT id, reference_no AS referenceNo, status, current_step AS currentStep,
              submitted_at AS submittedAt, compliance_notes AS complianceNotes,
              decision_reason AS decisionReason
         FROM enrollment_applications
        WHERE student_id = ? AND term_id = ?`,
      [studentId, termId]
    ),
    pool.query(
            `SELECT e.status, IFNULL(sec.name, IF(e.is_irregular = 1, 'Irregular', NULL)) AS sectionName
         FROM student_enrollments e
         LEFT JOIN sections sec ON sec.id = e.section_id
        WHERE e.student_id = ? AND e.term_id = ?`,
      [studentId, termId]
    ),
  ]);

  return { term, student, application: application || null, enrollment: enrollment || null };
}

module.exports = { adminDashboard, studentDashboard };