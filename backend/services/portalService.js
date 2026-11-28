// backend/services/portalService.js
// Information every signed-in page needs for its header and sidebar:
// who is signed in, the current academic term, campus details, and how
// many notifications are unread. One request instead of four.

const { pool } = require('../config/db');
const { getSettings } = require('./settingsService');

const SEMESTER_LABEL = { first: 'First semester', second: 'Second semester', midyear: 'Midyear' };

/** "2026-2027" + "first" -> "AY 2026–2027 · First semester" */
function termLabel(term) {
  if (!term) return 'No current term set';
  return `AY ${term.academic_year.replace('-', '–')} · ${SEMESTER_LABEL[term.semester]}`;
}

async function getCurrentTerm() {
  const [[term]] = await pool.query(
    `SELECT id, academic_year, semester, enrollment_status,
            DATE_FORMAT(enrollment_opens, '%Y-%m-%d') AS enrollment_opens,
            DATE_FORMAT(enrollment_closes, '%Y-%m-%d') AS enrollment_closes
       FROM academic_terms WHERE is_current = 1 LIMIT 1`
  );
  if (!term) return null;
  return {
    id: term.id,
    academicYear: term.academic_year,
    semester: term.semester,
    semesterLabel: SEMESTER_LABEL[term.semester],
    label: termLabel(term),
    enrollmentStatus: term.enrollment_status,
    enrollmentOpens: term.enrollment_opens,   // 'YYYY-MM-DD' text, no time-zone surprises
    enrollmentCloses: term.enrollment_closes,
  };
}

async function getContext(user) {
  const [term, settings, [[unread]]] = await Promise.all([
    getCurrentTerm(),
    getSettings(['campus_university_name', 'campus_name', 'registrar_email', 'registrar_office_hours']),
    pool.query('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', [user.id]),
  ]);

  return {
    user,
    term,
    campus: {
      university: settings.campus_university_name,
      campus: settings.campus_name,
      registrarEmail: settings.registrar_email,
      officeHours: settings.registrar_office_hours,
    },
    unreadNotifications: Number(unread.n),
  };
}

module.exports = { getContext, getCurrentTerm, termLabel, SEMESTER_LABEL };