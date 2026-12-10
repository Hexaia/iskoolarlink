// backend/services/scheduleService.js
// The section Schedule panel (Phase 2 decision Q7).
//
// A section's schedule is made of CLASSES (one per subject) and each class
// has one or more MEETINGS (day, start, end, room).
//
// A subject can be added to a section when it is active and matches the
// section's year level and the term's semester, and it either belongs to
// the section's program or is general education of the same department.
//
// A meeting is refused when it would overlap:
//   1. another class meeting in the SAME ROOM (same term, same day)
//   2. another class of the SAME SECTION (students can't be in two places)
//   3. a time the room is marked UNAVAILABLE
// Two time slots overlap when each one starts before the other ends, so
// 08:00–09:00 and 09:00–10:00 can follow each other.
//
// Revision 4: each meeting is a lecture or a laboratory meeting (it fills
// in from the room's type and can be changed), several days can be added
// in one step ("MW 8:00–9:30"), and each class shows how many of its
// expected weekly hours (from its lecture/lab units) are scheduled.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { termLabel } = require('./portalService');
const { DAY_NAMES, splitUnits, contactHours } = require('./catalogService');

const SEATED = "('approved', 'enrolled')";

/** Loads (and optionally locks) a section with its term and department. */
async function loadSection(db, sectionId, lock = false) {
  const [[section]] = await db.query(
    `SELECT s.id, s.name, s.term_id AS termId, s.program_id AS programId, s.year_level AS yearLevel,
            s.capacity, s.is_active AS isActive, p.code AS programCode, p.department_id AS departmentId,
            t.academic_year, t.semester
       FROM sections s
       JOIN programs p ON p.id = s.program_id
       JOIN academic_terms t ON t.id = s.term_id
      WHERE s.id = ? ${lock ? 'FOR UPDATE' : ''}`,
    [sectionId]
  );
  if (!section) throw new AppError(404, 'Section not found.');
  section.isActive = Number(section.isActive) === 1;
  section.termLabel = termLabel(section);
  return section;
}

/** Everything the Schedule panel shows for one section. */
async function getSchedule(sectionId) {
  const section = await loadSection(pool, sectionId);

  const [classes] = await pool.query(
    `SELECT c.id, c.instructor_name, sub.id AS subjectId, sub.code, sub.title, sub.units, sub.lec_units, sub.lab_units       FROM classes c JOIN subjects sub ON sub.id = c.subject_id
      WHERE c.section_id = ?
      ORDER BY sub.code`,
    [sectionId]
  );
  const [meetings] = await pool.query(
    `SELECT cs.id, cs.class_id AS classId, cs.day_of_week AS day,
            TIME_FORMAT(cs.start_time, '%H:%i') AS start, TIME_FORMAT(cs.end_time, '%H:%i') AS end,
            cs.meeting_type AS type, r.id AS roomId, r.code AS roomCode
       FROM class_schedules cs
       JOIN classes c ON c.id = cs.class_id
       JOIN rooms r ON r.id = cs.room_id
      WHERE c.section_id = ?
      ORDER BY cs.day_of_week, cs.start_time`,
    [sectionId]
  );
  const [available] = await pool.query(
    `SELECT sub.id, sub.code, sub.title, sub.units, (sub.program_id IS NULL) AS isGe
       FROM subjects sub
      WHERE sub.is_active = 1 AND sub.year_level = ? AND sub.semester = ?
        AND (sub.program_id = ? OR (sub.program_id IS NULL AND (sub.department_id = ? OR sub.is_general_education = 1)))
        AND sub.id NOT IN (SELECT subject_id FROM classes WHERE section_id = ?)
      ORDER BY sub.code`,
    [section.yearLevel, section.semester, section.programId, section.departmentId, sectionId]
  );
  const [rooms] = await pool.query(
    `SELECT id, code, room_type AS roomType, capacity FROM rooms WHERE is_active = 1 ORDER BY code`
  );

  const perUnit = await contactHours();
  const minutes = (m) => toMinutes(m.end) - toMinutes(m.start);
  const list = classes.map((c) => {
    const { lecUnits, labUnits } = splitUnits(c.units, c.lec_units, c.lab_units);
    const own = meetings.filter((m) => m.classId === c.id);
    const sum = (type) => own.filter((m) => m.type === type).reduce((t, m) => t + minutes(m), 0) / 60;
    return {
      id: c.id,
      subjectId: c.subjectId,
      code: c.code,
      title: c.title,
      instructorName: c.instructor_name || '',
      units: Number(c.units),
      lecUnits,
      labUnits,
      // Weekly contact hours: expected from the units, and already scheduled.
      hours: {
        lecture: { expected: lecUnits * perUnit.lecture, scheduled: sum('lecture') },
        laboratory: { expected: labUnits * perUnit.laboratory, scheduled: sum('laboratory') },
      },
      meetings: own.map((m) => ({ ...m, dayName: DAY_NAMES[m.day] })),
    };
  });
  return {
    section,
    classes: list,
    totalUnits: list.reduce((sum, c) => sum + c.units, 0),
    availableSubjects: available.map((s) => ({ ...s, units: Number(s.units), isGe: Number(s.isGe) === 1 })),
    rooms,
  };
}

/** Admin action: add a subject (class) to a section. */
async function addClass(sectionId, subjectId, adminUserId, req) {
  return withTransaction(async (conn) => {
    const section = await loadSection(conn, sectionId, true);
    if (!section.isActive) throw new AppError(409, 'This section is closed. Reopen it before changing its schedule.');

    const [[subject]] = await conn.query(
      'SELECT id, code, program_id, department_id, year_level, semester, is_active FROM subjects WHERE id = ?',
      [subjectId]
    );
    if (!subject || !subject.is_active) throw new AppError(404, 'Subject not found or switched off.');
    const fits = subject.year_level === section.yearLevel && subject.semester === section.semester
      && (subject.program_id === section.programId
        || (subject.program_id === null && subject.department_id === section.departmentId));
    if (!fits) {
      throw new AppError(409, `${subject.code} does not belong to this section’s program, year level and semester.`);
    }

    const [[already]] = await conn.query('SELECT id FROM classes WHERE section_id = ? AND subject_id = ?', [sectionId, subjectId]);
    if (already) throw new AppError(409, `${subject.code} is already in this section.`);

    const [result] = await conn.query(
      'INSERT INTO classes (section_id, subject_id, created_by) VALUES (?, ?, ?)',
      [sectionId, subjectId, adminUserId]
    );
    // Students already seated in the section take the new subject too.
    const [registered] = await conn.query(
      `INSERT INTO enrollment_subjects (enrollment_id, class_id)
       SELECT e.id, ? FROM student_enrollments e
        WHERE e.section_id = ? AND e.status IN ${SEATED}`,
      [result.insertId, sectionId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'schedule.class_added', entityType: 'section', entityId: sectionId,
        summary: `Added ${subject.code} to ${section.name}`, req,
      },
      conn
    );
    return { classId: result.insertId, studentsRegistered: registered.affectedRows };
  });
}

/** Admin action: remove a subject from a section (only before grades exist). */
async function removeClass(classId, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[cls]] = await conn.query(
      `SELECT c.id, c.section_id AS sectionId, sub.code, s.name AS sectionName
         FROM classes c JOIN subjects sub ON sub.id = c.subject_id JOIN sections s ON s.id = c.section_id
        WHERE c.id = ? FOR UPDATE`,
      [classId]
    );
    if (!cls) throw new AppError(404, 'Class not found.');
    const [[{ graded }]] = await conn.query(
      `SELECT COUNT(*) AS graded FROM grades g
         JOIN enrollment_subjects es ON es.id = g.enrollment_subject_id
        WHERE es.class_id = ?`,
      [classId]
    );
    if (Number(graded) > 0) {
      throw new AppError(409, `${cls.code} already has grades, so it cannot be removed from ${cls.sectionName}.`);
    }

    const [dropped] = await conn.query('DELETE FROM enrollment_subjects WHERE class_id = ?', [classId]);
    await conn.query('DELETE FROM classes WHERE id = ?', [classId]); // its meetings are removed with it
    await logAudit(
      {
        actorUserId: adminUserId, action: 'schedule.class_removed', entityType: 'section', entityId: cls.sectionId,
        summary: `Removed ${cls.code} from ${cls.sectionName}`,
        details: { studentsUnregistered: dropped.affectedRows }, req,
      },
      conn
    );
    return { ok: true };
  });
}

/** Finds the first thing a new meeting would overlap, or null. */
async function findConflict(conn, { termId, sectionId, roomId, day, start, end, exceptMeetingId = 0 }) {
  // 1. Same room, same term, same day, overlapping time.
  const [[roomClash]] = await conn.query(
    `SELECT sub.code, s.name AS sectionName,
            TIME_FORMAT(cs.start_time, '%H:%i') AS start, TIME_FORMAT(cs.end_time, '%H:%i') AS end
       FROM class_schedules cs
       JOIN classes c ON c.id = cs.class_id
       JOIN sections s ON s.id = c.section_id
       JOIN subjects sub ON sub.id = c.subject_id
      WHERE cs.room_id = ? AND s.term_id = ? AND cs.day_of_week = ?
        AND cs.start_time < ? AND cs.end_time > ? AND cs.id <> ?
      LIMIT 1`,
    [roomId, termId, day, end, start, exceptMeetingId]
  );
  if (roomClash) {
    return { field: 'roomId', message: `Room is taken: ${roomClash.code} (${roomClash.sectionName}) meets there ${roomClash.start}–${roomClash.end}.` };
  }

  // 2. Same section, same day, overlapping time (any room).
  const [[sectionClash]] = await conn.query(
    `SELECT sub.code, TIME_FORMAT(cs.start_time, '%H:%i') AS start, TIME_FORMAT(cs.end_time, '%H:%i') AS end
       FROM class_schedules cs
       JOIN classes c ON c.id = cs.class_id
       JOIN subjects sub ON sub.id = c.subject_id
      WHERE c.section_id = ? AND cs.day_of_week = ?
        AND cs.start_time < ? AND cs.end_time > ? AND cs.id <> ?
      LIMIT 1`,
    [sectionId, day, end, start, exceptMeetingId]
  );
  if (sectionClash) {
    return { field: 'start', message: `This section already has ${sectionClash.code} ${sectionClash.start}–${sectionClash.end}.` };
  }

  // 3. The room is marked unavailable then (this term or every term).
  const [[blocked]] = await conn.query(
    `SELECT TIME_FORMAT(start_time, '%H:%i') AS start, TIME_FORMAT(end_time, '%H:%i') AS end, reason
       FROM room_unavailability
      WHERE room_id = ? AND day_of_week = ? AND (term_id IS NULL OR term_id = ?)
        AND start_time < ? AND end_time > ?
      LIMIT 1`,
    [roomId, day, termId, end, start]
  );
  if (blocked) {
    return { field: 'roomId', message: `Room is unavailable ${blocked.start}–${blocked.end}${blocked.reason ? ` (${blocked.reason})` : ''}.` };
  }
  return null;
}

/** Admin action: add a meeting time to a class. */
async function addMeeting(classId, { day, start, end, roomId }, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[cls]] = await conn.query(
      `SELECT c.id, c.section_id AS sectionId, sub.code FROM classes c
         JOIN subjects sub ON sub.id = c.subject_id WHERE c.id = ?`,
      [classId]
    );
    if (!cls) throw new AppError(404, 'Class not found.');
    // Lock the section and the room so two admins scheduling at the same
    // moment take turns and cannot both book the same slot.
    const section = await loadSection(conn, cls.sectionId, true);
    if (!section.isActive) throw new AppError(409, 'This section is closed. Reopen it before changing its schedule.');
    const [[room]] = await conn.query(
      'SELECT id, code, capacity, is_active FROM rooms WHERE id = ? FOR UPDATE',
      [roomId]
    );
    if (!room || !room.is_active) throw new AppError(409, 'Choose a room that is in use.', { roomId: 'Choose a room that is in use.' });

    const conflict = await findConflict(conn, { termId: section.termId, sectionId: section.id, roomId, day, start, end });
    if (conflict) throw new AppError(409, conflict.message, { [conflict.field]: conflict.message });

    const [result] = await conn.query(
      'INSERT INTO class_schedules (class_id, day_of_week, start_time, end_time, room_id) VALUES (?, ?, ?, ?, ?)',
      [classId, day, start, end, roomId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'schedule.meeting_added', entityType: 'section', entityId: section.id,
        summary: `${section.name}: ${cls.code} on ${DAY_NAMES[day]} ${start}–${end} in ${room.code}`, req,
      },
      conn
    );
    // A smaller room is allowed (e.g. a lab used in shifts) but worth a warning.
    const warning = room.capacity && room.capacity < section.capacity
      ? `${room.code} has ${room.capacity} seats but ${section.name} allows ${section.capacity} students.`
      : null;
    return { id: result.insertId, warning };
  });
}

const MEETING_TYPES = ['lecture', 'laboratory'];
const toMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const DAY_SHORT = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * Admin action: add the same time to one or more days ("MW 8:00–9:30").
 * Every day is checked first; if any day clashes, nothing is saved.
 * meetingType: 'lecture' | 'laboratory' (empty = from the room's type).
 */
async function addMeetings(classId, { days, start, end, roomId, meetingType }, adminUserId, req) {
  const list = [...new Set((days || []).map(Number))].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (!list.length) throw new AppError(400, 'Choose at least one day.', { days: 'Choose at least one day.' });

  return withTransaction(async (conn) => {
    const [[cls]] = await conn.query(
      `SELECT c.id, c.section_id AS sectionId, sub.code FROM classes c
         JOIN subjects sub ON sub.id = c.subject_id WHERE c.id = ?`,
      [classId]
    );
    if (!cls) throw new AppError(404, 'Class not found.');
    const section = await loadSection(conn, cls.sectionId, true);
    if (!section.isActive) throw new AppError(409, 'This section is closed. Reopen it before changing its schedule.');
    const [[room]] = await conn.query(
      'SELECT id, code, capacity, room_type, is_active FROM rooms WHERE id = ? FOR UPDATE',
      [roomId]
    );
    if (!room || !room.is_active) throw new AppError(409, 'Choose a room that is in use.', { roomId: 'Choose a room that is in use.' });
    const type = MEETING_TYPES.includes(meetingType) ? meetingType : (room.room_type === 'laboratory' ? 'laboratory' : 'lecture');

    for (const day of list) {
      const conflict = await findConflict(conn, { termId: section.termId, sectionId: section.id, roomId, day, start, end });
      if (conflict) {
        const message = `${DAY_NAMES[day]}: ${conflict.message} Nothing was saved.`;
        throw new AppError(409, message, { [conflict.field]: message });
      }
    }
    const ids = [];
    for (const day of list) {
      const [result] = await conn.query(
        `INSERT INTO class_schedules (class_id, day_of_week, start_time, end_time, room_id, meeting_type)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [classId, day, start, end, roomId, type]
      );
      ids.push(result.insertId);
    }
    await logAudit(
      {
        actorUserId: adminUserId, action: 'schedule.meeting_added', entityType: 'section', entityId: section.id,
        summary: `${section.name}: ${cls.code} ${type} on ${list.map((d) => DAY_SHORT[d]).join('/')} ${start}–${end} in ${room.code}`, req,
      },
      conn
    );
    const warning = room.capacity && room.capacity < section.capacity
      ? `${room.code} has ${room.capacity} seats but ${section.name} allows ${section.capacity} students.`
      : null;
    return { ids, type, warning };
  });
}

async function removeMeeting(meetingId, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[meeting]] = await conn.query(
      `SELECT cs.id, c.section_id AS sectionId, sub.code, s.name AS sectionName, s.is_active
         FROM class_schedules cs
         JOIN classes c ON c.id = cs.class_id
         JOIN subjects sub ON sub.id = c.subject_id
         JOIN sections s ON s.id = c.section_id
        WHERE cs.id = ? FOR UPDATE`,
      [meetingId]
    );
    if (!meeting) throw new AppError(404, 'Meeting time not found.');
    await conn.query('DELETE FROM class_schedules WHERE id = ?', [meetingId]);
    await logAudit(
      {
        actorUserId: adminUserId, action: 'schedule.meeting_removed', entityType: 'section', entityId: meeting.sectionId,
        summary: `${meeting.sectionName}: removed a ${meeting.code} meeting time`, req,
      },
      conn
    );
    return { ok: true };
  });
}

/** When a room is busy in a term: classes and unavailable times, by day. */
async function roomAvailability(roomId, termId) {
  const [[room]] = await pool.query('SELECT id, code, capacity FROM rooms WHERE id = ?', [roomId]);
  if (!room) throw new AppError(404, 'Room not found.');
  const [classes] = await pool.query(
    `SELECT cs.day_of_week AS day, TIME_FORMAT(cs.start_time, '%H:%i') AS start, TIME_FORMAT(cs.end_time, '%H:%i') AS end,
            CONCAT(sub.code, ' · ', s.name) AS label
       FROM class_schedules cs
       JOIN classes c ON c.id = cs.class_id
       JOIN sections s ON s.id = c.section_id
       JOIN subjects sub ON sub.id = c.subject_id
      WHERE cs.room_id = ? AND s.term_id = ?`,
    [roomId, termId]
  );
  const [blocks] = await pool.query(
    `SELECT day_of_week AS day, TIME_FORMAT(start_time, '%H:%i') AS start, TIME_FORMAT(end_time, '%H:%i') AS end,
            CONCAT('Unavailable', IFNULL(CONCAT(' · ', reason), '')) AS label
       FROM room_unavailability WHERE room_id = ? AND (term_id IS NULL OR term_id = ?)`,
    [roomId, termId]
  );
  const busy = [...classes, ...blocks]
    .map((b) => ({ ...b, dayName: DAY_NAMES[b.day] }))
    .sort((a, b) => a.day - b.day || a.start.localeCompare(b.start));
  return { room, busy };
}

module.exports = { getSchedule, addClass, removeClass, addMeeting, addMeetings, removeMeeting, roomAvailability };