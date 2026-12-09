// backend/services/departmentService.js
// Departments and Programs (A04 + "Manage DAS/DIT/DOM/TED" dialogs).
//
// What an administrator can change:
//   - a department's name (its code, e.g. DIT, stays fixed)
//   - each program's name
//   - whether a program is available in enrollment (is_active)
//   - add a new program to a department
// Nothing is ever deleted: programs are linked to students, applications
// and sections, so an old program is switched off instead. Switching a
// program off only hides it from NEW enrollment applications; students
// already in it keep their records.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { getCurrentTerm } = require('./portalService');

/** All departments with their programs and enrolled-student counts. */
async function listDepartments() {
  const term = await getCurrentTerm();
  const termId = term ? term.id : 0;

  const [[departments], [programs]] = await Promise.all([
    pool.query('SELECT id, code, name, is_active AS isActive FROM departments ORDER BY id'),
    pool.query(
      `SELECT p.id, p.department_id AS departmentId, p.code, p.name, p.is_active AS isActive,
              COUNT(e.id) AS enrolled
         FROM programs p
         LEFT JOIN student_enrollments e
                ON e.program_id = p.id AND e.term_id = ? AND e.status = 'enrolled'
        GROUP BY p.id
        ORDER BY p.id`,
      [termId]
    ),
  ]);

  const result = departments.map((d) => {
    const own = programs
      .filter((p) => p.departmentId === d.id)
      .map((p) => ({ id: p.id, code: p.code, name: p.name, isActive: Number(p.isActive) === 1, enrolled: Number(p.enrolled) }));
    return {
      id: d.id,
      code: d.code,
      name: d.name,
      isActive: Number(d.isActive) === 1,
      enrolled: own.reduce((sum, p) => sum + p.enrolled, 0),
      programs: own,
    };
  });

  const active = result.filter((d) => d.isActive);
  return {
    term,
    totals: {
      departments: active.length,
      programs: active.reduce((sum, d) => sum + d.programs.filter((p) => p.isActive).length, 0),
      enrolled: result.reduce((sum, d) => sum + d.enrolled, 0),
    },
    departments: result,
  };
}

/**
 * Saves the "Manage DIT" dialog in one transaction: everything is saved,
 * or nothing is.
 * @param changes {
 *   name: 'Department of Information Technology',
 *   programs: [{ id, name, isActive }],     // existing programs
 *   newPrograms: [{ code, name }]           // optional, added to this department
 * }
 */
async function updateDepartment(departmentId, changes, adminUserId, req) {
  const name = String(changes.name).trim();
  const edits = Array.isArray(changes.programs) ? changes.programs : [];
  const additions = Array.isArray(changes.newPrograms) ? changes.newPrograms : [];

  return withTransaction(async (conn) => {
    const [[department]] = await conn.query(
      'SELECT id, code, name FROM departments WHERE id = ? FOR UPDATE',
      [departmentId]
    );
    if (!department) throw new AppError(404, 'Department not found.');

    const fieldErrors = {};
    const log = [];
    const rows = []; // before → after, for the Activity log

    // ---- department name ----
    if (name !== department.name) {
      const [[taken]] = await conn.query('SELECT id FROM departments WHERE name = ? AND id <> ?', [name, departmentId]);
      if (taken) fieldErrors.name = 'Another department already has this name.';
      else {
        log.push(`renamed to "${name}"`);
        rows.push({ label: 'Department name', before: department.name, after: name });
      }
    }

    // ---- existing programs ----
    const [current] = await conn.query(
      'SELECT id, code, name, is_active FROM programs WHERE department_id = ? FOR UPDATE',
      [departmentId]
    );
    const byId = new Map(current.map((p) => [p.id, p]));
    const seenNames = new Set();

    for (const edit of edits) {
      const program = byId.get(Number(edit.id));
      if (!program) throw new AppError(400, 'One of the programs does not belong to this department.');
      const newName = String(edit.name).trim();
      const key = `program-${program.id}`;

      if (seenNames.has(newName.toLowerCase())) fieldErrors[key] = 'Two programs cannot have the same name.';
      seenNames.add(newName.toLowerCase());

      if (newName !== program.name) {
        const [[taken]] = await conn.query('SELECT id FROM programs WHERE name = ? AND id <> ?', [newName, program.id]);
        if (taken) fieldErrors[key] = 'Another program already has this name.';
      }
      edit.cleanName = newName;
      edit.program = program;
    }

    // ---- new programs ----
    additions.forEach((add, index) => {
      add.cleanCode = String(add.code).trim().toUpperCase();
      add.cleanName = String(add.name).trim();
      if (seenNames.has(add.cleanName.toLowerCase())) fieldErrors[`new-${index}-name`] = 'Two programs cannot have the same name.';
      seenNames.add(add.cleanName.toLowerCase());
    });
    for (const [index, add] of additions.entries()) {
      const [[codeTaken]] = await conn.query('SELECT id FROM programs WHERE code = ?', [add.cleanCode]);
      if (codeTaken) fieldErrors[`new-${index}-code`] = 'This program code is already used.';
      const [[nameTaken]] = await conn.query('SELECT id FROM programs WHERE name = ?', [add.cleanName]);
      if (nameTaken) fieldErrors[`new-${index}-name`] = 'Another program already has this name.';
    }

    if (Object.keys(fieldErrors).length) {
      throw new AppError(409, 'Some details need to be fixed before saving.', fieldErrors);
    }

    // ---- everything is valid: save ----
    if (name !== department.name) {
      await conn.query('UPDATE departments SET name = ? WHERE id = ?', [name, departmentId]);
    }
    for (const edit of edits) {
      const isActive = edit.isActive ? 1 : 0;
      const { program } = edit;
      if (edit.cleanName === program.name && isActive === Number(program.is_active)) continue;
      await conn.query('UPDATE programs SET name = ?, is_active = ? WHERE id = ?', [edit.cleanName, isActive, program.id]);
      if (edit.cleanName !== program.name) {
        log.push(`${program.code} renamed to "${edit.cleanName}"`);
        rows.push({ label: `${program.code} name`, before: program.name, after: edit.cleanName });
      }
      if (isActive !== Number(program.is_active)) {
        log.push(`${program.code} ${isActive ? 'opened for' : 'closed to'} enrollment`);
        rows.push({ label: `${program.code} open for enrollment`, before: isActive ? 'No' : 'Yes', after: isActive ? 'Yes' : 'No' });
      }
    }
    for (const add of additions) {
      await conn.query(
        'INSERT INTO programs (department_id, code, name, is_active) VALUES (?, ?, ?, 1)',
        [departmentId, add.cleanCode, add.cleanName]
      );
      log.push(`added ${add.cleanCode}`);
      rows.push({ label: 'New program', before: '', after: `${add.cleanCode} · ${add.cleanName}` });
    }

    if (log.length) {
      await logAudit(
        {
          actorUserId: adminUserId, action: 'department.updated', entityType: 'department', entityId: departmentId,
          summary: `Updated ${department.code}: ${log.join('; ')}`.slice(0, 255),
          details: { changes: rows }, req,
        },
        conn
      );
    }
    return { changed: log.length > 0, changes: log };
  });
}

module.exports = { listDepartments, updateDepartment };