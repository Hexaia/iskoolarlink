// backend/services/subjectToolsService.js
// Faster subject management (revision 4):
//   - curriculum   one program's subjects grouped by year and semester,
//                  with unit and hour totals
//   - bulkUpdate   change many subjects at once: year/semester, program,
//                  switch off or on
// The same rules as editing one subject apply to every subject in a bulk
// change: a subject already used by a class keeps its curriculum place
// (program, year, semester), so it is skipped with a reason instead.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { splitUnits, contactHours, SEMESTERS } = require('./catalogService');

const SEMESTER_LABEL = { first: 'First semester', second: 'Second semester', midyear: 'Midyear' };
const BULK_MAX = 200;

// ------------------------------------------------------------ curriculum
/**
 * A program's curriculum: its own subjects plus the general education
 * subjects of its department, grouped by year level and semester.
 */
async function curriculum(programId, { includeInactive = false } = {}) {
  const [[program]] = await pool.query(
    `SELECT p.id, p.code, p.name, p.department_id AS departmentId, d.code AS departmentCode
       FROM programs p JOIN departments d ON d.id = p.department_id WHERE p.id = ?`,
    [programId]
  );
  if (!program) throw new AppError(404, 'Program not found.');

  const [rows] = await pool.query(
    `SELECT id, code, title, units, lec_units, lab_units, program_id AS programId,
            year_level AS yearLevel, semester, is_active AS isActive
       FROM subjects
      WHERE (program_id = ? OR (program_id IS NULL AND (department_id = ? OR is_general_education = 1)))
        ${includeInactive ? '' : 'AND is_active = 1'}
      ORDER BY year_level, FIELD(semester, 'first', 'second', 'midyear'), code`,
    [program.id, program.departmentId]
  );
  const hours = await contactHours();

  const groups = [];
  for (const r of rows) {
    const { lecUnits, labUnits } = splitUnits(r.units, r.lec_units, r.lab_units);
    const subject = {
      id: r.id,
      code: r.code,
      title: r.title,
      units: Number(r.units),
      lecUnits,
      labUnits,
      hours: lecUnits * hours.lecture + labUnits * hours.laboratory,
      isGe: r.programId === null,
      isActive: Number(r.isActive) === 1,
    };
    let group = groups.find((g) => g.yearLevel === r.yearLevel && g.semester === r.semester);
    if (!group) {
      group = { yearLevel: r.yearLevel, semester: r.semester, semesterLabel: SEMESTER_LABEL[r.semester], subjects: [], units: 0, hours: 0 };
      groups.push(group);
    }
    group.subjects.push(subject);
    group.units += subject.units;
    group.hours += subject.hours;
  }
  return { program, groups, hoursPerUnit: hours };
}

// ------------------------------------------------------------ bulk change
/**
 * Applies one change to many subjects.
 * action: 'deactivate' | 'activate' | 'place' (year/semester) | 'program'
 * Returns { updated, skipped: [{ code, reason }] }.
 */
async function bulkUpdate({ ids, action, yearLevel, semester, programId }, adminUserId, req) {
  const unique = [...new Set((ids || []).map(Number))].filter((n) => n > 0).slice(0, BULK_MAX);
  if (!unique.length) throw new AppError(400, 'Select at least one subject.');
  if (action === 'place' && (!(yearLevel >= 1 && yearLevel <= 4) || !SEMESTERS.includes(semester))) {
    throw new AppError(400, 'Choose the year level and semester.');
  }

  return withTransaction(async (conn) => {
    // The target program (or general education) must belong to each subject's department.
    let target = null;
    if (action === 'program' && programId) {
      [[target]] = await conn.query('SELECT id, code, department_id FROM programs WHERE id = ?', [programId]);
      if (!target) throw new AppError(400, 'Choose a program.');
    }

    const [subjects] = await conn.query(
      `SELECT s.id, s.code, s.department_id, s.program_id, s.year_level, s.semester, s.is_active,
              (SELECT COUNT(*) FROM classes c WHERE c.subject_id = s.id) AS class_count
         FROM subjects s WHERE s.id IN (?) FOR UPDATE`,
      [unique]
    );

    let updated = 0;
    const skipped = [];
    for (const s of subjects) {
      const used = Number(s.class_count) > 0;
      if (action === 'deactivate' || action === 'activate') {
        const on = action === 'activate' ? 1 : 0;
        if (Number(s.is_active) === on) continue;
        await conn.query('UPDATE subjects SET is_active = ? WHERE id = ?', [on, s.id]);
      } else if (action === 'place') {
        if (s.year_level === yearLevel && s.semester === semester) continue;
        if (used) { skipped.push({ code: s.code, reason: 'already used by a class, so its year and semester are locked' }); continue; }
        await conn.query('UPDATE subjects SET year_level = ?, semester = ? WHERE id = ?', [yearLevel, semester, s.id]);
      } else if (action === 'program') {
        const newProgram = target ? target.id : null;
        if (s.program_id === newProgram) continue;
        if (used) { skipped.push({ code: s.code, reason: 'already used by a class, so its program is locked' }); continue; }
        if (target && target.department_id !== s.department_id) {
          skipped.push({ code: s.code, reason: `belongs to another department than ${target.code}` });
          continue;
        }
        await conn.query('UPDATE subjects SET program_id = ? WHERE id = ?', [newProgram, s.id]);
      } else {
        throw new AppError(400, 'Unknown action.');
      }
      updated += 1;
    }

    const what = {
      activate: 'switched on',
      deactivate: 'switched off',
      place: `moved to year ${yearLevel}, ${SEMESTER_LABEL[semester]}`,
      program: `moved to ${target ? target.code : 'general education'}`,
    }[action];
    await logAudit({
      actorUserId: adminUserId, action: 'subject.bulk_updated', entityType: 'subject', entityId: null,
      summary: `${updated} subject${updated === 1 ? '' : 's'} ${what}${skipped.length ? ` (${skipped.length} skipped)` : ''}`,
      details: { action, ids: unique, skipped },
      req,
    }, conn);
    return { updated, skipped };
  });
}

module.exports = { BULK_MAX, curriculum, bulkUpdate };