// backend/services/catalogService.js
// The building blocks of a class schedule (Phase 2 decision Q7):
//   - SUBJECTS: the course catalogue (code, title, units split into
//     lecture and laboratory units, program, year level, semester).
//     program = none means a general education subject any program of
//     the department can take (GE, NSTP, ...).
//   - ROOMS: where classes meet (type, capacity).
//   - ROOM UNAVAILABILITY: times a room cannot be used (maintenance,
//     events), for one term or every term.
// Nothing is deleted once it is in use: subjects and rooms are switched
// off instead, so old schedules and grades keep pointing at them.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit, diffFields, fmt } = require('../utils/audit');
const { getSettings } = require('./settingsService');

const PAGE_SIZE = 10;
const SEMESTERS = ['first', 'second', 'midyear'];
const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// =========================== SUBJECTS ===========================

/**
 * One page of subjects.
 * @param filters { search?, departmentId?, programId?, yearLevel?, semester?, page? }
 *   programId = 'ge' lists only general education subjects.
 */
async function listSubjects({ search = '', departmentId, programId, yearLevel, semester, page = 1 } = {}) {
  const where = [];
  const params = [];
  if (search) {
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push('(sub.code LIKE ? OR sub.title LIKE ?)');
    params.push(like, like);
  }
  // With a program chosen, the program decides (its general education courses
  // belong to another department), so the department filter is not applied.
  if (departmentId && !(programId && programId !== 'ge')) { where.push('sub.department_id = ?'); params.push(departmentId); }
  if (programId === 'ge') where.push('sub.program_id IS NULL');
  else if (programId) {
    // A program's courses: its own, those shared in its department, and general education.
    where.push(`(sub.program_id = ? OR (sub.program_id IS NULL AND (sub.is_general_education = 1
      OR sub.department_id = (SELECT p.department_id FROM programs p WHERE p.id = ?))))`);
    params.push(programId, programId);
  }
  if (yearLevel) { where.push('sub.year_level = ?'); params.push(yearLevel); }
  if (semester) { where.push('sub.semester = ?'); params.push(semester); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM subjects sub ${whereSql}`, params);
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, Number(page) || 1), pageCount);

  const [rows] = await pool.query(
    `SELECT sub.id, sub.code, sub.title, sub.description, sub.units, sub.lec_units, sub.lab_units,
            sub.department_id AS departmentId, d.code AS departmentCode,
            sub.program_id AS programId, p.code AS programCode,
            sub.year_level AS yearLevel, sub.semester, sub.is_active AS isActive,
            (SELECT COUNT(*) FROM classes c WHERE c.subject_id = sub.id) AS classCount
       FROM subjects sub
       JOIN departments d ON d.id = sub.department_id
       LEFT JOIN programs p ON p.id = sub.program_id
     ${whereSql}
      ORDER BY sub.is_active DESC, d.id, sub.year_level, FIELD(sub.semester, 'first', 'second', 'midyear'), sub.code
      LIMIT ? OFFSET ?`,
    [...params, PAGE_SIZE, (safePage - 1) * PAGE_SIZE]
  );

  return {
    subjects: rows.map(({ lec_units: lec, lab_units: lab, ...r }) => ({
      ...r,
      units: Number(r.units),
      ...splitUnits(r.units, lec, lab),
      isActive: Number(r.isActive) === 1,
      classCount: Number(r.classCount),
    })),
    total,
    page: safePage,
    pageCount,
    pageSize: PAGE_SIZE,
    hours: await contactHours(),
  };
}

/** Lecture/lab units of a subject. lec_units NULL = all lecture (not split yet). */
function splitUnits(units, lec, lab) {
  return lec === null || lec === undefined
    ? { lecUnits: Number(units), labUnits: 0 }
    : { lecUnits: Number(lec), labUnits: Number(lab) };
}

/** Contact hours per week for one lecture unit and one laboratory unit (Settings). */
async function contactHours() {
  const s = await getSettings(['lecture_hours_per_unit', 'laboratory_hours_per_unit']);
  return { lecture: s.lecture_hours_per_unit || 1, laboratory: s.laboratory_hours_per_unit || 3 };
}

/** Checks department/program and the unique code; returns clean values. */
async function checkSubject(conn, data, exceptId = 0) {
  // Lecture + laboratory units. Older callers may send only `units`:
  // then the whole subject counts as lecture.
  const split = data.lecUnits !== undefined && data.lecUnits !== null && data.lecUnits !== '';
  const lecUnits = split ? Number(data.lecUnits) : Number(data.units);
  const labUnits = split ? Number(data.labUnits || 0) : 0;
  const clean = {
    code: String(data.code).trim().toUpperCase().replace(/\s+/g, ' '),
    title: String(data.title).trim(),
    description: data.description ? String(data.description).trim() : null,
    lecUnits,
    labUnits,
    units: lecUnits + labUnits,
    departmentId: Number(data.departmentId),
    programId: data.programId ? Number(data.programId) : null,
    yearLevel: Number(data.yearLevel),
    semester: data.semester,
  };
  const errors = {};
  const half = (n) => Number.isFinite(n) && n >= 0 && Number.isInteger(n * 2);
  if (!half(clean.lecUnits)) errors.lecUnits = 'Use 0 or more, in half units.';
  if (!half(clean.labUnits)) errors.labUnits = 'Use 0 or more, in half units.';
  if (!errors.lecUnits && !errors.labUnits && (clean.units < 0.5 || clean.units > 10)) {
    errors.lecUnits = 'Lecture and lab units together must be 0.5 to 10.';
  }

  const [[dept]] = await conn.query('SELECT id FROM departments WHERE id = ?', [clean.departmentId]);
  if (!dept) errors.departmentId = 'Choose a department.';
  if (clean.programId) {
    const [[program]] = await conn.query('SELECT department_id FROM programs WHERE id = ?', [clean.programId]);
    if (!program) errors.programId = 'Choose a program.';
    else if (program.department_id !== clean.departmentId) errors.programId = 'This program belongs to another department.';
  }
  const [[taken]] = await conn.query('SELECT id FROM subjects WHERE code = ? AND id <> ?', [clean.code, exceptId]);
  if (taken) errors.code = 'Another subject already uses this code.';

  if (Object.keys(errors).length) throw new AppError(409, 'Some details need to be fixed before saving.', errors);
  return clean;
}

async function createSubject(data, adminUserId, req) {
  return withTransaction(async (conn) => {
    const s = await checkSubject(conn, data);
    const [result] = await conn.query(
      `INSERT INTO subjects (code, title, description, units, lec_units, lab_units, department_id, program_id, year_level, semester)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [s.code, s.title, s.description, s.units, s.lecUnits, s.labUnits, s.departmentId, s.programId, s.yearLevel, s.semester]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'subject.created', entityType: 'subject', entityId: result.insertId,
        summary: `Added subject ${s.code} – ${s.title}`.slice(0, 255), req,
      },
      conn
    );
    return { id: result.insertId };
  });
}

// What the Activity log shows when a subject or room is edited (before → after).
const SEMESTER_WORD = { first: 'First semester', second: 'Second semester', midyear: 'Midyear' };
const ROOM_TYPE_WORD = { lecture: 'Lecture', laboratory: 'Laboratory', gymnasium: 'Gymnasium', field: 'Field', other: 'Other' };
const SUBJECT_LOG_FIELDS = [
  ['code', 'Code'], ['title', 'Title'], ['lec_units', 'Lecture units', fmt.number], ['lab_units', 'Laboratory units', fmt.number],
  ['department', 'Department'], ['program', 'Program', (v) => v || 'General education'],
  ['year_level', 'Year level', fmt.year], ['semester', 'Semester', (v) => SEMESTER_WORD[v] || v],
  ['description', 'Description'], ['is_active', 'Active', fmt.yesNo],
];
const ROOM_LOG_FIELDS = [
  ['code', 'Room code'], ['room_type', 'Room type', (v) => ROOM_TYPE_WORD[v] || v], ['name', 'Name'],
  ['building', 'Building'], ['capacity', 'Capacity', fmt.number], ['notes', 'Notes'], ['is_active', 'Active', fmt.yesNo],
];
async function subjectSnapshot(conn, subjectId) {
  const [[row]] = await conn.query(
    `SELECT sub.code, sub.title, sub.lec_units, sub.lab_units, d.code AS department, p.code AS program,
            sub.year_level, sub.semester, sub.description, sub.is_active
       FROM subjects sub
       LEFT JOIN departments d ON d.id = sub.department_id
       LEFT JOIN programs p ON p.id = sub.program_id
      WHERE sub.id = ?`,
    [subjectId]
  );
  return row;
}
async function roomSnapshot(conn, roomId) {
  const [[row]] = await conn.query(
    'SELECT code, room_type, name, building, capacity, notes, is_active FROM rooms WHERE id = ?',
    [roomId]
  );
  return row;
}

/**
 * Edits a subject. Once a subject is used by a class, its code, total units
 * and curriculum place (program/year/semester) are locked, because
 * schedules, registration forms and grades already depend on them. How the
 * units split into lecture and laboratory can still be corrected.
 */
async function updateSubject(subjectId, data, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[current]] = await conn.query(
      `SELECT id, code, units, department_id, program_id, year_level, semester,
              (SELECT COUNT(*) FROM classes c WHERE c.subject_id = subjects.id) AS class_count
         FROM subjects WHERE id = ? FOR UPDATE`,
      [subjectId]
    );
    if (!current) throw new AppError(404, 'Subject not found.');
    const s = await checkSubject(conn, data, subjectId);

    if (Number(current.class_count) > 0) {
      const locked = {};
      if (s.code !== current.code) locked.code = 'Locked: this subject is already used by a class.';
      if (s.units !== Number(current.units)) {
        locked.lecUnits = `Locked: already used by a class, so the total must stay ${Number(current.units)} units.`;
      }
      if (s.departmentId !== current.department_id || s.programId !== current.program_id
          || s.yearLevel !== current.year_level || s.semester !== current.semester) {
        locked.programId = 'Locked: this subject is already used by a class.';
      }
      if (Object.keys(locked).length) throw new AppError(409, 'This subject is already scheduled, so some details cannot change.', locked);
    }
    const snapshotBefore = await subjectSnapshot(conn, subjectId);
    await conn.query(
      `UPDATE subjects SET code = ?, title = ?, description = ?, units = ?, lec_units = ?, lab_units = ?,
              department_id = ?, program_id = ?, year_level = ?, semester = ?, is_active = ?
        WHERE id = ?`,
      [s.code, s.title, s.description, s.units, s.lecUnits, s.labUnits, s.departmentId, s.programId,
        s.yearLevel, s.semester, data.isActive ? 1 : 0, subjectId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'subject.updated', entityType: 'subject', entityId: subjectId,
              summary: `Updated subject ${s.code}${data.isActive ? '' : ' (switched off)'}`,
        details: { changes: diffFields(SUBJECT_LOG_FIELDS, snapshotBefore, await subjectSnapshot(conn, subjectId)) },
        req,
      },
      conn
    );
    return { ok: true };
  });
}
// =========================== ROOMS ===========================

async function listRooms() {
  const [rooms] = await pool.query(
    `SELECT id, code, name, building, room_type AS roomType, capacity, is_active AS isActive, notes
       FROM rooms ORDER BY is_active DESC, code`
  );
  const [blocks] = await pool.query(
    `SELECT u.id, u.room_id AS roomId, u.term_id AS termId, u.day_of_week AS day,
            TIME_FORMAT(u.start_time, '%H:%i') AS start, TIME_FORMAT(u.end_time, '%H:%i') AS end, u.reason
       FROM room_unavailability u ORDER BY u.day_of_week, u.start_time`
  );
  return rooms.map((r) => ({
    ...r,
    isActive: Number(r.isActive) === 1,
    blocks: blocks.filter((b) => b.roomId === r.id).map((b) => ({ ...b, dayName: DAY_NAMES[b.day] })),
  }));
}

function cleanRoom(data) {
  return {
    code: String(data.code).trim().replace(/\s+/g, ' '),
    name: data.name ? String(data.name).trim() : null,
    building: data.building ? String(data.building).trim() : null,
    roomType: data.roomType,
    capacity: data.capacity ? Number(data.capacity) : null,
    notes: data.notes ? String(data.notes).trim() : null,
  };
}

async function assertRoomCodeFree(conn, code, exceptId = 0) {
  const [[taken]] = await conn.query('SELECT id FROM rooms WHERE code = ? AND id <> ?', [code, exceptId]);
  if (taken) throw new AppError(409, 'Another room already uses this code.', { code: 'Another room already uses this code.' });
}

async function createRoom(data, adminUserId, req) {
  return withTransaction(async (conn) => {
    const r = cleanRoom(data);
    await assertRoomCodeFree(conn, r.code);
    const [result] = await conn.query(
      'INSERT INTO rooms (code, name, building, room_type, capacity, notes) VALUES (?, ?, ?, ?, ?, ?)',
      [r.code, r.name, r.building, r.roomType, r.capacity, r.notes]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'room.created', entityType: 'room', entityId: result.insertId,
        summary: `Added room ${r.code}`, req,
      },
      conn
    );
    return { id: result.insertId };
  });
}

async function updateRoom(roomId, data, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[current]] = await conn.query('SELECT id FROM rooms WHERE id = ? FOR UPDATE', [roomId]);
    if (!current) throw new AppError(404, 'Room not found.');
    const r = cleanRoom(data);
    await assertRoomCodeFree(conn, r.code, roomId);
        const snapshotBefore = await roomSnapshot(conn, roomId);
    await conn.query(
      `UPDATE rooms SET code = ?, name = ?, building = ?, room_type = ?, capacity = ?, notes = ?, is_active = ?
        WHERE id = ?`,
      [r.code, r.name, r.building, r.roomType, r.capacity, r.notes, data.isActive ? 1 : 0, roomId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'room.updated', entityType: 'room', entityId: roomId,
        summary: `Updated room ${r.code}${data.isActive ? '' : ' (switched off)'}`,
        details: { changes: diffFields(ROOM_LOG_FIELDS, snapshotBefore, await roomSnapshot(conn, roomId)) },
        req,
      },
      conn
    );
    return { ok: true };
  });
}

/**
 * Admin action: mark a room unavailable at a time (one term or every term).
 * Refused if a class already meets in the room at that time, so no
 * existing schedule is silently broken.
 */
async function addRoomBlock(roomId, { termId, day, start, end, reason }, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[room]] = await conn.query('SELECT id, code FROM rooms WHERE id = ? FOR UPDATE', [roomId]);
    if (!room) throw new AppError(404, 'Room not found.');
    if (termId) {
      const [[term]] = await conn.query('SELECT id FROM academic_terms WHERE id = ?', [termId]);
      if (!term) throw new AppError(400, 'Choose an academic term.', { termId: 'Choose an academic term.' });
    }

    const [clash] = await conn.query(
      `SELECT sec.name AS sectionName, sub.code AS subjectCode,
              TIME_FORMAT(cs.start_time, '%H:%i') AS start, TIME_FORMAT(cs.end_time, '%H:%i') AS end
         FROM class_schedules cs
         JOIN classes c ON c.id = cs.class_id
         JOIN sections sec ON sec.id = c.section_id
         JOIN subjects sub ON sub.id = c.subject_id
        WHERE cs.room_id = ? AND cs.day_of_week = ?
          AND cs.start_time < ? AND cs.end_time > ?
          AND (? IS NULL OR sec.term_id = ?)
        LIMIT 1`,
      [roomId, day, end, start, termId || null, termId || null]
    );
    if (clash.length) {
      const c = clash[0];
      throw new AppError(409, `${c.subjectCode} (${c.sectionName}) already meets in this room ${c.start}–${c.end}. Move that class first.`);
    }

    const [result] = await conn.query(
      `INSERT INTO room_unavailability (room_id, term_id, day_of_week, start_time, end_time, reason, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [roomId, termId || null, day, start, end, reason || null, adminUserId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'room.blocked', entityType: 'room', entityId: roomId,
        summary: `Marked ${room.code} unavailable ${DAY_NAMES[day]} ${start}–${end}`, req,
      },
      conn
    );
    return { id: result.insertId };
  });
}

async function removeRoomBlock(roomId, blockId, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [result] = await conn.query('DELETE FROM room_unavailability WHERE id = ? AND room_id = ?', [blockId, roomId]);
    if (!result.affectedRows) throw new AppError(404, 'That unavailable time was not found.');
    await logAudit(
      {
        actorUserId: adminUserId, action: 'room.unblocked', entityType: 'room', entityId: roomId,
        summary: 'Removed an unavailable time from a room', req,
      },
      conn
    );
    return { ok: true };
  });
}

module.exports = {
  SEMESTERS,
  DAY_NAMES,
  splitUnits,
  contactHours,
  listSubjects,
  createSubject,
  updateSubject,
  listRooms,
  createRoom,
  updateRoom,
  addRoomBlock,
  removeRoomBlock,
};