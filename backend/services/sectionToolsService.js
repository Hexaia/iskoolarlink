// backend/services/sectionToolsService.js
// Faster section setup (revision 4):
//   plan            what "Create several sections" WOULD make: the names
//                   and the subjects each section gets. Saves nothing.
//   createBatch     makes those sections (and their subjects) in one step
//   loadCurriculum  adds every fitting subject a section doesn't have yet
//
// Names are a prefix plus a letter: "BSIT 1-" -> BSIT 1-A, BSIT 1-B, ...
// Letters already used in that term are skipped, so names never clash.
// A subject fits a section when it is switched on, matches the section's
// year level and the term's semester, and belongs to the section's
// program or is general education (GE) of the program's department:
// the same rule as adding subjects one at a time.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { termLabel } = require('./portalService');

const MAX_SECTIONS = 10;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SEATED = "('approved', 'enrolled')";
const NAME_RE = /^[A-Za-z0-9 .-]{2,30}$/;

const cleanPrefix = (p) => String(p || '').replace(/\s+/g, ' ').replace(/^\s+/, '');

/** Subjects that fit a program + year level + semester. */
async function fittingSubjects(db, { programId, departmentId, yearLevel, semester }) {
  const [rows] = await db.query(
    `SELECT id, code, title, units, (program_id IS NULL) AS isGe
       FROM subjects
      WHERE is_active = 1 AND year_level = ? AND semester = ?
        AND (program_id = ? OR (program_id IS NULL AND (department_id = ? OR is_general_education = 1)))
      ORDER BY code`,
    [yearLevel, semester, programId, departmentId]
  );
  return rows.map((s) => ({ id: s.id, code: s.code, title: s.title, units: Number(s.units), isGe: Number(s.isGe) === 1 }));
}

/** Checks the form and works out the names and subjects. */
async function work(db, { termId, programId, yearLevel, count, capacity, prefix, addSubjects }, lock = false) {
  const errors = {};
  const [[term]] = await db.query('SELECT id, academic_year, semester FROM academic_terms WHERE id = ?', [termId]);
  if (!term) errors.termId = 'Choose an academic term.';
  const [[program]] = await db.query(
    'SELECT id, code, department_id FROM programs WHERE id = ? AND is_active = 1', [programId]
  );
  if (!program) errors.programId = 'Choose a program that is open.';
  if (!(yearLevel >= 1 && yearLevel <= 4)) errors.yearLevel = 'Choose a year level.';
  if (!(Number.isInteger(count) && count >= 1 && count <= MAX_SECTIONS)) errors.count = `Make 1 to ${MAX_SECTIONS} sections at a time.`;
  if (!(Number.isInteger(capacity) && capacity >= 1 && capacity <= 200)) errors.capacity = 'Capacity must be 1 to 200.';
  const start = cleanPrefix(prefix);
  if (!/^[A-Za-z0-9 .-]{1,29}$/.test(start)) errors.prefix = 'Use 1 to 29 letters, numbers, spaces, dots or dashes, e.g. BSIT 1-';
  if (Object.keys(errors).length) throw new AppError(400, 'Some details need to be fixed.', errors);

  // Names already used in this term (locked while creating, so two
  // administrators can't take the same letter at the same moment).
  const [taken] = await db.query(
    `SELECT name FROM sections WHERE term_id = ? ${lock ? 'FOR UPDATE' : ''}`, [termId]
  );
  const used = new Set(taken.map((t) => t.name.toUpperCase()));
  const names = [];
  for (const letter of LETTERS) {
    if (names.length === count) break;
    const name = `${start}${letter}`;
    if (!used.has(name.toUpperCase()) && NAME_RE.test(name)) names.push(name);
  }
  if (names.length < count) {
    throw new AppError(409, `Only ${names.length} more name${names.length === 1 ? ' is' : 's are'} free with "${start}" (A to Z). Use another prefix.`, { prefix: 'Not enough free letters for this prefix.' });
  }

  const subjects = addSubjects
    ? await fittingSubjects(db, { programId, departmentId: program.department_id, yearLevel, semester: term.semester })
    : [];
  return {
    term: { id: term.id, label: termLabel(term) },
    program: { id: program.id, code: program.code },
    yearLevel,
    capacity,
    names,
    subjects,
    units: subjects.reduce((sum, s) => sum + s.units, 0),
  };
}

/** Preview for the form. Saves nothing. */
async function plan(input) {
  return work(pool, input);
}

/** Creates the planned sections, each with the fitting subjects. */
async function createBatch(input, adminUserId, req) {
  return withTransaction(async (conn) => {
    const p = await work(conn, input, true);
    const created = [];
    for (const name of p.names) {
      const [result] = await conn.query(
        `INSERT INTO sections (term_id, program_id, year_level, name, capacity, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [p.term.id, p.program.id, p.yearLevel, name, p.capacity, adminUserId]
      );
      for (const s of p.subjects) {
        await conn.query('INSERT INTO classes (section_id, subject_id, created_by) VALUES (?, ?, ?)', [result.insertId, s.id, adminUserId]);
      }
      created.push({ id: result.insertId, name });
    }
    await logAudit({
      actorUserId: adminUserId, action: 'section.batch_created', entityType: 'section', entityId: created[0].id,
      summary: (`Created ${created.length} section${created.length === 1 ? '' : 's'}: ${p.names.join(', ')}`
        + `${p.subjects.length ? ` (${p.subjects.length} subjects each)` : ''}`).slice(0, 255),
      details: { termId: p.term.id, programId: p.program.id, yearLevel: p.yearLevel, capacity: p.capacity, subjects: p.subjects.map((s) => s.code) },
      req,
    }, conn);
    return { sections: created, subjectCount: p.subjects.length, units: p.units };
  });
}

/** Adds every fitting subject the section doesn't have yet. */
async function loadCurriculum(sectionId, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[section]] = await conn.query(
      `SELECT s.id, s.name, s.program_id, s.year_level, s.is_active, p.department_id, t.semester
         FROM sections s
         JOIN programs p ON p.id = s.program_id
         JOIN academic_terms t ON t.id = s.term_id
        WHERE s.id = ? FOR UPDATE`,
      [sectionId]
    );
    if (!section) throw new AppError(404, 'Section not found.');
    if (Number(section.is_active) !== 1) throw new AppError(409, 'This section is closed. Reopen it before changing its schedule.');

    const fitting = await fittingSubjects(conn, {
      programId: section.program_id, departmentId: section.department_id, yearLevel: section.year_level, semester: section.semester,
    });
    const [have] = await conn.query('SELECT subject_id FROM classes WHERE section_id = ?', [sectionId]);
    const already = new Set(have.map((h) => h.subject_id));
    const missing = fitting.filter((s) => !already.has(s.id));
    if (!missing.length) throw new AppError(409, 'This section already has every subject of its curriculum.');

    const [[{ seated }]] = await conn.query(
      `SELECT COUNT(*) AS seated FROM student_enrollments WHERE section_id = ? AND status IN ${SEATED}`, [sectionId]
    );
    for (const s of missing) {
      const [result] = await conn.query(
        'INSERT INTO classes (section_id, subject_id, created_by) VALUES (?, ?, ?)', [sectionId, s.id, adminUserId]
      );
      // Students already seated in the section take the new subject too.
      await conn.query(
        `INSERT INTO enrollment_subjects (enrollment_id, class_id)
         SELECT e.id, ? FROM student_enrollments e
          WHERE e.section_id = ? AND e.status IN ${SEATED}`,
        [result.insertId, sectionId]
      );
    }
    await logAudit({
      actorUserId: adminUserId, action: 'schedule.curriculum_loaded', entityType: 'section', entityId: section.id,
      summary: `Added ${missing.length} subject${missing.length === 1 ? '' : 's'} to ${section.name}: ${missing.map((s) => s.code).join(', ')}`.slice(0, 255),
      details: { subjects: missing.map((s) => s.code), students: Number(seated) },
      req,
    }, conn);
    return { added: missing.map((s) => s.code), students: Number(seated) };
  });
}

/**
 * Sets (or clears) the instructor's name for one class. Optional: it is
 * only shown on the schedule and the Registration Form; instructors do
 * not have accounts in this system.
 */
async function setInstructor(classId, name, adminUserId, req) {
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (clean.length > 120) throw new AppError(400, 'The name is too long (120 characters at most).', { instructorName: 'Use 120 characters at most.' });
  return withTransaction(async (conn) => {
    const [[cls]] = await conn.query(
      `SELECT c.id, c.section_id, c.instructor_name, sub.code, s.name AS sectionName
         FROM classes c JOIN subjects sub ON sub.id = c.subject_id JOIN sections s ON s.id = c.section_id
        WHERE c.id = ? FOR UPDATE`,
      [classId]
    );
    if (!cls) throw new AppError(404, 'Class not found.');
    const value = clean || null;
    if ((cls.instructor_name || null) === value) return { instructorName: value };
    await conn.query('UPDATE classes SET instructor_name = ? WHERE id = ?', [value, classId]);
    await logAudit({
      actorUserId: adminUserId, action: 'schedule.instructor_set', entityType: 'section', entityId: cls.section_id,
      summary: `${cls.sectionName}: ${cls.code} instructor ${value ? `set to ${value}` : 'cleared'}`.slice(0, 255),
      details: { changes: [{ label: `Instructor for ${cls.code}`, before: cls.instructor_name || '', after: value || '' }] },
      req,
    }, conn);
    return { instructorName: value };
  });
}

module.exports = { MAX_SECTIONS, plan, createBatch, loadCurriculum, setInstructor };