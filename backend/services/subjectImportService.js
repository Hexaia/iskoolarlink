// backend/services/subjectImportService.js
// Adds or updates many subjects from one CSV file (revision 4):
//   preview    checks every row and says what WOULD happen; saves nothing
//   importCsv  saves the good rows (new and changed) in one step
//   template   a CSV with the headings and two example rows
//
// The same rules as the "Add subject" form apply to every row. A code that
// already exists is updated, never duplicated. A subject already used by a
// class keeps its total units and its place (department, program, year,
// semester); only its title, description and lecture/lab split change.
// Rows with problems are skipped and listed so the file can be fixed.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { parseCsv, toCsv } = require('../utils/csv');

const MAX_ROWS = 500;

// Accepted headings, compared after lower-casing and turning spaces,
// dots and dashes into "_". The first alias is the template heading.
const COLUMNS = {
  code: { aliases: ['code', 'subject_code', 'course_code'], required: true },
  title: { aliases: ['title', 'descriptive_title', 'subject_title', 'course_title', 'course_description'], required: true },
  lecUnits: { aliases: ['lec_units', 'lec', 'lecture_units', 'lecture'], required: true },
  labUnits: { aliases: ['lab_units', 'lab', 'laboratory_units', 'laboratory'] },
  department: { aliases: ['department', 'department_code', 'dept'], required: true },
  program: { aliases: ['program', 'program_code'] },
  yearLevel: { aliases: ['year_level', 'year', 'yr', 'year_lvl'], required: true },
  semester: { aliases: ['semester', 'sem', 'term'], required: true },
  description: { aliases: ['description', 'notes'] },
};

const SEMESTER_WORDS = {
  first: 'first', '1': 'first', '1st': 'first', first_semester: 'first', '1st_semester': 'first', '1st_sem': 'first',
  second: 'second', '2': 'second', '2nd': 'second', second_semester: 'second', '2nd_semester': 'second', '2nd_sem': 'second',
  midyear: 'midyear', mid_year: 'midyear', summer: 'midyear', '3': 'midyear',
};
const SEMESTER_LABEL = { first: 'First semester', second: 'Second semester', midyear: 'Midyear' };

const squash = (v) => String(v === null || v === undefined ? '' : v).trim().replace(/\s+/g, ' ');
const keyOf = (v) => squash(v).toLowerCase().replace(/[\s.\-/]+/g, '_').replace(/[^a-z0-9_]/g, '');
const half = (n) => Number.isFinite(n) && n >= 0 && Number.isInteger(n * 2);

/**
 * Checks one row. Returns { clean, errors, fields } like the Add subject form:
 * `errors` are the messages, `fields` the columns they are about (the
 * typing table marks those cells).
 */
function checkRow(raw, departments, programs) {
  const errors = [];
  const fields = [];
  const fail = (field, message) => { errors.push(message); fields.push(field); };
  const clean = {
    code: squash(raw.code).toUpperCase(),
    title: squash(raw.title),
    description: squash(raw.description) || null,
  };
  if (!/^[A-Z0-9 -]{2,20}$/.test(clean.code)) fail('code', 'Code must be 2 to 20 letters, numbers, spaces or dashes.');
  if (clean.title.length < 3 || clean.title.length > 150) fail('title', 'Title must be 3 to 150 characters.');
  if (clean.description && clean.description.length > 1000) fail('description', 'Description is too long (1,000 characters at most).');

  clean.lecUnits = Number(squash(raw.lecUnits) || 'x');
  clean.labUnits = squash(raw.labUnits) === '' ? 0 : Number(squash(raw.labUnits));
  if (!half(clean.lecUnits)) fail('lecUnits', 'lec_units must be 0 or more, in half units (e.g. 2 or 2.5).');
  else if (!half(clean.labUnits)) fail('labUnits', 'lab_units must be 0 or more, in half units, or blank.');
  else {
    clean.units = clean.lecUnits + clean.labUnits;
    if (clean.units < 0.5 || clean.units > 10) fail('lecUnits', 'lec_units + lab_units must be 0.5 to 10.');
  }

  const dept = departments.get(keyOf(raw.department));
  if (!dept) fail('department', squash(raw.department) ? `Department "${squash(raw.department)}" was not found.` : 'Department is missing.');
  clean.departmentId = dept ? dept.id : null;

  clean.programId = null;
  const programText = squash(raw.program);
  if (programText && !['ge', 'general_education', 'none'].includes(keyOf(programText))) {
    const program = programs.get(keyOf(programText));
    if (!program) fail('program', `Program "${programText}" was not found. Leave it blank for general education.`);
    else if (dept && program.department_id !== dept.id) fail('program', `Program ${program.code} belongs to another department.`);
    else clean.programId = program.id;
  }

  clean.yearLevel = Number(squash(raw.yearLevel).replace(/(st|nd|rd|th)(_?year)?$/i, ''));
  if (!(Number.isInteger(clean.yearLevel) && clean.yearLevel >= 1 && clean.yearLevel <= 4)) fail('yearLevel', 'year_level must be 1 to 4.');

  clean.semester = SEMESTER_WORDS[keyOf(raw.semester)] || null;
  if (!clean.semester) fail('semester', 'semester must be first, second or midyear (1, 2 or summer also work).');

  return { clean, errors, fields };
}

/** Reads the CSV and compares every row with the saved subjects. */
async function analyse(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) throw new AppError(400, 'The file is empty. Use the template, keep the heading row, and add one subject per row.');
  if (rows.length - 1 > MAX_ROWS) throw new AppError(400, `The file has ${rows.length - 1} rows. Import at most ${MAX_ROWS} at a time.`);

  const headings = rows[0].map(keyOf);
  const position = {};
  for (const [field, col] of Object.entries(COLUMNS)) {
    const index = headings.findIndex((h) => col.aliases.includes(h));
    if (index >= 0) position[field] = index;
  }
  const missing = Object.entries(COLUMNS).filter(([f, c]) => c.required && position[f] === undefined).map(([, c]) => c.aliases[0]);
  if (missing.length) {
    const found = rows[0].map((h) => `"${squash(h).slice(0, 40)}"`).join(', ');
    throw new AppError(400, `The file is missing these columns: ${missing.join(', ')}. The headings found were: ${found}. Download the template to see the headings.`);
  }

  const [deptRows] = await pool.query('SELECT id, code FROM departments');
  const departments = new Map(deptRows.map((d) => [keyOf(d.code), d]));
  const [programRows] = await pool.query('SELECT id, code, department_id FROM programs');
  const programs = new Map(programRows.map((p) => [keyOf(p.code), p]));
  const [saved] = await pool.query(
    `SELECT s.id, s.code, s.title, s.description, s.units, s.lec_units, s.lab_units, s.department_id,
            s.program_id, s.year_level, s.semester,
            (SELECT COUNT(*) FROM classes c WHERE c.subject_id = s.id) AS class_count
       FROM subjects s`
  );
  const savedBy = new Map(saved.map((s) => [s.code.toUpperCase(), s]));

  const firstLine = new Map();
  const result = [];
  rows.slice(1).forEach((cells, i) => {
    const line = i + 2; // as Excel numbers it (row 1 = headings)
    const raw = {};
    for (const [field, index] of Object.entries(position)) raw[field] = cells[index];
    const { clean, errors, fields } = checkRow(raw, departments, programs);
    const entry = { line, code: clean.code, title: clean.title, clean };

    if (!errors.length && firstLine.has(clean.code)) {
      errors.push(`Same code as row ${firstLine.get(clean.code)}.`);
      fields.push('code');
    }
    const old = savedBy.get(clean.code);
    if (!errors.length && old && Number(old.class_count) > 0 && clean.units !== Number(old.units)) {
      errors.push(`Already used by a class, so the total must stay ${Number(old.units)} units.`);
      fields.push('lecUnits', 'labUnits');
    }
    if (errors.length) {
      Object.assign(entry, { status: 'error', message: errors.join(' '), fields });
      result.push(entry);
      return;
    }
    firstLine.set(clean.code, line);

    if (!old) {
      entry.status = 'new';
    } else {
      entry.id = old.id;
      const oldLec = old.lec_units === null ? Number(old.units) : Number(old.lec_units);
      const placeChanged = clean.departmentId !== old.department_id || clean.programId !== old.program_id
        || clean.yearLevel !== old.year_level || clean.semester !== old.semester;
      if (Number(old.class_count) > 0 && placeChanged) {
        // Keep the saved place; tell the administrator why.
        Object.assign(clean, { departmentId: old.department_id, programId: old.program_id, yearLevel: old.year_level, semester: old.semester });
        entry.message = 'Used by a class: keeps its program, year and semester.';
      }
      const same = clean.title === old.title && (clean.description || null) === (old.description || null)
        && clean.units === Number(old.units) && clean.lecUnits === oldLec && clean.labUnits === Number(old.lab_units)
        && clean.departmentId === old.department_id && clean.programId === old.program_id
        && clean.yearLevel === old.year_level && clean.semester === old.semester;
      entry.status = same ? 'unchanged' : 'update';
    }
    result.push(entry);
  });

  const totals = { rows: result.length, new: 0, update: 0, unchanged: 0, error: 0 };
  for (const r of result) totals[r.status] += 1;
  return { totals, rows: result };
}

/** What an import WOULD do. Saves nothing. */
async function preview(csvText) {
  const { totals, rows } = await analyse(csvText);
  return { totals, rows: rows.map(({ clean, id, ...r }) => r) };
}

/** Saves every new and changed row in one step. Rows with problems are skipped. */
async function importCsv(csvText, fileName, adminUserId, req) {
  const { totals, rows } = await analyse(csvText);
  const toSave = rows.filter((r) => r.status === 'new' || r.status === 'update');
  if (!toSave.length) {
    throw new AppError(400, totals.error
      ? 'Nothing was imported: every row has a problem. Fix them in the file and upload it again.'
      : 'Nothing to import: every subject in the file is already saved.');
  }
  await withTransaction(async (conn) => {
    for (const { clean: s, id } of toSave) {
      if (id) {
        await conn.query(
          `UPDATE subjects SET title = ?, description = ?, units = ?, lec_units = ?, lab_units = ?,
                  department_id = ?, program_id = ?, year_level = ?, semester = ?
            WHERE id = ?`,
          [s.title, s.description, s.units, s.lecUnits, s.labUnits, s.departmentId, s.programId, s.yearLevel, s.semester, id]
        );
      } else {
        await conn.query(
          `INSERT INTO subjects (code, title, description, units, lec_units, lab_units, department_id, program_id, year_level, semester)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [s.code, s.title, s.description, s.units, s.lecUnits, s.labUnits, s.departmentId, s.programId, s.yearLevel, s.semester]
        );
      }
    }
    await logAudit({
      actorUserId: adminUserId, action: 'subject.imported', entityType: 'subject', entityId: null,
      summary: `Imported subjects: ${totals.new} new, ${totals.update} updated, ${totals.error} skipped`,
      details: { fileName: fileName || null, ...totals },
      req,
    }, conn);
  });
  return { totals };
}

/** The template: headings plus two example rows to replace. */
function template() {
  return toCsv([
    Object.values(COLUMNS).map((c) => c.aliases[0]),
    ['EXAMPLE 101', 'Example subject with a laboratory (replace this row)', '2', '1', 'DIT', 'BSCS', '1', 'first', ''],
    ['EXAMPLE 102', 'Example general education subject (replace this row)', '3', '0', 'DAS', '', '1', 'second', ''],
  ]);
}

module.exports = { MAX_ROWS, SEMESTER_LABEL, preview, importCsv, template, checkRow };