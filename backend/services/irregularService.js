// backend/services/irregularService.js
// Irregular students (revision 7B). The registrar marks a student as
// irregular; that student then chooses their own classes (any section's
// class of a subject) in the enrollment application, instead of getting
// every class of one section.
//
// Rules, checked when the student saves the choices, when they submit,
// and again when the registrar approves:
//   - every class is active, in an open section of the current term
//   - one class per subject (not the same subject twice)
//   - no two chosen classes meet at the same time
//   - the class still has a free seat
//   - the total units are within the limit in Settings (blank = no limit)
//
// Seats: a class's seats are its section's capacity, shared by the
// section's regular students and every irregular student registered in
// that class.

const { pool } = require('../config/db');

const SEATED = "('approved', 'enrolled')";
const MAX_CLASSES = 20;
const DAY = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** The unit limit from Settings, or null when there is none. */
async function unitLimit(db = pool) {
  const [[row]] = await db.query(
    "SELECT setting_value AS value FROM system_settings WHERE setting_key = 'irregular_max_units'"
  );
  const n = row ? Number.parseFloat(String(row.value).trim()) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Is this student marked irregular by the registrar? */
async function isIrregular(studentId, db = pool) {
  const [[row]] = await db.query('SELECT is_irregular FROM students WHERE id = ?', [studentId]);
  return Boolean(row && Number(row.is_irregular) === 1);
}

/**
 * Seats used, per class: the section's regular students (seated in the
 * section) plus the irregular students registered in that class.
 * `classes` need { id, sectionId }. Returns Map classId → used.
 */
async function seatsUsed(db, classes) {
  const used = new Map();
  if (!classes.length) return used;
  const sectionIds = [...new Set(classes.map((c) => c.sectionId))];
  const [regular] = await db.query(
    `SELECT section_id AS sectionId, COUNT(*) AS n FROM student_enrollments
      WHERE section_id IN (?) AND status IN ${SEATED} GROUP BY section_id`,
    [sectionIds]
  );
  const [irregular] = await db.query(
    `SELECT es.class_id AS classId, COUNT(*) AS n
       FROM enrollment_subjects es
       JOIN student_enrollments e ON e.id = es.enrollment_id
      WHERE es.class_id IN (?) AND es.status = 'registered' AND e.is_irregular = 1 AND e.status IN ${SEATED}
      GROUP BY es.class_id`,
    [classes.map((c) => c.id)]
  );
  const bySection = new Map(regular.map((r) => [r.sectionId, Number(r.n)]));
  const byClass = new Map(irregular.map((r) => [r.classId, Number(r.n)]));
  for (const c of classes) used.set(c.id, (bySection.get(c.sectionId) || 0) + (byClass.get(c.id) || 0));
  return used;
}

/**
 * The most irregular students registered in any one class of each section.
 * Regular students assigned to the section share those seats.
 * Returns Map sectionId → extra seats taken.
 */
async function irregularSeatsBySection(db, sectionIds) {
  const result = new Map();
  if (!sectionIds.length) return result;
  const [rows] = await db.query(
    `SELECT t.sectionId, MAX(t.n) AS extra FROM (
        SELECT c.section_id AS sectionId, c.id, COUNT(*) AS n
          FROM classes c
          JOIN enrollment_subjects es ON es.class_id = c.id AND es.status = 'registered'
          JOIN student_enrollments e ON e.id = es.enrollment_id AND e.is_irregular = 1 AND e.status IN ${SEATED}
         WHERE c.section_id IN (?)
         GROUP BY c.section_id, c.id) t
      GROUP BY t.sectionId`,
    [sectionIds]
  );
  for (const r of rows) result.set(r.sectionId, Number(r.extra));
  return result;
}

/** Classes (with meetings and seats) by id, in the given term only. */
async function loadClasses(db, classIds, termId) {
  if (!classIds.length) return [];
  const [rows] = await db.query(
    `SELECT c.id, c.instructor_name AS instructor, c.is_active AS classActive,
            sub.id AS subjectId, sub.code, sub.title, sub.units,
            s.id AS sectionId, s.name AS sectionName, s.year_level AS yearLevel, s.capacity,
            s.is_active AS sectionActive, s.term_id AS termId, p.code AS programCode
       FROM classes c
       JOIN sections s ON s.id = c.section_id
       JOIN subjects sub ON sub.id = c.subject_id
       JOIN programs p ON p.id = s.program_id
      WHERE c.id IN (?)
      ORDER BY sub.code, s.name`,
    [classIds]
  );
  const classes = rows.map((r) => ({
    id: r.id,
    subjectId: r.subjectId,
    code: r.code,
    title: r.title,
    units: Number(r.units),
    instructor: r.instructor || '',
    sectionId: r.sectionId,
    sectionName: r.sectionName,
    programCode: r.programCode,
    yearLevel: r.yearLevel,
    capacity: r.capacity,
    open: Number(r.classActive) === 1 && Number(r.sectionActive) === 1 && r.termId === termId,
    meetings: [],
  }));
  if (!classes.length) return classes;

  const [meetings] = await db.query(
    `SELECT cs.class_id AS classId, cs.day_of_week AS day, cs.meeting_type AS type,
            TIME_FORMAT(cs.start_time, '%H:%i') AS start, TIME_FORMAT(cs.end_time, '%H:%i') AS end,
            r.code AS roomCode
       FROM class_schedules cs JOIN rooms r ON r.id = cs.room_id
      WHERE cs.class_id IN (?)
      ORDER BY cs.day_of_week, cs.start_time`,
    [classes.map((c) => c.id)]
  );
  const used = await seatsUsed(db, classes);
  for (const c of classes) {
    c.meetings = meetings.filter((m) => m.classId === c.id)
      .map(({ day, type, start, end, roomCode }) => ({ day, type, start, end, roomCode }));
    c.seatsLeft = Math.max(0, c.capacity - (used.get(c.id) || 0));
  }
  return classes;
}

/** "13:30" → minutes after midnight. */
const minutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** The first pair of classes that meet at the same time, or null. */
function findClash(classes) {
  for (let i = 0; i < classes.length; i += 1) {
    for (let j = i + 1; j < classes.length; j += 1) {
      for (const a of classes[i].meetings) {
        for (const b of classes[j].meetings) {
          if (a.day === b.day && minutes(a.start) < minutes(b.end) && minutes(b.start) < minutes(a.end)) {
            return { a: classes[i], b: classes[j], day: a.day };
          }
        }
      }
    }
  }
  return null;
}

/**
 * Checks a set of chosen classes. Returns { classes, totalUnits, limit,
 * problems } where problems is a list of messages (empty = all good).
 * Before approval the student holds no seat yet, so a class with no seat
 * left is a problem.
 */
async function checkChoices(db, classIds, termId) {
  const problems = [];
  const ids = [...new Set(classIds.map(Number))].filter((n) => n > 0);
  if (ids.length > MAX_CLASSES) problems.push(`Choose at most ${MAX_CLASSES} classes.`);
  const classes = await loadClasses(db, ids.slice(0, MAX_CLASSES), termId);
  const label = (c) => `${c.code} (${c.sectionName})`;

  if (classes.length < Math.min(ids.length, MAX_CLASSES)) problems.push('A chosen class no longer exists. Choose your classes again.');
  for (const c of classes) {
    if (!c.open) problems.push(`${label(c)} is no longer offered this term.`);
    else if (c.seatsLeft <= 0) problems.push(`${label(c)} is full.`);
  }
  const seen = new Map();
  for (const c of classes) {
    if (seen.has(c.subjectId)) problems.push(`${c.code} is chosen twice (${seen.get(c.subjectId)} and ${c.sectionName}). Keep one.`);
    else seen.set(c.subjectId, c.sectionName);
  }
  const clash = findClash(classes);
  if (clash) problems.push(`${label(clash.a)} and ${label(clash.b)} meet at the same time on ${DAY[clash.day]}.`);

  const totalUnits = classes.reduce((sum, c) => sum + c.units, 0);
  const limit = await unitLimit(db);
  if (limit !== null && totalUnits > limit) {
    problems.push(`These classes add up to ${totalUnits} units; the most allowed is ${limit}.`);
  }
  return { classes, totalUnits, limit, problems };
}

/** The class ids chosen in an application. */
async function choiceIds(db, applicationId) {
  if (!applicationId) return [];
  const [rows] = await db.query('SELECT class_id FROM application_class_choices WHERE application_id = ? ORDER BY id', [applicationId]);
  return rows.map((r) => r.class_id);
}

/**
 * Classes offered in the current term, for the class picker.
 * Filters: programId, yearLevel, q (code or title). At most 300.
 */
async function offerings(termId, { programId, yearLevel, q } = {}) {
  const where = ['s.term_id = ?', 's.is_active = 1', 'c.is_active = 1'];
  const params = [termId];
  if (programId) { where.push('s.program_id = ?'); params.push(Number(programId)); }
  if (yearLevel) { where.push('s.year_level = ?'); params.push(Number(yearLevel)); }
  const text = String(q || '').trim();
  if (text) {
    const like = `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    where.push('(sub.code LIKE ? OR sub.title LIKE ?)');
    params.push(like, like);
  }
  const [rows] = await pool.query(
    `SELECT c.id FROM classes c
       JOIN sections s ON s.id = c.section_id
       JOIN subjects sub ON sub.id = c.subject_id
      WHERE ${where.join(' AND ')}
      ORDER BY sub.code, s.name
      LIMIT 301`,
    params
  );
  const classes = await loadClasses(pool, rows.slice(0, 300).map((r) => r.id), termId);
  return { classes, more: rows.length > 300 };
}

module.exports = {
  MAX_CLASSES,
  unitLimit,
  isIrregular,
  seatsUsed,
  irregularSeatsBySection,
  loadClasses,
  findClash,
  checkChoices,
  choiceIds,
  offerings,
};