// backend/services/academicService.js
// The signed-in student's official academic information for the current
// term (S05 Academic information; also used by the Registration form):
// program, term, enrollment status, section, and the registered classes
// with their meeting times and rooms.

const { pool } = require('../config/db');
const { getSettings } = require('./settingsService');
const { getStudent } = require('./studentService');

/** Everything Academic information shows. */
async function getMyAcademic(user) {
  const { student: s, currentTerm, currentStatus } = await getStudent(user.studentId);
  const settings = await getSettings(['registrar_email', 'registrar_office_hours', 'registrar_office_name']);

  let enrollment = null;
  let classes = [];
  if (currentTerm) {
    const [[row]] = await pool.query(
      `SELECT se.id, se.status, se.year_level AS yearLevel, se.approved_at AS approvedAt,
              se.section_assigned_at AS sectionAssignedAt,
              p.code AS programCode, p.name AS programName, d.code AS departmentCode, d.name AS departmentName,
              sec.id AS sectionId, ea.reference_no AS referenceNo, se.is_irregular AS isIrregular,
              -- Irregular students have no section; their forms say "Irregular" (revision 7B).
              IFNULL(sec.name, IF(se.is_irregular = 1 AND se.status = 'enrolled', 'Irregular', NULL)) AS sectionName         FROM student_enrollments se
         JOIN programs p ON p.id = se.program_id
         JOIN departments d ON d.id = p.department_id
         JOIN enrollment_applications ea ON ea.id = se.application_id
         LEFT JOIN sections sec ON sec.id = se.section_id
        WHERE se.student_id = ? AND se.term_id = ?`,
      [user.studentId, currentTerm.id]
    );
    enrollment = row || null;
  }

    if (enrollment && enrollment.sectionName) {
    const [rows] = await pool.query(
      `SELECT c.id, sub.code, sub.title, sub.units
         FROM enrollment_subjects es
         JOIN classes c ON c.id = es.class_id
         JOIN subjects sub ON sub.id = c.subject_id
        WHERE es.enrollment_id = ? AND es.status = 'registered'
        ORDER BY sub.code`,
      [enrollment.id]
    );
    const [meetings] = await pool.query(
      `SELECT cs.class_id AS classId, cs.day_of_week AS day,
              TIME_FORMAT(cs.start_time, '%H:%i') AS start, TIME_FORMAT(cs.end_time, '%H:%i') AS end,
              r.code AS roomCode
         FROM class_schedules cs
         JOIN rooms r ON r.id = cs.room_id
         JOIN enrollment_subjects es ON es.class_id = cs.class_id
        WHERE es.enrollment_id = ? AND es.status = 'registered'
        ORDER BY cs.day_of_week, cs.start_time`,
      [enrollment.id]
    );
    classes = rows.map((c) => ({
      code: c.code,
      title: c.title,
      units: Number(c.units),
      meetings: meetings.filter((m) => m.classId === c.id).map(({ day, start, end, roomCode }) => ({ day, start, end, roomCode })),
    }));
  }

  return {
    term: currentTerm,
    status: currentStatus,
    program: {
      departmentCode: enrollment ? enrollment.departmentCode : s.departmentCode,
      departmentName: enrollment ? enrollment.departmentName : s.departmentName,
      programName: enrollment ? enrollment.programName : s.programName,
      yearLevel: enrollment ? enrollment.yearLevel : s.yearLevel,
    },
    student: {
      studentNumber: s.studentNumber,
      firstName: s.firstName,
      middleName: s.middleName,
      lastName: s.lastName,
    },
    enrollment: enrollment && {
      status: enrollment.status,
      referenceNo: enrollment.referenceNo,
      approvedAt: enrollment.approvedAt,
      sectionName: enrollment.sectionName,
      isIrregular: Number(enrollment.isIrregular) === 1,
      sectionAssignedAt: enrollment.sectionAssignedAt,
    },
    classes,
    totalUnits: classes.reduce((sum, c) => sum + c.units, 0),
    registrar: {
      office: settings.registrar_office_name || 'Office of the Registrar',
      email: settings.registrar_email || '',
      hours: settings.registrar_office_hours || '',
    },
  };
}

module.exports = { getMyAcademic };