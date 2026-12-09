// backend/services/recordService.js
// Official records supplied by the Registrar, used to verify sign-ups:
//   students    official_student_records  (continuing students, returnees)
//   admissions  admission_records         (admitted freshmen, control numbers)
//
// Records come in two ways: a CSV file (checked in a preview first, then
// imported in one step) or one at a time from a form. Importing the same
// file twice never makes duplicates: a number that already exists is
// updated instead. Records are never deleted; a student's status changes.

const { pool, withTransaction } = require('../config/db');
const { normalizeStudentNumber } = require('../utils/normalize');
const AppError = require('../utils/AppError');
const { logAudit, diffFields, fmt } = require('../utils/audit');
const { parseCsv, toCsv } = require('../utils/csv');

const MAX_ROWS = 5000;
const PAGE_SIZE = 25;

// ------------------------------------------------------------ the two kinds
// `aliases`: column headings accepted in a CSV (compared after lower-casing
// and turning spaces, dots and dashes into "_").
const NAME_COLUMNS = {
  lastName: { heading: 'last_name', aliases: ['last_name', 'lastname', 'surname', 'family_name'], required: true },
  firstName: { heading: 'first_name', aliases: ['first_name', 'firstname', 'given_name'], required: true },
  middleName: { heading: 'middle_name', aliases: ['middle_name', 'middlename', 'middle_initial', 'mi'] },
  birthDate: { heading: 'birth_date', aliases: ['birth_date', 'birthdate', 'date_of_birth', 'birthday', 'dob'], required: true },
  program: { heading: 'program', aliases: ['program', 'program_code', 'course'] },
};

const KINDS = {
  students: {
    table: 'official_student_records',
    numberColumn: 'student_number',
    label: 'student record',
    columns: {
      number: { heading: 'student_number', aliases: ['student_number', 'student_no', 'student_id', 'studentnumber'], required: true },
      ...NAME_COLUMNS,
      yearLevel: { heading: 'year_level', aliases: ['year_level', 'year', 'yr', 'yr_level', 'level'] },
      schoolYearAdmitted: {
        heading: 'school_year_admitted',
        aliases: ['school_year_admitted', 'sy_admitted', 'ay_admitted', 'year_admitted', 'admitted', 'school_year', 'sy'],
      },
      status: { heading: 'status', aliases: ['status', 'record_status'] },
    },
  },
  admissions: {
    table: 'admission_records',
    numberColumn: 'admission_number',
    label: 'admission record',
    columns: {
      number: {
        heading: 'control_number',
        aliases: ['control_number', 'control_no', 'admission_number', 'admission_no', 'admission_reference', 'reference_number'],
        required: true,
      },
      ...NAME_COLUMNS,
      academicYear: { heading: 'academic_year', aliases: ['academic_year', 'school_year', 'ay'] },
      examResult: { heading: 'exam_result', aliases: ['exam_result', 'result', 'entrance_exam_result'], required: true },
    },
  },
};

function kindOf(kind) {
  const k = KINDS[kind];
  if (!k) throw new AppError(404, 'Unknown record type.');
  return k;
}

// ------------------------------------------------------------ value checks
const squash = (v) => String(v === null || v === undefined ? '' : v).trim().replace(/\s+/g, ' ');
// Also drops invisible marks Excel or Notepad may add (e.g. a byte-order mark).
const keyOf = (v) => squash(v).toLowerCase().replace(/[\s.\-/]+/g, '_').replace(/[^a-z0-9_]/g, '');

const STATUS_WORDS = {
  active: 'active', enrolled: 'active',
  on_leave: 'on_leave', leave: 'on_leave', loa: 'on_leave', not_enrolled: 'on_leave', inactive: 'on_leave', returnee: 'on_leave',
  graduated: 'graduated', graduate: 'graduated',
  dismissed: 'dismissed',
};
const RESULT_WORDS = {
  passed: 'passed', pass: 'passed', p: 'passed', yes: 'passed', qualified: 'passed',
  not_passed: 'not_passed', failed: 'not_passed', fail: 'not_passed', f: 'not_passed', no: 'not_passed',
};

/**
 * Year level: "3", "3rd", "3rd year", "third" → 3 (1 to 4). Blank → null.
 * Returns undefined when it can't be read.
 */
const YEAR_WORDS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6 };
function parseYearLevel(value) {
  const text = squash(value).toLowerCase().replace(/\s*(year|yr)\.?$/, '').trim();
  if (!text) return null;
  const word = YEAR_WORDS[text];
  if (word) return word;
  const m = text.match(/^([1-4])(st|nd|rd|th)?$/);
  return m ? Number(m[1]) : undefined;
}

/**
 * School year: "2023-2024", "2023-24", "2023 2024", "2023/2024" → "2023-2024".
 * Blank → null. Returns undefined when it isn't two consecutive years.
 */
function parseSchoolYear(value) {
  const text = squash(value).replace(/^(sy|ay)\s*/i, '');
  if (!text) return null;
  const m = text.match(/^(\d{4})\s*[-/–\s]\s*(\d{2}|\d{4})$/);
  if (!m) return undefined;
  const start = Number(m[1]);
  const end = m[2].length === 2 ? Math.floor(start / 100) * 100 + Number(m[2]) : Number(m[2]);
  if (end !== start + 1 || start < 1950 || start > new Date().getFullYear() + 1) return undefined;
  return `${start}-${end}`;
}

/** "2005-03-14", "3/14/2005" or "03-14-2005" → "2005-03-14" (or null). */
function parseDate(value) {
  const text = squash(value);
  let y; let m; let d;
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) [, y, m, d] = match;
  else {
    match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/); // month/day/year (Philippine Excel)
    if (!match) return null;
    [, m, d, y] = match;
  }
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) {
    return null; // e.g. 2/30/2005
  }
  const year = Number(y);
  if (year < 1900 || date > new Date()) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

async function programLookup(db = pool) {
  const [rows] = await db.query('SELECT id, code, name FROM programs');
  const map = new Map();
  for (const p of rows) {
    map.set(keyOf(p.code), p);
    map.set(keyOf(p.name), p);
  }
  return map;
}

/**
 * Checks one record. `raw` has the keys of the kind's columns (number,
 * lastName, ...) as typed. Returns { clean, errors } where errors is
 * { field: message }.
 */
function checkRecord(kind, raw, programs) {
  const errors = {};
  const clean = {};

  // Student numbers typed as 202600142 become 2026-00142.
  const number = kind === 'students' ? normalizeStudentNumber(raw.number) : squash(raw.number).toUpperCase();
  if (kind === 'students') {
    if (!/^\d{4}-\d{5}$/.test(number)) errors.number = 'Student number must look like 2026-00142.';
  } else if (!/^[A-Z0-9][A-Z0-9-]{2,29}$/.test(number)) {
    errors.number = 'Control number: 3 to 30 letters, numbers or dashes.';
  }
  clean.number = number;

  for (const [field, label] of [['lastName', 'Last name'], ['firstName', 'First name']]) {
    const value = squash(raw[field]);
    if (!value) errors[field] = `${label} is required.`;
    else if (value.length > 80) errors[field] = `${label} is too long (80 characters at most).`;
    clean[field] = value;
  }
  const middle = squash(raw.middleName);
  if (middle.length > 80) errors.middleName = 'Middle name is too long (80 characters at most).';
  clean.middleName = middle || null;

  clean.birthDate = parseDate(raw.birthDate);
  if (!clean.birthDate) errors.birthDate = 'Birth date must be a real past date, e.g. 2005-03-14 or 3/14/2005.';

  const program = squash(raw.program);
  clean.programId = null;
  if (program) {
    const found = programs.get(keyOf(program));
    if (found) clean.programId = found.id;
    else errors.program = `Program "${program}" was not found. Use a code such as BSIT.`;
  }

  if (kind === 'students') {
    const word = keyOf(raw.status);
    clean.status = word ? STATUS_WORDS[word] : 'active';
    if (!clean.status) errors.status = 'Status must be Active, On leave, Graduated or Dismissed.';

    clean.yearLevel = parseYearLevel(raw.yearLevel);
    if (clean.yearLevel === undefined) {
      errors.yearLevel = 'Year level must be 1 to 4 (e.g. 3 or 3rd year).';
      clean.yearLevel = null;
    }
    clean.schoolYearAdmitted = parseSchoolYear(raw.schoolYearAdmitted);
    if (clean.schoolYearAdmitted === undefined) {
      errors.schoolYearAdmitted = 'School year admitted must look like 2023-2024.';
      clean.schoolYearAdmitted = null;
    }
  } else {
    clean.academicYear = parseSchoolYear(raw.academicYear);
    if (clean.academicYear === undefined) {
      errors.academicYear = 'Academic year must look like 2026-2027.';
      clean.academicYear = null;
    }
    clean.examResult = RESULT_WORDS[keyOf(raw.examResult)] || null;
    if (!clean.examResult) errors.examResult = 'Exam result must be Passed or Not passed.';
  }
  return { clean, errors };
}

/** Same values as the saved row? (For "no change" in the preview.) */
function sameAsSaved(kind, clean, saved) {
  const base = saved.last_name === clean.lastName && saved.first_name === clean.firstName
    && (saved.middle_name || null) === clean.middleName && saved.birth_date === clean.birthDate
    && (saved.program_id || null) === clean.programId;
  if (kind === 'students') {
    return base && saved.record_status === clean.status
      && (saved.year_level === null || saved.year_level === undefined ? null : Number(saved.year_level)) === clean.yearLevel
      && (saved.school_year_admitted || null) === clean.schoolYearAdmitted;
  }
  return base && (saved.academic_year || null) === clean.academicYear && saved.exam_result === clean.examResult;
}

// ------------------------------------------------------------ CSV
/** Reads the CSV and checks every row against the rules and saved records. */
async function analyse(kind, csvText) {
  const k = kindOf(kind);
  const rows = parseCsv(csvText);
  if (rows.length < 2) {
    throw new AppError(400, 'The file is empty. Use the template, keep the heading row, and add one record per row.');
  }
  if (rows.length - 1 > MAX_ROWS) {
    throw new AppError(400, `The file has ${rows.length - 1} rows. Import at most ${MAX_ROWS} at a time.`);
  }

  // Which column holds what.
  const headings = rows[0].map(keyOf);
  const position = {};
  for (const [field, col] of Object.entries(k.columns)) {
    const index = headings.findIndex((h) => col.aliases.includes(h));
    if (index >= 0) position[field] = index;
  }
  const missing = Object.entries(k.columns).filter(([f, c]) => c.required && position[f] === undefined).map(([, c]) => c.heading);
  if (missing.length) {
    // Shows hidden characters as \uXXXX so a stray mark is easy to spot.
    const found = rows[0].map((h) => `"${squash(h).slice(0, 40).replace(/[^\x20-\x7E]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}"`).join(', ');
    throw new AppError(400, `The file is missing these columns: ${missing.join(', ')}. The headings found were: ${found}. Download the template to see the headings.`);
  }

  const programs = await programLookup();
  const extra = kind === 'students' ? 'record_status, year_level, school_year_admitted' : 'academic_year, exam_result';
  const [saved] = await pool.query(
    `SELECT ${k.numberColumn}, last_name, first_name, middle_name, program_id, ${extra},
            DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date
       FROM ${k.table}`
  );
  const savedBy = new Map(saved.map((r) => [r[k.numberColumn], r]));

  const firstLine = new Map();
  const result = [];
  rows.slice(1).forEach((cells, i) => {
    const line = i + 2; // as Excel numbers it (row 1 = headings)
    const raw = {};
    for (const [field, index] of Object.entries(position)) raw[field] = cells[index];
    const { clean, errors } = checkRecord(kind, raw, programs);
    const name = [clean.lastName, clean.firstName].filter(Boolean).join(', ');
    const entry = { line, number: clean.number, name, clean };

        // `fields`: which columns have the problem (the typing table marks those cells).
    if (Object.keys(errors).length) {
      Object.assign(entry, { status: 'error', message: Object.values(errors).join(' '), fields: Object.keys(errors) });
    } else if (firstLine.has(clean.number)) {
      Object.assign(entry, { status: 'error', message: `Same number as row ${firstLine.get(clean.number)}.`, fields: ['number'] });
    } else {
      firstLine.set(clean.number, line);
      const old = savedBy.get(clean.number);
      if (!old) entry.status = 'new';
      else if (sameAsSaved(kind, clean, old)) entry.status = 'unchanged';
      else entry.status = 'update';
    }
    result.push(entry);
  });

  const totals = { rows: result.length, new: 0, update: 0, unchanged: 0, error: 0 };
  for (const r of result) totals[r.status] += 1;
  return { totals, rows: result };
}

/** Preview: what an import WOULD do. Saves nothing. */
async function preview(kind, csvText) {
  const { totals, rows } = await analyse(kind, csvText);
  return { totals, rows: rows.map(({ clean, ...r }) => r) };
}

async function saveOne(conn, kind, clean, adminUserId, source) {
  if (kind === 'students') {
    await conn.query(
      `INSERT INTO official_student_records
         (student_number, last_name, first_name, middle_name, birth_date, program_id, year_level, school_year_admitted,
          record_status, source, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE last_name = VALUES(last_name), first_name = VALUES(first_name),
         middle_name = VALUES(middle_name), birth_date = VALUES(birth_date), program_id = VALUES(program_id),
         year_level = VALUES(year_level), school_year_admitted = VALUES(school_year_admitted),
         record_status = VALUES(record_status), updated_by = VALUES(updated_by)`,
      [clean.number, clean.lastName, clean.firstName, clean.middleName, clean.birthDate, clean.programId,
        clean.yearLevel, clean.schoolYearAdmitted, clean.status, source, adminUserId, adminUserId]
    );
  } else {
    await conn.query(
      `INSERT INTO admission_records
         (admission_number, last_name, first_name, middle_name, birth_date, program_id, academic_year, exam_result, source, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE last_name = VALUES(last_name), first_name = VALUES(first_name),
         middle_name = VALUES(middle_name), birth_date = VALUES(birth_date), program_id = VALUES(program_id),
         academic_year = VALUES(academic_year), exam_result = VALUES(exam_result), updated_by = VALUES(updated_by)`,
      [clean.number, clean.lastName, clean.firstName, clean.middleName, clean.birthDate, clean.programId,
        clean.academicYear, clean.examResult, source, adminUserId, adminUserId]
    );
  }
}

/** Imports every good row (new and changed). Rows with problems are skipped. */
async function importCsv(kind, csvText, fileName, adminUserId, req) {
  const k = kindOf(kind);
  const { totals, rows } = await analyse(kind, csvText);
  const toSave = rows.filter((r) => r.status === 'new' || r.status === 'update');
  if (!toSave.length) {
    throw new AppError(400, totals.error
      ? 'Nothing was imported: every row has a problem. Fix them in the file and upload it again.'
      : 'Nothing to import: every record in the file is already saved.');
  }
  await withTransaction(async (conn) => {
    for (const r of toSave) await saveOne(conn, kind, r.clean, adminUserId, 'import');
    await logAudit({
      actorUserId: adminUserId, action: 'records.imported', entityType: k.table, entityId: null,
      summary: `Imported ${k.label}s: ${totals.new} new, ${totals.update} updated, ${totals.error} skipped`,
      details: { fileName: fileName || null, ...totals },
      req,
    }, conn);
  });
  return { totals };
}

/** The empty template: just the heading row. */
function template(kind) {
  const k = kindOf(kind);
  return toCsv([Object.values(k.columns).map((c) => c.heading)]);
}

// ------------------------------------------------------------ list, add, edit
const STUDENT_SELECT = `
  SELECT r.id, r.student_number AS number, r.last_name AS lastName, r.first_name AS firstName,
         r.middle_name AS middleName, DATE_FORMAT(r.birth_date, '%Y-%m-%d') AS birthDate,
         r.program_id AS programId, p.code AS programCode, r.year_level AS yearLevel,
         r.school_year_admitted AS schoolYearAdmitted, r.record_status AS status, r.source, r.updated_at AS updatedAt,
         EXISTS (SELECT 1 FROM students s WHERE s.student_number = r.student_number) AS hasAccount
    FROM official_student_records r
    LEFT JOIN programs p ON p.id = r.program_id`;
const ADMISSION_SELECT = `
  SELECT r.id, r.admission_number AS number, r.last_name AS lastName, r.first_name AS firstName,
         r.middle_name AS middleName, DATE_FORMAT(r.birth_date, '%Y-%m-%d') AS birthDate,
         r.program_id AS programId, p.code AS programCode, r.academic_year AS academicYear,
         r.exam_result AS examResult, r.source, r.updated_at AS updatedAt,
         EXISTS (SELECT 1 FROM students s WHERE s.admission_number = r.admission_number) AS hasAccount
    FROM admission_records r
    LEFT JOIN programs p ON p.id = r.program_id`;

function toRecord(row) {
  return { ...row, hasAccount: Boolean(Number(row.hasAccount)) };
}

/** One page of records, with a search box and a status filter. */
async function list(kind, { q = '', filter = '', page = 1 } = {}) {
  const k = kindOf(kind);
  const where = [];
  const params = [];
  const search = squash(q);
  if (search) {
    where.push(`(r.${k.numberColumn} LIKE ? OR CONCAT(r.last_name, ', ', r.first_name) LIKE ? OR CONCAT(r.first_name, ' ', r.last_name) LIKE ?)`);
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  const filterColumn = kind === 'students' ? 'record_status' : 'exam_result';
  const allowed = kind === 'students' ? ['active', 'on_leave', 'graduated', 'dismissed'] : ['passed', 'not_passed'];
  if (allowed.includes(filter)) {
    where.push(`r.${filterColumn} = ?`);
    params.push(filter);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM ${k.table} r ${whereSql}`, params);
  const pages = Math.max(1, Math.ceil(Number(total) / PAGE_SIZE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const [rows] = await pool.query(
    `${kind === 'students' ? STUDENT_SELECT : ADMISSION_SELECT} ${whereSql}
      ORDER BY r.last_name, r.first_name, r.id
      LIMIT ? OFFSET ?`,
    [...params, PAGE_SIZE, (current - 1) * PAGE_SIZE]
  );
  const [counts] = await pool.query(`SELECT ${filterColumn} AS value, COUNT(*) AS n FROM ${k.table} GROUP BY ${filterColumn}`);

  return {
    records: rows.map(toRecord),
    total: Number(total),
    page: current,
    pages,
    counts: Object.fromEntries(counts.map((c) => [c.value, Number(c.n)])),
  };
}

/** Adds one record from the form. */
async function addOne(kind, input, adminUserId, req) {
  const k = kindOf(kind);
  const { clean, errors } = checkRecord(kind, input, await programLookup());
  if (Object.keys(errors).length) throw new AppError(400, 'A few details are missing or invalid.', errors);

  return withTransaction(async (conn) => {
    const [taken] = await conn.query(`SELECT id FROM ${k.table} WHERE ${k.numberColumn} = ? FOR UPDATE`, [clean.number]);
    if (taken.length) {
      throw new AppError(409, 'A record with this number already exists. Find it in the list and edit it instead.',
        { number: 'Already in the records.' });
    }
    await saveOne(conn, kind, clean, adminUserId, 'manual');
    const [[row]] = await conn.query(`SELECT id FROM ${k.table} WHERE ${k.numberColumn} = ?`, [clean.number]);
    await logAudit({
      actorUserId: adminUserId, action: 'records.added', entityType: k.table, entityId: row.id,
      summary: `Added ${k.label} ${clean.number} (${clean.lastName}, ${clean.firstName})`, req,
    }, conn);
    return row.id;
  });
}

// What the Activity log shows when a record is edited (before → after).
const STATUS_WORD = { active: 'Active', on_leave: 'On leave', graduated: 'Graduated', dismissed: 'Dismissed' };
const RESULT_WORD = { passed: 'Passed', not_passed: 'Not passed' };
const COMMON_LOG_FIELDS = [
  ['lastName', 'Last name'], ['firstName', 'First name'], ['middleName', 'Middle name'],
  ['birthDate', 'Date of birth'], ['programCode', 'Program'],
];
const LOG_FIELDS = {
  students: [...COMMON_LOG_FIELDS, ['yearLevel', 'Year level', fmt.year],
    ['schoolYearAdmitted', 'School year admitted'], ['status', 'Status', (v) => STATUS_WORD[v] || v]],
  admissions: [...COMMON_LOG_FIELDS, ['academicYear', 'Academic year'],
    ['examResult', 'Exam result', (v) => RESULT_WORD[v] || v]],
};
async function logSnapshot(conn, kind, id) {
  const [[row]] = await conn.query(`${kind === 'students' ? STUDENT_SELECT : ADMISSION_SELECT} WHERE r.id = ?`, [id]);
  return row;
}

/** Edits one record. The number itself can't change (add a new record instead). */
async function updateOne(kind, id, input, adminUserId, req) {
  const k = kindOf(kind);
  const [[existing]] = await pool.query(`SELECT ${k.numberColumn} AS number FROM ${k.table} WHERE id = ?`, [id]);
  if (!existing) throw new AppError(404, 'That record was not found.');

  const { clean, errors } = checkRecord(kind, { ...input, number: existing.number }, await programLookup());
  if (Object.keys(errors).length) throw new AppError(400, 'A few details are missing or invalid.', errors);

  await withTransaction(async (conn) => {
    const snapshotBefore = await logSnapshot(conn, kind, id);
    await saveOne(conn, kind, clean, adminUserId, 'manual');
    await logAudit({
      actorUserId: adminUserId, action: 'records.updated', entityType: k.table, entityId: id,
      summary: `Updated ${k.label} ${clean.number} (${clean.lastName}, ${clean.firstName})`,
      details: { changes: diffFields(LOG_FIELDS[kind], snapshotBefore, await logSnapshot(conn, kind, id)) },
      req,
    }, conn);
  });
}

module.exports = {
  KINDS: Object.keys(KINDS),
  MAX_ROWS,
  checkRecord,
  parseDate,
  parseYearLevel,
  parseSchoolYear,
  preview,
  importCsv,
  template,
  list,
  addOne,
  updateOne,
};